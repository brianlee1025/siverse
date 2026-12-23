import type { ReactNode } from "react";
import type { Department, Snapshot, Task } from "../../shared/types";
import { ASSISTANT_NAME, isWatched } from "../../shared/types";
import { inkFor } from "../colors";
import { FAILURE_CHIP, failureKind, scheduleLabel, skippedFollowers } from "../failures";
import { dayLabel } from "../format";
import { splitFloors } from "../layout";
import { waitReasons } from "../queue";
import { useStore } from "../store";
import { finishedTasks, needsYou, teamOf, type Member, type Team, type WorkerState } from "../team";
import { Elapsed, usualRun } from "./Elapsed";
import { formatWhen } from "./Modals";
import { NeedsYou } from "./NeedsYou";

// The left panel. Team: one row per worker, saying what they are doing right now. History: finished work.

export const STATUS_LABEL: Record<Task["status"], string> = {
  queued: "Waiting",
  working: "Working",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

const STATE_LABEL: Record<WorkerState, string> = {
  asking: "Needs your OK",
  working: "Working",
  next: "Up next",
  stopped: "Stopped",
  free: "Free",
};
const STATE_PILL: Record<WorkerState, string> = { asking: "ask", working: "working", next: "queued", stopped: "failed", free: "free" };

export function TaskBoard({ snapshot }: { snapshot: Snapshot }) {
  const openModal = useStore((s) => s.openModal);
  const setBoardOpen = useStore((s) => s.setBoardOpen);
  const seenFailed = useStore((s) => s.seenFailed);
  const aiOffice = snapshot.settings.aiOffice;
  const selectedTab = useStore((s) => s.boardTab);
  const tab = aiOffice ? selectedTab : "team"; // with the AI office off there is no finished work to show
  const setTab = (boardTab: "team" | "history") => useStore.setState({ boardTab });
  const assistant = ASSISTANT_NAME[snapshot.settings.assistant];

  const teams = snapshot.departments.map((d) => teamOf(d, snapshot, seenFailed));
  const office = teams.filter((t) => !isWatched(t.department));
  const watched = teams.filter((t) => isWatched(t.department));
  const attention = needsYou(snapshot, seenFailed);
  const notes = waitReasons(snapshot);
  const { projectsNotShown } = snapshot.live;

  return (
    <aside className="board" aria-label="Your team">
      <header className="panel-header">
        {aiOffice ? (
          <div className="tabs" role="tablist" aria-label="Team or history">
            <button role="tab" aria-selected={tab === "team"} className="tab" onClick={() => setTab("team")}>
              Team
            </button>
            <button role="tab" aria-selected={tab === "history"} className="tab" onClick={() => setTab("history")}>
              History
            </button>
          </div>
        ) : (
          <strong>{assistant}</strong>
        )}
        <div className="panel-header__actions">
          {aiOffice && (
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => openModal({ type: "department", departmentId: null })}
              title="Open a new department"
            >
              ＋ Department
            </button>
          )}
          <button className="icon-btn hide-lg" onClick={() => setBoardOpen(false)} aria-label="Close team panel">
            ✕
          </button>
        </div>
      </header>
      <div className="board__scroll">
        {tab === "history" ? (
          <History snapshot={snapshot} />
        ) : (
          <>
            {!aiOffice && <OfficeOffNotes snapshot={snapshot} assistant={assistant} />}
            <NeedsYou items={attention} snapshot={snapshot} />
            {aiOffice && office.length === 0 && (
              <p className="muted board__empty">No departments yet. Ask the manager to open one, or add it yourself.</p>
            )}
            {office.map((team) => (
              <TeamGroup key={team.department.id} team={team} snapshot={snapshot} notes={notes} />
            ))}
            {watched.length > 0 && aiOffice && <h4 className="team__title">⚡ Your own {assistant} chats</h4>}
            {watched.map((team) => (
              <TeamGroup key={team.department.id} team={team} snapshot={snapshot} notes={notes} />
            ))}
            {projectsNotShown > 0 && (
              <p className="muted tiny board__empty">
                {projectsNotShown} more project{projectsNotShown === 1 ? "" : "s"} with older chats. The office shows the
                most recent departments; moving projects together makes room.
              </p>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

/** A department and everyone in it. */
function TeamGroup({ team, snapshot, notes }: { team: Team; snapshot: Snapshot; notes: Map<string, string> }) {
  const { department, members, busy, waiting } = team;
  const openModal = useStore((s) => s.openModal);
  const watched = isWatched(department);
  const chat = department.recentChats?.[0];
  return (
    <section className="team" aria-label={department.name}>
      <button
        className="team__head"
        onClick={() => openModal({ type: "department", departmentId: department.id })}
        title={`${department.name}: ${department.genre || "team"}. Open for its staff, recurring tasks and settings.${department.codeAccess ? " Can change Siverse's code." : ""}`}
      >
        <span className="dot" style={{ background: department.color }} />
        <span className="team__name">{department.name}</span>
        <span className="team__count">{watched ? (busy ? `${busy} live` : "") : `${busy} of ${department.headcount} working`}</span>
        <span className="team__open" aria-hidden>
          ›
        </span>
      </button>
      {members.length > 0 && (
        <ul className="team__list">
          {members.map((m) => (
            <WorkerRow key={m.key} member={m} department={department} snapshot={snapshot} note={m.state === "next" ? notes.get(m.task!.id) : undefined} />
          ))}
        </ul>
      )}
      {members.length === 0 && waiting.length === 0 && (
        <p className="team__empty">
          {watched ? (chat ? `Last chat: ${chat.title}` : "Nobody here right now.") : "Empty until there's a task."}
        </p>
      )}
      {waiting.map((task) => (
        <WaitingRow key={task.id} task={task} note={notes.get(task.id)} who={members.find((m) => m.employee && m.employee.id === task.employeeId)?.name} />
      ))}
    </section>
  );
}

/** Shows the team's floor in the 3D office, so the row and the person at the desk line up. */
function showFloorOf(departmentId: string, snapshot: Snapshot) {
  const { viewMode, floor, focusFloor } = useStore.getState();
  const at = splitFloors(snapshot.departments).findIndex((ds) => ds.some((d) => d.id === departmentId));
  if (viewMode === "office" && at >= 0 && at !== floor) focusFloor(at);
}

function WorkerRow({ member, department, snapshot, note }: { member: Member; department: Department; snapshot: Snapshot; note?: string }) {
  const { name, state, task, employee } = member;
  const selectTask = useStore((s) => s.selectTask);
  const openModal = useStore((s) => s.openModal);
  const giveTaskTo = useStore((s) => s.giveTaskTo);
  const selected = useStore((s) => Boolean(task) && s.selectedTaskId === task?.id);
  const atWork = state === "working" || state === "asking";
  const usual = task?.scheduleId && atWork ? usualRun(snapshot.tasks, task.scheduleId) : undefined;
  const watched = isWatched(department);

  const open = () => {
    showFloorOf(department.id, snapshot);
    if (task) selectTask(task.id);
    else openModal({ type: "department", departmentId: department.id });
  };

  let doing: ReactNode = null;
  if (atWork) doing = task!.title;
  else if (state === "next") doing = `Next: ${task!.title}`;
  else if (state === "stopped") doing = `Couldn't finish: ${task!.title}`;
  else doing = task ? `Last: ${task.title}` : (employee?.focus ?? "");

  return (
    <li className={`worker worker--${state}${selected ? " worker--selected" : ""}`}>
      <button className="worker__main" onClick={open} aria-current={selected || undefined}>
        <span className="worker__avatar" style={{ background: `color-mix(in srgb, ${department.color} 24%, white)`, color: inkFor(department.color) }} aria-hidden>
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="worker__body">
          <span className="worker__top">
            <span className="worker__name">
              {name}
              {!employee && <small>{watched ? (task?.kind === "subagent" ? "subagent" : "session") : "temp"}</small>}
            </span>
            <span className={`pill pill--${STATE_PILL[state]}`}>{STATE_LABEL[state]}</span>
          </span>
          {doing && <span className="worker__doing">{doing}</span>}
          {atWork && (
            <span className="worker__now">
              <Elapsed task={task!} usual={usual} bare />
              {task!.activity.length > 0 && ` · ${task!.activity.at(-1)}`}
            </span>
          )}
          {note && <span className="worker__now">⏳ {note}</span>}
        </span>
      </button>
      {state === "free" && employee && (
        <button className="worker__give" onClick={() => giveTaskTo(employee.id)} aria-label={`Give ${name} a task`}>
          ＋ Give task
        </button>
      )}
    </li>
  );
}

function WaitingRow({ task, note, who }: { task: Task; note?: string; who?: string }) {
  const selectTask = useStore((s) => s.selectTask);
  return (
    <button className="waiting" onClick={() => selectTask(task.id)}>
      <span className="waiting__title">⏳ {task.title}</span>
      <small>
        {who ? `For ${who} · ` : ""}
        {note ?? "Waiting for a desk"}
      </small>
    </button>
  );
}

const RESULT_ICON: Partial<Record<Task["status"], string>> = { done: "✓", failed: "!", cancelled: "–" };

/** Finished work by day, newest first. */
function History({ snapshot }: { snapshot: Snapshot }) {
  const selectTask = useStore((s) => s.selectTask);
  const selectedTaskId = useStore((s) => s.selectedTaskId);
  const tasks = finishedTasks(snapshot);
  if (!tasks.length) return <p className="muted board__empty">Nothing finished yet. Completed work shows up here.</p>;
  const days: { label: string; tasks: Task[] }[] = [];
  for (const task of tasks) {
    const label = dayLabel(task.finishedAt ?? task.createdAt);
    if (days.at(-1)?.label === label) days.at(-1)!.tasks.push(task);
    else days.push({ label, tasks: [task] });
  }
  return days.map((day) => (
    <section key={day.label}>
      <h4 className="team__title">{day.label}</h4>
      {day.tasks.map((task) => {
        const kind = task.status === "failed" ? failureKind(task.error) : "other";
        const skipped = skippedFollowers(task, snapshot.schedules, snapshot.tasks);
        const department = snapshot.departments.find((d) => d.id === task.departmentId);
        return (
          <button
            key={task.id}
            className={`past${task.id === selectedTaskId ? " past--selected" : ""}`}
            onClick={() => selectTask(task.id)}
          >
            <span className={`past__icon past__icon--${task.status}`} role="img" aria-label={STATUS_LABEL[task.status]}>
              {RESULT_ICON[task.status]}
            </span>
            <span className="past__body">
              <span className="past__title">{task.title}</span>
              <small>
                {task.workerName ? `${task.workerName} · ` : ""}
                {department?.name ?? "Closed department"}
                <Elapsed task={task} before=" · " />
                {kind !== "other" ? ` · ${FAILURE_CHIP[kind]}` : ""}
                {task.commandRuns?.some((r) => r.outcome === "no-answer") ? " · ⌛ missed OK" : ""}
              </small>
              {skipped.length > 0 && (
                <small>⏭️ Skipped: {skipped.map((s) => scheduleLabel(s, snapshot.employees)).join(" → ")}</small>
              )}
            </span>
          </button>
        );
      })}
    </section>
  ));
}

/** While the AI office is off its tasks are hidden, but running ones carry on and may ask for an OK. */
function OfficeOffNotes({ snapshot, assistant }: { snapshot: Snapshot; assistant: string }) {
  const openModal = useStore((s) => s.openModal);
  const selectTask = useStore((s) => s.selectTask);
  // Read from the raw store (App's visibleSnapshot dropped these); primitives only, so they don't re-render on every snapshot.
  const running = useStore(
    (s) => s.snapshot?.tasks.filter((t) => !isWatched(t) && (t.status === "working" || t.status === "queued")).length ?? 0,
  );
  const asking = useStore((s) => s.snapshot?.tasks.filter((t) => !isWatched(t) && t.approval).length ?? 0);
  const firstAsking = useStore((s) => s.snapshot?.tasks.find((t) => !isWatched(t) && t.approval)?.id);
  // The clock doesn't run while the AI office is off, so say which recurring tasks fell due meanwhile.
  const overdue = snapshot.schedules
    .filter((s) => s.enabled && s.cadence.kind !== "after" && s.nextRunAt < Date.now() - 2 * 60_000)
    .sort((a, b) => a.nextRunAt - b.nextRunAt);
  return (
    <>
      {(running > 0 || asking > 0) && (
        <p className="hint board__empty">
          {running > 0 &&
            `🏢 ${running} office task${running === 1 ? " is" : "s are"} still running. Chained steps after them won't start while the AI office is off.`}
          {firstAsking ? (
            <>
              {running > 0 ? " " : ""}✋ {asking} waiting for your OK:{" "}
              <button type="button" className="link" onClick={() => selectTask(firstAsking)}>
                answer it
              </button>
              .
            </>
          ) : null}
        </p>
      )}
      {overdue.length > 0 && (
        <p className="hint board__empty">
          ⏰ {overdue.length} recurring task{overdue.length === 1 ? "" : "s"} came due while the AI office was off: “
          {overdue[0].title}” (due {formatWhen(overdue[0].nextRunAt)})
          {overdue.length > 1 ? ` and ${overdue.length - 1} more` : ""}. Each runs once when you turn the AI office back on in{" "}
          <button type="button" className="link" onClick={() => openModal({ type: "settings" })}>
            Settings
          </button>
          ; missed runs aren't made up.
        </p>
      )}
      {snapshot.departments.length === 0 && (
        <p className="muted board__empty">
          Nothing running right now. Your {assistant} sessions and their subagents show up here while they work.
        </p>
      )}
    </>
  );
}
