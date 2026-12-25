import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { finished } from "node:stream/promises";
import type { installDependencies } from "./dependencies.js";
import { directoryBytes } from "./fs-utils.js";
import {
  gameBuildManifestSchema,
  gameBuildMarkerSchema,
  gameBuildResultSchema,
  type PinnedGameBuild,
} from "./game-build-protocol.js";
import {
  MAXIMUM_GAME_RUN_BUILD_LOG_BYTES,
  type AirJamGameRunBuildLog,
} from "./game-run-protocol.js";
import {
  resolveDevtoolsHelperArgs,
  resolveDevtoolsHelperScript,
} from "./helper-scripts.js";
import {
  inspectInstalledDependencies,
  installedIndexSchema,
  type InstalledIndex,
} from "./installed-dependencies.js";
import {
  closeAfterProcessFailure,
  closeScopedProcess,
  spawnScopedProcess,
  type ProcessScopeObserver,
} from "./managed-process-scope.js";
import {
  provideSharedDependencies,
  readSharedDependencies,
  SHARED_INDEX,
  sharedDependenciesKey,
  unsharedReason,
} from "./shared-dependencies.js";
import { archiveSource } from "./source-archive.js";
import { pinSourceRepository } from "./source-repository.js";
import {
  SOURCE_ARCHIVE_LEFT_OUT,
  SOURCE_ARCHIVE_MANIFEST,
} from "./source-tree-contract.js";
import { copySourceTree, readSourceTree } from "./source-tree.js";

const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

export const GAME_BUILD_CACHE_MAXIMUM_BYTES = 2 * 1024 * 1024 * 1024;
const GAME_BUILD_CACHE_MAXIMUM_ENTRIES = 3;

/** Where packages shared by builds with the same install inputs are kept, beside the builds. */
const sharedStore = (cache: string) =>
  path.join(path.dirname(cache), "game-dependencies");

/** Where a link points, as an absolute path, or null when it is not a link. */
const linkTarget = (link: string) =>
  readlink(link).then(
    (target) => path.resolve(path.dirname(link), target),
    () => null,
  );

/** The shared packages a kept build uses, or null when it has its own. */
async function sharedDependenciesOf(cache: string, buildDir: string) {
  const target = await linkTarget(path.join(buildDir, "source/node_modules"));
  if (!target) return null;
  const directory = path.dirname(target);
  // Only a folder of the store is ever counted or removed.
  return path.basename(target) === "node_modules" &&
    path.dirname(directory) === sharedStore(cache) &&
    /^[a-f0-9]{64}$/.test(path.basename(directory))
    ? directory
    : null;
}

/** Shared packages leave once no build uses them; `wanted` stays for the build about to use it. */
async function removeUnusedDependencies(cache: string, wanted?: string) {
  const store = sharedStore(cache);
  const used = new Set(
    await Promise.all(
      (await readdir(cache)).map((name) =>
        sharedDependenciesOf(cache, path.join(cache, name)),
      ),
    ),
  );
  for (const name of await readdir(store).catch(() => [] as string[]))
    if (
      /^[a-f0-9]{64}$/.test(name) &&
      name !== wanted &&
      !used.has(path.join(store, name))
    )
      await rm(path.join(store, name), { recursive: true, force: true });
}

