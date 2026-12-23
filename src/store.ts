import { create } from "zustand";
import { isWatched, type ServerMessage, type Snapshot } from "../shared/types";
import { applyUpdate, createTaskWatcher, share } from "./snapshot";

export type Modal =
  | { type: "settings" }
  | { type: "department"; departmentId: string | null } // null = create a new one
  | { type: "drive" }
  | { type: "file"; path: string };

export interface Toast {
  id: number;
  text: string;
  tone: "info" | "error" | "ask";
  taskId?: string; // clicking the toast opens this task
  sticky?: boolean; // stays until the approval is answered or the boss dismisses it
}

/** Office tasks waiting for the boss's OK, oldest first. */
function asking(snapshot: Snapshot | null) {
  return (snapshot?.tasks ?? []).filter((t) => t.approval && !isWatched(t));
}

const askText = (n: number, text: string) => (n > 1 ? `✋ ${n} need your OK` : text);

/** Same wording as the watcher's "ask" event (src/snapshot.ts). */
function askLine(task: Snapshot["tasks"][number], snapshot: Snapshot) {
  const department = snapshot.departments.find((d) => d.id === task.departmentId)?.name ?? "A department";
  return `✋ ${task.workerName ?? department} needs your OK`;
}

/** At most MAX_TOASTS plain toasts; sticky ones never count, so quick "done" toasts can't push an approval out. */
function capped(toasts: Toast[]) {
  const plain = toasts.filter((t) => !t.sticky).slice(-MAX_TOASTS);
  return toasts.filter((t) => t.sticky || plain.includes(t));
}

const MAX_TOASTS = 3;
const SEEN_FAILED_KEY = "siverse.seenFailed";
const MAX_SEEN_FAILED = 200;

/** Failed tasks the boss has already opened, so they leave "Needs you". Kept across reloads. */
function loadSeenFailed(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(SEEN_FAILED_KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function saveSeenFailed(ids: string[]) {
  try {
    localStorage.setItem(SEEN_FAILED_KEY, JSON.stringify(ids));
  } catch {
    // Private mode or full storage: the set just won't survive a reload.
  }
}

/** How the office is lit in this browser: follow the local clock, or pin one phase. */
export const LIGHT_PINS = ["auto", "morning", "day", "evening", "night"] as const;
export type LightPin = (typeof LIGHT_PINS)[number];
const LIGHT_PIN_KEY = "siverse.lightPin";

function loadLightPin(): LightPin {
  try {
    const value = localStorage.getItem(LIGHT_PIN_KEY);
    return (LIGHT_PINS as readonly string[]).includes(value ?? "") ? (value as LightPin) : "auto";
  } catch {
    return "auto";
  }
}

/** Round 13: walking settings for this browser (look speed, field of view, invert up/down). */
export interface WalkPrefs {
  look: number; // × the base mouse look and arrow-key turn speed
  fov: number; // degrees, vertical
  invertY: boolean;
}
export const WALK_DEFAULTS: WalkPrefs = { look: 1, fov: 70, invertY: false };
const WALK_KEY = "siverse.walk";
const clampTo = (n: unknown, lo: number, hi: number, d: number) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
function cleanWalkPrefs(p: Partial<Record<keyof WalkPrefs, unknown>> | null): WalkPrefs {
  return {
    look: clampTo(p?.look, 0.4, 2.5, WALK_DEFAULTS.look),
    fov: clampTo(p?.fov, 60, 90, WALK_DEFAULTS.fov),
    invertY: p?.invertY === true,
  };
}
function loadWalkPrefs(): WalkPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(WALK_KEY) ?? "null");
    return cleanWalkPrefs(raw && typeof raw === "object" ? raw : null);
  } catch {
    return { ...WALK_DEFAULTS };
  }
}

export type WalkTarget = { kind: "department"; id: string } | { kind: "desk" } | { kind: "lift" } | { kind: "car"; index: number } | null;

