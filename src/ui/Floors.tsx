import { useEffect, useRef, type CSSProperties } from "react";
import type { Department, Snapshot } from "../../shared/types";
import { splitFloors } from "../layout";
import { useStore } from "../store";
import { isTyping, requestLook } from "../world/WalkHud";

// Choosing a floor: a strip beside the office view, and the lift's panel while you walk. Both only show once the
// office has more than one floor.

function floorsOf(snapshot: Snapshot) {
  return splitFloors<Department>(snapshot.departments).map((departments, floor) => {
    const ids = new Set(departments.map((d) => d.id));
    let working = 0;
    let asking = 0;
    for (const t of snapshot.tasks) {
      if (!ids.has(t.departmentId)) continue;
      if (t.status === "working") working++;
      if (t.approval) asking++;
    }
    return { floor, departments, working, asking, names: [...(floor === 0 ? ["Your desk"] : []), ...departments.map((d) => d.name)].join(", ") };
  });
}

export function FloorStrip({ snapshot }: { snapshot: Snapshot }) {
  const walking = useStore((s) => s.viewMode === "walk");
  const outside = useStore((s) => s.cityView);
  const floor = useStore((s) => s.floor);
  const focusFloor = useStore((s) => s.focusFloor);
  const floors = floorsOf(snapshot);
  const latest = useRef(floors);
  latest.current = floors;

  // PageUp/PageDown: one floor up or down. Runs before the early return below, so it checks walk mode itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "PageUp" && e.key !== "PageDown") return;
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || isTyping(e.target)) return;
      const s = useStore.getState();
      const list = latest.current;
      if (s.modal || s.selectedTaskId || s.viewMode === "walk" || list.length < 2) return;
      const next = e.key === "PageUp" ? Math.min(list.length - 1, s.floor + 1) : Math.max(0, s.floor - 1);
      if (next === s.floor) return;
      e.preventDefault();
      s.focusFloor(next);
      useStore.setState({ announcement: `Floor ${next + 1} · ${list[next].names}` });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (walking || floors.length < 2) return null;
  let above = 0;
  let below = 0;
  for (const f of floors) {
    if (f.floor > floor) above += f.working;
    else if (f.floor < floor) below += f.working;
  }
  const more = outside ? [] : [above ? `↑ ${above} working upstairs` : "", below ? `↓ ${below} working downstairs` : ""].filter(Boolean);
  return (
    <nav className="floors" aria-label="Floors" title="Floors (PgUp/PgDn)">
      {floors.toReversed().map((f) => (
        <button
          key={f.floor}
          className={`floors__btn${f.floor === floor && !outside ? " floors__btn--on" : ""}`}
          onClick={() => focusFloor(f.floor)}
          aria-current={f.floor === floor ? "true" : undefined}
          aria-label={`Floor ${f.floor + 1}: ${f.names}${f.working ? `, ${f.working} working` : ""}${f.asking ? `, ${f.asking} waiting for your OK` : ""}`}
        >
          <b>{f.floor + 1}</b>
          <span className="floors__dots" aria-hidden>
            {f.departments.map((d) => (
              <i key={d.id} style={{ "--zone": d.color } as CSSProperties} />
            ))}
          </span>
          {(f.asking > 0 || f.working > 0) && (
            <span className={`floors__badge${f.asking ? " floors__badge--ask" : ""}`} aria-hidden>
              {f.working || ""}
              {f.asking ? `${f.working ? " " : ""}✋${f.asking}` : ""}
            </span>
          )}
          <span className="floors__tip" aria-hidden>
            <strong>Floor {f.floor + 1}</strong>
            {f.names}
          </span>
        </button>
      ))}
      {more.length > 0 && <p className="floors__more">{more.join(" · ")}</p>}
    </nav>
  );
}

/** In the lift: press a number, or E for the mouse. */
export function LiftPanel({ snapshot }: { snapshot: Snapshot }) {
  const shown = useStore((s) => s.walkTarget?.kind === "lift" && !s.modal && !s.selectedTaskId);
  const floor = useStore((s) => s.floor);
  const to = useStore((s) => s.liftTo);
  if (!shown) return null;
  return (
    <div className="lift-panel" role="group" aria-label="Lift">
      <p className="lift-panel__title" role="status">
        {to === null ? "Which floor?" : `Going to floor ${to + 1}…`}
      </p>
      {floorsOf(snapshot)
        .toReversed()
        .map((f) => (
          <button
            key={f.floor}
            className={`lift-panel__floor${f.floor === to ? " lift-panel__floor--lit" : ""}`}
            disabled={to !== null || f.floor === floor}
            onClick={() => {
              useStore.setState({ liftTo: f.floor });
              requestLook();
            }}
          >
            <kbd>{f.floor + 1}</kbd>
            <span>{f.names}</span>
            {f.floor === floor && to === null && <small>you're here</small>}
          </button>
        ))}
      <p className="lift-panel__help">Press a number, or E to use the mouse</p>
    </div>
  );
}
