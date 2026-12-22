import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import { ASSISTANT_NAME, isWatched, type Assistant, type Snapshot } from "../../shared/types";
import { api, useStore } from "../store";

// A read-only mirror of your Claude Code or Codex conversations: what you asked and what it answered,
// across every project. You keep typing in the assistant itself; Siverse shows the office side.

export function AssistantAvatar({ assistant, small }: { assistant: Assistant; small?: boolean }) {
  return <span className={`avatar avatar--${assistant}${small ? " avatar--sm" : ""}`}>{assistant === "codex" ? "›_" : "C"}</span>;
}

/** Which assistant the office is connected to. Choosing one redecorates the office at once. */
export function AssistantSwitch({ snapshot }: { snapshot: Snapshot }) {
  const { assistant } = snapshot.settings;
  const showToast = useStore((s) => s.showToast);
  const [busy, setBusy] = useState(false);
  const running = snapshot.tasks.filter((t) => !isWatched(t) && t.status === "working").length;

  const choose = async (next: Assistant) => {
    if (next === assistant || busy) return;
    if (running && !confirm(`${running} office task${running === 1 ? " is" : "s are"} still running and will finish where ${running === 1 ? "it" : "they"} started. New work goes to ${ASSISTANT_NAME[next]}. Switch?`)) return;
    setBusy(true);
    try {
      await api("PUT", "/api/settings", { assistant: next });
      showToast(`Welcome to your ${ASSISTANT_NAME[next]} office.`);
    } catch {
      // api() already showed the error.
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="assistant-switch" role="radiogroup" aria-label="Your assistant">
      {(["claude", "codex"] as const).map((id) => (
        <button key={id} type="button" role="radio" aria-checked={id === assistant} disabled={busy} onClick={() => void choose(id)}>
          <AssistantAvatar assistant={id} small />
          {ASSISTANT_NAME[id]}
        </button>
      ))}
    </div>
  );
}

export function LiveFeed({ snapshot }: { snapshot: Snapshot }) {
  const { feed, connected: linked, lastEventAt } = snapshot.live;
  const { assistant } = snapshot.settings;
  const codex = assistant === "codex";
  const name = ASSISTANT_NAME[assistant];
  // Project-level hooks don't show up in the user-level check, but their events do.
  const connected = linked || (!codex && lastEventAt !== null);
  const showToast = useStore((s) => s.showToast);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [feed.length]);

  const connect = async () => {
    setBusy(true);
    try {
      const { file } = await api<{ file: string }>("POST", "/api/assistant/connect");
      showToast(
        codex
          ? "Connected. Your recent Codex chats are moving in."
          : `Connected. Hooks added to ${file}. Your recent chats are moving in; start a new Claude Code session to see it live.`,
      );
    } catch {
      // api() already showed the error.
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!confirm(codex ? "Stop reading Codex's chat logs?" : "Remove Siverse's hooks from your Claude Code settings?")) return;
    await api("POST", "/api/assistant/disconnect");
    showToast(`Disconnected from ${name}.`);
  };

  const fill = async () => {
    setBusy(true);
    try {
      const { chats } = await api<{ chats: number }>("POST", "/api/assistant/recent");
      showToast(chats ? `Found ${chats} recent chat${chats === 1 ? "" : "s"}.` : `No ${name} chats in the last two weeks.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat__messages" ref={list}>
      {!connected ? (
        <div className="chat__welcome">
          <h3>Watch {name} at work</h3>
          <p>
            Connect Siverse to {name} and every session shows up in the office: each project gets a zone, {codex ? "Codex" : "Claude"}{" "}
            sits at a desk, and every subagent it launches walks in as another worker.
          </p>
          <p>
            Your chats from the last two weeks move in right away, grouped into departments by project. Siverse reads
            their folder, title and latest request from {name}'s logs on this computer. This uses no tokens.
          </p>
          {codex ? (
            <p>
              Nothing is added to Codex: Siverse only reads the chat logs it keeps in <code>~/.codex/sessions</code>.
              Those chats stay on this computer.
            </p>
          ) : (
            <p>
              It works with your Claude Pro or Max plan. Siverse never calls Claude or sees your login. Claude Code
              just reports what it's doing through hooks in <code>~/.claude/settings.json</code>.
            </p>
          )}
          <button className="btn btn--primary" onClick={connect} disabled={busy}>
            ⚡ Connect {name}
          </button>
        </div>
      ) : feed.length === 0 ? (
        <div className="chat__welcome">
          <h3>Connected ⚡</h3>
          {codex ? (
            <p>Give Codex a task, in its app or in a terminal. It appears in the office as soon as it starts working.</p>
          ) : (
            <p>
              Start a <strong>new</strong> Claude Code session (or restart an open one) and give it a task. It will
              appear in the office as soon as it starts working.
            </p>
          )}
          <button className="btn btn--ghost btn--sm" onClick={fill} disabled={busy}>
            ↻ Read recent chats again
          </button>{" "}
          {linked && (
            <button className="btn btn--ghost btn--sm" onClick={disconnect}>
              Disconnect
            </button>
          )}
        </div>
      ) : (
        feed.map((item) => (
          <div key={item.id} className={`msg ${item.role === "you" ? "msg--boss" : "msg--manager"}`}>
            {item.role === "assistant" && <AssistantAvatar assistant={assistant} small />}
            <div className="msg__bubble">
              <small className="msg__project">{item.project}</small>
              {item.role === "you" ? item.text : <Markdown>{item.text}</Markdown>}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