interface UIState {
  snapshot: Snapshot | null;
  lightPin: LightPin;
  setLightPin: (pin: LightPin) => void; // saved in this browser
  startOutside: boolean; // ?view=outside: CameraRig frames from further out once, then clears it
  cityView: boolean; // zoomed out or panned away from the office: the city shows (Exterior writes it; not saved)
  homeTick: number; // "Back to the office": CameraRig frames the office again when it changes
  goHome: () => void;
  floor: number; // which floor of the office is shown, from 0; OfficeScene keeps it within the building (not saved)
  focusFloor: (floor: number) => void; // shows a floor; from the city view the camera comes back to the office too
  liftTo: number | null; // walk mode: where the lift is taking you (WalkControls clears it on arrival)
  showColliders: boolean; // ?colliders: draw the walk-mode colliders on the floor (not saved)
  viewMode: "office" | "walk"; // walk = first-person (not saved; ?view=walk starts in it)
  setViewMode: (mode: UIState["viewMode"]) => void;
  walkNote: string | null; // a note on the walk HUD (e.g. mouse look unavailable)
  walkTarget: WalkTarget; // what E would use, by where you stand in walk mode (not saved)
  walkTo: { departmentId: string } | { street: true } | { car: true } | { door: true } | null; // "Walk there" ({ street } = ?view=walk&at=street, { car } = &at=car, in the first car, { door } = "🏢 Back inside", just inside the front door): WalkControls moves the boss in front of that team, then clears it (not saved)
  walkOutside: boolean; // walk mode: out of the building (WalkControls writes it on a change; the HUD shows "Back inside") (not saved)
  driving: boolean; // GTA round: in a car (WalkControls writes it on a change; the HUD shows the speedometer)
  walkToDepartment: (departmentId: string) => void;
  mapOpen: boolean; // the full city map covers the 3D view, which then stops drawing (MapHud writes it)
  walkPlace: string | null; // where you stand outside, for the walk HUD chip (not saved)
  walkPrefs: WalkPrefs; // saved in this browser
  setWalkPrefs: (patch: Partial<WalkPrefs>) => void;
  showFps: boolean; // ?fps: frame rate and draw calls over the scene (not saved)
  showPlan: boolean; // ?plan: the 2D map of the generated city block, top-right (not saved)
  citySeed: number | null; // ?seed=: the city's seed for this visit; null = hashed from the company name (not saved)
  awaySince: number | null; // when the boss left, set by the welcome-back check: the chat's "New since you were away" line (not saved)
  taskFrom: { taskId: string; departmentId: string } | null; // a task card opened from a department's Recent work (not saved)
  connected: boolean;
  selectedTaskId: string | null;
  modal: Modal | null;
  toasts: Toast[];
  announcement: string; // the latest toast, for screen readers
  unseen: number; // tasks finished or failed while the tab was hidden
  chatOpen: boolean; // only matters on narrow screens
  boardOpen: boolean;
  chatTab: "manager" | "live"; // "live": what Claude Code or Codex is doing
  boardTab: "team" | "history"; // the left panel: who is doing what, or finished work
  orderTo: string | null; // who the message box writes to: an employee's id, or null for the manager (not saved)
  orderTick: number; // changes on every "Give task", so the message box takes focus each time
  giveTaskTo: (employeeId: string) => void;
  seenFailed: string[];
  selectTask: (id: string | null) => void;
  markFailedSeen: (ids: string[]) => void;
  openModal: (modal: Modal | null) => void;
  showToast: (text: string, tone?: Toast["tone"], taskId?: string) => void;
  showAsk: (text: string, taskId: string) => void;
  syncAsk: (snapshot: Snapshot) => void;
  dismissToast: (id: number) => void;
  setChatOpen: (open: boolean) => void;
  setBoardOpen: (open: boolean) => void;
  setChatTab: (tab: UIState["chatTab"]) => void;
}

let nextToastId = 1;

