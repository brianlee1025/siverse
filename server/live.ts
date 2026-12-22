import type { Department, FeedItem, Task } from "../shared/types";
import { ASSISTANT_NAME, isWatched } from "../shared/types";
import { arrange, departmentFor, freeDesk, projectRoot, rememberSession } from "./chatDepartments";
import { shorten } from "./claude";
import { currentAssistant } from "./settings";
import { live, newId, state } from "./store";

// The people in the office who mirror your own chats, whichever assistant they are with: each project
// folder is a department (unless the boss moved it to another one: see chatDepartments.ts), each chat is a
// worker at a desk, and each subagent it launches walks in as another worker. claudeCode.ts (hooks) and
// codex.ts (chat logs) feed this. Siverse only watches; it never calls a model or touches a login for it.

const ACTIVITY_LINES = 8;
const FEED_LIMIT = 150;
const KEEP_FINISHED = 30;
const SESSION_IDLE_MS = 45 * 60_000; // a session with no events for this long has gone home

const sessionLastSeen = new Map<string, number>();
const sessionProject = new Map<string, string>(); // session id -> the project it started in

/** Something happened in this session. */
export function sawSession(sessionId: string) {
  live.lastEventAt = Date.now();
  sessionLastSeen.set(sessionId, Date.now());
}

function startWorker(department: Department, fields: Pick<Task, "id" | "title" | "workerName" | "kind" | "sessionId" | "projectPath">): Task {
  const task: Task = {
    ...fields,
    departmentId: department.id,
    brief: "",
    status: "working",
    deskIndex: freeDesk(department),
    activity: [],
    outputs: [],
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    createdAt: Date.now(),
    startedAt: Date.now(),
    source: currentAssistant() === "codex" ? "codex" : "claude-code",
  };
  state.tasks.push(task);
  return task;
}

export function finishWorker(task: Task, summary?: string) {
  if (task.status !== "working") return;
  task.status = "done";
  task.finishedAt = Date.now();
  if (summary) task.summary = shorten(summary, 600);
  rememberSession(task);
}

export function pushActivity(task: Task, line: string) {
  if (task.activity.at(-1) === line) return;
  task.activity.push(shorten(line, 120));
  if (task.activity.length > ACTIVITY_LINES) task.activity.splice(0, task.activity.length - ACTIVITY_LINES);
}

export function addFeed(role: FeedItem["role"], project: string, text: string) {
  live.feed.push({ id: newId("feed"), role, project, text: shorten(text, 2000), at: Date.now() });
  if (live.feed.length > FEED_LIMIT) live.feed.splice(0, live.feed.length - FEED_LIMIT);
}

/** What a session is called until its first request. */
export const untitled = () => `${ASSISTANT_NAME[currentAssistant()]} session`;

/** The worker for a session, who walks in if they aren't here yet. */
export function sessionTask(sessionId: string, cwd: string): Task {
  const id = `cc-session-${sessionId}`;
  const existing = state.tasks.find((t) => t.id === id && t.status === "working");
  if (existing) return existing;
  const projectPath = sessionProject.get(sessionId) ?? projectRoot(cwd);
  sessionProject.set(sessionId, projectPath);
  const department = departmentFor(sessionId, projectPath);
  // A session that went home and came back (e.g. after a long break) gets a fresh worker.
  state.tasks = state.tasks.filter((t) => t.id !== id);
  return startWorker(department, {
    id,
    title: untitled(),
    workerName: currentAssistant() === "codex" ? "Codex" : "Claude",
    kind: "session",
    sessionId,
    projectPath,
  });
}

export function subagentTask(session: Task, agentId: string, agentType: string): Task {
  const id = `cc-agent-${agentId}`;
  const existing = state.tasks.find((t) => t.id === id);
  if (existing) return existing;
  const department = state.departments.find((d) => d.id === session.departmentId)!;
  return startWorker(department, {
    id,
    title: agentType,
    workerName: agentType,
    kind: "subagent",
    sessionId: session.sessionId,
    projectPath: session.projectPath,
  });
}

/** Sends idle sessions home, closes departments left with nothing to show, and trims old finished workers. */
export function sweepSessions() {
  const now = Date.now();
  let dirty = false;
  for (const [sessionId, seen] of sessionLastSeen) {
    if (now - seen < SESSION_IDLE_MS) continue;
    for (const task of state.tasks) {
      if (isWatched(task) && task.sessionId === sessionId) finishWorker(task);
    }
    sessionLastSeen.delete(sessionId);
    dirty = true;
  }

  const finished = state.tasks.filter((t) => isWatched(t) && t.status !== "working");
  if (finished.length > KEEP_FINISHED) {
    const drop = new Set(finished.slice(0, finished.length - KEEP_FINISHED).map((t) => t.id));
    state.tasks = state.tasks.filter((t) => !drop.has(t.id));
    dirty = true;
  }
  if (dirty) arrange();
}

/** Sends everyone in a session home, e.g. when it ends. */
export function endSession(sessionId: string) {
  for (const task of state.tasks) {
    if (isWatched(task) && task.sessionId === sessionId) finishWorker(task);
  }
  sessionLastSeen.delete(sessionId);
  arrange();
}

/** Empties the office of watched chats: the boss switched assistants. */
export function forgetSessions() {
  sessionLastSeen.clear();
  sessionProject.clear();
  state.tasks = state.tasks.filter((t) => !isWatched(t));
  state.departments = state.departments.filter((d) => !isWatched(d));
  Object.assign(live, { lastEventAt: null, feed: [], projectsNotShown: 0 });
}
