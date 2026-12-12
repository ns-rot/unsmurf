// Temporary diagnostic logger for the stuck-at-bottom scroll bug.
// Enable with localStorage.setItem("unsmurfScrollDebug", "1") then reload.
// Lines are collected in window.__scrollDebugLog and mirrored to console.
let enabled;
export function scrollDebugEnabled() {
  if (enabled === undefined) {
    try {
      enabled = typeof localStorage !== "undefined" && !!localStorage.getItem("unsmurfScrollDebug");
    } catch {
      enabled = false;
    }
    if (enabled && typeof window !== "undefined") window.__scrollDebugLog = [];
  }
  return enabled;
}

export function slog(...args) {
  if (!scrollDebugEnabled()) return;
  const line = `${Math.round(performance.now())} ${args.join(" ")}`;
  if (typeof window !== "undefined") {
    const arr = (window.__scrollDebugLog = window.__scrollDebugLog || []);
    arr.push(line);
    if (arr.length > 8000) arr.splice(0, 1000);
  }
  console.log("[scrolldebug]", line);
}