export const useStore = create<UIState>((set, get) => ({
  snapshot: null,
  lightPin: loadLightPin(),
  setLightPin: (lightPin) => {
    try {
      localStorage.setItem(LIGHT_PIN_KEY, lightPin);
    } catch {
      // Private mode or full storage: the choice just won't survive a reload.
    }
    set({ lightPin });
  },
  startOutside: false,
  cityView: false,
  homeTick: 0,
  goHome: () => set((s) => ({ homeTick: s.homeTick + 1 })),
  floor: 0,
  focusFloor: (floor) => set((s) => ({ floor, homeTick: s.homeTick + (s.cityView ? 1 : 0) })),
  liftTo: null,
  showColliders: false,
  viewMode: "office",
  setViewMode: (viewMode) => set({ viewMode, liftTo: null, walkNote: null, walkTarget: null, walkPlace: null, walkOutside: false, driving: false }),
  walkOutside: false,
  driving: false,
  walkPlace: null,
  walkPrefs: loadWalkPrefs(),
  setWalkPrefs: (patch) => {
    const walkPrefs = cleanWalkPrefs({ ...get().walkPrefs, ...patch });
    try {
      localStorage.setItem(WALK_KEY, JSON.stringify(walkPrefs));
    } catch {
      // Private mode or full storage: the choice just won't survive a reload.
    }
    set({ walkPrefs });
  },
  walkNote: null,
  walkTarget: null,
  walkTo: null,
  mapOpen: false,
  // A fresh object every click (identity is the pulse). Mounts walk mode if it isn't on yet.
  walkToDepartment: (departmentId) => set({ walkTo: { departmentId }, viewMode: "walk", walkNote: null, walkTarget: null }),
  showFps: false,
  showPlan: false,
  citySeed: null,
  awaySince: null,
  taskFrom: null,
  connected: false,
  selectedTaskId: null,
  modal: null,
  toasts: [],
  announcement: "",
  unseen: 0,
  chatOpen: false,
  boardOpen: false,
  chatTab: "manager",
  boardTab: "team",
  orderTo: null,
  orderTick: 0,
  // On narrow screens the team panel would cover the message box, so it steps aside.
  giveTaskTo: (orderTo) => set((s) => ({ orderTo, orderTick: s.orderTick + 1, chatTab: "manager", chatOpen: true, boardOpen: false })),
  seenFailed: loadSeenFailed(),
  selectTask: (selectedTaskId) => {
    // Narrow screens: the side panels slide over the scene, where the card is, so they step aside.
    set(selectedTaskId ? { selectedTaskId, boardOpen: false, chatOpen: false } : { selectedTaskId });
    const task = get().snapshot?.tasks.find((t) => t.id === selectedTaskId);
    if (task?.status === "failed") get().markFailedSeen([task.id]);
  },
  markFailedSeen: (ids) => {
    const fresh = ids.filter((id) => !get().seenFailed.includes(id));
    if (!fresh.length) return;
    const seenFailed = [...get().seenFailed, ...fresh].slice(-MAX_SEEN_FAILED);
    saveSeenFailed(seenFailed);
    set({ seenFailed });
  },
  openModal: (modal) => set({ modal }),
  showToast: (text, tone = "info", taskId) =>
    set((s) => ({
      toasts: capped([...s.toasts, { id: nextToastId++, text, tone, taskId }]),
      announcement: text,
    })),
  // One sticky toast for every approval: a second ask updates it to "✋ 2 need your OK".
  showAsk: (text, taskId) =>
    set((s) => {
      const sticky = s.toasts.find((t) => t.sticky);
      const n = asking(s.snapshot).length;
      return {
        toasts: sticky
          ? s.toasts.map((t) => (t === sticky ? { ...t, text: askText(n, text), taskId } : t))
          : capped([...s.toasts, { id: nextToastId++, text, tone: "ask", taskId, sticky: true }]),
        announcement: text,
      };
    }),
  // Runs on every snapshot. Only updates or removes the sticky toast: a dismissed one stays gone until the next ask.
  syncAsk: (snapshot) =>
    set((s) => {
      const sticky = s.toasts.find((t) => t.sticky);
      if (!sticky) return s;
      const tasks = asking(snapshot);
      if (!tasks.length) return { toasts: s.toasts.filter((t) => t !== sticky) };
      const target = tasks.find((t) => t.id === sticky.taskId) ?? tasks[0];
      const text = askText(tasks.length, askLine(target, snapshot));
      if (text === sticky.text && target.id === sticky.taskId) return s;
      return { toasts: s.toasts.map((t) => (t === sticky ? { ...t, text, taskId: target.id } : t)) };
    }),
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  // One side panel at a time on narrow screens; on wide ones both always show.
  setChatOpen: (chatOpen) => set(chatOpen ? { chatOpen, boardOpen: false } : { chatOpen }),
  setBoardOpen: (boardOpen) => set(boardOpen ? { boardOpen, chatOpen: false } : { boardOpen }),
  setChatTab: (chatTab) => set({ chatTab }),
}));

