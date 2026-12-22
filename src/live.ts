import type { Snapshot } from "../shared/types";

const LIVE_WINDOW_MS = 10 * 60_000;

/** True when the assistant (Claude Code or Codex) has reported something recently. */
export function assistantIsLive(snapshot: Snapshot) {
  const last = snapshot.live.lastEventAt;
  return last !== null && Date.now() - last < LIVE_WINDOW_MS;
}
