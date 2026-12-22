import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Assistant, Department, Task } from "../shared/types";
import { ASSISTANT_NAME, MAX_HEADCOUNT, isWatched } from "../shared/types";
import { isRecent, readRecentChats, type PastChat } from "./claudeCodeHistory";
import { codexHome, readRecentCodexChats } from "./codexLogs";
import { DATA_DIR, DRIVE_DIR } from "./config";
import { currentAssistant } from "./settings";
import { changed, live, nextDepartmentColor, slugify, state } from "./store";

// Which department each Claude Code or Codex chat belongs to. By default every project folder is its own
// department. The boss can move a whole project, or a single chat, to another one; only those
// choices are saved. The chats themselves are kept in memory and read again after a restart.

const ASSIGNMENTS_FILES: Record<Assistant, string> = {
  claude: path.join(DATA_DIR, "claude-code-departments.json"),
  codex: path.join(DATA_DIR, "codex-departments.json"),
};
const STARTING_DESKS = 3;
const MAX_RECENT_DEPARTMENTS = 48; // seven floors (src/layout.ts); live projects always get a place
const CHATS_PER_DEPARTMENT = 8;
const MAX_NAME = 40;

interface Assignments {
  projects: Record<string, string>; // project folder -> department name
  chats: Record<string, string>; // session id -> department name
}
let assignments: Assignments = { projects: {}, chats: {} };
const chats = new Map<string, PastChat>();

/** Reads the choices made for the current assistant. */
export function loadAssignments() {
  assignments = { projects: {}, chats: {} };
  try {
    const saved = JSON.parse(fs.readFileSync(ASSIGNMENTS_FILES[currentAssistant()], "utf8"));
    assignments = { projects: { ...saved.projects }, chats: { ...saved.chats } };
  } catch {
    // Nothing moved yet.
  }
}

function saveAssignments() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(ASSIGNMENTS_FILES[currentAssistant()], JSON.stringify(assignments, null, 2));
}

function isInside(root: string, folder: string) {
  const relative = path.relative(root, path.resolve(folder));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The office's own runs on the claude-code and codex engines work in the drive or the data folder. */
export const isOfficeRun = (cwd: string) => isInside(DRIVE_DIR, cwd) || isInside(DATA_DIR, cwd);

/**
 * The project a chat works on. A git worktree the assistant made belongs to the project it came from, and
 * Codex chats without a project (each in its own dated folder) belong together.
 */
export function projectRoot(cwd: string): string {
  const folder = path.resolve(cwd.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, ""));
  if (isInside(path.join(codexHome(), "worktrees"), folder)) return worktreeOf(folder) ?? folder;
  return folder.replace(/([\\/]Documents[\\/]Codex)[\\/]\d{4}-\d\d-\d\d([\\/].*)?$/i, "$1");
}

/** The repository a linked git worktree belongs to: its .git is a file that points there. */
const worktrees = new Map<string, string | null>();
function worktreeOf(folder: string): string | null {
  let root = worktrees.get(folder);
  if (root === undefined) {
    root = null;
    try {
      const target = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(folder, ".git"), "utf8"))?.[1].trim();
      const git = target && /^(.+?)[\\/]\.git[\\/]worktrees[\\/]/.exec(path.resolve(folder, target));
      if (git) root = path.resolve(git[1]);
    } catch {
      // Removed, or not a worktree: the folder stands for itself.
    }
    worktrees.set(folder, root);
  }
  return root;
}

const projectKey = (root: string) => (process.platform === "win32" ? root.toLowerCase() : root);
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const watchedDepartments = () => state.departments.filter(isWatched);
const holds = (d: Department, root: string) => Boolean(d.projects?.some((p) => projectKey(p.path) === projectKey(root)));
const isBusy = (d: Department) => state.tasks.some((t) => t.departmentId === d.id && t.status === "working");

/** The folder's name, told apart from another project's folder with the same name. */
function defaultName(root: string): string {
  const base = path.basename(root) || root;
  const taken = (name: string) => watchedDepartments().some((d) => sameName(d.name, name) && d.projects?.length && !holds(d, root));
  if (!taken(base)) return base;
  const named = `${base} (${path.basename(path.dirname(root))})`;
  let name = named;
  for (let i = 2; taken(name); i++) name = `${named} ${i}`;
  return name;
}

function find(sessionId: string, root: string): Department | undefined {
  const name = assignments.chats[sessionId] ?? assignments.projects[projectKey(root)];
  return watchedDepartments().find((d) => (name ? sameName(d.name, name) : holds(d, root)));
}

/** The department for a chat, opened if it isn't there yet. */
export function departmentFor(sessionId: string, root: string): Department {
  const forChat = assignments.chats[sessionId];
  const forProject = assignments.projects[projectKey(root)];
  let department = find(sessionId, root);
  if (!department) {
    const name = forChat ?? forProject ?? defaultName(root);
    department = watchedDepartments().find((d) => sameName(d.name, name)) ?? openDepartment(name);
  }
  if (!forChat && !holds(department, root)) {
    department.projects = [...(department.projects ?? []), { path: root, assigned: Boolean(forProject) }];
  }
  return department;
}

