import path from "node:path";
import { shorten } from "./claude";
import { isOfficeRun } from "./chatDepartments";
import { addFeed, endSession, finishWorker, pushActivity, sawSession, sessionTask, subagentTask, untitled } from "./live";
import { currentAssistant } from "./settings";
import { changed, state } from "./store";

// Turns Claude Code hook events into the people in the office (live.ts).

type HookEvent = Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const firstString = (event: HookEvent, ...keys: string[]) => keys.map((k) => str(event[k])).find((v) => v?.trim());

function fileName(input: Record<string, unknown>) {
  const file = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path);
  return file ? path.basename(file) : "a file";
}

/** A short, human description of a Claude Code tool call. */
export function describeToolCall(toolName: string, input: Record<string, unknown>): string {
  switch (toolName) {
    case "Read":
      return `📖 Reading ${fileName(input)}`;
    case "Write":
      return `📝 Writing ${fileName(input)}`;
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return `✏️ Editing ${fileName(input)}`;
    case "Bash":
      return `⌨️ ${str(input.description) ?? str(input.command) ?? "Running a command"}`;
    case "Grep":
      return `🔎 Searching for "${str(input.pattern) ?? "…"}"`;
    case "Glob":
      return `🗂️ Looking for ${str(input.pattern) ?? "files"}`;
    case "WebFetch": {
      const url = str(input.url);
      let host = "a web page";
      try {
        if (url) host = new URL(url).hostname;
      } catch {
        // Keep the generic label.
      }
      return `🌐 Reading ${host}`;
    }
    case "WebSearch":
      return `🔎 Searching the web: ${str(input.query) ?? ""}`;
    case "Agent":
    case "Task":
      return `👥 Briefing ${str(input.subagent_type) ?? "a helper"}: ${str(input.description) ?? ""}`;
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
      return "🗒️ Updating the to-do list";
    default:
      if (toolName.startsWith("mcp__")) {
        const [, server, tool] = toolName.split("__");
        return `🔌 ${server}: ${tool ?? ""}`;
      }
      return `🛠️ ${toolName}`;
  }
}

export function handleHookEvent(event: HookEvent) {
  const name = str(event.hook_event_name);
  const sessionId = str(event.session_id);
  const cwd = str(event.cwd);
  if (!name || !sessionId || !cwd) return;
  if (currentAssistant() !== "claude") return; // The office is showing Codex.
  // Workers and the manager on the claude-code engine are already in the office as themselves.
  if (isOfficeRun(cwd)) return;

  sawSession(sessionId);

  if (name === "SessionEnd") return endSession(sessionId);

  const session = sessionTask(sessionId, cwd);
  const project = state.departments.find((d) => d.id === session.departmentId)!;
  const agentId = str(event.agent_id);
  // Events from inside a subagent carry its id; everything else belongs to the main session.
  const actor = agentId ? subagentTask(session, agentId, str(event.agent_type) ?? "Helper") : session;

  switch (name) {
    case "SessionStart": {
      const title = firstString(event, "session_title");
      if (title) session.title = title;
      pushActivity(session, "👋 Starting a session");
      break;
    }
    case "UserPromptSubmit": {
      const prompt = firstString(event, "prompt", "prompt_text");
      if (prompt) {
        if (session.title === untitled()) session.title = shorten(prompt, 80);
        session.brief = prompt;
        addFeed("you", project.name, prompt);
        pushActivity(session, `📥 ${prompt}`);
      }
      break;
    }
    case "PreToolUse": {
      const tool = str(event.tool_name);
      const input = (event.tool_input ?? {}) as Record<string, unknown>;
      if (tool) pushActivity(actor, describeToolCall(tool, input));
      break;
    }
    case "PostToolUseFailure": {
      const tool = str(event.tool_name);
      if (tool) pushActivity(actor, `⚠️ ${tool} didn't work out`);
      break;
    }
    case "SubagentStart": {
      if (!agentId) break;
      const prompt = firstString(event, "prompt", "prompt_text", "description");
      if (prompt) {
        actor.brief = prompt;
        actor.title = `${actor.workerName}: ${shorten(prompt, 70)}`;
      }
      pushActivity(actor, "👋 Picking up the brief");
      break;
    }
    case "SubagentStop": {
      if (agentId) finishWorker(actor, firstString(event, "last_assistant_message"));
      break;
    }
    case "Notification": {
      const type = str(event.notification_type);
      const message = firstString(event, "message");
      if (type === "permission_prompt") pushActivity(session, "✋ Needs your permission");
      else if (type === "idle_prompt") pushActivity(session, "💬 Waiting for you");
      else if (message) pushActivity(session, `🔔 ${message}`);
      break;
    }
    case "Stop": {
      const reply = firstString(event, "last_assistant_message");
      if (reply) {
        addFeed("assistant", project.name, reply);
        session.summary = shorten(reply, 600);
      }
      pushActivity(session, "💬 Done. Waiting for you");
      break;
    }
  }
  changed();
}
