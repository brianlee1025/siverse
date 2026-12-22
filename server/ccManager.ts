import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shorten } from "./claude";
import {
  ClaudeCliError,
  protectedFileRules,
  resultError,
  runClaudeCli,
  type ContentBlock,
  type StreamEvent,
  type StreamUsage,
} from "./claudeCli";
import { COMPANY_MEMORY_DIR, DATA_DIR, PORT } from "./config";
import type { ChatMessage, ManagerSpend } from "../shared/types";
import { forgetManagerContext, recordManagerUsage } from "./managerUsage";
import { getSettings } from "./settings";
import { addChat, changed, managerStatus, state } from "./store";

// The manager on the "claude-code" engine: a Claude Code conversation, resumed for every boss
// message, with Siverse's office tools as an MCP server (scripts/siverse-mcp.mjs) that calls this
// server's local API. Every message sends the whole conversation again, so it can't grow forever:
// after a break, or once it is big, the next message starts a fresh one that is given the last few
// chat messages. "New day" starts one without them. The notes in company memory always stay.

const DESK_DIR = path.join(DATA_DIR, "manager-desk");
const SESSION_FILE = path.join(DATA_DIR, "manager-claude-code.json");
const MCP_CONFIG_FILE = path.join(DATA_DIR, "manager-mcp.json");
export const MANAGER_MCP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "siverse-mcp.mjs");

// Claude Code's prompt cache lasts an hour. After that, resuming pays to send everything again.
const MAX_IDLE_MS = 60 * 60_000;
const MAX_CONTEXT_TOKENS = 60_000;
// What a fresh conversation is given of the chat before it.
const CARRY_MESSAGES = 8;
const CARRY_MESSAGE_CHARS = 1000;

export interface Session {
  sessionId: string;
  lastStatus?: string; // the office status as the conversation last saw it
  lastUsedAt?: number;
  contextTokens?: number; // its size after the last reply
  costUsd?: number; // what Claude Code reports for the whole conversation so far
  used?: Pick<ManagerSpend, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">; // codex engine: what the conversation has used so far
  since?: number; // when the chat began: the first message after the last "New day"
}

/** Whether the next message should resume this conversation. One saved before its size was tracked isn't. */
export function canResume(session: Session | null, now = Date.now()): session is Session {
  if (!session?.lastUsedAt || session.contextTokens === undefined) return false;
  return now - session.lastUsedAt < MAX_IDLE_MS && session.contextTokens < MAX_CONTEXT_TOKENS;
}

/** The end of the chat before the boss's newest message, for a conversation that starts fresh. */
export function earlierChat(chat: ChatMessage[], since = 0): string {
  const newest = chat.findLastIndex((m) => m.role === "boss");
  const lines = chat
    .slice(0, Math.max(0, newest))
    .filter((m) => m.role !== "system" && m.tone !== "error" && m.at >= since && m.text.trim())
    .slice(-CARRY_MESSAGES)
    .map((m) => {
      const text = m.text.trim();
      const cut = text.length > CARRY_MESSAGE_CHARS ? `${text.slice(0, CARRY_MESSAGE_CHARS)}…` : text;
      return `${m.role === "boss" ? "The boss" : "You"}: ${cut}`;
    });
  if (!lines.length) return "";
  return `<earlier_chat>
Your conversation with the boss continues in a fresh session. These are its last messages, oldest first. They are already dealt with; use them only to understand the new message.

${lines.join("\n\n")}
</earlier_chat>

`;
}

const contextSize = (usage: StreamUsage) =>
  (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0);

function readSession(): Session | null {
  try {
    const session = JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
    return session.sessionId ? session : null;
  } catch {
    return null;
  }
}

function writeSession(session: Session | null) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (session) fs.writeFileSync(SESSION_FILE, JSON.stringify(session));
  else fs.rmSync(SESSION_FILE, { force: true });
}

export function forgetClaudeCodeManager() {
  writeSession(null);
  forgetManagerContext();
}

/**
 * The office status for the next boss message. A resumed conversation keeps every earlier message,
 * so sending the whole status each time would pile up one copy per message: after the first one,
 * only the lines that changed are sent.
 */
export function statusUpdate(status: string, lastStatus: string | undefined): string {
  if (lastStatus === undefined) return status;
  const before = new Set(lastStatus.split("\n"));
  const after = new Set(status.split("\n"));
  const added = [...after].filter((line) => !before.has(line));
  const removed = [...before].filter((line) => !after.has(line) && !line.startsWith("Local time now:"));
  return [
    "Only what changed since your last message (call office_status for the full picture):",
    ...(added.length ? ["Now:", ...added] : []),
    ...(removed.length ? ["No longer:", ...removed] : []),
  ].join("\n");
}

function writeMcpConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const config = {
    mcpServers: {
      siverse: {
        type: "stdio",
        command: process.execPath,
        args: [MANAGER_MCP],
        env: { SIVERSE_URL: `http://127.0.0.1:${PORT}` },
      },
    },
  };
  fs.writeFileSync(MCP_CONFIG_FILE, JSON.stringify(config, null, 2));
}

