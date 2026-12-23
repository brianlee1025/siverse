import { useState } from "react";
import type { Snapshot, Task } from "../../shared/types";
import { FAILURE_CHIP, failureKind, resetHint, scheduleLabel, skippedFollowers } from "../failures";
import { api, useStore } from "../store";
import { interruptedTasks, type Attention } from "../team";

// The top of the Team panel: everything that waits for the boss, each with the button that settles it.

const SHOWN = 2; // more than this folds away, so the workers below stay in view; approvals never fold

export function NeedsYou({ items, snapshot }: { items: Attention[]; snapshot: Snapshot }) {
  const seenFailed = useStore((s) => s.seenFailed);
  const interrupted = interruptedTasks(snapshot, seenFailed);
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const failures = items.filter((i) => !i.task.approval);
  const limit = Math.max(SHOWN, items.length - failures.length);
  const hidden = items.length - limit;
  return (
    <section className="needs" aria-label="Needs you">
      <h4 className="team__title">
        <span>✋ Needs you</span>
        {failures.length >= 2 && (
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => useStore.getState().markFailedSeen(failures.flatMap((i) => [i.task.id, ...i.repeats]))}
            title="Move every stopped task to History. Approvals stay."
          >
            Dismiss all
          </button>
        )}
      </h4>
      {interrupted.length > 1 && <ResumeInterrupted tasks={interrupted} />}
      {(all ? items : items.slice(0, limit)).map((item) =>
        item.task.approval ? <Ask key={item.task.id} task={item.task} /> : <Stopped key={item.task.id} item={item} snapshot={snapshot} />,
      )}
      {hidden > 0 && (
        <button className="btn btn--ghost btn--sm" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? "Show less" : `Show ${hidden} more`}
        </button>
      )}
    </section>
  );
}

function Ask({ task }: { task: Task }) {
  const selectTask = useStore((s) => s.selectTask);
  return (
    <article className="need need--ask">
      <p className="need__what">
        <strong>{task.workerName ?? "A worker"}</strong> wants your OK to run a command
      </p>
      <p className="need__why">
        <code>{task.approval!.commandLine}</code>
      </p>
      <div className="need__actions">
        {/* The answer itself stays on the card, next to what the command does and how it ran before. */}
        <button className="btn btn--primary btn--sm" onClick={() => selectTask(task.id)}>
          Review and answer
        </button>
      </div>
    </article>
  );
}

function Stopped({ item, snapshot }: { item: Attention; snapshot: Snapshot }) {
  const { task, repeats, reason } = item;
  const selectTask = useStore((s) => s.selectTask);
  const openModal = useStore((s) => s.openModal);
  const [busy, setBusy] = useState(false);
  const kind = failureKind(reason.error);
  const reset = kind === "plan-limit" ? resetHint(reason.error) : undefined;
  const skipped = skippedFollowers(task, snapshot.schedules, snapshot.tasks);
  const department = snapshot.departments.find((d) => d.id === task.departmentId);
  const dismiss = () => useStore.getState().markFailedSeen([task.id, ...repeats]);
  const retry = async () => {
    setBusy(true);
    try {
      await api("POST", `/api/tasks/${task.id}/retry`);
      dismiss();
    } catch {
      // api() already showed the error.
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="need need--stopped">
      <p className="need__what">
        <strong>{task.workerName ?? department?.name ?? "A worker"}</strong> couldn't finish “{task.title}”
        {repeats.length > 0 && ` (${repeats.length + 1} tries)`}
      </p>
      <p className="need__why">
        {kind !== "other" && (
          <span className={`chip chip--${kind}`}>
            {FAILURE_CHIP[kind]}
            {reset ? ` · resets ${reset}` : ""}
          </span>
        )}
        {reason.error?.split("\n")[0]}
      </p>
      {skipped.length > 0 && (
        <p className="need__why">⏭️ Skipped: {skipped.map((s) => scheduleLabel(s, snapshot.employees)).join(" → ")}</p>
      )}
      <div className="need__actions">
        {kind === "setup" ? (
          <button className="btn btn--primary btn--sm" onClick={() => openModal({ type: "settings" })}>
            Open Settings
          </button>
        ) : (
          // Too big for one run, or the plan's limit: the same try would fail again, so the card explains first.
          (kind === "other" || kind === "interrupted") &&
          department && (
            <button className="btn btn--primary btn--sm" onClick={retry} disabled={busy}>
              {kind === "interrupted" ? "Resume" : "Try again"}
            </button>
          )
        )}
        <button
          className="btn btn--sm"
          onClick={() => {
            selectTask(task.id);
            dismiss(); // opening it counts as seen, for the whole group
          }}
        >
          Details
        </button>
        <button className="btn btn--ghost btn--sm" onClick={dismiss} title="Hide this. It stays in History.">
          Dismiss
        </button>
      </div>
    </article>
  );
}

/** One row for everything a restart cut off. Never retries on its own: each retry spends plan usage. */
function ResumeInterrupted({ tasks }: { tasks: Task[] }) {
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    let resumed = 0;
    try {
      for (const task of tasks) {
        await api("POST", `/api/tasks/${task.id}/retry`);
        resumed++;
      }
    } catch {
      // api() already showed the error; report what did go through.
    } finally {
      setBusy(false);
      const { markFailedSeen, showToast } = useStore.getState();
      markFailedSeen(tasks.slice(0, resumed).map((t) => t.id));
      if (resumed) showToast(`Resumed ${resumed} task${resumed === 1 ? "" : "s"}`);
    }
  };
  return (
    <div className="resume-row">
      <span>🔁 The office restarted: {tasks.length} tasks were interrupted.</span>
      <button className="btn btn--primary btn--sm" onClick={resume} disabled={busy}>
        {busy ? "Resuming…" : "Resume all"}
      </button>
      <button
        className="btn btn--ghost btn--sm"
        onClick={() => useStore.getState().markFailedSeen(tasks.map((t) => t.id))}
        disabled={busy}
        title="Hide these. They stay in History."
      >
        Not now
      </button>
    </div>
  );
}
