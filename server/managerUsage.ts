import fs from "node:fs";
import path from "node:path";
import type { ManagerSpend, ManagerUsageView } from "../shared/types";
import { DATA_DIR } from "./config";
import { changed } from "./store";

// What the manager's chat uses, for the line under the chat box. A task shows its own usage in its
// detail card; the manager has no task, so its usage is kept here.

const USAGE_FILE = path.join(DATA_DIR, "manager-usage.json");

interface Stored {
  contextTokens: number | null; // the size of the current conversation; null = none yet
  last: ManagerSpend | null;
  day: string; // the local day `today` counts
  today: ManagerSpend;
  todayMessages: number;
}

const nothing = (): ManagerSpend => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
const localDay = () => new Date().toDateString();

let usage: Stored = { contextTokens: null, last: null, day: localDay(), today: nothing(), todayMessages: 0 };

export function loadManagerUsage() {
  try {
    usage = { ...usage, ...JSON.parse(fs.readFileSync(USAGE_FILE, "utf8")) };
  } catch {
    // Nothing recorded yet.
  }
}

function save() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(USAGE_FILE, JSON.stringify(usage));
  } catch (error) {
    console.error("[manager usage]", error);
  }
  changed();
}

function add(a: ManagerSpend, b: ManagerSpend): ManagerSpend {
  const costUsd = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

/** Counts one answered boss message, and how big the conversation is after it. */
export function recordManagerUsage(spend: ManagerSpend, contextTokens: number) {
  const sameDay = usage.day === localDay();
  usage = {
    contextTokens,
    last: spend,
    day: localDay(),
    today: add(sameDay ? usage.today : nothing(), spend),
    todayMessages: (sameDay ? usage.todayMessages : 0) + 1,
  };
  save();
}

/** A new day: the conversation is gone, what it used today is not. */
export function forgetManagerContext() {
  usage = { ...usage, contextTokens: null };
  save();
}

export function managerUsageView(): ManagerUsageView {
  const sameDay = usage.day === localDay();
  return {
    contextTokens: usage.contextTokens,
    last: usage.last,
    today: sameDay ? usage.today : nothing(),
    todayMessages: sameDay ? usage.todayMessages : 0,
  };
}
