import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { Assistant, Engine, SettingsView } from "../shared/types";
import { findClaudeCli } from "./claudeCli";
import { codexModels, findCodexCli } from "./codexCli";
import { codexLogsExist } from "./codexLogs";
import { DATA_DIR, DEFAULT_MODEL, DEFAULT_WORKER_MODEL, DEMO_MODE } from "./config";

interface StoredSettings {
  companyName: string;
  aiOffice: boolean; // Siverse's own manager and workers
  assistant?: Assistant; // missing = not chosen yet: see currentAssistant()
  codexConnected: boolean; // the boss agreed to Siverse reading Codex's chat logs
  engine: Engine; // while on Claude: the Claude API (with a key), or Claude Code on this computer (on the boss's plan)
  apiKey?: string;
  managerModel: string;
  workerModel: string;
  codexManagerModel: string; // "" = Codex's own default
  codexWorkerModel: string;
}

const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

let settings: StoredSettings = {
  companyName: "Siverse Inc.",
  aiOffice: false,
  codexConnected: false,
  engine: "api",
  managerModel: DEFAULT_MODEL,
  workerModel: DEFAULT_WORKER_MODEL,
  codexManagerModel: "",
  codexWorkerModel: "",
};
let client: Anthropic | null = null;

export function loadSettings() {
  try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8")) };
  } catch {
    // First run.
  }
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 0600: the file can hold the API key, so only the current user may read it.
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), { mode: 0o600 });
}

export function getSettings(): Readonly<StoredSettings> {
  return settings;
}

/** Claude or Codex. Until the boss chooses, whichever is used on this computer (Claude if both are). */
export function currentAssistant(): Assistant {
  detected ??= !fs.existsSync(path.join(os.homedir(), ".claude")) && codexLogsExist() ? "codex" : "claude";
  return settings.assistant ?? detected;
}
let detected: Assistant | undefined;

/** Who does the office's work, and on which models. Codex always runs through its own CLI. */
export const currentEngine = (): Engine => (currentAssistant() === "codex" ? "codex" : settings.engine);

export function updateSettings(patch: Partial<StoredSettings>) {
  const next = { ...settings };
  if (patch.companyName !== undefined) next.companyName = patch.companyName.trim().slice(0, 60) || settings.companyName;
  if (patch.aiOffice !== undefined) next.aiOffice = patch.aiOffice;
  if (patch.engine === "api" || patch.engine === "claude-code") next.engine = patch.engine;
  if (patch.assistant) next.assistant = patch.assistant;
  if (patch.codexConnected !== undefined) next.codexConnected = patch.codexConnected;
  // The model fields are the chosen assistant's. Codex may have none: its own default.
  const onCodex = (next.assistant ?? currentAssistant()) === "codex";
  if (onCodex) {
    if (patch.managerModel !== undefined) next.codexManagerModel = patch.managerModel.trim();
    if (patch.workerModel !== undefined) next.codexWorkerModel = patch.workerModel.trim();
  } else {
    if (patch.managerModel) next.managerModel = patch.managerModel.trim();
    if (patch.workerModel) next.workerModel = patch.workerModel.trim();
  }
  if (patch.apiKey !== undefined) {
    const key = patch.apiKey.trim();
    if (key) next.apiKey = key;
    else delete next.apiKey;
    client = null;
  }
  settings = next;
  save();
}

/** The AI office is opt-in; demo mode turns it on since that's what demo mode shows off. */
export function aiOfficeEnabled() {
  return settings.aiOffice || DEMO_MODE;
}

function envKey() {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

export function settingsView(): SettingsView {
  const key = settings.apiKey ?? envKey();
  const cli = findClaudeCli();
  const onCodex = currentAssistant() === "codex";
  const codex = onCodex ? findCodexCli() : null; // only looked for when it's used
  return {
    companyName: settings.companyName,
    aiOffice: aiOfficeEnabled(),
    apiKeySource: settings.apiKey ? "settings" : envKey() ? "env" : null,
    apiKeyHint: key ? key.slice(-4) : null,
    managerModel: onCodex ? settings.codexManagerModel : settings.managerModel,
    workerModel: onCodex ? settings.codexWorkerModel : settings.workerModel,
    engine: currentEngine(),
    assistant: currentAssistant(),
    claudeCodeCli: { path: cli?.path ?? null, version: cli?.version ?? null },
    codexCli: { path: codex?.path ?? null, version: codex?.version ?? null },
    codexModels: onCodex ? codexModels() : [],
    ready: engineReady(),
  };
}

/** Whether the chosen engine can run the manager and workers right now. */
export function engineReady(): boolean {
  if (DEMO_MODE) return true;
  const engine = currentEngine();
  if (engine === "codex") return Boolean(findCodexCli());
  return engine === "claude-code" ? Boolean(findClaudeCli()) : Boolean(getClient());
}

/** Returns a client, or null when no API key is configured yet. */
export function getClient(): Anthropic | null {
  if (client) return client;
  if (settings.apiKey) client = new Anthropic({ apiKey: settings.apiKey });
  else if (envKey()) client = new Anthropic();
  return client;
}
