import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { contains } from "./public-assets.mjs";

/** The real path, also of something that does not exist yet. */
function realPath(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error;
    return join(realPath(dirname(path)), basename(path));
  }
}

/** Vite serves its public folder without its deny list, so that folder and Air Jam's state must not overlap. */
export function assertPublicFolderIsApart(publicDir, root = process.cwd()) {
  if (!publicDir) return;
  const served = realPath(publicDir);
  const state = realPath(join(root, ".airjam"));
  if (!contains(served, state) && !contains(state, served)) return;
  throw new Error(
    `Vite's public folder (${publicDir}) overlaps this game's .airjam folder, so anyone on the network could download its test copies and keys. Keep public files in a folder of their own, such as public/.`,
  );
}

/**
 * Files the dev server must refuse: what the game's own Vite refuses, plus Air Jam's generated state.
 * Vite replaces its defaults with any list it is given, so they are read from it and repeated.
 */
export async function denyGeneratedState(resolveConfig, root = process.cwd()) {
  const defaults = await resolveConfig(
    { configFile: false, logLevel: "silent" },
    "serve",
  );
  const directory = root.replaceAll("\\", "/");
  // A game may itself live below an .airjam folder; only what lies under the game is denied then.
  const scope = `${directory}/`.includes("/.airjam/")
    ? `${directory.replace(/[$()*+?[\]{}|!@]/g, "\\$&")}/`
    : "";
  return [...defaults.server.fs.deny, `${scope}**/.airjam/**`];
}
