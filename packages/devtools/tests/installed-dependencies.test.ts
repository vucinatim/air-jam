import { lstat, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { inspectInstalledDependencies } from "../src/installed-dependencies.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

/** Returns once the file system's clock has moved past the change time of `file`. */
async function afterClockTick(file: string) {
  const { ctimeNs } = await lstat(file, { bigint: true });
  const probe = `${file}.tick`;
  for (;;) {
    await writeFile(probe, "");
    if ((await lstat(probe, { bigint: true })).ctimeNs > ctimeNs) break;
  }
  await rm(probe);
}

test.skipIf(process.platform === "win32")(
  "a later reading trusts a recorded digest only while the file's facts are unchanged",
  async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), "airjam-installed-"));
    directories.push(rootDir);
    const modules = path.join(rootDir, "node_modules");
    await mkdir(path.join(modules, ".pnpm"), { recursive: true });
    await writeFile(path.join(modules, ".pnpm/lock.yaml"), "lockfile");
    await writeFile(path.join(modules, "a.js"), "first");
    const late = path.join(modules, "b.js");
    await writeFile(late, "same size");
    // A whole second, so the modified time can be put back exactly.
    await utimes(late, 1000, 1000);
    await afterClockTick(late);
    const recorded = await inspectInstalledDependencies(rootDir, rootDir, {
      record: true,
    });
    expect(recorded.read.files).toBe(2);

    // PNPM's record of when it last looked is not a package.
    await writeFile(path.join(modules, ".pnpm-workspace-state-v1.json"), "{}");
    const again = await inspectInstalledDependencies(rootDir, rootDir, {
      index: recorded.index,
    });
    expect(again.read.files).toBe(0);
    expect(again.installedTreeHash).toBe(recorded.installedTreeHash);

    // Same size, modified time put back: only the change time tells, and it does.
    await writeFile(late, "SAME SIZE");
    await utimes(late, 1000, 1000);
    const changed = await inspectInstalledDependencies(rootDir, rootDir, {
      index: recorded.index,
    });
    expect(changed.read.files).toBe(1);
    expect(changed.installedTreeHash).not.toBe(recorded.installedTreeHash);
  },
);
