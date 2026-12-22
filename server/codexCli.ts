import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hiddenEnvNames, protectedCodeFiles } from "./claudeCli";
import { codexHome } from "./codexLogs";
import { DATA_DIR, ROOT_DIR } from "./config";

// The Codex CLI on this computer, which the "codex" engine runs headless (`codex exec`) for every worker
// and for the manager. It runs on the boss's own Codex login and plan; Siverse never sees the login.

export interface CodexCli {
  path: string;
  version: string;
  script?: string; // an npm install: the script `path` (Node) runs
}

const RECHECK_MS = 5 * 60_000;
let cached: { at: number; cli: CodexCli | null } = { at: 0, cli: null };

/** The CLI to run, or null when none is installed. CODEX_BIN overrides the search. */
export function findCodexCli(): CodexCli | null {
  if (cached.at && Date.now() - cached.at < RECHECK_MS) return cached.cli;
  cached = { at: Date.now(), cli: search() };
  return cached.cli;
}

export function forgetCodexCli() {
  cached.at = 0;
}

function search(): CodexCli | null {
  const chosen = process.env.CODEX_BIN?.trim();
  if (chosen) return probe(chosen);
  // Several copies can be around (the app keeps old ones): the newest knows the newest models.
  const found = [...new Set(candidates())].map(probe).filter((cli) => cli !== null);
  return found.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

function output(program: string, args: string[]): string {
  try {
    return execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000, windowsHide: true });
  } catch {
    return "";
  }
}

function candidates(): string[] {
  const windows = process.platform === "win32";
  const list = output(windows ? "where" : "which", ["codex"]).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (windows) {
    const bin = path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "OpenAI", "Codex", "bin");
    try {
      for (const build of fs.readdirSync(bin)) list.push(path.join(bin, build, "codex.exe"));
    } catch {
      // No desktop app.
    }
    // The desktop app from the Store carries its own, in a folder that changes with every update.
    const app = appFolder();
    if (app) list.push(path.join(app, "app", "resources", "codex.exe"));
  } else if (process.platform === "darwin") {
    for (const apps of ["/Applications", path.join(os.homedir(), "Applications")])
      for (const app of ["Codex.app", "ChatGPT.app"]) list.push(path.join(apps, app, "Contents", "Resources", "codex"));
  }
  list.push(path.join(os.homedir(), ".local", "bin", windows ? "codex.exe" : "codex"));
  return list;
}

// Asking Windows takes about a second, so only once until the folder is gone (an update).
let storeApp: string | undefined;
function appFolder(): string {
  if (storeApp === undefined || (storeApp && !fs.existsSync(storeApp)))
    storeApp = output("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-AppxPackage -Name OpenAI.Codex).InstallLocation"]).trim();
  return storeApp;
}

function probe(file: string): CodexCli | null {
  if (!fs.existsSync(file)) return null;
  let program = file;
  let script: string | undefined;
  if (process.platform === "win32" && !/\.exe$/i.test(file)) {
    // npm's wrapper: run the script it starts, so nothing has to go through the shell.
    script = path.join(path.dirname(file), "node_modules", "@openai", "codex", "bin", "codex.js");
    if (!fs.existsSync(script)) return null;
    program = process.execPath;
  }
  const version = /^codex(?:-cli)?\s+(\d+\.\d+\.\d+)/m.exec(output(program, [...(script ? [script] : []), "--version"]))?.[1];
  return version ? { path: program, version, script } : null;
}

/** The models Codex offers this account, from the list it keeps. Empty if there is none (yet). */
let models: { at: number; list: { id: string; label: string }[] } = { at: 0, list: [] };
export function codexModels(): { id: string; label: string }[] {
  // Asked for with every update the browser gets.
  if (Date.now() - models.at > 30_000) models = { at: Date.now(), list: readModels() };
  return models.list;
}

function readModels(): { id: string; label: string }[] {
  try {
    const { models } = JSON.parse(fs.readFileSync(path.join(codexHome(), "models_cache.json"), "utf8"));
    return (models as Record<string, unknown>[])
      .filter((m) => typeof m.slug === "string" && m.visibility === "list")
      .map((m) => ({ id: m.slug as string, label: typeof m.display_name === "string" ? m.display_name : (m.slug as string) }));
  } catch {
    return [];
  }
}

// ---- what a run may touch ------------------------------------------------------------------

// A Codex worker reads and writes files with shell commands, so the limits are Codex's sandbox (a permission
// profile), which holds for everything those commands start: read the computer except the secrets below, write
// only the given folders, no network. On Windows the sandbox needs reading to be allowed in general.

/** A TOML string. JSON's escapes are TOML's too. */
const toml = (value: string) => JSON.stringify(value);

