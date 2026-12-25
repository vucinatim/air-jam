import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import {
  lstat,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * What the file system said about each installed file when its contents were
 * read and hashed: `[facts, sha256]`, with facts written as
 * `device:inode:size:modified-ns:changed-ns`. A later reading takes the digest
 * instead of reading the file again only while every fact is unchanged; see
 * readingMoment for which files can be listed at all.
 */
export const installedIndexSchema = z.object({
  version: z.literal(1),
  installedTreeHash: z.string().regex(/^[a-f0-9]{64}$/),
  files: z.record(
    z.string(),
    z.tuple([z.string(), z.string().regex(/^[a-f0-9]{64}$/)]),
  ),
});
export type InstalledIndex = z.infer<typeof installedIndexSchema>;

const factsOf = (stat: BigIntStats) =>
  `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

/**
 * The moment a full reading begins, on the installed files' own clock, or null
 * when facts cannot vouch for contents here. Any write to a file, its contents
 * or its metadata, sets its change time to the clock's now, and no program can
 * set it back. So a file whose change time is still what it was, and older than
 * this moment, has not been written since it was read. A write in the same
 * clock tick as the reading looks no older than the moment, so that file is
 * always read again. Windows is not trusted: its file systems differ in whether
 * they keep a change time. Elsewhere a probe asks the file system: a change
 * time that follows a modified time set into the past is not real.
 */
async function readingMoment(directory: string) {
  if (process.platform === "win32") return null;
  const probe = path.join(directory, `.reading-${randomUUID()}`);
  try {
    await writeFile(probe, "", { flag: "wx", mode: 0o600 });
    await utimes(probe, 1, 1);
    const stat = await lstat(probe, { bigint: true });
    return stat.ctimeNs > 1_000_000_000n && stat.ino > 0n
      ? { dev: stat.dev, ctimeNs: stat.ctimeNs }
      : null;
  } catch {
    return null;
  } finally {
    await rm(probe, { force: true });
  }
}

/**
 * Hash installed code, including postinstall output; mutable tool caches are not
 * dependencies. With an index from an earlier full reading, a file whose facts
 * are unchanged is not read again; any other file is, so a doubt is always
 * settled by reading, never by passing or failing. With `record`, the result
 * carries an index of this reading for later ones.
 */
export async function inspectInstalledDependencies(
  rootDir: string,
  liveRoot: string,
  options: { index?: InstalledIndex | null; record?: boolean } = {},
) {
  const directory = path.join(rootDir, "node_modules"),
    hash = createHash("sha256");
  const excluded = new Set([
    ".cache",
    ".vite",
    ".vite-temp",
    ".modules.yaml",
    ".pnpm/lock.yaml",
  ]);
  const originalModules = path.join(liveRoot, "node_modules");
  const inside = (filename: string) => {
    const relative = path.relative(directory, filename);
    return (
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  if (!inside(await realpath(directory)))
    throw new Error(
      "build_dependencies_external: Dependencies resolve outside the snapshot.",
    );
  const moment = options.record ? await readingMoment(directory) : null;
  const files: InstalledIndex["files"] = {};
  const read = { files: 0, bytes: 0 };
  async function walk(relative = "") {
    for (const name of (await readdir(path.join(directory, relative))).sort()) {
      const filename = relative ? `${relative}/${name}` : name;
      if (excluded.has(filename)) continue;
      const absolute = path.join(directory, filename),
        stat = await lstat(absolute, { bigint: true });
      const kind = stat.isDirectory()
        ? "directory"
        : stat.isSymbolicLink()
          ? "link"
          : "file";
      hash.update(JSON.stringify([filename, Number(stat.mode & 511n), kind]));
      if (stat.isDirectory()) await walk(filename);
      else if (stat.isSymbolicLink()) {
        if (!inside(await realpath(absolute)))
          throw new Error(
            `build_dependencies_external: Dependency link escapes the snapshot: ${filename}`,
          );
        hash.update(await readlink(absolute));
      } else if (stat.isFile()) {
        const known = options.index?.files[filename];
        if (known && known[0] === factsOf(stat)) {
          hash.update(Buffer.from(known[1], "hex"));
          if (options.record) files[filename] = known;
          continue;
        }
        const content = await readFile(absolute);
        read.files++;
        read.bytes += content.length;
        if (
          relative === ".bin" &&
          content.includes(Buffer.from(originalModules))
        )
          throw new Error(
            `build_dependencies_external: A command shim points at the live checkout: ${filename}`,
          );
        const sha256 = createHash("sha256").update(content).digest();
        hash.update(sha256);
        // Only a file last written before the reading began can be vouched for by its facts.
        if (moment && stat.dev === moment.dev && stat.ctimeNs < moment.ctimeNs)
          files[filename] = [factsOf(stat), sha256.toString("hex")];
      } else
        throw new Error(
          `build_dependencies_invalid: Unsupported installed entry: ${filename}`,
        );
    }
  }
  await walk();
  const installedTreeHash = hash.digest("hex");
  return {
    installedTreeHash,
    installedLockfileHash: createHash("sha256")
      .update(await readFile(path.join(directory, ".pnpm/lock.yaml")))
      .digest("hex"),
    read,
    index: options.record
      ? ({ version: 1, installedTreeHash, files } satisfies InstalledIndex)
      : undefined,
  };
}
