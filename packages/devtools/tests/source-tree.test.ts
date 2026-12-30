import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  SOURCE_PATHS_PROGRAM,
  SOURCE_TREE_PROGRAM,
} from "../src/source-tree-contract.js";
import { copySourceTree, readSourceTree } from "../src/source-tree.js";

const copying = vi.hoisted(() => ({
  after: (): Promise<unknown> => Promise.resolve(),
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    copyFile: async (...args: Parameters<typeof real.copyFile>) => {
      await real.copyFile(...args);
      await copying.after();
    },
  };
});

const directories: string[] = [];
async function fixture() {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "airjam-source-tree-"),
  );
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  copying.after = () => Promise.resolve();
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

test("the portable fingerprint preserves Studio's existing stored hash", async () => {
  const source = await fixture();
  await mkdir(path.join(source, "src/node_modules"), { recursive: true });
  await mkdir(path.join(source, "dist"));
  await mkdir(path.join(source, ".airjam/devtools/build-cache"), {
    recursive: true,
  });
  await writeFile(path.join(source, "src/game.ts"), "export const score = 7;");
  await writeFile(path.join(source, "dist/index.html"), "ignored");
  await writeFile(path.join(source, "src/node_modules/ignored"), "ignored");
  await chmod(path.join(source, "src/game.ts"), 0o744);
  const hash = createHash("sha256");
  async function legacyWalk(directory: string, relative = "") {
    for (const name of (await readdir(directory)).sort()) {
      const filename = relative ? `${relative}/${name}` : name;
      if (
        name === "node_modules" ||
        filename === "dist" ||
        filename === ".airjam/devtools"
      )
        continue;
      const absolute = path.join(directory, name),
        stat = await lstat(absolute);
      if (stat.isDirectory()) {
        hash.update(JSON.stringify([filename, stat.mode & 511, "directory"]));
        await legacyWalk(absolute, filename);
        continue;
      }
      hash.update(
        JSON.stringify([
          filename,
          stat.mode & 511,
          stat.isSymbolicLink() ? "link" : "file",
        ]),
      );
      hash.update(
        stat.isSymbolicLink()
          ? await readlink(absolute)
          : createHash("sha256")
              .update(await readFile(absolute))
              .digest(),
      );
    }
  }
  await legacyWalk(source);
  const expected = hash.digest("hex");
  expect((await readSourceTree(source)).hash).toBe(expected);
  expect(
    execFileSync(process.execPath, ["-e", SOURCE_TREE_PROGRAM, source], {
      encoding: "utf8",
    }),
  ).toBe(expected);
  const destination = path.join(await fixture(), "copy");
  await copySourceTree(source, destination, await readSourceTree(source));
  expect((await readSourceTree(destination)).hash).toBe(expected);
  await writeFile(path.join(source, "src/game.ts"), "changed");
  expect((await readSourceTree(destination)).hash).toBe(expected);
  expect((await readSourceTree(source)).hash).not.toBe(expected);
  for (const folder of ["build", "src/build", "src/dist"]) {
    await mkdir(path.join(source, folder));
    await writeFile(path.join(source, folder, "level.json"), "hand-made level");
  }
  await writeFile(path.join(source, ".airjam/artifacts"), "ignored");
  await writeFile(path.join(source, ".airjam/node_modules-shared"), "ignored");
  if (process.platform !== "win32")
    await symlink("../src/game.ts", path.join(source, ".airjam/logs"));
  const tree = await readSourceTree(source);
  expect(tree.entries.map((entry) => entry.path)).toEqual([
    ".airjam",
    "build",
    "build/level.json",
    "src",
    "src/build",
    "src/build/level.json",
    "src/dist",
    "src/dist/level.json",
    "src/game.ts",
  ]);
  expect(
    execFileSync(process.execPath, ["-e", SOURCE_TREE_PROGRAM, source], {
      encoding: "utf8",
    }),
  ).toBe(tree.hash);
  expect(
    execFileSync(process.execPath, ["-e", SOURCE_PATHS_PROGRAM, source], {
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean),
  ).toEqual(
    tree.entries
      .filter(({ kind }) => kind !== "directory")
      .map(({ path }) => path),
  );
});

test.skipIf(process.platform === "win32")(
  "a sealed source copy preserves internal links and rejects links outside the project",
  async () => {
    const source = await fixture();
    await writeFile(path.join(source, "game.ts"), "hello");
    await symlink("game.ts", path.join(source, "linked.ts"));
    const copy = path.join(await fixture(), "copy");
    await copySourceTree(source, copy, await readSourceTree(source));
    expect((await readSourceTree(copy)).hash).toBe(
      (await readSourceTree(source)).hash,
    );
    await symlink("../outside", path.join(source, "outside"));
    await expect(
      copySourceTree(
        source,
        path.join(await fixture(), "copy"),
        await readSourceTree(source),
      ),
    ).rejects.toThrow("build_external_link");
  },
);

test("a file added while the game is being copied is noticed, and Git's own files are not such a file", async () => {
  const source = await fixture();
  await mkdir(path.join(source, "src"));
  await writeFile(path.join(source, "src/game.ts"), "game");
  const before = await readSourceTree(source);
  copying.after = () => mkdir(path.join(source, ".git"));
  await copySourceTree(source, path.join(await fixture(), "copy"), before);
  copying.after = () => writeFile(path.join(source, "src/new.ts"), "added");
  await expect(
    copySourceTree(source, path.join(await fixture(), "copy"), before),
  ).rejects.toThrow("build_source_changed");
});

test("a game's identity ignores Git's bookkeeping while the save question still sees it", async () => {
  const source = await fixture();
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      {
        cwd: source,
      },
    );
  git("init", "-q");
  await writeFile(path.join(source, "game.ts"), "export const score = 7;");
  git("add", "-A");
  git("commit", "-qm", "first");
  const save = () =>
    execFileSync(process.execPath, ["-e", SOURCE_TREE_PROGRAM, source], {
      encoding: "utf8",
    });
  const identity = (await readSourceTree(source)).hash;
  const saved = save();
  // A touched file makes `git status` rewrite the index.
  await utimes(path.join(source, "game.ts"), 1, 1);
  git("status", "--short");
  git("commit", "-q", "--allow-empty", "-m", "nothing changed");
  expect((await readSourceTree(source)).hash).toBe(identity);
  expect(save()).not.toBe(saved);
});
