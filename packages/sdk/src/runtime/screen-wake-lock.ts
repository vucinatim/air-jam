const CHECK_EVERY_MS = 15_000;

/**
 * Keeps this device's screen on while `wanted` says so, where the browser
 * can. The browser lets go whenever the page is hidden, so the lock is asked
 * for again as the page returns. Refusals (low battery, no permission) only
 * mean the device sleeps as it normally would. Returns the call that lets go.
 */
export const keepScreenAwake = (wanted: () => boolean): (() => void) => {
  const wakeLock = (navigator as { wakeLock?: WakeLock }).wakeLock;
  if (!wakeLock) return () => {};
  let held: WakeLockSentinel | null = null;
  let asking = false;
  let stopped = false;
  const letGo = () => {
    void held?.release().catch(() => {});
    held = null;
  };
  const follow = async () => {
    if (stopped || !wanted()) return letGo();
    if (asking || document.hidden || (held && !held.released)) return;
    asking = true;
    try {
      const lock = await wakeLock.request("screen");
      held = lock;
      if (stopped || !wanted()) letGo();
    } catch {
      held = null;
    } finally {
      asking = false;
    }
  };
  const check = () => void follow();
  const timer = setInterval(check, CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", check);
  check();
  return () => {
    stopped = true;
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
    letGo();
  };
};
