import type { PlanView, Snapshot, UsageWindow } from "../../shared/types";
import { ASSISTANT_NAME, isWatched, type Assistant } from "../../shared/types";
import { api, useStore } from "../store";
import { assistantIsLive } from "../live";
import { formatTime } from "../format";
import { needsYou } from "../team";

export function TopBar({ snapshot }: { snapshot: Snapshot }) {
  const openModal = useStore((s) => s.openModal);
  const connected = useStore((s) => s.connected);
  const chatOpen = useStore((s) => s.chatOpen);
  const boardOpen = useStore((s) => s.boardOpen);
  const setChatOpen = useStore((s) => s.setChatOpen);
  const setBoardOpen = useStore((s) => s.setBoardOpen);
  const setChatTab = useStore((s) => s.setChatTab);
  const officeTasks = snapshot.tasks.filter((t) => !isWatched(t));
  const working = officeTasks.filter((t) => t.status === "working").length;
  const queued = officeTasks.filter((t) => t.status === "queued").length;
  // Finished since local midnight. The server sends only the latest 60 finished tasks (server/store.ts:22),
  // so a day with more than that undercounts.
  const midnight = new Date().setHours(0, 0, 0, 0);
  const done = officeTasks.filter((t) => t.status === "done" && (t.finishedAt ?? 0) >= midnight).length;
  const live = assistantIsLive(snapshot);
  const { aiOffice, assistant } = snapshot.settings;
  const name = ASSISTANT_NAME[assistant];
  const liveTasks = snapshot.tasks.filter((t) => isWatched(t) && t.status === "working");
  const seenFailed = useStore((s) => s.seenFailed);
  const attention = aiOffice ? needsYou(snapshot, seenFailed) : [];
  const showTeam = (boardTab: "team" | "history") => useStore.setState({ boardTab, boardOpen: true });
  const openLive = () => {
    setChatTab("live");
    setChatOpen(true);
  };

  return (
    <header className="topbar">
      <button className="icon-btn topbar__mobile" onClick={() => setBoardOpen(!boardOpen)} aria-label={`Toggle team panel${attention.length ? `, ${attention.length} need you` : ""}`}>
        ☰{attention.length > 0 && <span className="topbar__badge">{attention.length}</span>}
      </button>
      <div className="topbar__brand">
        <span className="topbar__logo">🏢</span>
        <div>
          <strong>{snapshot.settings.companyName}</strong>
          <small>
            {aiOffice
              ? snapshot.settings.engine !== "api"
                ? `Siverse office · on your ${assistant === "codex" ? "Codex" : "Claude"} plan`
                : "Siverse office"
              : `Watching ${name}`}
          </small>
        </div>
      </div>
      <div className="topbar__stats">
        {aiOffice ? (
          <>
            {attention.length > 0 && (
              <button className="count count--ask" onClick={() => showTeam("team")} title="Show what waits for you">
                ✋ <strong>{attention.length}</strong> need{attention.length === 1 ? "s" : ""} you
              </button>
            )}
            <button className="count" onClick={() => showTeam("team")} title={`Up to ${snapshot.maxConcurrentWorkers} can work at the same time`}>
              <span className={`live-dot${working ? " live-dot--on" : ""}`} />
              <strong>{working}</strong> working
            </button>
            {queued > 0 && (
              <button className="count" onClick={() => showTeam("team")} title="Tasks that haven't started yet">
                ⏳ <strong>{queued}</strong> waiting
              </button>
            )}
            <button className="count" onClick={() => showTeam("history")} title="Finished since midnight">
              ✓ <strong>{done}</strong> done today
            </button>
          </>
        ) : (
          <>
            <Stat label="departments" value={snapshot.departments.length} />
            <Stat label="sessions" value={liveTasks.filter((t) => t.kind === "session").length} />
            <Stat label="subagents" value={liveTasks.filter((t) => t.kind === "subagent").length} />
          </>
        )}
      </div>
      <div className="topbar__actions">
        {!connected &&
          // A worker with code access was busy when the line dropped: most likely its own server edit.
          (officeTasks.some(
            (t) => t.status === "working" && snapshot.departments.find((d) => d.id === t.departmentId)?.codeAccess,
          ) ? (
            <span className="pill pill--warn" title="A code change is restarting the office. It reconnects by itself.">
              🔧 Office restarting…
            </span>
          ) : (
            <span className="pill pill--warn" title="Can't reach the office server. Retrying…">
              Reconnecting…
            </span>
          ))}
        <PlanMeter plan={snapshot.plan} assistant={assistant} />
        {/* With the AI office on, the chat's own tab shows this. */}
        {!aiOffice && (
          <button
            className={`btn btn--ghost cc-pill${live ? " cc-pill--live" : ""}`}
            onClick={openLive}
            title={snapshot.live.connected ? `${name} is connected` : `Connect ${name}`}
          >
            <span className={`live-dot${live ? " live-dot--on" : ""}`} />
            <span className="hide-sm">{name}</span>
          </button>
        )}
        {aiOffice && (
          <button className="btn btn--ghost" onClick={() => openModal({ type: "drive" })} aria-label="Drive" title="Files your workers made">
            📁 <span className="hide-sm">Drive</span>
          </button>
        )}
        <button
          className={`btn btn--ghost${aiOffice && !snapshot.settings.ready ? " btn--attention" : ""}`}
          onClick={() => openModal({ type: "settings" })}
          aria-label="Settings"
        >
          ⚙️ <span className="hide-sm">Settings</span>
        </button>
        <button className="icon-btn topbar__mobile" onClick={() => setChatOpen(!chatOpen)} aria-label="Toggle chat">
          💬
        </button>
      </div>
    </header>
  );
}

