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
  ".airjam/logs/",
  ".airjam/artifacts/",
  ".airjam/releases/",
  ".airjam/auth/",
  ".airjam/preview-managed-server.json",
  ".airjam/release-manifest.json",
];

/** Project-relative paths containing rebuildable and runtime-owned files. */
export const GENERATED_SOURCE_PATH = new RegExp(
  "(?:^|/)node_modules(?:/|$)|^(?:" +
    SOURCE_EXCLUDES.filter((value) => value !== "node_modules")
      .map((value) =>
        value.replace(/^\/|\/$/g, "").replace(/[$.*+?^{}()|[\]\\]/g, "\\$&"),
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

// Portable so a fresh container can fingerprint before installing game packages.
// With "fold" it reads a manifest's entries from stdin and prints their hash,
// so an archive that omits assets can still be checked against its source hash.
const sourceTreeProgram = (namesAnywhere: string) => `
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const generatedSourcePath = ${GENERATED_SOURCE_PATH};
function walk(directory, entries, relative = '') {
  for (const name of fs.readdirSync(directory).sort()) {
    const filename = relative ? relative + '/' + name : name;
    if (generatedSourcePath.test(filename)${namesAnywhere}) continue;
    const absolute = path.join(directory, name);
    const stat = fs.lstatSync(absolute);
    const mode = stat.mode & 511;
    if (stat.isDirectory()) {
      entries.push({ path: filename, mode, kind: 'directory' });
      walk(absolute, entries, filename);
    } else if (stat.isSymbolicLink())
      entries.push({ path: filename, mode, kind: 'link', target: fs.readlinkSync(absolute) });
    else if (stat.isFile())
      entries.push({ path: filename, mode, kind: 'file', size: stat.size, sha256: createHash('sha256').update(fs.readFileSync(absolute)).digest('hex') });
    else throw new Error('Unsupported source entry: ' + filename);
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
  const entries = walk(process.argv[1], []);
  const result = { hash: fold(entries), entries };
  process.stdout.write(process.argv[2] === 'manifest' ? JSON.stringify(result) : result.hash);
}
`;

/** "Is there something new to save?" Git history counts, and stored hashes depend on the visited entries. */
export const SOURCE_TREE_PROGRAM = sourceTreeProgram("");

/** Left out of a game's identity wherever they appear: Git's own bookkeeping, never the game. */
const SOURCE_IDENTITY_EXCLUDED_NAMES = [".git"];

/** "Is this still the same game?" The save question without Git's bookkeeping. */
export const SOURCE_IDENTITY_PROGRAM = sourceTreeProgram(
  ` || ${JSON.stringify(SOURCE_IDENTITY_EXCLUDED_NAMES)}.includes(name)`,
);
