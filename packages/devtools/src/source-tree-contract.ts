import { lstatSync, readdirSync, type Stats } from "node:fs";
import { join } from "node:path";

/** Rebuildable paths at a game's root that Studio can reclaim from a saved draft. */
export const SOURCE_RECLAIMABLE_PATHS = [
  "node_modules",
  "dist",
  ".airjam/devtools",
] as const;

/**
 * The files Studio recovery preserves, private ones included.
 * What a shareable archive leaves out is isPrivateSourceName's question, never this list's.
 */
export const SOURCE_EXCLUDES = [
  ...SOURCE_RECLAIMABLE_PATHS.map((path) =>
    path === "node_modules" ? path : `/${path}`,
  ),
  "/.airjam/logs",
  "/.airjam/artifacts",
  "/.airjam/releases",
  "/.airjam/auth",
  // Interrupted swaps in specialist copies created before these moved to devtools.
  "/.airjam/node_modules-game",
  "/.airjam/node_modules-shared",
  "/.airjam/preview-managed-server.json",
  "/.airjam/release-manifest.json",
];

/** Project-relative paths containing rebuildable and runtime-owned files. */
export const GENERATED_SOURCE_PATH = new RegExp(
  "(?:^|/)node_modules(?:/|$)|^(?:" +
    SOURCE_EXCLUDES.filter((value) => value !== "node_modules")
      .map((value) =>
        value.replace(/^\//, "").replace(/[$.*+?^{}()|[\]\\]/g, "\\$&"),
      )
      .join("|") +
    ")(?:/|$)",
);

/** Source evidence archives carry the full source tree manifest under this name. */
export const SOURCE_ARCHIVE_MANIFEST = ".airjam-source.json";

/** The archive's own plain account of what it leaves out, for whoever opens it. */
export const SOURCE_ARCHIVE_LEFT_OUT = "AIRJAM-LEFT-OUT.txt";

/** Names that commonly hold secrets or private history; an archive never carries their contents. */
export const isPrivateSourceName = (name: string) =>
  !/^\.env\.(example|sample|template)$/i.test(name) &&
  /^(\.git|\.env(\..+)?|\.envrc|\.npmrc|\.netrc|\.cloudflared|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|jks|keystore))$/i.test(
    name,
  );

/**
 * Large static assets (models, audio, video, images, fonts) are recorded in
 * source evidence by size and digest only, so asset-heavy games fit the
 * evidence limit; the manifest keeps every omitted asset pinned.
 */
export const isDigestOnlySourceFile = (entry: { path: string; size: number }) =>
  entry.size >= 256 * 1024 &&
  /\.(glb|gltf|bin|fbx|obj|png|jpe?g|webp|gif|avif|ktx2|basis|hdr|exr|mp3|ogg|wav|m4a|aac|flac|mp4|webm|woff2?|ttf|otf)$/i.test(
    entry.path,
  );

const projectWalker = (
  fileSystem: { lstatSync: typeof lstatSync; readdirSync: typeof readdirSync },
  joinPath: typeof join,
  generated: RegExp,
) =>
  function* walk(
    directory: string,
    options: { ignoreGit?: boolean; byteOrder?: boolean },
    relative = "",
  ): Generator<{ filename: string; absolute: string; stat: Stats }> {
    const names = fileSystem.readdirSync(directory);
    names.sort(
      options.byteOrder
        ? (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))
        : undefined,
    );
    for (const name of names) {
      const filename = relative ? `${relative}/${name}` : name;
      if (generated.test(filename) || (options.ignoreGit && name === ".git"))
        continue;
      const absolute = joinPath(directory, name);
      const stat = fileSystem.lstatSync(absolute);
      if (!stat.isDirectory() && !stat.isFile() && !stat.isSymbolicLink())
        throw new Error(`Unsupported source entry: ${filename}`);
      yield { filename, absolute, stat };
      if (stat.isDirectory()) yield* walk(absolute, options, filename);
    }
  };

/** Project entries in deterministic order, without following symbolic links. */
export const walkProjectSource = projectWalker(
  { lstatSync, readdirSync },
  join,
  GENERATED_SOURCE_PATH,
);

// The standalone programs use the same walk before a workspace has installed packages.
const sourceWalkProgram = `
const fs = require('node:fs');
const walk = (${projectWalker.toString()})(fs, require('node:path').join, ${GENERATED_SOURCE_PATH});
`;

/** Lists the files and links Studio can stage as individual repository entries. */
export const SOURCE_PATHS_PROGRAM = `${sourceWalkProgram}
for (const { filename, stat } of walk(process.argv[1], { ignoreGit: true })) {
  if (!stat.isDirectory()) process.stdout.write(filename + '\\0');
}
`;

// Folding a stored manifest needs no access to the game or the archived assets.
const sourceTreeProgram = (ignoreGit: boolean) => `${sourceWalkProgram}
const { createHash } = require('node:crypto');
function entriesIn(directory) {
  const entries = [];
  for (const { filename, absolute, stat } of walk(directory, { ignoreGit: ${ignoreGit} })) {
    const mode = stat.mode & 511;
    if (stat.isDirectory())
      entries.push({ path: filename, mode, kind: 'directory' });
    else if (stat.isSymbolicLink())
      entries.push({ path: filename, mode, kind: 'link', target: fs.readlinkSync(absolute) });
    else
      entries.push({ path: filename, mode, kind: 'file', size: stat.size, sha256: createHash('sha256').update(fs.readFileSync(absolute)).digest('hex') });
  }
  return entries;
}
function fold(entries) {
  const hash = createHash('sha256');
  for (const entry of entries) {
    hash.update(JSON.stringify([entry.path, entry.mode, entry.kind]));
    if (entry.kind === 'link') hash.update(entry.target);
    else if (entry.kind === 'file') hash.update(Buffer.from(entry.sha256, 'hex'));
  }
  return hash.digest('hex');
}
if (process.argv[2] === 'fold') process.stdout.write(fold(JSON.parse(fs.readFileSync(0, 'utf8')).entries));
else {
  const entries = entriesIn(process.argv[1]);
  const result = { hash: fold(entries), entries };
  process.stdout.write(process.argv[2] === 'manifest' ? JSON.stringify(result) : result.hash);
}
`;

/** "Is there something new to save?" Git history counts, and stored hashes depend on the visited entries. */
export const SOURCE_TREE_PROGRAM = sourceTreeProgram(false);

/** "Is this still the same game?" The save question without Git's bookkeeping. */
export const SOURCE_IDENTITY_PROGRAM = sourceTreeProgram(true);
