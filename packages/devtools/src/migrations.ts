import { readFileSync } from "node:fs";
import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  loadGameTypeScript,
  readGameSources,
  SourceProject,
  type GameMigration,
  type MigrationDecision,
  type MigrationNote,
} from "./migrations/source-project.js";
import { stickDeclaresJoystick } from "./migrations/to-1.0/controls.js";
import {
  sdkExportsMoved,
  sdkExportsRemoved,
} from "./migrations/to-1.0/exports.js";
import { gameDeclaredInCore } from "./migrations/to-1.0/game-declaration.js";
import {
  captureDrawsIntoCanvas,
  reconnectingFromPlayers,
} from "./migrations/to-1.0/host-hooks.js";
import { soundControlsInSettings } from "./migrations/to-1.0/sound-controls.js";
import { storesArePlainObjects } from "./migrations/to-1.0/stores.js";
import {
  inputLogVersion3,
  recordingAlwaysOn,
  snapshotKnowsPlayers,
} from "./migrations/to-1.0/test-contexts.js";

export type { MigrationDecision, MigrationNote };

/** In release order; within a release, moves that others build on come first and removals last. */
export const GAME_MIGRATIONS: readonly GameMigration[] = [
  sdkExportsMoved,
  gameDeclaredInCore,
  storesArePlainObjects,
  reconnectingFromPlayers,
  captureDrawsIntoCanvas,
  inputLogVersion3,
  recordingAlwaysOn,
  snapshotKnowsPlayers,
  stickDeclaresJoystick,
  soundControlsInSettings,
  sdkExportsRemoved,
];

export type GameMigrationReport = {
  /** The version the game moved from, or null when every migration up to `to` was checked. */
  from: string | null;
  to: string;
  dryRun: boolean;
  applied: { id: string; title: string; files: string[] }[];
  decisions: MigrationDecision[];
  notes: MigrationNote[];
  dependencies: { name: string; from: string; to: string }[];
};

type Version = { core: [number, number, number]; prerelease: string[] };

function parseVersion(version: string): Version {
  const match =
    /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      version.trim(),
    );
  if (!match)
    throw Object.assign(
      new Error(
        `AJ_MIGRATE_VERSION: ${version} is not a version such as 0.9.3.`,
      ),
      {
        code: "AJ_MIGRATE_VERSION",
      },
    );
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].slice(1).split(".") : [],
  };
}

const compareCore = (a: Version, b: Version) =>
  a.core[0] - b.core[0] || a.core[1] - b.core[1] || a.core[2] - b.core[2];

/** Semver precedence: a release outranks its prereleases, whose identifiers compare in order. */
function compareVersions(a: Version, b: Version) {
  const core = compareCore(a, b);
  if (core) return core;
  if (!a.prerelease.length || !b.prerelease.length)
    return b.prerelease.length - a.prerelease.length;
  for (
    let index = 0;
    index < Math.max(a.prerelease.length, b.prerelease.length);
    index++
  ) {
    const left = a.prerelease[index];
    const right = b.prerelease[index];
    if (left === undefined || right === undefined)
      return left === undefined ? -1 : 1;
    if (left === right) continue;
    const numeric = /^\d+$/;
    if (numeric.test(left) && numeric.test(right))
      return Number(left) - Number(right);
    if (numeric.test(left) !== numeric.test(right))
      return numeric.test(left) ? -1 : 1;
    return left < right ? -1 : 1;
  }
  return 0;
}

/** A prerelease comes before its release, and a tool built for a release's prerelease carries its migrations. */
export function migrationsBetween(
  from: string | null,
  to: string,
): GameMigration[] {
  const target = parseVersion(to);
  const start = from === null ? null : parseVersion(from);
  return GAME_MIGRATIONS.filter((migration) => {
    const introduced = parseVersion(migration.introducedIn);
    if (compareCore(introduced, target) > 0) return false;
    if (!start) return true;
    const order = compareCore(start, introduced);
    return order < 0 || (order === 0 && start.prerelease.length > 0);
  });
}

export const DEVTOOLS_VERSION = (
  JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string }
).version;

/**
 * Moves a game's source to this Air Jam release. Mechanical edits always apply; what
 * needs a judgment about the game's behaviour is returned as decisions, never guessed.
 */
export async function migrateGame({
  cwd = process.cwd(),
  from = null,
  to = DEVTOOLS_VERSION,
  dryRun = false,
}: {
  cwd?: string;
  from?: string | null;
  to?: string;
  dryRun?: boolean;
}): Promise<GameMigrationReport> {
  cwd = await realpath(cwd);
  const manifestPath = path.join(cwd, "package.json");
  const manifestText = await readFile(manifestPath, "utf8").catch(() => {
    throw Object.assign(
      new Error(`AJ_MIGRATE_NOT_A_GAME: ${cwd} has no package.json.`),
      {
        code: "AJ_MIGRATE_NOT_A_GAME",
      },
    );
  });
  const ts = loadGameTypeScript(cwd);
  const texts = readGameSources(cwd);
  const original = new Map(texts);
  const report: GameMigrationReport = {
    from,
    to,
    dryRun,
    applied: [],
    decisions: [],
    notes: [],
    dependencies: [],
  };
  for (const migration of migrationsBetween(from, to)) {
    const project = new SourceProject(ts, cwd, texts, migration);
    migration.apply(project);
    const files = project.commit();
    report.decisions.push(...project.decisions);
    report.notes.push(...project.notes);
    if (files.length)
      report.applied.push({ id: migration.id, title: migration.title, files });
  }
  const manifest = raiseDependencies(manifestText, to, report);
  if (!dryRun) {
    for (const [file, text] of texts)
      if (text !== original.get(file)) await writeFile(file, text);
    if (manifest !== manifestText) await writeFile(manifestPath, manifest);
  }
  return report;
}

/** Raises @air-jam/* ranges to the target; pins and non-registry specifiers stay the creator's. */
function raiseDependencies(
  text: string,
  to: string,
  report: GameMigrationReport,
) {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  const target = parseVersion(to);
  let changed = false;
  const pinned: string[] = [];
  const untouched: string[] = [];
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const dependencies = manifest[field] as Record<string, string> | undefined;
    if (!dependencies) continue;
    for (const [name, specifier] of Object.entries(dependencies)) {
      if (!name.startsWith("@air-jam/")) continue;
      const match = /^([\^~]?)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(
        specifier,
      );
      if (!match) untouched.push(name);
      else if (compareVersions(parseVersion(match[2]), target) >= 0) continue;
      else if (!match[1]) pinned.push(name);
      else {
        dependencies[name] = `^${to}`;
        report.dependencies.push({ name, from: specifier, to: `^${to}` });
        changed = true;
      }
    }
  }
  if (pinned.length)
    report.notes.push({
      migration: "dependencies",
      file: "package.json",
      message: `${pinned.join(", ")} ${pinned.length === 1 ? "is" : "are"} pinned to an exact version, which migrate leaves alone. Change ${pinned.length === 1 ? "it" : "them"} to ^${to} when you install.`,
    });
  if (untouched.length)
    report.notes.push({
      migration: "dependencies",
      file: "package.json",
      message: `${untouched.join(", ")} ${untouched.length === 1 ? "is not a version range" : "are not version ranges"} migrate can raise, such as file: or workspace:. Point ${untouched.length === 1 ? "it" : "them"} at Air Jam ${to} yourself.`,
    });
  if (!changed) return text;
  const indent = /^\{\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
  return `${JSON.stringify(manifest, null, indent)}${text.endsWith("\n") ? "\n" : ""}`;
}
