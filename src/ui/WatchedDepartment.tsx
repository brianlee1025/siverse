import { useState, type FormEvent } from "react";
import { ASSISTANT_NAME, isWatched, type Department, type Snapshot } from "../../shared/types";
import { api, useStore } from "../store";
import { when } from "./TaskDetail";

// What a watched department's window (Claude Code or Codex) shows: who is at work, its recent chats and its projects,
// each with a menu to move it to another department.

type Movable = { project: string } | { sessionId: string };

export function WatchedDepartment({ department, snapshot }: { department: Department; snapshot: Snapshot }) {
  const selectTask = useStore((s) => s.selectTask);
  const openModal = useStore((s) => s.openModal);
  const workers = snapshot.tasks.filter((t) => t.departmentId === department.id && t.status === "working");
  const live = new Set(workers.map((t) => t.sessionId));
  const chats = (department.recentChats ?? []).filter((c) => !live.has(c.sessionId));
  const projects = department.projects ?? [];
  const others = snapshot.departments.filter((d) => isWatched(d) && d.id !== department.id).map((d) => d.name);
  const assistant = ASSISTANT_NAME[snapshot.settings.assistant];
  const older = (department.recentCount ?? 0) - (department.recentChats?.length ?? 0);
  return (
    <>
      <p className="hint">
        What your {assistant} chats here are about. To give them work, type in {assistant}. Moving a chat or a project
        only changes where it shows in the office.
      </p>
      <h4>At work now</h4>
      {workers.length === 0 ? (
        <p className="muted">Nobody right now.</p>
      ) : (
        <ul className="file-list">
          {workers.map((t) => (
            <li key={t.id}>
              <button
                className="link"
                onClick={() => {
                  selectTask(t.id);
                  openModal(null);
                }}
              >
                {t.kind === "subagent" ? "👥" : "🧑‍💻"} {t.workerName}: {t.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      <h4>Recent chats</h4>
      {chats.length === 0 ? (
        <p className="muted">None in the last two weeks.</p>
      ) : (
        <ul className="cc-list">
          {chats.map((chat) => (
            <li key={chat.sessionId}>
              <span className="cc-list__text">
                <strong>{chat.title}</strong>
                {chat.lastPrompt && chat.lastPrompt !== chat.title && <small>{chat.lastPrompt}</small>}
                <small className="muted">
                  {when(chat.lastAt)}
                  {chat.assigned ? " · moved here by you" : ""}
                </small>
              </span>
              <MoveTo what={{ sessionId: chat.sessionId }} label={chat.title} others={others} assigned={chat.assigned} />
            </li>
          ))}
        </ul>
      )}
      {older > 0 && (
        <p className="muted tiny">
          And {older} older chat{older === 1 ? "" : "s"} from the last two weeks.
        </p>
      )}
      {projects.length > 0 && (
        <>
          <h4>{projects.length === 1 ? "Project" : "Projects"}</h4>
          <ul className="cc-list">
            {projects.map((p) => (
              <li key={p.path}>
                <span className="cc-list__text">
                  <code>{p.path}</code>
                  {p.assigned && <small className="muted">moved here by you</small>}
                </span>
                <MoveTo what={{ project: p.path }} label={p.path} others={others} assigned={p.assigned} />
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

const NEW = "\u0000new";
const OWN = "\u0000own";

function MoveTo({ what, label, others, assigned }: { what: Movable; label: string; others: string[]; assigned: boolean }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const showToast = useStore((s) => s.showToast);

  const move = async (department: string | null) => {
    setBusy(true);
    try {
      await api("POST", "/api/assistant/assign", { ...what, department });
      showToast(department ? `Moved to ${department}.` : "Moved back.");
      setNaming(false);
      setName("");
    } catch {
      // api() already showed the error.
    } finally {
      setBusy(false);
    }
  };

  if (naming) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      if (name.trim()) void move(name.trim());
    };
    return (
      <form className="cc-list__new" onSubmit={submit}>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Department name"
          aria-label="New department's name"
          maxLength={40}
        />
        <button className="btn btn--primary btn--sm" disabled={busy || !name.trim()}>
          Move
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setNaming(false)} aria-label="Cancel">
          ✕
        </button>
      </form>
    );
  }
  return (
    <select
      className="cc-list__move"
      value=""
      disabled={busy}
      aria-label={`Move ${label} to another department`}
      onChange={(e) => {
        if (e.target.value === NEW) setNaming(true);
        else void move(e.target.value === OWN ? null : e.target.value);
      }}
    >
      <option value="" disabled>
        Move to…
      </option>
      {others.map((other) => (
        <option key={other} value={other}>
          {other}
        </option>
      ))}
      <option value={NEW}>＋ New department…</option>
      {assigned && <option value={OWN}>↩ Where it was</option>}
    </select>
  );
}