/** Shared packages count once and leave with the last build that uses them, never before. */
export async function enforceGameBuildCacheLimits(
  cache: string,
  currentKey: string,
) {
  const sizes = new Map<string, number>();
  const sharedBytes = async (directory: string) => {
    if (!sizes.has(directory))
      sizes.set(
        directory,
        (await readSharedDependencies(directory))?.bytes ??
          (await directoryBytes(directory).catch(() => 0)),
      );
    return sizes.get(directory)!;
  };
  const describe = async (name: string) => {
    const directory = path.join(cache, name);
    const shared = await sharedDependenciesOf(cache, directory);
    return {
      name,
      shared,
      time: (await stat(directory)).mtimeMs,
      bytes: await directoryBytes(directory),
    };
  };
  const current = await describe(currentKey);
  if (
    current.bytes + (current.shared ? await sharedBytes(current.shared) : 0) >
    GAME_BUILD_CACHE_MAXIMUM_BYTES
  )
    throw new Error(
      "build_cache_too_large: A sealed game exceeds the 2 GiB cache allowance.",
    );
  const older = (
    await Promise.all(
      (await readdir(cache))
        .filter((name) => /^[a-f0-9]{64}$/.test(name) && name !== currentKey)
        .map(describe),
    )
  ).sort(
    (left, right) =>
      left.time - right.time || left.name.localeCompare(right.name),
  );
  const users = new Map<string, number>();
  let bytes = 0;
  for (const entry of [current, ...older]) {
    bytes += entry.bytes;
    if (!entry.shared) continue;
    users.set(entry.shared, (users.get(entry.shared) ?? 0) + 1);
    if (users.get(entry.shared) === 1) bytes += await sharedBytes(entry.shared);
  }
  let entries = older.length + 1;
  for (const entry of older) {
    if (
      entries <= GAME_BUILD_CACHE_MAXIMUM_ENTRIES &&
      bytes <= GAME_BUILD_CACHE_MAXIMUM_BYTES
    )
      break;
    await rm(path.join(cache, entry.name), { recursive: true });
    bytes -= entry.bytes;
    entries--;
    if (!entry.shared) continue;
    users.set(entry.shared, users.get(entry.shared)! - 1);
    if (users.get(entry.shared) === 0) bytes -= await sharedBytes(entry.shared);
  }
  await removeUnusedDependencies(cache);
}

export async function distributionFiles(
  directory: string,
  relative = "",
): Promise<PinnedGameBuild["manifest"]["files"]> {
  const files: PinnedGameBuild["manifest"]["files"] = [];
  for (const entry of (
    await readdir(path.join(directory, relative), { withFileTypes: true })
  ).sort((left, right) => left.name.localeCompare(right.name, "en"))) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory())
      files.push(...(await distributionFiles(directory, name)));
    else if (entry.isFile()) {
      const content = await readFile(path.join(directory, name));
      files.push({
        path: name,
        bytes: content.length,
        sha256: digest(content),
      });
    } else
      throw new Error(`build_invalid_distribution: Unsupported entry: ${name}`);
  }
  return files;
}
/** What the file system said about each installed file when it was read, beside the packages' owner. */
const installedIndexPath = (
  build: Pick<PinnedGameBuild, "manifestPath" | "rootDir" | "dependenciesDir">,
) =>
  build.dependenciesDir === build.rootDir
    ? path.join(path.dirname(build.manifestPath), "installed-index.json")
    : path.join(build.dependenciesDir, SHARED_INDEX);

async function readInstalledIndex(
  build: PinnedGameBuild,
): Promise<InstalledIndex | null> {
  try {
    const index = installedIndexSchema.parse(
      JSON.parse(await readFile(installedIndexPath(build), "utf8")),
    );
    // An index from another reading of these packages cannot vouch for them.
    return index.installedTreeHash ===
      build.manifest.dependencies.installedTreeHash
      ? index
      : null;
  } catch {
    // Without a usable index every installed file is read.
    return null;
  }
}

export async function verifyPinnedGameBuild(build: PinnedGameBuild) {
  // The source tree leaves node_modules out, so its link is checked here.
  if (
    build.dependenciesDir !== build.rootDir &&
    (await linkTarget(path.join(build.rootDir, "node_modules"))) !==
      path.join(build.dependenciesDir, "node_modules")
  )
    throw new Error(
      "build_integrity_changed: Installed dependencies were modified.",
    );
  const installed = await inspectInstalledDependencies(
    build.dependenciesDir,
    build.manifest.toolchain.projectRoot,
    { index: await readInstalledIndex(build) },
  );
  if (
    installed.installedTreeHash !==
      build.manifest.dependencies.installedTreeHash ||
    installed.installedLockfileHash !== build.manifest.lockfileHash
  )
    throw new Error(
      "build_integrity_changed: Installed dependencies were modified.",
    );
  if ((await readSourceTree(build.rootDir)).hash !== build.manifest.sourceHash)
    throw new Error("build_integrity_changed: The pinned source was modified.");
  if (
    digest(JSON.stringify(await distributionFiles(build.distDir))) !==
    build.manifest.distHash
  )
    throw new Error(
      "build_integrity_changed: The pinned distribution was modified.",
    );
}