export interface CodexLimitsForRun {
  write: string[]; // folders it may change
  code?: boolean; // may change Siverse's own code, except the protected parts
  web?: boolean; // the search tool; commands never get the network
}

function profile(run: CodexLimitsForRun): string {
  const rules = new Map<string, "read" | "write" | "deny">([[":root", "read"]]);
  if (run.code) {
    rules.set(ROOT_DIR, "write");
    for (const file of protectedCodeFiles()) if (fs.existsSync(file)) rules.set(file, "read");
  }
  for (const dir of run.write) rules.set(dir, "write");
  const secrets = [
    path.join(ROOT_DIR, ".env"),
    path.join(ROOT_DIR, ".env.local"),
    path.join(DATA_DIR, "settings.json"),
    path.join(codexHome(), "auth.json"),
  ];
  for (const file of secrets) if (fs.existsSync(file)) rules.set(file, "deny");
  return `{${[...rules].map(([file, access]) => `${toml(file)}=${toml(access)}`).join(",")}}`;
}

/** How the boss's Codex sandboxes commands on Windows. It has to be set up once (Codex asks for it itself). */
function windowsSandbox(): string | null {
  if (process.platform !== "win32") return null;
  try {
    const config = fs.readFileSync(path.join(codexHome(), "config.toml"), "utf8");
    return /^\[windows\][^[]*?^sandbox\s*=\s*"(\w+)"/m.exec(config)?.[1] ?? "elevated";
  } catch {
    return "elevated";
  }
}

// Off for office work: each adds to every request, and some reach beyond the sandbox.
const FEATURES_OFF = ["apps", "plugins", "hooks", "memories", "goals", "browser_use", "computer_use", "in_app_browser", "image_generation"];

export interface CodexMcpServer {
  script: string; // run with Node
  env: Record<string, string>;
  toolTimeoutSec: number;
}

export interface CodexRunOptions {
  cwd: string;
  prompt: string; // sent on stdin, never on the command line
  instructions?: string; // Siverse's own standing instructions
  model?: string; // missing = Codex's default
  effort?: string;
  limits: CodexLimitsForRun;
  mcp?: CodexMcpServer; // Siverse's own tools; none of the boss's MCP servers are loaded
  resume?: string; // a conversation to go on with
  keep?: boolean; // keep the conversation, to resume it later
  signal: AbortSignal;
  onEvent: (event: CodexEvent) => void;
}

/** One line of `codex exec --json`. Only the fields Siverse reads are typed. */
export interface CodexEvent {
  type: string; // "thread.started", "turn.completed", "turn.failed", "item.completed", "error", …
  thread_id?: string;
  usage?: { input_tokens?: number; cached_input_tokens?: number; cache_write_input_tokens?: number; output_tokens?: number };
  error?: { message?: string };
  message?: string;
  item?: CodexItem;
}
export interface CodexItem {
  type: string; // "agent_message", "command_execution", "file_change", "mcp_tool_call", "web_search", …
  text?: string;
  command?: string;
  changes?: { path?: string; kind?: string }[];
  server?: string;
  tool?: string;
  arguments?: unknown;
  query?: string;
}
export interface CodexResult {
  threadId?: string;
  text: string; // the last message
  // Everything the conversation has used: for a resumed one, its earlier runs too.
  usage: { inputTokens: number; cachedTokens: number; cacheWriteTokens: number; outputTokens: number };
}

export class CodexCliError extends Error {}

export function codexArgs(options: CodexRunOptions): string[] {
  const { limits, mcp } = options;
  const sandbox = windowsSandbox();
  const config = [
    `default_permissions="siverse"`,
    `permissions.siverse.filesystem=${profile(limits)}`,
    "permissions.siverse.network.enabled=false",
    // Nobody is there to say yes: anything outside the limits is refused.
    `approval_policy="never"`,
    ...(sandbox ? [`windows.sandbox=${toml(sandbox)}`] : []),
    `web_search=${toml(limits.web ? "live" : "disabled")}`,
    `shell_environment_policy.inherit="core"`,
    "project_doc_max_bytes=0", // no AGENTS.md from the folders above
    "skills.include_instructions=false",
    "agents.enabled=false", // one worker, one run
    ...FEATURES_OFF.map((name) => `features.${name}=false`),
    ...(options.effort ? [`model_reasoning_effort=${toml(options.effort)}`] : []),
    ...(options.instructions ? [`developer_instructions=${toml(options.instructions)}`] : []),
    ...(mcp
      ? [
          `mcp_servers.siverse.command=${toml(process.execPath)}`,
          `mcp_servers.siverse.args=[${toml(mcp.script)}]`,
          // By name: the values stay off the command line, which other programs can see.
          `mcp_servers.siverse.env_vars=[${Object.keys(mcp.env).map(toml).join(",")}]`,
          `mcp_servers.siverse.default_tools_approval_mode="approve"`,
          `mcp_servers.siverse.tool_timeout_sec=${mcp.toolTimeoutSec}`,
          "mcp_servers.siverse.required=true",
        ]
      : []),
  ];
  return [
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "-C", options.cwd,
    ...(options.model ? ["-m", options.model] : []),
    ...(options.keep || options.resume ? [] : ["--ephemeral"]),
    ...config.flatMap((entry) => ["-c", entry]),
    ...(options.resume ? ["resume", options.resume] : []),
    "-",
  ];
}

function codexEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, SIVERSE_RUN: "1", ...extra };
  const hidden = new Set([...hiddenEnvNames(), "ANTHROPIC_API_KEY"].map((n) => n.toUpperCase()));
  for (const name of Object.keys(env)) if (hidden.has(name.toUpperCase())) delete env[name];
  return env;
}

