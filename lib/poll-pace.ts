/*
 * How often a page asks the server for changes made elsewhere (another device, a player, an AI).
 *
 * Every poll is a server call, and on Vercel each call spends CPU time from the plan's monthly allowance. So polls:
 * - stop while the tab is hidden, and run once as soon as it is shown again;
 * - slow down while nobody has touched the page for a few minutes (it is open but unattended), and run once
 *   as soon as someone does, so a returning user never looks at stale data.
 */

/** No input for this long and the page counts as unattended. */
export const IDLE_AFTER_MS = 3 * 60_000;

/** The wait before the next poll: the active pace while someone is using the page, else the idle pace. */
export function pollDelay(now: number, lastInput: number, activeMs: number, idleMs: number): number {
  return now - lastInput >= IDLE_AFTER_MS ? Math.max(activeMs, idleMs) : activeMs;
}

let lastInput = Date.now();
let listening = false;
const wakers = new Set<() => void>();

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const mark = () => {
    const now = Date.now(), wasIdle = now - lastInput >= IDLE_AFTER_MS;
    lastInput = now;
    if (wasIdle) for (const wake of [...wakers]) wake();
  };
  for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) window.addEventListener(type, mark, { capture: true, passive: true });
}

/**
 * Runs `run` every `activeMs` while the tab is shown and in use, every `idleMs` once it is unattended, and not at all while it is hidden.
 * Showing the tab again, or the first input after it went idle, runs it at once. Returns a function that stops it.
 * `onShow: false` leaves running on show to the caller (for a page that already refreshes on focus or visibility).
 */
export function startPolling(run: () => void, { activeMs, idleMs, onShow = true }: { activeMs: number; idleMs: number; onShow?: boolean }): () => void {
  if (typeof window === "undefined") return () => {};
  listen();
  let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => { if (!document.hidden) run(); schedule(); }, pollDelay(Date.now(), lastInput, activeMs, idleMs));
  };
  const now = () => { if (stopped || document.hidden) return; run(); schedule(); };
  const shown = () => { if (!document.hidden) now(); };
  wakers.add(now);
  if (onShow) document.addEventListener("visibilitychange", shown);
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
    wakers.delete(now);
    if (onShow) document.removeEventListener("visibilitychange", shown);
  };
}