const PLAN_NAMES: Record<string, string> = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise", free: "Free", plus: "Plus", prolite: "Pro Lite", business: "Business", edu: "Edu" };

/** Your plan and what is left of its 5-hour and weekly limits. */
function PlanMeter({ plan, assistant }: { plan: PlanView; assistant: Assistant }) {
  if (!plan.cli || plan.signedIn === null) return null;
  const codex = assistant === "codex";
  if (!plan.signedIn) {
    return (
      <span
        className="pill pill--warn"
        title={
          codex
            ? "Siverse uses the Codex CLI on this computer, and it isn't signed in. Sign in to the Codex app, or run codex login in a terminal."
            : "Siverse uses the Claude Code CLI on this computer, and it isn't signed in. Run it in a terminal and type /login."
        }
      >
        <span className="hide-sm">{ASSISTANT_NAME[assistant]}: </span>not signed in
      </span>
    );
  }
  const name = plan.plan ? (PLAN_NAMES[plan.plan] ?? plan.plan) : codex ? "Codex" : "Claude";
  const updated = plan.updatedAt ? `Usage as of ${formatTime(plan.updatedAt)}.` : "No usage reported yet.";
  return (
    <div className={`plan${plan.limited ? " plan--limited" : ""}`} title={`Your ${codex ? "ChatGPT" : "Claude"} ${name} plan. ${updated}`}>
      <span className="plan__name">{name}</span>
      {/* Codex plans can have only one of the two limits. */}
      {!(codex && plan.sevenDay && !plan.fiveHour) && <Meter label="5h" window={plan.fiveHour} assistant={assistant} />}
      <Meter label="Week" window={plan.sevenDay} className={codex && !plan.fiveHour ? "" : "hide-sm"} assistant={assistant} />
      <button
        type="button"
        className="plan__check"
        onClick={() => api("POST", "/api/plan/check")}
        disabled={plan.checking}
        aria-label="Check usage now"
        title={
          codex
            ? "Codex reports its usage in its chat logs, so this updates by itself whenever you use Codex. It costs nothing."
            : "Check now. This runs a tiny Claude Code request on Haiku, which uses a sliver of your plan. Usage also updates by itself whenever the office runs on Claude Code."
        }
      >
        {plan.checking ? "…" : "↻"}
      </button>
    </div>
  );
}

function Meter({ label, window, assistant, className = "" }: { label: string; window: UsageWindow | null; assistant: Assistant; className?: string }) {
  const left = window ? Math.max(0, 100 - window.usedPercent) : null;
  const tone = left === null ? "unknown" : left > 50 ? "ok" : left > 20 ? "low" : "out";
  const title = window
    ? `${label}: ${Math.round(window.usedPercent)}% used, ${Math.round(left ?? 0)}% left. Resets ${formatTime(window.resetsAt)}.`
    : assistant === "codex"
      ? `${label}: unknown until Codex reports it, which it does whenever you use it.`
      : `${label}: unknown until Siverse's next Claude Code run. Press ↻ to check now.`;
  return (
    <span className={`meter meter--${tone} ${className}`} title={title}>
      <span className="meter__label">{label}</span>
      <span className="meter__bar">
        <span className="meter__fill" style={{ width: `${left ?? 0}%` }} />
      </span>
      <span className="meter__value">{left === null ? "—" : `${Math.round(left)}%`}</span>
    </span>
  );
}

function Stat({ label, value, title }: { label: string; value: number | string; title?: string }) {
  return (
    <div className="stat" title={title}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}