/** Runs `codex exec` to the end. */
export function runCodexCli(options: CodexRunOptions): Promise<CodexResult> {
  const cli = findCodexCli();
  if (!cli) return Promise.reject(new CodexCliError("Codex isn't installed on this computer, or Siverse can't find it. Set CODEX_BIN to its path."));
  fs.mkdirSync(options.cwd, { recursive: true });

  return new Promise((resolve, reject) => {
    const child = spawn(cli.path, [...(cli.script ? [cli.script] : []), ...codexArgs(options)], {
      cwd: options.cwd,
      env: codexEnv(options.mcp?.env),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const result: CodexResult = { text: "", usage: { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0 } };
    let finished = false;
    let problem = "";
    let buffer = "";
    let stderr = "";
    const onAbort = () => child.kill();
    options.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let event: CodexEvent;
        try {
          event = JSON.parse(line);
        } catch {
          continue; // Not an event line.
        }
        if (event.type === "thread.started") result.threadId = event.thread_id;
        if (event.type === "item.completed" && event.item?.type === "agent_message" && event.item.text?.trim()) result.text = event.item.text.trim();
        if (event.type === "turn.completed") {
          finished = true;
          const { usage } = event;
          result.usage.inputTokens += Math.max(0, (usage?.input_tokens ?? 0) - (usage?.cached_input_tokens ?? 0));
          result.usage.cachedTokens += usage?.cached_input_tokens ?? 0;
          result.usage.cacheWriteTokens += usage?.cache_write_input_tokens ?? 0;
          result.usage.outputTokens += usage?.output_tokens ?? 0;
        }
        if (event.type === "turn.failed") problem = event.error?.message ?? "";
        // Also sent while it tries again, so only the last one counts, and only if the turn fails.
        if (event.type === "error" && event.message) problem = event.message;
        try {
          options.onEvent(event);
        } catch (error) {
          console.error("[codex engine]", error);
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", (error) => {
      options.signal.removeEventListener("abort", onAbort);
      reject(new CodexCliError(`Couldn't start Codex: ${error.message}`));
    });
    child.on("close", (code) => {
      options.signal.removeEventListener("abort", onAbort);
      if (options.signal.aborted) return reject(new CodexCliError("Cancelled."));
      if (finished && code === 0) return resolve(result);
      const last = stderr.split(/\r?\n/).filter((line) => line.trim() && !line.startsWith("WARNING")).slice(-3).join(" ");
      reject(new CodexCliError(explain(problem || last, code)));
    });
    child.stdin.on("error", () => {
      // The CLI exited before reading its prompt; the close handler reports why.
    });
    child.stdin.end(options.prompt);
  });
}

/** What went wrong, in plain words. */
function explain(detail: string, code: number | null): string {
  // The API's errors arrive as JSON.
  const said = (/"message"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(detail)?.[1] ?? detail).slice(0, 400);
  if (/usage limit|rate limit|limit reached|quota/i.test(said)) return `Your Codex plan's usage limit was reached: ${said.slice(0, 200)}`;
  if (/log ?in|sign(ed)? ?in|unauthori[sz]ed|401/i.test(said)) return `Codex isn't signed in. Open Codex once and sign in. (${said.slice(0, 160)})`;
  return said ? `Codex stopped: ${said}` : `Codex stopped (exit ${code ?? "?"}) without finishing.`;
}

/** Whether the CLI is signed in; null when it can't say. */
export function codexSignedIn(): Promise<boolean | null> {
  const cli = findCodexCli();
  if (!cli) return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(cli.path, [...(cli.script ? [cli.script] : []), "login", "status"], { encoding: "utf8", timeout: 15_000, windowsHide: true }, (_error, stdout, stderr) => {
      const said = `${stdout} ${stderr}`;
      resolve(/not logged in/i.test(said) ? false : /logged in/i.test(said) ? true : null);
    });
  });
}

