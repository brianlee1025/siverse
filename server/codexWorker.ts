import fs from "node:fs";
import path from "node:path";
import type { Department, Employee, Task } from "../shared/types";
import { modelFits } from "../shared/types";
import { WORKER_MCP, drivePath, pushActivity, workerPrompt } from "./ccWorker";
import { runCodexCli, type CodexItem } from "./codexCli";
import { APPROVAL_TIMEOUT_MS, RUN_TIMEOUT_MS, commandSession, commandsBrief } from "./commands";
import { DRIVE_DIR, PORT, departmentMemoryDir, employeeMemoryDir } from "./config";
import { getSettings } from "./settings";
import { changed, state } from "./store";

// A worker on the "codex" engine: one headless run of the Codex CLI per task, on the boss's own Codex plan.
// The same job as a Claude Code worker (ccWorker.ts), with the same instructions, folders and notes, so the
// office keeps what it has learned when the boss switches assistants. What it may touch is in codexCli.ts.

const HOW = `You run in a sandbox: your shell commands can read this computer and change files only in the folders named in your task, and they have no network. If something is refused, work without it rather than looking for a way round. Use commands only for the files of your task. Never read .env files or anything that holds passwords or keys.`;

/** Runs the task to completion on Codex and returns the worker's summary for the boss. */
export async function runCodexWorker(task: Task, department: Department, signal: AbortSignal, employee?: Employee): Promise<string> {
  const departmentDir = path.join(DRIVE_DIR, department.id);
  const notesDir = departmentMemoryDir(department.id);
  const myNotesDir = employee ? employeeMemoryDir(employee.id) : undefined;
  const write = [departmentDir, notesDir, ...(myNotesDir ? [myNotesDir] : [])];
  for (const dir of write) fs.mkdirSync(dir, { recursive: true });
  pushActivity(task, `👋 ${task.workerName} sat down to work`);

  const started = Date.now();
  let shared = false; // someone else worked in this department's folder meanwhile
  const checkShared = () => {
    shared ||= state.tasks.some((t) => t !== task && t.departmentId === department.id && t.status === "working" && t.source === undefined);
  };
  checkShared();
  const saved = (file: string) => {
    const drive = drivePath(file, departmentDir);
    if (drive && !task.outputs.includes(drive)) task.outputs.push(drive);
  };

  const result = await runCodexCli({
    cwd: departmentDir,
    prompt: workerPrompt(task, department, departmentDir, notesDir, employee, myNotesDir),
    instructions: HOW,
    model: modelFits(department.model, "codex") ? department.model : getSettings().codexWorkerModel || undefined,
    effort: department.effort,
    limits: { write, code: department.codeAccess, web: department.webAccess },
    // With approved commands, the worker gets run_command from scripts/siverse-worker-mcp.mjs.
    mcp: commandsBrief(department)
      ? {
          script: WORKER_MCP,
          env: { SIVERSE_URL: `http://127.0.0.1:${PORT}`, SIVERSE_TASK: task.id, SIVERSE_TOKEN: commandSession(task.id) },
          // A run_command call can wait for the boss's OK and then for the command itself.
          toolTimeoutSec: Math.ceil((APPROVAL_TIMEOUT_MS + RUN_TIMEOUT_MS) / 1000) + 300,
        }
      : undefined,
    signal,
    onEvent: ({ type, item }) => {
      if (!item) return;
      checkShared();
      // Commands and tools show as they start; the rest once it's there.
      const starts = item.type === "command_execution" || item.type === "mcp_tool_call";
      if (type !== (starts ? "item.started" : "item.completed")) return;
      const line = describe(item);
      if (line) pushActivity(task, line);
      if (item.type === "file_change") {
        for (const change of item.changes ?? []) if (change.path && change.kind !== "delete") saved(change.path);
        changed();
      }
    },
  });

  task.usage.inputTokens += result.usage.inputTokens;
  task.usage.outputTokens += result.usage.outputTokens;
  task.usage.cacheReadTokens += result.usage.cachedTokens;
  task.usage.cacheWriteTokens = (task.usage.cacheWriteTokens ?? 0) + result.usage.cacheWriteTokens;
  // Files written by a command aren't reported. Alone in the folder, what changed there is this worker's.
  if (!shared) for (const file of changedSince(departmentDir, started)) saved(file);
  pushActivity(task, "✅ Done");
  return result.text || (task.outputs.length ? `Saved ${task.outputs.join(", ")}.` : "Finished.");
}

const MAX_FOUND = 40;
function changedSince(dir: string, since: number): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || found.length >= MAX_FOUND) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (/[\\/](node_modules|\.git|__pycache__)[\\/]/.test(file)) continue;
    try {
      if (fs.statSync(file).mtimeMs >= since) found.push(file);
    } catch {
      // Gone again.
    }
  }
  return found;
}

function describe(item: CodexItem): string | null {
  switch (item.type) {
    case "agent_message":
      return item.text?.trim() ? `💬 ${item.text}` : null;
    case "command_execution":
      return "🗂️ Working on the files";
    case "file_change":
      return item.changes?.[0]?.path ? `📝 Writing ${path.basename(item.changes[0].path)}` : null;
    case "web_search":
      return `🔎 Searching the web${item.query ? `: ${item.query}` : ""}`;
    case "todo_list":
      return "🗒️ Planning the work";
    case "mcp_tool_call": {
      const name = (item.arguments as { name?: unknown } | undefined)?.name;
      return item.tool === "run_command" ? `▶ Asking to run ${typeof name === "string" ? name : "a command"}` : null;
    }
    default:
      return null;
  }
}