/** Whether the creator's game has moved on from the version this build holds. */
export const gameChangedSince = async (build: PinnedGameBuild) =>
  (await readSourceTree(build.manifest.toolchain.projectRoot)).hash !==
  build.manifest.sourceHash;

/** Called inside the admitted build scope; IO and arbitrary build scripts stay contained. */
export async function materializeGameBuild(options: {
  projectDir: string;
  configRelative: string;
  toolchain: PinnedGameBuild["manifest"]["toolchain"];
  /** From installSettingsHash; the toolchain's environmentHash counts it too. */
  installSettings: string;
  install: (rootDir: string) => ReturnType<typeof installDependencies>;
  build: (rootDir: string) => Promise<void>;
}): Promise<PinnedGameBuild> {
  const cache = path.join(options.projectDir, ".airjam/devtools/game-builds");
  await mkdir(cache, { recursive: true });
  // The broker admits one project run; its process guardian has closed any previous build scope.
  for (const name of await readdir(cache)) {
    if (/^\.building-[a-f0-9-]{36}$/.test(name))
      await rm(path.join(cache, name), { recursive: true, force: true });
    else if (/^[a-f0-9]{64}$/.test(name)) {
      try {
        await readFile(path.join(cache, name, "build.json"));
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "ENOENT"
        )
          throw error;
        const marker = gameBuildMarkerSchema.parse(
          JSON.parse(
            await readFile(path.join(cache, name, "building.json"), "utf8"),
          ),
        );
        if (
          marker.buildKey !== name ||
          marker.projectRoot !== options.projectDir
        )
          throw new Error(
            "build_cache_invalid: Unknown incomplete cache owner.",
          );
        await rm(path.join(cache, name), { recursive: true });
      }
    }
  }
  // The first reading of the game decides everything: its key, and what is copied.
  const source = await readSourceTree(options.projectDir);
  for (const reserved of [SOURCE_ARCHIVE_MANIFEST, SOURCE_ARCHIVE_LEFT_OUT])
    if (source.entries.some((entry) => entry.path === reserved))
      throw new Error(
        `build_source_invalid: ${reserved} is reserved for source evidence.`,
      );
  const lockfile = source.entries.find(
    (entry) => entry.path === "pnpm-lock.yaml",
  );
  if (lockfile?.kind !== "file")
    throw new Error(
      "build_lockfile_missing: Built tests require pnpm-lock.yaml.",
    );
  const lockfileHash = lockfile.sha256;
  const key = digest(
    JSON.stringify({
      sourceHash: source.hash,
      lockfileHash,
      configRelative: options.configRelative,
      toolchain: options.toolchain,
    }),
  );
  const directory = path.join(cache, key);
  const paths = (base: string) => ({
    rootDir: path.join(base, "source"),
    distDir: path.join(base, "source/dist"),
    configPath: path.join(base, "source", options.configRelative),
    manifestPath: path.join(base, "build.json"),
    sourceArchivePath: path.join(base, "source.zip"),
  });
  const reused = await reuseGameBuild({
    directory,
    paths: paths(directory),
    key,
    sourceHash: source.hash,
    cache,
  });
  if (reused) {
    await enforceGameBuildCacheLimits(cache, key);
    return reused;
  }
  const temporary = path.join(cache, `.building-${randomUUID()}`);
  await mkdir(temporary);
  let kept = false;
  let ownedDirectory: string | undefined;
  try {
    await copySourceTree(
      options.projectDir,
      path.join(temporary, "source"),
      source,
    );
    // Install at the final stable path: pnpm command shims contain absolute paths.
    await writeFile(
      path.join(temporary, "building.json"),
      JSON.stringify({ buildKey: key, projectRoot: options.projectDir }),
      { flag: "wx", mode: 0o600 },
    );
    await rename(temporary, directory);
    ownedDirectory = directory;
    const { rootDir } = paths(directory);
    await pinSourceRepository(options.projectDir, rootDir);
    const unshared = await unsharedReason(rootDir, source);
    if (unshared)
      console.error(`Installing packages for this build alone: ${unshared}.`);
    let shared: Awaited<ReturnType<typeof provideSharedDependencies>> = null;
    if (!unshared) {
      const wanted = sharedDependenciesKey(
        source,
        options.toolchain,
        options.installSettings,
      );
      // A failed or killed build leaves its packages for the next try, and that try removes any others.
      await removeUnusedDependencies(cache, wanted);
      shared = await provideSharedDependencies({
        store: sharedStore(cache),
        key: wanted,
        rootDir,
        source,
        liveRoot: options.projectDir,
        lockfileHash,
        install: options.install,
      });
    }
    let dependencies: PinnedGameBuild["manifest"]["dependencies"];
    let dependenciesDir = rootDir;
    if (shared) {
      dependenciesDir = shared.directory;
      await symlink(
        path.join(shared.directory, "node_modules"),
        path.join(rootDir, "node_modules"),
        "junction",
      );
      dependencies = {
        installedTreeHash: shared.record.installedTreeHash,
        installedLockfileHash: shared.record.installedLockfileHash,
        installation: shared.record.installation,
      };
    } else {
      const installation = await options.install(rootDir);
      // The one full reading of the installed packages; later ones compare file facts.
      const installed = await inspectInstalledDependencies(
        rootDir,
        options.projectDir,
        { record: true },
      );
      await writeFile(
        installedIndexPath({ ...paths(directory), dependenciesDir }),
        JSON.stringify(installed.index),
        { flag: "wx", mode: 0o600 },
      );
      dependencies = {
        installedTreeHash: installed.installedTreeHash,
        installedLockfileHash: installed.installedLockfileHash,
        installation,
      };
    }
    if (dependencies.installedLockfileHash !== lockfileHash)
      throw new Error(
        "build_dependencies_invalid: The installed lockfile differs from the pinned graph.",
      );
    await options.build(rootDir);
    const files = await distributionFiles(path.join(rootDir, "dist"));
    const manifest = gameBuildManifestSchema.parse({
      version: 1,
      buildKey: key,
      sourceHash: source.hash,
      lockfileHash,
      distHash: digest(JSON.stringify(files)),
      toolchain: options.toolchain,
      dependencies,
      createdAt: new Date().toISOString(),
      files,
      sourceArchive: await archiveSource(
        rootDir,
        source,
        path.join(directory, "source.zip"),
      ),
    });
    // Pending until completeGameBuild has read it once nothing from the build can still write.
    await writeFile(
      path.join(directory, PENDING_MANIFEST),
      JSON.stringify(manifest, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    await enforceGameBuildCacheLimits(cache, key);
    kept = true;
    return { ...paths(directory), dependenciesDir, manifest, reused: false };
  } finally {
    await rm(temporary, { recursive: true, force: true });
    if (!kept && ownedDirectory)
      await rm(ownedDirectory, { recursive: true, force: true });
  }
}

const PENDING_MANIFEST = "build.pending.json";

/** A kept build that still matches its record. A changed one is built afresh, never a reason to fail the test. */
async function reuseGameBuild(options: {
  directory: string;
  paths: Omit<PinnedGameBuild, "manifest" | "reused" | "dependenciesDir">;
  key: string;
  sourceHash: string;
  cache: string;
}): Promise<PinnedGameBuild | null> {
  let cached: string;
  try {
    cached = await readFile(path.join(options.directory, "build.json"), "utf8");
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
    return null;
  }
  try {
    const manifest = gameBuildManifestSchema.parse(JSON.parse(cached));
    if (
      manifest.buildKey !== options.key ||
      manifest.sourceHash !== options.sourceHash
    )
      throw new Error(
        "build_cache_invalid: Cache identity does not match its key.",
      );
    const result = {
      ...options.paths,
      dependenciesDir:
        (await sharedDependenciesOf(options.cache, options.directory)) ??
        options.paths.rootDir,
      manifest,
      reused: true,
    };
    // No game code runs between here and play, so this reading also stands for the sealed moment.
    await verifyPinnedGameBuild(result);
    const archive = await readFile(result.sourceArchivePath);
    if (
      digest(archive) !== manifest.sourceArchive.sha256 ||
      archive.length !== manifest.sourceArchive.bytes
    )
      throw new Error(
        "build_cache_invalid: The original source archive was modified.",
      );
    return result;
  } catch (error) {
    console.error(
      `Rebuilding a kept build that no longer matches its record: ${error instanceof Error ? error.message : String(error)}`,
    );
    await rm(options.directory, { recursive: true, force: true });
    return null;
  }
}

/** Call only once the build scope has closed: nothing it left running may write after this reading. */
export async function completeGameBuild(build: PinnedGameBuild) {
  if (build.reused) return;
  try {
    await verifyPinnedGameBuild(build);
  } catch (error) {
    // Never trusted, so never kept for reuse.
    await rm(path.dirname(build.manifestPath), {
      recursive: true,
      force: true,
    });
    throw error;
  }
  await rename(
    path.join(path.dirname(build.manifestPath), PENDING_MANIFEST),
    build.manifestPath,
  );
}

export async function sealGameBuild(options: {
  projectDir: string;
  configRelative: string;
  runDirectory: string;
  signal: AbortSignal;
  onScope?: ProcessScopeObserver;
  onBuildLog?: (receipt: Omit<AirJamGameRunBuildLog, "path">) => void;
}) {
  options.signal.throwIfAborted();
  const helper = resolveDevtoolsHelperScript("seal-game-build.ts");
  const logPath = path.join(options.runDirectory, "build.log");
  const descriptor = openSync(logPath, "wx", 0o600);
  const closeBuildProcess = async (child: ChildProcess) => {
    await closeScopedProcess(child);
    await Promise.all(
      [child.stdout, child.stderr].map((stream) =>
        stream
          ? finished(stream, { readable: true, writable: false, cleanup: true })
          : undefined,
      ),
    );
  };
  let child: ChildProcess | null = null;
  let cancel = () => {};
  let bytesWritten = 0;
  let truncated = false;
  let receiveLog: ((value: Buffer | string) => void) | undefined;
  try {
    child = await spawnScopedProcess(
      [
        ...resolveDevtoolsHelperArgs(helper),
        JSON.stringify({
          projectDir: options.projectDir,
          configRelative: options.configRelative,
        }),
      ],
      {
        cwd: options.projectDir,
        onScope: options.onScope,
        startupSignal: options.signal,
      },
    );
    const ownedChild = child;
    const build = await new Promise<PinnedGameBuild>((resolve, reject) => {
      let logFailed = false;
      receiveLog = (value) => {
        if (logFailed) return;
        try {
          const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
          const remaining = Math.max(
            0,
            MAXIMUM_GAME_RUN_BUILD_LOG_BYTES - bytesWritten,
          );
          const length = Math.min(remaining, bytes.length);
          let offset = 0;
          while (offset < length)
            offset += writeSync(descriptor, bytes, offset, length - offset);
          bytesWritten += length;
          truncated ||= length < bytes.length;
        } catch (error) {
          logFailed = true;
          reject(error);
        }
      };
      ownedChild.stdout?.on("data", receiveLog);
      ownedChild.stderr?.on("data", receiveLog);
      ownedChild.on("message", (value: unknown) => {
        const result = gameBuildResultSchema.safeParse(value);
        if (!result.success) return;
        if (result.data.ok) resolve(result.data.build);
        else reject(new Error(result.data.error));
      });
      ownedChild.once("error", reject);
      ownedChild.once("exit", () =>
        reject(
          new Error(
            "build_process_ended: The build scope ended without a sealed result.",
          ),
        ),
      );
      cancel = () => reject(options.signal.reason);
      options.signal.addEventListener("abort", cancel, { once: true });
      if (options.signal.aborted) cancel();
    });
    await closeBuildProcess(ownedChild);
    await completeGameBuild(build);
    await Promise.all([
      copyFile(
        build.manifestPath,
        path.join(options.runDirectory, "build.json"),
      ),
      copyFile(
        build.sourceArchivePath,
        path.join(options.runDirectory, "source.zip"),
      ),
    ]);
    return build;
  } catch (error) {
    if (child) {
      const failedChild = child;
      return await closeAfterProcessFailure(
        () => closeBuildProcess(failedChild),
        error,
      );
    }
    throw error;
  } finally {
    options.signal.removeEventListener("abort", cancel);
    if (receiveLog) {
      child?.stdout?.off("data", receiveLog);
      child?.stderr?.off("data", receiveLog);
    }
    child?.stdout?.resume();
    child?.stderr?.resume();
    closeSync(descriptor);
    const bytes = await readFile(logPath);
    options.onBuildLog?.({
      sha256: digest(bytes),
      bytes: bytes.length,
      truncated,
    });
  }
}
