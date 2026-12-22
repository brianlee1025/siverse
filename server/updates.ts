import type { ServerMessage, Snapshot, SnapshotUpdate } from "../shared/types";
import { snapshot } from "./store";

// Browsers get the whole office once, when they connect, and after that only what changed. A busy office changes many
// times a second, usually one task at a time, and the whole of it can be hundreds of kilobytes.

const LISTS = ["departments", "employees", "tasks", "schedules", "commands", "chat"] as const satisfies (keyof Snapshot)[];
const isList = (key: string): key is (typeof LISTS)[number] => (LISTS as readonly string[]).includes(key);

// What every connected browser has, as JSON: by section, and for the lists by item too.
const sections = new Map<string, string>();
const items = new Map<string, Map<string, string>>();

/** What changed since the last call, or null if nothing did. */
export function nextUpdate(): string | null {
  const now = snapshot();
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(now)) {
    if (!isList(key)) {
      const json = JSON.stringify(value);
      if (sections.get(key) === json) continue;
      sections.set(key, json);
      data[key] = value;
      continue;
    }
    const before = items.get(key);
    const after = new Map<string, string>();
    const changed: unknown[] = [];
    for (const item of now[key]) {
      const json = JSON.stringify(item);
      after.set(item.id, json);
      if (before?.get(item.id) !== json) changed.push(item);
    }
    const ids = [...after.keys()];
    const order = ids.join();
    const reordered = sections.get(key) !== order;
    if (!changed.length && !reordered) continue;
    items.set(key, after);
    sections.set(key, order);
    data[key] = { changed, ...(reordered ? { ids } : {}) };
  }
  if (!Object.keys(data).length) return null;
  return JSON.stringify({ type: "update", data: data as SnapshotUpdate } satisfies ServerMessage);
}

export const wholeOffice = () => JSON.stringify({ type: "snapshot", data: snapshot() } satisfies ServerMessage);