export function describeOfficeTool(name: string): string | null {
  const tool = name.startsWith("mcp__siverse__") ? name.slice("mcp__siverse__".length) : name;
  switch (tool) {
    case "create_department":
      return "Setting up a department";
    case "update_department":
      return "Reorganising a department";
    case "close_department":
      return "Closing a department";
    case "assign_task":
      return "Handing out a task";
    case "cancel_task":
      return "Cancelling a task";
    case "hire_employee":
      return "Hiring";
    case "update_employee":
      return "Briefing an employee";
    case "fire_employee":
      return "Letting someone go";
    case "create_schedule":
    case "update_schedule":
    case "delete_schedule":
    case "run_schedule_now":
      return "Planning recurring work";
    case "follow_up_task":
      return "Following up on a task";
    case "office_status":
    case "get_task_result":
    case "read_file":
    case "list_files":
      return "Reviewing the work";
    case "Read":
    case "Write":
    case "Edit":
    case "Glob":
      return "Checking notes";
    default:
      return null;
  }
}

/** Answers one boss message with the manager on Claude Code. */
export async function handleBossMessageClaudeCode(text: string, officeStatus: string, instructions: string) {
  const reply = addChat("manager", "", { streaming: true });
  managerStatus.busy = true;
  managerStatus.activity = "Reading your message";
  changed();

  fs.mkdirSync(COMPANY_MEMORY_DIR, { recursive: true });
  writeMcpConfig();
  const notes = `Your notes about the boss and the company are files in ${COMPANY_MEMORY_DIR}. Read them at the start of a conversation, and update them as soon as you learn a lasting preference or decision: conversations are short, and only the notes and the last few messages carry over to the next one. Never store secrets.`;

  const saved = readSession();
  // Without a saved conversation this is the first message after a "New day", which forgets the chat.
  const since = saved ? saved.since : (state.chat.findLast((m) => m.role === "boss")?.at ?? Date.now());
  const earlier = saved ? earlierChat(state.chat, since) : "";
  let contextTokens = 0;

  const run = (session: Session | null) =>
    runClaudeCli({
      cwd: DESK_DIR,
      prompt: `${session ? "" : earlier}<office_status>\n${statusUpdate(officeStatus, session?.lastStatus)}\n</office_status>\n\n${text}`,
      args: [
        "--model", getSettings().managerModel,
        "--append-system-prompt", `${instructions}\n\n${notes}\n\nYour office tools are the siverse MCP tools. Use them to act; don't just describe what you would do.`,
        "--mcp-config", MCP_CONFIG_FILE,
        "--strict-mcp-config",
        // Only these built-in tools are sent to the model; MCP tools are unaffected.
        "--tools", "Read,Glob,Grep,Write,Edit",
        "--allowedTools", "mcp__siverse", "Read", "Glob", "Grep", "Write", "Edit",
        "--disallowedTools", "Bash", "BashOutput", "KillShell", "Task", "NotebookEdit", "WebSearch", "WebFetch", "SlashCommand",
        ...protectedFileRules(),
        "--add-dir", COMPANY_MEMORY_DIR,
        ...(session ? ["--resume", session.sessionId] : []),
      ],
      signal: new AbortController().signal,
      onEvent: (event: StreamEvent) => {
        if (event.type !== "assistant") return;
        // Each request sends the whole conversation, so the latest one shows its size.
        if (event.message?.usage && !event.parent_tool_use_id) {
          contextTokens = contextSize(event.message.usage) || contextTokens;
        }
        for (const block of event.message?.content ?? ([] as ContentBlock[])) {
          if (block.type === "text" && block.text.trim()) {
            reply.text += `${reply.text ? "\n\n" : ""}${block.text.trim()}`;
            changed();
          } else if (block.type === "tool_use") {
            const line = describeOfficeTool(block.name);
            if (line) {
              managerStatus.activity = shorten(line, 90);
              changed();
            }
          }
        }
      },
    });

  try {
    let previous = canResume(saved) ? saved : null;
    let result = await run(previous);
    // The saved conversation may be gone (Claude Code clears old ones): then it stops before asking
    // Claude anything, and a new one takes over.
    if (previous && result.subtype === "error_during_execution" && !contextTokens) {
      reply.text = "";
      previous = null;
      result = await run(null);
    }
    contextTokens ||= previous?.contextTokens ?? 0;
    if (result.session_id) {
      writeSession({ sessionId: result.session_id, lastStatus: officeStatus, lastUsedAt: Date.now(), contextTokens, costUsd: result.total_cost_usd, since });
    }
    // The tokens are this message's, but the cost of a resumed conversation includes its earlier messages.
    const costBefore = previous?.costUsd ?? 0;
    const costTotal = result.total_cost_usd;
    const costUsd = costTotal === undefined || costTotal < costBefore ? costTotal : costTotal - costBefore;
    recordManagerUsage(
      {
        inputTokens: result.usage?.input_tokens ?? 0,
        outputTokens: result.usage?.output_tokens ?? 0,
        cacheReadTokens: result.usage?.cache_read_input_tokens ?? 0,
        cacheWriteTokens: result.usage?.cache_creation_input_tokens ?? 0,
        costUsd,
      },
      contextTokens,
    );
    if (result.is_error || result.subtype !== "success") throw new ClaudeCliError(resultError(result));
    // The final text is also in `result`; keep the streamed text when there was some.
    reply.text = reply.text.trim() || (result.result ?? "").trim() || "Done.";
  } catch (error) {
    reply.text = error instanceof Error ? error.message : String(error);
    reply.tone = "error";
  } finally {
    reply.streaming = false;
    managerStatus.busy = false;
    managerStatus.activity = null;
    changed();
  }
}
