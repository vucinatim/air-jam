import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { ZipFile } from "yazl";
import {
  isDigestOnlySourceFile,
  isPrivateSourceName,
  SOURCE_ARCHIVE_LEFT_OUT,
  SOURCE_ARCHIVE_MANIFEST,
} from "./source-tree-contract.js";
import type { readSourceTree } from "./source-tree.js";

type SourceTree = Awaited<ReturnType<typeof readSourceTree>>;

/** The paths the game's own ignore files keep out of Git, whether or not it is a repository. */
async function ignoredPaths(rootDir: string, paths: string[]) {
  if (paths.length === 0) return new Set<string>();
  const repository = await mkdtemp(path.join(os.tmpdir(), "airjam-ignore-"));
  try {
    await promisify(execFile)("git", ["init", "--quiet", "--bare", repository]);
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        "git",
        [
          `--git-dir=${repository}`,
          `--work-tree=${rootDir}`,
          "check-ignore",
          "--no-index",
          "--stdin",
          "-z",
        ],
        { cwd: rootDir, maxBuffer: 32 * 1024 * 1024 },
        // Git answers 1 when nothing is ignored.
        (error, stdout) =>
          error && error.code !== 1 ? reject(error) : resolve(stdout),
      );
      child.stdin?.on("error", reject);
      child.stdin?.end(paths.join("\0") + "\0");
    });
    return new Set(output.split("\0").filter(Boolean));
  } catch (error) {
    // Without Git on this computer, the names alone decide.
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return new Set<string>();
    throw error;
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
}

const isInside = (folders: Set<string>, name: string) => {
  for (
    let parent = path.posix.dirname(name);
    parent !== ".";
    parent = path.posix.dirname(parent)
  )
    if (folders.has(parent)) return true;
  return false;
};

/** What stays out, each by its topmost path: private names first, then what the game ignores. */
async function leftOutPaths(rootDir: string, source: SourceTree) {
  const named = new Set<string>();
  const remaining: string[] = [];
  // A directory always precedes its contents in the source tree.
  for (const { path: name } of source.entries) {
    if (isInside(named, name)) continue;
    if (isPrivateSourceName(path.posix.basename(name))) named.add(name);
    else remaining.push(name);
  }
  const ignored = await ignoredPaths(rootDir, remaining);
  for (const name of ignored) if (isInside(ignored, name)) ignored.delete(name);
  return { named, ignored };
}

const section = (reason: string, names: Iterable<string>) => {
  const lines = [...names].sort().map((name) => `  ${name}`);
  return lines.length ? ["", reason, ...lines] : [];
};

const leftOutText = (left: {
  named: Set<string>;
  ignored: Set<string>;
  large: string[];
}) =>
  [
    "These are the game's files as they were tested, kept as proof of the test.",
    "This is not a full copy. Every tested file is listed with its size and SHA-256",
    `in ${SOURCE_ARCHIVE_MANIFEST}, including the ones left out here.`,
    ...section(
      "Left out because files with these names often hold keys or private history:",
      left.named,
    ),
    ...section(
      "Left out because the game's own .gitignore keeps them out of Git:",
      left.ignored,
    ),
    ...section("Left out because they are large:", left.large),
    "",
    "A key written into any other file is still in here. Look before you share it.",
    "",
  ].join("\n");

/** Archives the pinned tree itself, so its manifest reproduces the run's source hash by construction. */
export async function archiveSource(
  rootDir: string,
  source: SourceTree,
  target: string,
) {
  const { named, ignored } = await leftOutPaths(rootDir, source);
  const large: string[] = [];
  const archive = new ZipFile();
  const writing = pipeline(
    archive.outputStream,
    createWriteStream(target, { flags: "wx", mode: 0o600 }),
  );
  const mtime = new Date("2000-01-01T00:00:00Z");
  for (const entry of source.entries) {
    if (
      [named, ignored].some(
        (paths) => paths.has(entry.path) || isInside(paths, entry.path),
      )
    )
      continue;
    if (entry.kind === "directory")
      archive.addEmptyDirectory(entry.path, {
        mode: 0o40000 | entry.mode,
        mtime,
      });
    else if (entry.kind === "link")
      archive.addBuffer(Buffer.from(entry.target), entry.path, {
        mode: 0o120000 | entry.mode,
        mtime,
      });
    else if (isDigestOnlySourceFile(entry)) large.push(entry.path);
    else
      archive.addFile(path.join(rootDir, entry.path), entry.path, {
        mode: 0o100000 | entry.mode,
        mtime,
      });
  }
  archive.addBuffer(
    Buffer.from(leftOutText({ named, ignored, large })),
    SOURCE_ARCHIVE_LEFT_OUT,
    { mode: 0o100600, mtime },
  );
  archive.addBuffer(
    Buffer.from(JSON.stringify(source)),
    SOURCE_ARCHIVE_MANIFEST,
    { mode: 0o100600, mtime },
  );
  archive.end();
  await writing;
  const content = await readFile(target);
  if (content.length > 16 * 1024 * 1024)
    throw new Error(
      "build_source_archive_too_large: Compressed source exceeds the 16 MiB evidence limit.",
    );
  return {
    bytes: content.length,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
}
