import fs from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { shorten } from "./claude";
import type { PastChat } from "./claudeCodeHistory";

// Reads the chat logs Codex keeps on this computer (~/.codex/sessions), written by the desktop app, the
// CLI and the editor extension alike. It only reads, never calls Codex, and never opens Codex's login.
// Everything specific to Codex's log format is in this file. Each log is one chat (or one subagent), one
// JSON record per line, the first describing the chat. They grow to hundreds of MB: never read one whole.

export const codexHome = () => process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex");
export const codexLogsDir = () => path.join(codexHome(), "sessions");

let exist = { at: 0, found: false };
/** Whether Codex has been used on this computer. */
export function codexLogsExist(): boolean {
  if (Date.now() - exist.at > 10_000) exist = { at: Date.now(), found: fs.existsSync(codexLogsDir()) };
  return exist.found;
}

export interface CodexRecord {
  timestamp?: string;
  ordinal?: number;
  type?: string;
  payload?: Record<string, unknown>;
}
type Fields = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
export const fields = (value: unknown): Fields => (value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {});

export function parseLines(text: string): CodexRecord[] {
  const records: CodexRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // Cut off at the edge of what was read.
    }
  }
  return records;
}

export async function readPart(file: string, from: number, length: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, from);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// ---- what a log is about -------------------------------------------------------------------

export interface CodexChat {
  id: string;
  sessionId: string; // the chat it belongs to: its own id, or for a subagent the chat that started it
  cwd: string;
  subagent?: string; // a subagent's nickname
  from: number; // a subagent's log starts with a copy of its parent's: its own records start at this ordinal
}

// The first line holds Codex's own instructions too: about 20 KB.
const HEAD_BYTES = 256 * 1024;

/** The chat a log is about; "skip" for logs that aren't your chats; null when it can't be read yet. */
export async function readChatOf(file: string): Promise<CodexChat | "skip" | null> {
  const head = (await readPart(file, 0, HEAD_BYTES)).toString("utf8");
  const end = head.indexOf("\n");
  if (end < 0) return head.length < HEAD_BYTES / 2 ? null : "skip";
  const first = parseLines(head.slice(0, end))[0];
  const meta = fields(first?.payload);
  const id = str(meta.id);
  const cwd = str(meta.cwd)?.replace(/^\\\\\?\\(UNC\\)?/, (_, unc) => (unc ? "\\\\" : ""));
  if (first?.type !== "session_meta" || !id || !cwd) return "skip";
  // `codex exec` runs are scripts, Siverse's own staff among them, not chats.
  if (meta.source === "exec") return "skip";
  const chat = { id, sessionId: str(meta.session_id) ?? id, cwd, from: 0 };
  const helper = fields(meta.source).subagent;
  if (helper === undefined) return meta.thread_source === "guardian_review" ? "skip" : chat;
  // Codex also starts chats of its own, e.g. to review an approval. Only subagents a chat asked for count.
  const spawned = fields(fields(helper).thread_spawn);
  const parent = str(spawned.parent_thread_id);
  if (!parent) return "skip";
  return {
    ...chat,
    sessionId: chat.sessionId === id ? parent : chat.sessionId,
    subagent: str(spawned.agent_nickname) ?? str(meta.agent_nickname) ?? "Helper",
    from: typeof meta.subagent_history_start_ordinal === "number" ? meta.subagent_history_start_ordinal : 0,
  };
}

/** The names of the chats, as the Codex app shows them. */
let index = { mtime: 0, names: new Map<string, string>() };
export async function chatNames(): Promise<Map<string, string>> {
  const file = path.join(codexHome(), "session_index.jsonl");
  try {
    const { mtimeMs } = await stat(file);
    if (mtimeMs !== index.mtime) {
      const names = new Map<string, string>();
      for (const entry of parseLines(await readFile(file, "utf8")) as Fields[]) {
        const id = str(entry.id);
        const name = str(entry.thread_name);
        if (id && name) names.set(id, name); // renamed chats are listed again: the last one counts
      }
      index = { mtime: mtimeMs, names };
    }
  } catch {
    // No index: chats go by their first request.
  }
  return index.names;
}

// ---- what a record says --------------------------------------------------------------------

const texts = (content: unknown) =>
  (Array.isArray(content) ? content : []).map((c) => str(fields(c).text)).filter(Boolean).join("\n") || undefined;

/** The finished step a record describes, if it is one. */
export function itemOf(record: CodexRecord): Fields | null {
  return record.type === "event_msg" && record.payload?.type === "item_completed" ? fields(record.payload.item) : null;
}

