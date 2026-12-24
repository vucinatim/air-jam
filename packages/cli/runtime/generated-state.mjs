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