/** Keeps a WebSocket open to the server and mirrors its snapshots into the store. */
export function connect() {
  let retry = 0;
  let droppedAt = 0; // when the line went down, until the first snapshot after it comes back
  let firstSnapshot = true; // since the page loaded
  const watcher = createTaskWatcher();
  const open = () => {
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${protocol}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      watcher.reconnected(); // no-op on the first load: the watcher hasn't seen anything yet
      useStore.setState({ connected: true });
    };
    ws.onmessage = (event) => {
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return; // A broken frame: the next snapshot is only moments away.
      }
      const previous = useStore.getState().snapshot;
      if (message.type === "update" && !previous) return;
      const snapshot = message.type === "update" ? applyUpdate(previous!, message.data) : share(previous, message.data);
      if (!snapshot) return ws.close(); // out of step: connecting again brings the whole office
      const events = watcher.update(snapshot);
      if (snapshot !== previous) useStore.setState({ snapshot });
      const { showToast, showAsk, syncAsk } = useStore.getState();
      const outage = droppedAt ? Date.now() - droppedAt : 0;
      droppedAt = 0;
      for (const e of events) {
        if (e.summary) {
          const { finished, interrupted, failed, asking } = e.summary;
          // A short blip where nothing changed stays quiet.
          if (outage < 3000 && !finished && !interrupted && !failed && !asking) continue;
          showToast(e.text, interrupted || failed ? "error" : "info", e.taskId || undefined);
          const count = finished + interrupted + failed;
          if (document.hidden && count) useStore.setState((s) => ({ unseen: s.unseen + count }));
          continue;
        }
        if (e.kind === "ask") {
          showAsk(e.text, e.taskId);
          continue;
        }
        showToast(e.text, e.kind === "failed" || e.kind === "timeout" ? "error" : "info", e.taskId);
        if (document.hidden) useStore.setState((s) => ({ unseen: s.unseen + 1 }));
      }
      // A page load only seeds the watcher, and a reconnect folds asks into the "back" toast: neither calls
      // showAsk. So an approval already waiting gets its sticky toast here. (A dismissed one comes back after a blip.)
      if (firstSnapshot || events.some((e) => e.summary)) {
        const waiting = asking(snapshot);
        if (waiting.length && !useStore.getState().toasts.some((t) => t.sticky)) showAsk(askLine(waiting[0], snapshot), waiting[0].id);
      }
      firstSnapshot = false;
      syncAsk(snapshot);
    };
    ws.onclose = () => {
      if (!droppedAt) droppedAt = Date.now();
      useStore.setState({ connected: false });
      setTimeout(open, Math.min(8000, 500 * 2 ** retry++));
    };
  };
  open();
}

/** Calls the local API. Failures show a toast and throw. */
export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = (data as { error?: string }).error ?? `Request failed (${response.status})`;
    useStore.getState().showToast(message, "error");
    throw new Error(message);
  }
  return data as T;
}