/** What you asked, without what Codex adds in front of it (attached files, open tabs). */
export function requestOf(record: CodexRecord): string | undefined {
  const item = itemOf(record);
  const text =
    item?.type === "UserMessage"
      ? texts(item.content)
      : record.type === "event_msg" && record.payload?.type === "user_message"
        ? str(record.payload.message)
        : undefined;
  const asked = text?.split(/^## My request for Codex:?[ \t]*$/m).at(-1)?.trim();
  return asked && !asked.startsWith("<") ? asked : undefined;
}

/** A remark or answer from Codex. */
export function remarkOf(record: CodexRecord): string | undefined {
  const item = itemOf(record);
  if (item?.type === "AgentMessage") return texts(item.content);
  return record.type === "event_msg" && record.payload?.type === "agent_message" ? str(record.payload.message) : undefined;
}

export type Turn = "started" | "done" | "stopped";
export function turnOf(record: CodexRecord): Turn | null {
  if (record.type !== "event_msg") return null;
  switch (record.payload?.type) {
    case "task_started":
    case "turn_started":
      return "started";
    case "task_complete":
    case "turn_complete":
      return "done";
    case "turn_aborted":
      return "stopped";
    default:
      return null;
  }
}

// How much of the plan is used, as Codex notes it after every request.
export interface CodexLimits {
  at: number;
  plan: string | null;
  windows: { usedPercent: number; minutes: number; resetsAt: number }[];
  reached: boolean;
}
let limits: CodexLimits | null = null;
export const codexLimits = () => limits;
export function forgetCodexLimits() {
  limits = null;
}

/** Keeps the newest usage report. Returns whether this record was one. */
export function noteLimits(record: CodexRecord): boolean {
  if (record.type !== "event_msg" || record.payload?.type !== "token_count") return false;
  const report = fields(record.payload.rate_limits);
  const at = Date.parse(record.timestamp ?? "");
  if (Number.isNaN(at) || at < (limits?.at ?? 0)) return false;
  const windows = [report.primary, report.secondary].map(fields).flatMap((w) =>
    typeof w.used_percent === "number" && typeof w.window_minutes === "number" && typeof w.resets_at === "number"
      ? [{ usedPercent: w.used_percent, minutes: w.window_minutes, resetsAt: w.resets_at * 1000 }]
      : [],
  );
  if (!windows.length) return false;
  limits = { at, plan: str(report.plan_type) ?? null, windows, reached: Boolean(report.rate_limit_reached_type) };
  return true;
}

// ---- recent chats --------------------------------------------------------------------------

const RECENT_MS = 14 * 24 * 60 * 60_000; // as RECENT_DAYS in claudeCodeHistory.ts
const TAIL_BYTES = 512 * 1024;
const FAR_TAIL_BYTES = 6 * 1024 * 1024; // when a long stretch of work followed the last request
const READ_AT_ONCE = 8;

async function readChat(file: string, size: number, mtime: number): Promise<PastChat | null> {
  const chat = await readChatOf(file);
  if (!chat || chat === "skip" || chat.subagent) return null;
  const read = async (bytes: number) => parseLines((await readPart(file, Math.max(0, size - bytes), Math.min(size, bytes))).toString("utf8"));
  let tail = await read(TAIL_BYTES);
  for (const record of tail) noteLimits(record);
  let asked = tail.findLast((r) => requestOf(r));
  if (!asked && size > TAIL_BYTES) {
    tail = await read(FAR_TAIL_BYTES);
    asked = tail.findLast((r) => requestOf(r));
  }
  // Codex also touches a log when you only open the chat: go by the last thing that was said or done.
  const last = tail.findLast((r) => turnOf(r) || itemOf(r) || requestOf(r) || remarkOf(r)) ?? tail.at(-1);
  const at = Date.parse(last?.timestamp ?? "");
  const lastPrompt = asked ? shorten(requestOf(asked)!, 200) : undefined;
  return {
    sessionId: chat.id,
    cwd: chat.cwd,
    title: lastPrompt ? shorten(lastPrompt, 90) : "Untitled chat", // readRecentCodexChats puts its name here
    lastPrompt,
    lastAt: Number.isNaN(at) ? mtime : at,
  };
}

export async function listLogs(): Promise<string[]> {
  const root = codexLogsDir();
  const names = await readdir(root, { recursive: true }).catch(() => [] as string[]);
  return names.filter((name) => name.endsWith(".jsonl")).map((name) => path.join(root, name));
}

/** The logs in the folders of the last days, where new chats start: one a day, sessions/2026/01/31. */
export async function listNewLogs(now = Date.now()): Promise<string[]> {
  const days = [-1, 0, 1].map((d) => {
    const day = new Date(now + d * 24 * 60 * 60_000); // tomorrow's too, in case Codex goes by another time zone
    return path.join(codexLogsDir(), String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
  });
  const found = await Promise.all(days.map((dir) => readdir(dir).then((names) => names.map((name) => path.join(dir, name)), () => [])));
  return found.flat().filter((name) => name.endsWith(".jsonl"));
}

// Unchanged logs aren't read twice.
const seen = new Map<string, { mtime: number; chat: PastChat | null }>();

/** Your Codex chats of the last two weeks, newest first. */
export async function readRecentCodexChats(now = Date.now()): Promise<PastChat[]> {
  const files = await listLogs();
  const names = await chatNames();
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
        const { chat } = entry;
        if (!chat || now - chat.lastAt >= RECENT_MS) continue;
        chats.push({ ...chat, title: shorten(names.get(chat.sessionId) ?? chat.title, 90) });
      } catch {
        // Deleted or locked meanwhile: skip it.
      }
    }
  };
  await Promise.all(Array.from({ length: READ_AT_ONCE }, readNext));
  return chats.sort((a, b) => b.lastAt - a.lastAt);
}
