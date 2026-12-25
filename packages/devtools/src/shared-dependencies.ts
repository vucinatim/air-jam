import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { installDependencies } from "./dependencies.js";
import { dependencyInstallObservationSchema } from "./dependency-install-contract.js";
import { directoryBytes } from "./fs-utils.js";
import type { PinnedGameBuild } from "./game-build-protocol.js";
import {
  inspectInstalledDependencies,
  installedIndexSchema,
} from "./installed-dependencies.js";
import { pinSourceRepository } from "./source-repository.js";
import { copyTreeEntries, type readSourceTree } from "./source-tree.js";

/** All that a frozen install reads of the project, unless unsharedReason names something more. */
export const INSTALL_INPUTS = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".npmrc",
] as const;

/** The project's own install scripts; they run with the whole game in reach. */
const PROJECT_INSTALL_SCRIPTS = [
  "preinstall",
  "install",
  "postinstall",
  "preprepare",
  "prepare",
  "postprepare",
  "prepublish",
];

type SourceTree = Awaited<ReturnType<typeof readSourceTree>>;

/** Why this game needs its own install, or null when INSTALL_INPUTS and the toolchain decide its packages. */
export async function unsharedReason(rootDir: string, source: SourceTree) {
  const entry = (name: string) =>
    source.entries.find((candidate) => candidate.path === name);
  if (entry(".pnpmfile.cjs") || entry(".pnpmfile.mjs"))
    return "a pnpmfile can read anything";
  for (const name of INSTALL_INPUTS) {
    const found = entry(name);
    if (found && found.kind !== "file") return `${name} is not a plain file`;
  }
  const read = (name: string) =>
    entry(name)
      ? readFile(path.join(rootDir, name), "utf8")
      : Promise.resolve("");
  const manifest = JSON.parse(await read("package.json")) as {
    scripts?: Record<string, unknown>;
  };
  if (PROJECT_INSTALL_SCRIPTS.some((name) => manifest.scripts?.[name]))
    return "the project has its own install scripts";
  const lockfile = await read("pnpm-lock.yaml");
  if (/[\s'"](?:file|link):/.test(lockfile))
    return "the lockfile refers to local files";
  if (/^patchedDependencies:/m.test(lockfile)) return "packages are patched";
  // Members have a node_modules each, which one shared folder cannot stand in for.
  const importers = /^importers:\n((?:\n| .*\n)*)/m.exec(lockfile)?.[1] ?? "";
  if (/^ {2}(?!\.:)\S/m.test(importers)) return "the workspace has members";
  const settings = (await read(".npmrc")) + (await read("pnpm-workspace.yaml"));
  if (/pnpmfile/i.test(settings)) return "a pnpmfile can read anything";
  // Its scripts would run on every install, so a shared one would only be thrown away.
  if (/side-?effects-?cache/i.test(settings))
    return "the project configures PNPM's script cache";
  return null;
}

/** Where PNPM finds its settings, and what else changes the packages it installs when no script runs. */
const INSTALL_VARIABLES = new Set([
  "NODE_ENV",
  "NODE_OPTIONS",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PREFIX",
  "PNPM_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
]);

/** The variables a script-free install can read. A new session's own ids are not among them. */
async function installEnvironment(
  rootDir: string,
  environment: NodeJS.ProcessEnv,
) {
  const settings = await Promise.all(
    [".npmrc", "pnpm-workspace.yaml"].map((name) =>
      readFile(path.join(rootDir, name), "utf8").catch(() => ""),
    ),
  );
  const named = new Set(
    [...settings.join("\n").matchAll(/\$\{([^}:?-]+)/g)].map(
      ([, name]) => name,
    ),
  );
  return Object.entries(environment)
    .filter(
      ([name]) =>
        INSTALL_VARIABLES.has(name.toUpperCase()) ||
        named.has(name) ||
        (/^p?npm_config_/i.test(name) &&
          !/^npm_config_user_agent$/i.test(name)),
    )
    .sort(([left], [right]) => (left < right ? -1 : 1));
}

export async function sharedDependenciesKey(
  rootDir: string,
  source: SourceTree,
  toolchain: PinnedGameBuild["manifest"]["toolchain"],
  environment: NodeJS.ProcessEnv = process.env,
) {
  const inputs = INSTALL_INPUTS.map((name) => {
    const found = source.entries.find((entry) => entry.path === name);
    return [name, found?.kind === "file" ? [found.sha256, found.mode] : null];
  });
  return createHash("sha256")
    .update(
      JSON.stringify({
        inputs,
        toolchain: { ...toolchain, environmentHash: undefined },
        environment: await installEnvironment(rootDir, environment),
      }),
    )
    .digest("hex");
}

export const sharedDependenciesRecordSchema = z.object({
  version: z.literal(1),
  key: z.string().regex(/^[a-f0-9]{64}$/),
  installedTreeHash: z.string().regex(/^[a-f0-9]{64}$/),
  installedLockfileHash: z.string().regex(/^[a-f0-9]{64}$/),
  /** The installation that produced these packages. */
  installation: dependencyInstallObservationSchema,
  bytes: z.number().int().nonnegative(),
});
const RECORD = "installed.json";
export const SHARED_INDEX = "installed-index.json";

/** Tool caches that live in node_modules are not packages, and no build may inherit another's. */
const TOOL_CACHES = [".cache", ".vite", ".vite-temp"];

export async function readSharedDependencies(directory: string) {
  try {
    return sharedDependenciesRecordSchema.parse(
      JSON.parse(await readFile(path.join(directory, RECORD), "utf8")),
    );
  } catch {
    return null;
  }
}

/**
 * One checked set of packages for every build with the same install inputs, or
 * null when the build must install its own. An install script may depend on the
 * game, so packages are kept only from an install that ran none.
 */
export async function provideSharedDependencies(options: {
  store: string;
  key: string;
  rootDir: string;
  source: SourceTree;
  liveRoot: string;
  lockfileHash: string;
  install: (rootDir: string) => ReturnType<typeof installDependencies>;
}) {
  const directory = path.join(options.store, options.key);
  const kept = await readSharedDependencies(directory);
  if (kept) {
    try {
      const index = installedIndexSchema.parse(
        JSON.parse(await readFile(path.join(directory, SHARED_INDEX), "utf8")),
      );
      const installed = await inspectInstalledDependencies(
        directory,
        options.liveRoot,
        { index },
      );
      if (
        installed.installedTreeHash === kept.installedTreeHash &&
        installed.installedLockfileHash === options.lockfileHash
      ) {
        for (const name of TOOL_CACHES)
          await rm(path.join(directory, "node_modules", name), {
            recursive: true,
            force: true,
          });
        return { directory, record: kept };
      }
      console.error("Installing kept packages afresh: they changed.");
    } catch (error) {
      console.error(`Installing kept packages afresh: ${String(error)}`);
    }
  }
  await rm(directory, { recursive: true, force: true });
  try {
    await copyTreeEntries(options.rootDir, directory, options.source);
    await pinSourceRepository(options.liveRoot, directory);
    const installation = await options.install(directory);
    if (installation.lifecycleScripts !== 0)
      throw new Error("an install script ran and may depend on the game");
    const installed = await inspectInstalledDependencies(
      directory,
      options.liveRoot,
      { record: true },
    );
    if (installed.installedLockfileHash !== options.lockfileHash)
      throw new Error("the installed lockfile differs from the game's");
    // Only the packages stay; no build reads this copy of the game.
    for (const entry of options.source.entries)
      if (!entry.path.includes("/"))
        await rm(path.join(directory, entry.path), {
          recursive: true,
          force: true,
        });
    await rm(path.join(directory, ".git"), { recursive: true, force: true });
    await writeFile(
      path.join(directory, SHARED_INDEX),
      JSON.stringify(installed.index),
      { mode: 0o600 },
    );
    const record = sharedDependenciesRecordSchema.parse({
      version: 1,
      key: options.key,
      installedTreeHash: installed.installedTreeHash,
      installedLockfileHash: installed.installedLockfileHash,
      installation,
      bytes: await directoryBytes(directory),
    });
    // Written last: a folder without it is an unfinished install and is removed.
    await writeFile(path.join(directory, RECORD), JSON.stringify(record), {
      mode: 0o600,
    });
    return { directory, record };
  } catch (error) {
    // The build's own install repeats a real failure and reports it.
    console.error(
      `Installing packages for this build alone: ${error instanceof Error ? error.message : String(error)}`,
    );
    await rm(directory, { recursive: true, force: true });
    return null;
  }
}
