import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  completeGameBuild,
  enforceGameBuildCacheLimits,
  GAME_BUILD_CACHE_MAXIMUM_BYTES,
  gameChangedSince,
  materializeGameBuild as materialize,
  verifyPinnedGameBuild,
} from "../src/game-build.js";

/** What a seal does: build inside the scope, then complete once the scope has closed. */
async function materializeGameBuild(
  options: Parameters<typeof materialize>[0],
) {
  const build = await materialize(options);
  await completeGameBuild(build);
  return build;
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});
async function fixture() {
  const projectDir = await mkdtemp(
    path.join(os.tmpdir(), "airjam-game-build-"),
  );
  directories.push(projectDir);
  await writeFile(path.join(projectDir, "package.json"), "{}");
  await writeFile(
    path.join(projectDir, "pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\n",
  );
  await writeFile(
    path.join(projectDir, "airjam.config.ts"),
    "export default {};",
  );
  const install = vi.fn(async (rootDir: string) => {
    await mkdir(path.join(rootDir, "node_modules/.pnpm"), { recursive: true });
    await writeFile(
      path.join(rootDir, "node_modules/.pnpm/lock.yaml"),
      await readFile(path.join(rootDir, "pnpm-lock.yaml")),
    );
    await writeFile(
      path.join(rootDir, "node_modules/package.js"),
      "installed code",
    );
    return {
      durationMs: 0,
      packageCount: 1,
      reused: 1,
      downloaded: 0,
      added: 1,
      lifecycleScripts: 0,
      stages: [],
    };
  });
  const build = vi.fn(async (rootDir: string) => {
    await mkdir(path.join(rootDir, "dist"));
    await writeFile(
      path.join(rootDir, "dist/index.html"),
      await readFile(path.join(rootDir, "airjam.config.ts")),
    );
  });
  return {
    projectDir,
    configRelative: "airjam.config.ts",
    installSettings: "c".repeat(64),
    toolchain: {
      node: process.version,
      pnpm: "9.9.0",
      devtools: "test",
      platform: process.platform,
      architecture: process.arch,
      nodeAbi: process.versions.modules,
      projectRoot: projectDir,
      implementationHash: "a".repeat(64),
      environmentHash: "b".repeat(64),
    },
    install,
    build,
  };
}
test("a kept build or its kept packages that changed are rebuilt or installed afresh, never failing the test", async () => {
  const options = await fixture();
  const first = await materializeGameBuild(options);
  expect(first.reused).toBe(false);
  expect(first.rootDir).not.toBe(options.projectDir);
  await expect(verifyPinnedGameBuild(first)).resolves.toBeUndefined();
  const second = await materializeGameBuild(options);
  expect(second.reused).toBe(true);
  expect(second.manifest).toEqual(first.manifest);
  expect(options.install).toHaveBeenCalledTimes(1);
  expect(options.build).toHaveBeenCalledTimes(1);
  // After play the change is noticed and the run reports it.
  await writeFile(
    path.join(first.rootDir, "node_modules/package.js"),
    "INSTALLED CODE",
  );
  await expect(verifyPinnedGameBuild(first)).rejects.toThrow(
    "Installed dependencies were modified",
  );
  // The next test installs afresh instead of failing.
  const third = await materializeGameBuild(options);
  expect(third.reused).toBe(false);
  expect(options.install).toHaveBeenCalledTimes(2);
  expect(third.manifest.dependencies.installedTreeHash).toBe(
    first.manifest.dependencies.installedTreeHash,
  );
  await writeFile(path.join(third.distDir, "index.html"), "tampered");
  const fourth = await materializeGameBuild(options);
  expect(fourth.reused).toBe(false);
  expect(fourth.manifest.distHash).toBe(first.manifest.distHash);
  expect(options.install).toHaveBeenCalledTimes(2);
  expect(options.build).toHaveBeenCalledTimes(3);
});
test("source changes produce another exact build while retaining the previous source", async () => {
  const options = await fixture();
  const first = await materializeGameBuild(options);
  await writeFile(path.join(options.projectDir, "airjam.config.ts"), "changed");
  const second = await materializeGameBuild(options);
  expect(await gameChangedSince(first)).toBe(true);
  expect(await gameChangedSince(second)).toBe(false);
  // Without Git in the game, the copy has none to be found either.
  expect(await readdir(second.rootDir)).not.toContain(".git");
  // The same install inputs: the packages are kept, not installed again.
  expect(options.install).toHaveBeenCalledOnce();
  expect(second.dependenciesDir).toBe(first.dependenciesDir);
  expect(second.manifest.buildKey).not.toBe(first.manifest.buildKey);
  expect(second.manifest.sourceHash).not.toBe(first.manifest.sourceHash);
  expect(
    await readFile(path.join(first.rootDir, "airjam.config.ts"), "utf8"),
  ).toBe("export default {};");
  await verifyPinnedGameBuild(first);
  await verifyPinnedGameBuild(second);
});
test("failed builds and builders that modify source never publish a cache manifest", async () => {
  const options = await fixture();
  options.build.mockRejectedValueOnce(new Error("compiler failed"));
  await expect(materializeGameBuild(options)).rejects.toThrow(
    "compiler failed",
  );
  expect(
    await readdir(
      path.join(options.projectDir, ".airjam/devtools/game-builds"),
    ),
  ).toEqual([]);
  const build = options.build.getMockImplementation()!;
  options.build.mockImplementationOnce(async (rootDir) => {
    await build(rootDir);
    await writeFile(
      path.join(rootDir, "airjam.config.ts"),
      "edited during build",
    );
  });
  await expect(materializeGameBuild(options)).rejects.toThrow(
    "build_integrity_changed: The pinned source was modified.",
  );
  expect(
    await readdir(
      path.join(options.projectDir, ".airjam/devtools/game-builds"),
    ),
  ).toEqual([]);
});

test("failed builds keep their packages for the next try but never pile them up", async () => {
  const options = await fixture();
  const kept = await materializeGameBuild(options);
  const manifest = path.join(options.projectDir, "package.json");
  const store = path.dirname(kept.dependenciesDir);
  for (const name of ["one", "two", "three"]) {
    await writeFile(manifest, JSON.stringify({ name }));
    options.build.mockRejectedValueOnce(new Error("compiler failed"));
    await expect(materializeGameBuild(options)).rejects.toThrow(
      "compiler failed",
    );
    // The kept build's packages and this attempt's, nothing older.
    expect(await readdir(store)).toHaveLength(2);
  }
  expect(options.install).toHaveBeenCalledTimes(4);
  await materializeGameBuild(options);
  expect(options.install).toHaveBeenCalledTimes(4);
  await verifyPinnedGameBuild(kept);
});

test("cache evicts oldest builds to satisfy both byte and entry limits without following symlinks", async () => {
  const { projectDir } = await fixture();
  const cache = path.join(projectDir, "cache");
  await mkdir(cache);
  const keys = ["a", "b", "c", "d"].map((letter) => letter.repeat(64));
  for (const [index, key] of keys.entries()) {
    const directory = path.join(cache, key);
    await mkdir(directory);
    const file = path.join(directory, "dependencies");
    await writeFile(file, "");
    await truncate(file, Math.floor(GAME_BUILD_CACHE_MAXIMUM_BYTES / 3));
    await utimes(directory, index + 1, index + 1);
  }
  const outside = path.join(projectDir, "model-artifacts");
  await mkdir(outside);
  await writeFile(path.join(outside, "model"), "");
  await truncate(
    path.join(outside, "model"),
    GAME_BUILD_CACHE_MAXIMUM_BYTES * 2,
  );
  await symlink(outside, path.join(cache, keys[3], "external"));
  await enforceGameBuildCacheLimits(cache, keys[3]);
  // The symlink's own bytes put three entries over the limit, so both oldest builds leave.
  expect((await readdir(cache)).sort()).toEqual(keys.slice(2));
  expect(await readdir(outside)).toEqual(["model"]);
});

test("an oversized current build is refused before evicting recoverable older builds", async () => {
  const { projectDir } = await fixture();
  const cache = path.join(projectDir, "cache");
  const current = "a".repeat(64);
  const previous = "b".repeat(64);
  await mkdir(path.join(cache, current), { recursive: true });
  await mkdir(path.join(cache, previous));
  const file = path.join(cache, current, "dependencies");
  await writeFile(file, "");
  await truncate(file, GAME_BUILD_CACHE_MAXIMUM_BYTES + 1);
  await expect(enforceGameBuildCacheLimits(cache, current)).rejects.toThrow(
    "build_cache_too_large",
  );
  expect((await readdir(cache)).sort()).toEqual([current, previous]);
});

test("Git in the sealed copy answers from the creator's commit but writes only to the copy, and a commit reuses the build", async () => {
  const options = await fixture();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd, encoding: "utf8" },
    ).trim();
  git(options.projectDir, "init", "-q");
  git(options.projectDir, "add", "-A");
  git(options.projectDir, "commit", "-qm", "first");
  git(options.projectDir, "tag", "v1");
  const config = path.join(options.projectDir, ".git/config");
  const before = await readFile(config, "utf8");
  const install = options.install.getMockImplementation()!;
  const installedIn: string[] = [];
  options.install.mockImplementation(async (rootDir) => {
    installedIn.push(rootDir);
    // What an install script such as husky does.
    git(rootDir, "config", "core.hooksPath", ".husky");
    expect(git(rootDir, "describe", "--tags", "--dirty")).toBe("v1");
    return { ...(await install(rootDir)), lifecycleScripts: 1 };
  });
  const first = await materializeGameBuild(options);
  expect(await readFile(config, "utf8")).toBe(before);
  // A script ran and might depend on the game, so its packages were not kept.
  expect(installedIn).toEqual([
    expect.stringContaining("game-dependencies"),
    first.rootDir,
  ]);
  expect(first.dependenciesDir).toBe(first.rootDir);
  expect(git(first.rootDir, "config", "core.hooksPath")).toBe(".husky");
  expect(git(first.rootDir, "rev-parse", "HEAD")).toBe(
    git(options.projectDir, "rev-parse", "HEAD"),
  );
  git(options.projectDir, "commit", "-q", "--allow-empty", "-m", "second");
  const second = await materializeGameBuild(options);
  expect(second.reused).toBe(true);
  expect(options.install).toHaveBeenCalledTimes(2);
});

test("shared packages leave the cache with the last kept build that uses them, never before", async () => {
  const { projectDir } = await fixture();
  const cache = path.join(projectDir, "game-builds");
  const store = path.join(projectDir, "game-dependencies");
  const [shared, other, orphan] = ["1", "2", "3"].map((digit) =>
    path.join(store, digit.repeat(64)),
  );
  for (const directory of [shared, other, orphan])
    await mkdir(path.join(directory, "node_modules"), { recursive: true });
  const builds = ["a", "b", "c", "d"].map((letter) => letter.repeat(64));
  for (const [index, key] of builds.entries()) {
    await mkdir(path.join(cache, key, "source"), { recursive: true });
    await symlink(
      path.join(index === 0 ? other : shared, "node_modules"),
      path.join(cache, key, "source/node_modules"),
    );
    await utimes(path.join(cache, key), index + 1, index + 1);
  }
  await enforceGameBuildCacheLimits(cache, builds[3]);
  expect((await readdir(cache)).sort()).toEqual(builds.slice(1));
  // The oldest build was the last to use `other`; nothing used `orphan`.
  expect(await readdir(store)).toEqual([path.basename(shared)]);
});
