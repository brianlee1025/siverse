import type { Department, Employee, Snapshot, Task } from "../shared/types";
import { isWatched } from "../shared/types";
import { failureKind, INTERRUPTED_PREFIX, KIND_RANK, NEEDS_YOU_WINDOW_MS } from "./failures";

// Who is in the office and what each of them is doing: what the Team panel (ui/TaskBoard.tsx) and the top bar show.

export type WorkerState = "asking" | "working" | "next" | "stopped" | "free";

export interface Member {
  key: string;
  name: string;
  state: WorkerState;
  employee?: Employee; // missing = a temp, or a Claude Code or Codex session
  task?: Task; // what they are on, what they do next or, when free, the last thing they did
}

export interface Team {
  department: Department;
  members: Member[];
  busy: number; // members at work, waiting for your OK included
  waiting: Task[]; // queued tasks that no row above already shows
}

const newestFirst = (a: Task, b: Task) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0);
const isFinished = (t: Task) => t.status !== "working" && t.status !== "queued";

/** Permanent staff first, in desk order, so a row never moves; then whoever is in for one task. */
export function teamOf(department: Department, snapshot: Snapshot, seenFailed: string[], now = Date.now()): Team {
  const tasks = snapshot.tasks.filter((t) => t.departmentId === department.id);
  const working = tasks.filter((t) => t.status === "working");
  const queued = tasks.filter((t) => t.status === "queued");
  const shown = new Set<string>();
  const atWork = (task: Task): WorkerState => (task.approval ? "asking" : "working");

  const staff = snapshot.employees
    .filter((e) => e.departmentId === department.id)
    .sort((a, b) => a.deskIndex - b.deskIndex)
    .map((employee): Member => {
      const member = { key: employee.id, name: employee.name, employee };
      const current = working.find((t) => t.employeeId === employee.id);
      if (current) {
        shown.add(current.id);
        return { ...member, state: atWork(current), task: current };
      }
      const next = queued.find((t) => t.employeeId === employee.id);
      if (next) {
        shown.add(next.id);
        return { ...member, state: "next", task: next };
      }
      const last = tasks.filter((t) => t.employeeId === employee.id && isFinished(t)).sort(newestFirst)[0];
      const stopped = last && recentFailure(last, now) && !seenFailed.includes(last.id);
      return { ...member, state: stopped ? "stopped" : "free", task: last };
    });
  const visitors = working
    .filter((t) => !shown.has(t.id))
    .map((task): Member => ({ key: task.id, name: task.workerName ?? "New worker", state: atWork(task), task }));

  return {
    department,
    members: [...staff, ...visitors],
    busy: working.length,
    waiting: queued.filter((t) => !shown.has(t.id)),
  };
}

const recentFailure = (t: Task, now: number) => t.status === "failed" && now - (t.finishedAt ?? 0) < NEEDS_YOU_WINDOW_MS;

export interface Attention {
  task: Task;
  repeats: string[]; // earlier failures of the same task, folded into this one
  reason: Task; // the failure that says most (a plan limit beats "interrupted")
}

/** What waits for the boss: approvals, then failures of the last day they haven't opened. Repeats fold into the newest. */
export function needsYou(snapshot: Snapshot, seenFailed: string[], now = Date.now()): Attention[] {
  const office = snapshot.tasks.filter((t) => !isWatched(t));
  const asks = office.filter((t) => t.approval).sort((a, b) => a.approval!.requestedAt - b.approval!.requestedAt);
  const groups = new Map<string, Task[]>();
  for (const t of office) {
    if (t.approval || !recentFailure(t, now) || seenFailed.includes(t.id)) continue;
    const key = `${t.departmentId}\u0000${t.title}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const rank = (t: Task) => KIND_RANK.indexOf(failureKind(t.error));
  const failures = [...groups.values()].map((group): Attention => {
    const [task, ...older] = group.sort(newestFirst);
    const reason = older.reduce((best, t) => (rank(t) < rank(best) ? t : best), task); // on a tie the newest keeps it
    return { task, repeats: older.map((t) => t.id), reason };
  });
  return [
    ...asks.map((task): Attention => ({ task, repeats: [], reason: task })),
    ...failures.sort((a, b) => newestFirst(a.task, b.task)),
  ];
}

/** Cut off by a restart and not assigned again since (a retry makes a new task with the same title). */
export function interruptedTasks(snapshot: Snapshot, seenFailed: string[], now = Date.now()): Task[] {
  return snapshot.tasks.filter(
    (t) =>
      !isWatched(t) &&
      recentFailure(t, now) &&
      !seenFailed.includes(t.id) && // "Not now", "Dismiss" or opening it hides it here
      t.error?.startsWith(INTERRUPTED_PREFIX) &&
      !snapshot.tasks.some((o) => o.departmentId === t.departmentId && o.title === t.title && o.createdAt > (t.finishedAt ?? 0)),
  );
}

/** Finished office work, newest first. */
export const finishedTasks = (snapshot: Snapshot) => snapshot.tasks.filter((t) => !isWatched(t) && isFinished(t)).sort(newestFirst);
