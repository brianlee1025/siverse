import { stat } from "node:fs/promises";
import path from "node:path";
import type { Task } from "../shared/types";
import { arrange, isOfficeRun } from "./chatDepartments";
import { shorten } from "./claude";
import {
  chatNames,
  fields,
  itemOf,
  listLogs, listNewLogs,
  noteLimits,
  parseLines,
  readChatOf,
  readPart,
  remarkOf,
  requestOf,
  turnOf,
  type CodexChat,
  type CodexRecord,
} from "./codexLogs";
import { addFeed, finishWorker, pushActivity, sawSession, sessionTask, subagentTask, untitled } from "./live";
import { currentAssistant } from "./settings";
import { changed, state } from "./store";

// Turns what Codex writes in its chat logs into the people in the office (live.ts), as it writes it. Nothing
// is added to Codex: the logs that changed lately are looked at every second or so, new chats and those of the last
// two weeks every few seconds, the rest now and then (a chat from last month can go on at any time, in its old log).

const HOT_EVERY_MS = 1200;
const RECENT_EVERY_MS = 3000;
const ALL_EVERY_MS = 30_000;
const HOT_MS = 30 * 60_000;
const RECENT_MS = 14 * 24 * 60 * 60_000;
const PART_BYTES = 8 * 1024 * 1024; // read at once
const BEHIND_BYTES = 32 * 1024 * 1024; // further behind than this, the older part is skipped
const JOIN_MS = 10 * 60_000; // a chat that wrote this recently may be in the middle of a turn when Siverse starts
const JOIN_BYTES = 4 * 1024 * 1024;

interface Log {
  offset: number; // everything before it has been read; always the start of a line, unless skipping
  size: number;
  changedAt: number;
  skipping?: boolean; // in the middle of a line too long to read (a picture): carry on at the next one
  chat: CodexChat | "skip" | null;
}

let logs = new Map<string, Log>();
let watching = 0; // counts up on every start and stop, so an old round can tell it is over
let timer: NodeJS.Timeout | undefined;

export function startCodexWatch() {
  if (timer) return;
  const mine = ++watching;
  let lastAll = 0;
  let lastRecent = 0;
  let first = true;
  const round = async () => {
    try {
      const now = Date.now();
      const all = now - lastAll >= ALL_EVERY_MS;
      const recent = now - lastRecent >= RECENT_EVERY_MS;
      if (all) lastAll = now;
      if (recent) lastRecent = now;
      const within = (ms: number) => [...logs].filter(([, l]) => now - l.changedAt < ms && l.chat !== "skip").map(([f]) => f);
      const files = all ? await listLogs() : recent ? [...new Set([...within(RECENT_MS), ...(await listNewLogs())])] : within(HOT_MS);
      await look(mine, files, first);
      first = false;
    } catch (error) {
      console.error("[codex]", error);
    }
    if (mine === watching) timer = setTimeout(round, HOT_EVERY_MS).unref();
  };
  timer = setTimeout(round, 0).unref();
}

export function stopCodexWatch() {
  watching++;
  clearTimeout(timer);
  timer = undefined;
  logs = new Map();
}

async function look(mine: number, files: string[], first: boolean) {
  const sizes = await Promise.all(files.map((file) => stat(file).then((s) => ({ file, size: s.size, mtime: s.mtimeMs }), () => null)));
  // Oldest first, so a chat is there before the subagents it started.
  for (const entry of sizes.filter((s) => s !== null).sort((a, b) => a.mtime - b.mtime)) {
    if (mine !== watching) return;
    const { file, size, mtime } = entry;
    let log = logs.get(file);
    if (!log) {
      log = { offset: first ? size : 0, size: first ? size : 0, changedAt: mtime, chat: null };
      logs.set(file, log);
      if (first && Date.now() - mtime < JOIN_MS) await join(file, log, size);
    }
    if (size === log.size || log.chat === "skip") continue;
    if (size < log.offset) log.offset = size; // rewritten: start from here
    log.size = size;
    log.changedAt = Date.now();
    try {
      await readNew(mine, file, log);
    } catch (error) {
      log.size = -1; // try again next time
      if ((error as NodeJS.ErrnoException).code !== "EBUSY") console.error("[codex]", path.basename(file), error);
    }
  }
}

