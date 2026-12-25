import { createHash } from "node:crypto";
import { lstat, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { installDependencies } from "./dependencies.js";
import { dependencyInstallObservationSchema } from "./dependency-install-contract.js";
import type { PinnedGameBuild } from "./game-build-protocol.js";
import {
  inspectInstalledDependencies,
  installedIndexSchema,
} from "./installed-dependencies.js";
import { pinSourceRepository } from "./source-repository.js";
import { copyTreeEntries, type readSourceTree } from "./source-tree.js";

/**
 * Everything a frozen PNPM install reads from the project, when the project is
 * eligible for sharing (see unsharedReason). The lockfile pins every package by
 * integrity; the rest decides layout, hoisting and settings. The toolchain
 * (Node, PNPM, platform, environment, project root) is part of the key too.
 */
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

/**
 * Why an install could read more of the game than INSTALL_INPUTS, so that its
 * packages must be installed in the build's own copy as before; null when the
 * inputs are all it reads.
 */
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
  if (/pnpmfile/.test(await read(".npmrc")))
    return "a pnpmfile can read anything";
  return null;
}

export function sharedDependenciesKey(
  source: SourceTree,
  toolchain: PinnedGameBuild["manifest"]["toolchain"],
) {
  const inputs = INSTALL_INPUTS.map((name) => {
    const found = source.entries.find((entry) => entry.path === name);
    return [name, found?.kind === "file" ? [found.sha256, found.mode] : null];
  });
  return createHash("sha256")
    .update(JSON.stringify({ inputs, toolchain }))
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

async function directoryBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    bytes += entry.isDirectory()
      ? await directoryBytes(target)
      : (await lstat(target)).size;
  }
  return bytes;
}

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
 * Packages installed once for one set of install inputs, outside any build,
 * and kept for every build with the same inputs. Kept packages are read before
 * a new build uses them; if they changed, they are installed afresh, never
 * trusted and never a reason to fail.
 *
 * The install runs in a copy of the game with a repository of its own, as it
 * would in the build's copy, so a script sees what it always saw and writes to
 * no repository of the creator's. A script may depend on the game, so if any
 * script ran, the packages are not kept and null tells the caller to install in
 * the build's own copy. PNPM has by then cached that script's output from the
 * same source, as it would have. Without scripts, a frozen install reads only
 * INSTALL_INPUTS, so the packages depend on nothing else of the game, and the
 * copy is removed. Any other failure also returns null.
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
    } catch {
      // Unreadable kept packages are installed afresh, like changed ones.
    }
  }
  await rm(directory, { recursive: true, force: true });
  try {
    await copyTreeEntries(options.rootDir, directory, options.source);
    await pinSourceRepository(options.liveRoot, directory);
    const installation = await options.install(directory);
    // Unknown counts as ran.
    if (installation.lifecycleScripts !== 0) throw new Error("scripts ran");
    const installed = await inspectInstalledDependencies(
      directory,
      options.liveRoot,
      { record: true },
    );
    if (installed.installedLockfileHash !== options.lockfileHash)
      throw new Error("lockfile differs");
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
  } catch {
    await rm(directory, { recursive: true, force: true });
    return null;
  }
}
