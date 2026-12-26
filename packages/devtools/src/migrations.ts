import { readFileSync } from "node:fs";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import semver from "semver";
import {
  loadGameTypeScript,
  offsetAfter,
  offsetBefore,
  readGameSources,
  SourceProject,
  type EditLayer,
  type GameMigration,
  type MigrationDecision,
  type MigrationNote,
  type SourcePosition,
} from "./migrations/source-project.js";
import { adoptAgentGuide } from "./migrations/to-1.0/agent-guide.js";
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
import {
  actionsReceivePlayers,
  storesArePlainObjects,
} from "./migrations/to-1.0/stores.js";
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
  actionsReceivePlayers,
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
  /**
   * Whether the game's files were written. Nothing is written while any site needs a
   * decision, so every location refers to the files as they are on disk.
   */
  written: boolean;
  applied: { id: string; title: string; files: string[] }[];
  decisions: MigrationDecision[];
  notes: MigrationNote[];
  dependencies: { name: string; from: string; to: string }[];
};

function version(text: string) {
  const parsed = semver.parse(text.trim(), { loose: false });
  if (!parsed)
    throw Object.assign(
      new Error(`AJ_MIGRATE_VERSION: ${text} is not a version such as 0.9.3.`),
      { code: "AJ_MIGRATE_VERSION" },
    );
  return parsed;
}

const release = (text: string) => {
  const parsed = version(text);
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
};

/** A prerelease comes before its release, and a tool built for a release's prerelease carries its migrations. */
export function migrationsBetween(
  from: string | null,
  to: string,
): GameMigration[] {
  const target = release(to);
  const start = from === null ? null : version(from);
  return GAME_MIGRATIONS.filter((migration) => {
    const introduced = release(migration.introducedIn);
    if (semver.gt(introduced, target)) return false;
    return !start || semver.lt(start, introduced);
  });
}

export const DEVTOOLS_VERSION = (
  JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string }
).version;

/**
 * Moves a game's source to this Air Jam release. Every rewrite is proven against Air
 * Jam's API; what needs a judgment about the game's behaviour is returned as a decision,
 * never guessed, and while any decision is open the game is left exactly as it was.
 */
export async function migrateGame({
  cwd = process.cwd(),
  from = null,
  to = DEVTOOLS_VERSION,
  dryRun = false,
  agentGuide,
}: {
  cwd?: string;
  from?: string | null;
  to?: string;
  dryRun?: boolean;
  /** Air Jam's guide for the game's agents; given, a game whose AGENTS.md is still Pong's old one moves to it. */
  agentGuide?: string;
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
  const history = new Map<string, EditLayer[]>();
  const applied: GameMigrationReport["applied"] = [];
  const found: {
    decisions: SourceProject["decisions"];
    notes: SourceProject["notes"];
  } = {
    decisions: [],
    notes: [],
  };
  for (const migration of migrationsBetween(from, to)) {
    const project = new SourceProject(ts, cwd, texts, migration, history);
    migration.apply(project);
    const files = project.commit();
    found.decisions.push(...project.decisions);
    found.notes.push(...project.notes);
    if (files.length)
      applied.push({ id: migration.id, title: migration.title, files });
  }
  const written = !dryRun && !found.decisions.length;
  const locate = (at: SourcePosition) => {
    const layers = history.get(at.file) ?? [];
    const text = written ? texts.get(at.file)! : original.get(at.file)!;
    const offset = written
      ? offsetAfter(layers.slice(at.layer), at.offset)
      : offsetBefore(layers.slice(0, at.layer), at.offset);
    const before = text.slice(0, offset);
    const lineStart = before.lastIndexOf("\n") + 1;
    return {
      file: path.relative(cwd, at.file).split(path.sep).join("/"),
      line: before.split("\n").length,
      column: offset - lineStart + 1,
    };
  };
  const report: GameMigrationReport = {
    from,
    to,
    dryRun,
    written,
    applied,
    decisions: found.decisions.map(({ at, ...decision }) => ({
      ...decision,
      ...locate(at),
    })),
    notes: found.notes.map(({ at, ...note }) => {
      if (!at) return note;
      const { file, line } = locate(at);
      return { ...note, file, line };
    }),
    dependencies: [],
  };
  const manifest = raiseDependencies(manifestText, to, report);
  const guidePath = path.join(cwd, "AGENTS.md");
  const guide =
    agentGuide === undefined
      ? null
      : await moveAgentGuide(guidePath, agentGuide, report);
  if (written) {
    for (const [file, text] of texts)
      if (text !== original.get(file)) await writeFile(file, text);
    if (manifest !== manifestText) await writeFile(manifestPath, manifest);
    if (guide !== null) await writeFile(guidePath, guide);
  }
  return report;
}

/**
 * Air Jam's guide with the game's own sections when AGENTS.md is still Pong's old guide.
 * Only a regular file is the game's guide; a link or anything else is left as it is.
 */
async function moveAgentGuide(
  guidePath: string,
  agentGuide: string,
  report: GameMigrationReport,
) {
  const entry = await lstat(guidePath).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (!entry?.isFile()) return null;
  const adopted = adoptAgentGuide(
    await readFile(guidePath, "utf8"),
    agentGuide,
  );
  if (adopted === "edited") {
    report.notes.push({
      migration: "agent-guide",
      file: "AGENTS.md",
      message:
        "AGENTS.md is still Pong's old generic agent guide, changed in places, so migrate cannot tell its lines from the game's own notes and leaves it as it is. Replace Pong's sections with Air Jam's guide (node_modules/@air-jam/cli/template-assets/bootstrap/AGENTS.md) and keep the game's own notes.",
    });
    return null;
  }
  if (adopted !== null)
    report.applied.push({
      id: "agent-guide",
      title:
        "The game's agents read Air Jam's guide, keeping the game's own notes",
      files: ["AGENTS.md"],
    });
  return adopted;
}

/**
 * Raises @air-jam/* ranges that exclude the target, as npm would match them, in the
 * creator's style where it has one. Exact pins, non-registry specifiers and ranges that
 * already require a newer Air Jam stay the creator's, with a note.
 */
function raiseDependencies(
  text: string,
  to: string,
  report: GameMigrationReport,
) {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  let changed = false;
  const pinned: string[] = [];
  const untouched: string[] = [];
  const newer: string[] = [];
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
      if (semver.valid(specifier)) {
        if (semver.lt(specifier, to)) pinned.push(name);
        else if (semver.gt(specifier, to)) newer.push(name);
        continue;
      }
      if (!semver.validRange(specifier)) {
        untouched.push(name);
        continue;
      }
      if (semver.satisfies(to, specifier)) continue;
      if (semver.gt(semver.minVersion(specifier)!, to)) {
        newer.push(name);
        continue;
      }
      const raised = /^~>?\s*v?\d+(?:\.[\dxX*]+){0,2}(?:-[\w.]+)?$/.test(
        specifier.trim(),
      )
        ? `~${to}`
        : `^${to}`;
      dependencies[name] = raised;
      report.dependencies.push({ name, from: specifier, to: raised });
      changed = true;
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
  if (newer.length)
    report.notes.push({
      migration: "dependencies",
      file: "package.json",
      message: `${newer.join(", ")} already ${newer.length === 1 ? "requires" : "require"} an Air Jam newer than ${to}, so migrate leaves ${newer.length === 1 ? "it" : "them"} alone. Run migrate from a CLI of that version.`,
    });
  if (!changed) return text;
  const indent = /^\{\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
  return `${JSON.stringify(manifest, null, indent)}${text.endsWith("\n") ? "\n" : ""}`;
}