async function chatOf(file: string, log: Log) {
  log.chat ??= await readChatOf(file);
  // Siverse's own staff on the codex engine are already in the office as themselves.
  if (log.chat && log.chat !== "skip" && isOfficeRun(log.chat.cwd)) log.chat = "skip";
  return log.chat;
}

/** A chat that is at work when Siverse starts: goes back to where its turn began. */
async function join(file: string, log: Log, size: number) {
  const chat = await chatOf(file, log);
  if (!chat || chat === "skip") return;
  const from = Math.max(0, size - JOIN_BYTES);
  const records = parseLines((await readPart(file, from, size - from)).toString("utf8"));
  const turn = records.findLastIndex((r) => turnOf(r));
  if (turn < 0 || turnOf(records[turn]) !== "started") return;
  await handle(chat, records.slice(turn));
}

async function readNew(mine: number, file: string, log: Log) {
  const chat = await chatOf(file, log);
  if (!chat) return void (log.size = -1); // only just created
  if (chat === "skip") return;
  if (log.size - log.offset > BEHIND_BYTES) Object.assign(log, { offset: log.size - BEHIND_BYTES, skipping: true });
  while (log.offset < log.size) {
    const part = await readPart(file, log.offset, Math.min(PART_BYTES, log.size - log.offset));
    if (mine !== watching) return;
    let start = 0;
    if (log.skipping) {
      start = part.indexOf(10) + 1;
      if (!start) {
        log.offset += part.length;
        if (!part.length) return;
        continue;
      }
      log.skipping = false;
    }
    const end = part.lastIndexOf(10) + 1;
    if (end <= start) {
      if (part.length < PART_BYTES) return void (log.offset += start); // the line isn't finished yet
      log.offset += part.length;
      log.skipping = true;
      continue;
    }
    log.offset += end;
    await handle(chat, parseLines(part.toString("utf8", start, end)));
  }
}

/** Shows a chat's new records in the office. */
export async function handle(chat: CodexChat, records: CodexRecord[]) {
  const mine = records.filter((r) => (r.ordinal ?? chat.from) >= chat.from);
  // Opening a chat or changing its settings also writes to its log: only turns count.
  const news = mine.filter((r) => turnOf(r) || itemOf(r) || requestOf(r) || remarkOf(r) || callOf(r));
  if (!news.length) {
    if (mine.filter(noteLimits).length) changed();
    return;
  }
  const names = await chatNames();
  if (currentAssistant() !== "codex") return; // Switched meanwhile.
  for (const record of mine) noteLimits(record);

  const session = sessionTask(chat.sessionId, chat.cwd);
  const name = names.get(chat.sessionId);
  if (name) session.title = shorten(name, 80);
  sawSession(chat.sessionId);
  if (chat.subagent) return void helper(subagentTask(session, chat.id, chat.subagent), news);

  const project = state.departments.find((d) => d.id === session.departmentId)?.name ?? "";
  for (const record of news) {
    const asked = requestOf(record);
    const turn = turnOf(record);
    if (asked) {
      if (session.title === untitled()) session.title = shorten(asked, 80);
      session.brief = asked;
      addFeed("you", project, asked);
      pushActivity(session, `📥 ${asked}`);
    } else if (turn === "done") {
      const reply = record.payload?.last_agent_message;
      if (typeof reply === "string" && reply.trim()) {
        addFeed("assistant", project, reply);
        session.summary = shorten(reply, 600);
      }
      pushActivity(session, "💬 Done. Waiting for you");
    } else if (turn === "stopped") {
      pushActivity(session, "✋ Stopped. Waiting for you");
    } else {
      work(session, record);
    }
  }
  changed();
}

