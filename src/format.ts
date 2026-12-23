// Shared text formatters for the UI (round 13: the first piece of one formatter module, R7-M29).

/** "15:00" today, otherwise "Tue 09:00". */
export function formatTime(at: number) {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

/** "Today", "Yesterday", otherwise "Mon 21 Dec" (in the reader's own order): for day dividers. */
export function dayLabel(at: number) {
  const date = new Date(at);
  const day = date.toDateString();
  const now = new Date();
  if (day === now.toDateString()) return "Today";
  now.setDate(now.getDate() - 1);
  if (day === now.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}
