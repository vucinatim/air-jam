import { createRequire } from "node:module";

const POLL_MS = 1000;
const IDLE_POLLS = 3;

// esbuild references its service process exactly while a call or context is open.
const bundlerBusy = () =>
  process.getActiveResourcesInfo().includes("ProcessWrap");

function resolveBundler(vitePath) {
  const require = createRequire(vitePath);
  try {
    return require("esbuild");
  } catch (error) {
    if (error.code === "MODULE_NOT_FOUND") return null;
    throw error;
  }
}

/**
 * Stops the game's esbuild service once nothing has been open on it for a few seconds; its next
 * use starts a fresh one. Go keeps a finished dependency bundle's heap until its two-minute forced
 * collection, so an idle dev server would otherwise hold hundreds of megabytes it no longer needs.
 * A Vite without esbuild beside it, or a process holding another child, is left alone.
 */
export function releaseIdleBundler(vitePath) {
  const bundler = resolveBundler(vitePath);
  if (!bundler) return;
  let idlePolls = 0;
  setInterval(() => {
    idlePolls = bundlerBusy() ? 0 : idlePolls + 1;
    if (idlePolls === IDLE_POLLS) void bundler.stop();
  }, POLL_MS).unref();
}
