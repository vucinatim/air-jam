import { isAbsolute, join, relative, sep } from "node:path";

/** Vite serves its public folder without its deny list, so that folder must not hold Air Jam's state. */
export function assertPublicFolderIsApart(publicDir, root = process.cwd()) {
  if (!publicDir) return;
  const path = relative(publicDir, join(root, ".airjam"));
  if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return;
  throw new Error(
    `Vite's public folder (${publicDir}) contains this game's .airjam folder, so anyone on the network could download its test copies and keys. Keep public files in a folder of their own, such as public/.`,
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
