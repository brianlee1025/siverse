import fs from "node:fs";
import path from "node:path";
import { MANAGER_MCP, canResume, describeOfficeTool, earlierChat, statusUpdate, type Session } from "./ccManager";
import { shorten } from "./claude";
import { runCodexCli } from "./codexCli";
import { fields, listLogs, noteLimits, parseLines, readPart } from "./codexLogs";
import { COMPANY_MEMORY_DIR, DATA_DIR, PORT } from "./config";
import { forgetManagerContext, recordManagerUsage } from "./managerUsage";
import { getSettings } from "./settings";
import { addChat, changed, managerStatus, state } from "./store";

// The manager on the "codex" engine: a Codex conversation, resumed for every boss message, with the same
// office tools (scripts/siverse-mcp.mjs), notes and limits on its length as on Claude Code (ccManager.ts).

const DESK_DIR = path.join(DATA_DIR, "manager-desk");
const SESSION_FILE = path.join(DATA_DIR, "manager-codex.json");
const TOOL_TIMEOUT_SEC = 120;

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

export function forgetCodexManager() {
  writeSession(null);
  forgetManagerContext();
}

/** How big the conversation is now, from its log: the run itself only reports what it used. */
async function contextTokensOf(threadId: string): Promise<number> {
  const file = (await listLogs()).findLast((name) => name.includes(threadId));
  if (!file) return 0;
  const { size } = fs.statSync(file);
  const from = Math.max(0, size - 512 * 1024);
  const records = parseLines((await readPart(file, from, size - from)).toString("utf8"));
  for (const record of records) noteLimits(record);
  const last = records.findLast((r) => r.payload?.type === "token_count" && r.payload.info);
  const total = fields(fields(last?.payload?.info).last_token_usage).total_tokens;
  return typeof total === "number" ? total : 0;
}

/** Answers one boss message with the manager on Codex. */
export async function handleBossMessageCodex(text: string, officeStatus: string, instructions: string) {
  const reply = addChat("manager", "", { streaming: true });
  managerStatus.busy = true;
  managerStatus.activity = "Reading your message";
  changed();

  fs.mkdirSync(COMPANY_MEMORY_DIR, { recursive: true });
  fs.mkdirSync(DESK_DIR, { recursive: true });
  const notes = `Your notes about the boss and the company are files in ${COMPANY_MEMORY_DIR}. Read them with a shell command at the start of a conversation, and update them as soon as you learn a lasting preference or decision: conversations are short, and only the notes and the last few messages carry over to the next one. Never store secrets.`;

  const saved = readSession();
  // Without a saved conversation this is the first message after a "New day", which forgets the chat.
  const since = saved ? saved.since : (state.chat.findLast((m) => m.role === "boss")?.at ?? Date.now());
  const earlier = saved ? earlierChat(state.chat, since) : "";
  let answered = false;

  const run = (session: Session | null) =>
    runCodexCli({
      cwd: DESK_DIR,
      prompt: `${session ? "" : earlier}<office_status>\n${statusUpdate(officeStatus, session?.lastStatus)}\n</office_status>\n\n${text}`,
      instructions: `${instructions}\n\n${notes}\n\nYour office tools are the siverse MCP tools. Use them to act; don't just describe what you would do. Use shell commands only for your notes and to read the company drive: departments do the work, not you. Never read .env files or anything that holds passwords or keys.`,
      model: getSettings().codexManagerModel || undefined,
      limits: { write: [DESK_DIR, COMPANY_MEMORY_DIR] },
      mcp: { script: MANAGER_MCP, env: { SIVERSE_URL: `http://127.0.0.1:${PORT}` }, toolTimeoutSec: TOOL_TIMEOUT_SEC },
      resume: session?.sessionId,
      keep: true,
      signal: new AbortController().signal,
      onEvent: ({ type, item }) => {
        if (type === "item.completed" && item?.type === "agent_message" && item.text?.trim()) {
          answered = true;
          reply.text += `${reply.text ? "\n\n" : ""}${item.text.trim()}`;
          changed();
        } else if (type === "item.started" && item) {
          const line = item.type === "mcp_tool_call" ? describeOfficeTool(item.tool ?? "") : item.type === "command_execution" ? "Checking notes" : null;
          if (line) {
            managerStatus.activity = shorten(line, 90);
            changed();
          }
        }
      },
    });

  try {
    let previous = canResume(saved) ? saved : null;
    const result = await run(previous).catch((error) => {
      // The saved conversation may be gone (the boss deleted it in Codex): a new one takes over.
      if (!previous || answered || !/no rollout found|not found|no saved session/i.test(String(error))) throw error;
      previous = null;
      return run(null);
    });
    const threadId = result.threadId ?? previous?.sessionId;
    const contextTokens = threadId ? await contextTokensOf(threadId).catch(() => 0) : 0;
    const used = {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cacheReadTokens: result.usage.cachedTokens,
      cacheWriteTokens: result.usage.cacheWriteTokens,
    };
    if (threadId) writeSession({ sessionId: threadId, lastStatus: officeStatus, lastUsedAt: Date.now(), contextTokens, used, since });
    // Codex counts the whole conversation: this message is what was added.
    const before = previous?.used;
    recordManagerUsage(
      {
        inputTokens: Math.max(0, used.inputTokens - (before?.inputTokens ?? 0)),
        outputTokens: Math.max(0, used.outputTokens - (before?.outputTokens ?? 0)),
        cacheReadTokens: Math.max(0, used.cacheReadTokens - (before?.cacheReadTokens ?? 0)),
        cacheWriteTokens: Math.max(0, used.cacheWriteTokens - (before?.cacheWriteTokens ?? 0)),
      },
      contextTokens,
    );
    reply.text = reply.text.trim() || result.text || "Done.";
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