function helper(task: Task, news: CodexRecord[]) {
  // One that finished can be given more to do.
  if (task.status !== "working" && news.some((r) => turnOf(r) === "started")) {
    task.status = "working";
    delete task.finishedAt;
  }
  for (const record of news) {
    const turn = turnOf(record);
    const reply = record.payload?.last_agent_message;
    if (turn === "started") pushActivity(task, "👋 Picking up the brief");
    else if (turn) finishWorker(task, typeof reply === "string" ? reply : undefined);
    else work(task, record);
  }
  arrange();
}

function work(task: Task, record: CodexRecord) {
  const item = itemOf(record);
  const line = item ? describeItem(item) : callOf(record);
  const remark = remarkOf(record);
  if (remark) pushActivity(task, `💬 ${remark}`);
  else if (line) pushActivity(task, line);
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const oneLine = (value: string) => value.replace(/\s+/g, " ");

/** A short, human description of a step Codex finished. */
export function describeItem(item: Record<string, unknown>): string | null {
  switch (item.type) {
    case "CommandExecution": {
      const step = fields(list(item.parsed_cmd)[0]);
      if (step.type === "read") return `📖 Reading ${text(step.name) ?? "a file"}`;
      if (step.type === "list_files") return "🗂️ Looking through the files";
      if (step.type === "search") return `🔎 Searching for "${text(step.query) ?? "…"}"`;
      return `⌨️ ${oneLine(text(step.cmd) ?? text(list(item.command).at(-1)) ?? "Running a command")}`;
    }
    case "FileChange": {
      const files = Array.isArray(item.changes) ? item.changes.map((c) => text(fields(c).path)) : Object.keys(fields(item.changes));
      const names = files.filter((f) => f !== undefined).map((f) => path.basename(f));
      return names.length ? `✏️ Editing ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}` : "✏️ Editing files";
    }
    case "McpToolCall":
      return `🔌 ${text(item.appName) ?? text(item.server) ?? "A tool"}: ${text(item.actionName) ?? text(item.tool) ?? ""}`;
    case "WebSearch":
      return `🔎 Searching the web: ${text(item.query) ?? ""}`;
    case "Extension":
      if (item.kind === "web.search") return `🔎 Searching the web: ${text(item.query) ?? ""}`;
      return String(item.kind).startsWith("image_gen") ? "🎨 Making a picture" : null;
    case "ImageGeneration":
      return "🎨 Making a picture";
    case "ImageView":
      return `🖼️ Looking at ${path.basename(text(item.path) ?? "a picture")}`;
    case "ContextCompaction":
      return "🗒️ Tidying up the notes";
    default:
      return null;
  }
}

/** The step Codex is starting: these come before the finished step, which can take minutes. */
export function callOf(record: CodexRecord): string | null {
  if (record.type !== "response_item") return null;
  const call = record.payload ?? {};
  const name = text(call.name);
  if (call.type === "custom_tool_call") {
    const input = text(call.input) ?? "";
    if (name === "apply_patch" || /\btools\.apply_patch\(/.test(input)) return "✏️ Editing files";
    const command = /\bcmd:\s*(["'`])((?:\\.|(?!\1)[^\\])*)/.exec(input)?.[2];
    if (command) return `⌨️ ${oneLine(command)}`;
    return /\bimage_gen/.test(input) ? "🎨 Making a picture" : null;
  }
  if (call.type !== "function_call") return null;
  let input: Record<string, unknown> = {};
  try {
    input = fields(JSON.parse(text(call.arguments) ?? "{}"));
  } catch {
    // Still being written, or not JSON: the name says enough.
  }
  if (name === "spawn_agent") return `👥 Briefing a helper: ${text(input.task_name) ?? ""}`;
  if (name === "update_plan") return "🗒️ Updating the plan";
  const command = Array.isArray(input.command) ? text(input.command.at(-1)) : (text(input.command) ?? text(input.cmd));
  return command ? `⌨️ ${oneLine(command)}` : null;
}