function openDepartment(name: string): Department {
  let id = `cc-${slugify(name)}`;
  for (let i = 2; state.departments.some((d) => d.id === id); i++) id = `cc-${slugify(name)}-${i}`;
  const department: Department = {
    id,
    name,
    genre: ASSISTANT_NAME[currentAssistant()],
    description: "",
    color: nextDepartmentColor(),
    headcount: STARTING_DESKS,
    webAccess: false,
    createdAt: Date.now(),
    source: currentAssistant() === "codex" ? "codex" : "claude-code",
    projects: [],
    recentChats: [],
    recentCount: 0,
  };
  state.departments.push(department);
  return department;
}

export function freeDesk(department: Department): number {
  const taken = new Set(
    state.tasks.filter((t) => t.departmentId === department.id && t.status === "working").map((t) => t.deskIndex),
  );
  let desk = 0;
  while (taken.has(desk) && desk < MAX_HEADCOUNT) desk++;
  if (desk >= MAX_HEADCOUNT) return taken.size % MAX_HEADCOUNT; // all desks busy: share one
  if (desk >= department.headcount) department.headcount = desk + 1;
  return desk;
}

/** Puts every live worker and recent chat in its department, and closes departments left with neither. */
export function arrange() {
  for (const task of state.tasks) {
    if (!isWatched(task) || !task.sessionId || !task.projectPath) continue;
    const department =
      task.status === "working" ? departmentFor(task.sessionId, task.projectPath) : find(task.sessionId, task.projectPath);
    if (!department || department.id === task.departmentId) continue;
    task.deskIndex = task.status === "working" ? freeDesk(department) : task.deskIndex;
    task.departmentId = department.id;
  }

  for (const d of watchedDepartments()) Object.assign(d, { recentChats: [], recentCount: 0 });
  for (const [id, chat] of chats) if (!isRecent(chat.lastAt)) chats.delete(id);
  const notShown = new Set<string>();
  let shown = 0;
  for (const chat of [...chats.values()].sort((a, b) => b.lastAt - a.lastAt)) {
    const root = projectRoot(chat.cwd);
    let department = find(chat.sessionId, root);
    if (!department?.recentCount) {
      // A department's first chat: newest first, so the most recently used ones get the places.
      if (shown >= MAX_RECENT_DEPARTMENTS && !(department && isBusy(department))) {
        notShown.add(projectKey(root));
        continue;
      }
      shown++;
    }
    department = departmentFor(chat.sessionId, root);
    department.recentCount = (department.recentCount ?? 0) + 1;
    if (department.recentCount > CHATS_PER_DEPARTMENT) continue;
    department.recentChats!.push({
      sessionId: chat.sessionId,
      title: chat.title,
      lastPrompt: chat.lastPrompt,
      lastAt: chat.lastAt,
      projectPath: root,
      assigned: chat.sessionId in assignments.chats,
    });
  }
  live.projectsNotShown = notShown.size;
  state.departments = state.departments.filter((d) => !isWatched(d) || d.recentCount || isBusy(d));
  changed();
}

let reading: Promise<number> | null = null;

/** Reads your recent chats and fills the office with them. Returns how many there are. */
export function refreshRecentChats(): Promise<number> {
  const assistant = currentAssistant();
  reading ??= (assistant === "codex" ? readRecentCodexChats() : readRecentChats())
    .then((found) => {
      if (assistant !== currentAssistant()) return 0; // Switched meanwhile.
      const temp = os.tmpdir();
      for (const chat of found) {
        if (isOfficeRun(chat.cwd) || isInside(temp, chat.cwd)) continue;
        // A chat that went on while the logs were read is newer here.
        if ((chats.get(chat.sessionId)?.lastAt ?? 0) <= chat.lastAt) chats.set(chat.sessionId, chat);
      }
      arrange();
      return chats.size;
    })
    .finally(() => (reading = null));
  return reading;
}

/** Keeps a live session that just ended as recent work. */
export function rememberSession(task: Task) {
  if (task.kind !== "session" || !task.sessionId || !task.projectPath || !task.brief) return;
  const before = chats.get(task.sessionId);
  chats.set(task.sessionId, {
    sessionId: task.sessionId,
    cwd: task.projectPath,
    title: before?.title ?? task.title,
    lastPrompt: task.brief.length > 200 ? `${task.brief.slice(0, 199)}…` : task.brief,
    lastAt: Date.now(),
  });
}

export function forgetRecentChats() {
  chats.clear();
  arrange();
}

/**
 * Moves a project or a single chat to a department, by name; a new name opens one. Null puts it back
 * where it belongs by default. Returns false if there is no such project or chat in the office.
 */
export function assignToDepartment(what: { project: string } | { sessionId: string }, name: string | null): boolean {
  const clean = name?.replace(/\s+/g, " ").trim().slice(0, MAX_NAME) || null;
  // Keep the spelling of a department that is already there.
  const target = clean && (watchedDepartments().find((d) => sameName(d.name, clean))?.name ?? clean);
  if ("project" in what) {
    const root = projectRoot(what.project);
    const owner = watchedDepartments().find((d) => holds(d, root));
    if (!owner) return false;
    owner.projects = owner.projects!.filter((p) => projectKey(p.path) !== projectKey(root));
    if (target) assignments.projects[projectKey(root)] = target;
    else delete assignments.projects[projectKey(root)];
  } else {
    const known = chats.has(what.sessionId) || state.tasks.some((t) => isWatched(t) && t.sessionId === what.sessionId);
    if (!known) return false;
    if (target) assignments.chats[what.sessionId] = target;
    else delete assignments.chats[what.sessionId];
  }
  saveAssignments();
  arrange();
  return true;
}
