import { open, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { shorten } from "./claude";

// Reads what your recent Claude Code chats were about from the logs Claude Code keeps on this
// computer (~/.claude/projects). It only reads, never calls Claude, and only takes a chat's folder,
// title, latest request and time. Everything specific to Claude Code's log format is in this file.

export interface PastChat {
  sessionId: string;
  cwd: string;
  title: string;
  lastPrompt?: string;
  lastAt: number;
}

export const RECENT_DAYS = 14;
const RECENT_MS = RECENT_DAYS * 24 * 60 * 60_000;
// Logs can be tens of MB. The folder is near the start; the title and latest request are written
// again and again, so they are near the end.
const HEAD_BYTES = 128 * 1024;
const TAIL_BYTES = 256 * 1024;
const READ_AT_ONCE = 8;

const logsDir = () => path.join(os.homedir(), ".claude", "projects");

type Line = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function parse(text: string): Line[] {
  const lines: Line[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      lines.push(JSON.parse(line));
    } catch {
      // Cut off at the edge of what was read.
    }
  }
  return lines;
}

async function readChat(file: string, size: number, mtime: number): Promise<PastChat | null> {
  const handle = await open(file, "r");
  let head: Line[];
  let tail: Line[];
  try {
    const read = async (from: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, from);
      return parse(buffer.toString("utf8", 0, bytesRead));
    };
    head = await read(0, Math.min(size, HEAD_BYTES));
    tail = size > HEAD_BYTES ? await read(Math.max(0, size - TAIL_BYTES), Math.min(size, TAIL_BYTES)) : head;
  } finally {
    await handle.close();
  }
  const last = (type: string, key: string) => str(tail.findLast((l) => l.type === type && str(l[key]))?.[key]);
  const first = (key: string) => str(head.find((l) => str(l[key]))?.[key]) ?? str(tail.find((l) => str(l[key]))?.[key]);

  // Headless runs (`claude -p`) are scripts, Siverse's own workers among them, not chats.
  if (first("entrypoint")?.startsWith("sdk")) return null;
  const cwd = last("relocated", "relocatedCwd") ?? first("cwd");
  if (!cwd) return null;

  const prompt = last("last-prompt", "lastPrompt");
  const lastPrompt = prompt && !prompt.startsWith("<") ? shorten(prompt, 200) : undefined;
  const stamped = Date.parse(str(tail.findLast((l) => str(l.timestamp))?.timestamp) ?? "");
  return {
    sessionId: path.basename(file, ".jsonl"),
    cwd,
    title: shorten(last("custom-title", "customTitle") ?? last("ai-title", "aiTitle") ?? lastPrompt ?? "Untitled chat", 90),
    lastPrompt,
    lastAt: Number.isNaN(stamped) ? mtime : stamped,
  };
}

// Unchanged logs aren't read twice.
const seen = new Map<string, { mtime: number; chat: PastChat | null }>();

/** Your chats of the last two weeks, newest first. */
export async function readRecentChats(now = Date.now()): Promise<PastChat[]> {
  const root = logsDir();
  const files: string[] = [];
  for (const folder of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!folder.isDirectory()) continue;
    const names = await readdir(path.join(root, folder.name)).catch(() => []);
    for (const name of names) if (name.endsWith(".jsonl")) files.push(path.join(root, folder.name, name));
  }

  const chats: PastChat[] = [];
  const readNext = async () => {
    for (let file = files.pop(); file; file = files.pop()) {
      try {
        const { size, mtimeMs } = await stat(file);
        if (now - mtimeMs > RECENT_MS) continue;
        let entry = seen.get(file);
        if (entry?.mtime !== mtimeMs) {
          entry = { mtime: mtimeMs, chat: await readChat(file, size, mtimeMs) };
          seen.set(file, entry);
        }
        if (entry.chat && isRecent(entry.chat.lastAt, now)) chats.push(entry.chat);
      } catch {
        // Deleted or locked meanwhile: skip it.
      }
    }
  };
  await Promise.all(Array.from({ length: READ_AT_ONCE }, readNext));
  return chats.sort((a, b) => b.lastAt - a.lastAt);
}

export const isRecent = (at: number, now = Date.now()) => now - at < RECENT_MS;
