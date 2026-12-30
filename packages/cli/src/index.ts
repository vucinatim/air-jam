#!/usr/bin/env node

import { registerAuthSessionsCommand } from "./auth-sessions.js";

import { gameSessionOperationSchemas } from "@air-jam/devtools/game-session";
import { airJamSettingsValuesSchema } from "@air-jam/sdk/core";
import type { PlatformMachineOwnedGameSummary } from "@air-jam/sdk/platform-machine";

import {
  getDevStatus,
  resetLocalDev,
  startDev,
  stopDev,
} from "@air-jam/devtools/dev";
import {
  GameRunWatchWriter,
  currentRoomAttachmentSchema,
  parseGameRunWatchSurface,
  startGameRunSchema,
} from "@air-jam/devtools/game-runs";
import {
  cancelGameRun,
  listGameRuns,
  listGameTestProfiles,
  readGameRun,
  readGameSettings,
  replayGameRun,
  startGameRun,
  steerGameRun,
  stopAllGameRuns,
  stopGameRun,
  updateGameSettings,
  waitGameRun,
  watchGameRun,
} from "@air-jam/devtools/game-session";
import { AIRJAM_PROJECT_MCP_FILE } from "@air-jam/devtools/mcp-config";
import {
  AirJamPlatformApiError,
  AirJamStoredPlatformSessionError,
  clearStoredPlatformMachineSession,
  getPlatformAuthStoragePath,
  getPlatformMachineAuthStatus,
  getPlatformMachineProfile,
  listStoredPlatformMachineAuthStatuses,
  loginPlatformWithDeviceFlow,
  logoutPlatformMachineSession,
  readStoredPlatformMachineSession,
  resolvePlatformTarget,
} from "@air-jam/devtools/platform-auth";
import {
  createPlatformGame,
  inspectPlatformGame,
  listPlatformGames,
  readLocalHostedGameDefaults,
  updatePlatformGame,
} from "@air-jam/devtools/platform-games";
import { runCompleteEvaluation } from "@air-jam/devtools/quality";
import {
  archivePlatformRelease,
  bundleLocalRelease,
  exportPlatformReleaseGeneration,
  finalizePlatformReleaseGeneration,
  inspectLocalRelease,
  inspectPlatformRelease,
  listPlatformReleaseTargets,
  listPlatformReleases,
  publishPlatformRelease,
  submitPlatformRelease,
  uploadPlatformReleaseGeneration,
  validateLocalRelease,
  type AirJamLocalReleaseIssue,
} from "@air-jam/devtools/release";
import { formatEnvValidationError, isEnvValidationError } from "@air-jam/env";
import { Command, type OptionValues } from "commander";
import kleur from "kleur";
import path from "node:path";
import { runGameDevCli } from "../runtime/game-dev.mjs";
import { runSecureInitCli } from "../runtime/secure-dev.mjs";
import { runProjectTopologyCli } from "../runtime/topology.mjs";
import {
  runAiPackDiff,
  runAiPackRepair,
  runAiPackStatus,
  runAiPackUpdate,
} from "./ai-pack";
import { registerAuthProfileCommand } from "./auth-profile";
import { readDocumentationSnapshot } from "./documentation";
import { registerGameAnalyticsCommand } from "./game-analytics";
import { registerGameAppIdCommands } from "./game-app-id";
import { registerGameMediaCommands } from "./game-media";
import { registerGameSettingsCommand } from "./game-settings";
import { runMcpConfig, runMcpDoctor, runMcpInit } from "./mcp";
import { registerMigrateCommand } from "./migrate";
import { configurePlatformSelection } from "./platform-options";
import { registerRoomsCommand } from "./rooms";
import { describeCliError } from "./scaffold";
import {
  captureSessionVisuals,
  closeSession,
  controlSessionParticipant,
  invokeSessionAction,
  openSession,
  parseJsonObject,
  parseJsonValue,
  readSession,
  runSessionBrokerStatus,
  runSessionBrokerStop,
  sendSessionInput,
} from "./session";
import { AIR_JAM_CLI_VERSION } from "./version";

const normalizeRuntimeCliArgv = (argv: string[]) =>
  argv.filter((value) => value !== "--");

const resolveActionOptions = <T extends OptionValues>(value: unknown): T => {
  if (
    value &&
    typeof value === "object" &&
    "opts" in value &&
    typeof (value as { opts?: unknown }).opts === "function"
  ) {
    return (value as Command).opts<T>();
  }

  return value as T;
};

const printReleaseIssues = (issues: AirJamLocalReleaseIssue[]) => {
  for (const issue of issues) {
    const color = issue.severity === "error" ? kleur.red : kleur.yellow;
    const prefix = issue.severity === "error" ? "error" : "warning";
    console.log(color(`- ${prefix}: ${issue.message}`));
    if (issue.path) {
      console.log(kleur.dim(`  path: ${issue.path}`));
    }
  }
};

const printReleaseDoctor = async ({
  dir,
  distDir,
}: {
  dir?: string;
  distDir?: string;
}) => {
  const doctor = await inspectLocalRelease({
    cwd: path.resolve(dir || process.cwd()),
    distDir,
  });

  console.log(
    doctor.canBundle
      ? kleur.green("\n✓ Hosted release doctor passed\n")
      : kleur.red("\n✗ Hosted release doctor failed\n"),
  );
  console.log(`Project: ${kleur.cyan(doctor.projectDir)}`);
  console.log(`Dist: ${kleur.cyan(doctor.distDir)}`);
  console.log(
    `Build script: ${doctor.buildScript ? kleur.cyan("present") : kleur.red("missing")}`,
  );
  console.log(
    `Metadata export: ${doctor.gameSlug ? kleur.cyan("present") : kleur.yellow("missing")}`,
  );
  console.log(
    `Hosted contract: ${kleur.dim(
      `${doctor.hostedContract.hostPath} (host), ${doctor.hostedContract.controllerPath} (controller), ${doctor.hostedContract.manifestPath} manifest`,
    )}`,
  );

  if (doctor.issues.length > 0) {
    console.log("");
    printReleaseIssues(doctor.issues);
  }

  if (!doctor.canBundle) {
    process.exitCode = 1;
  }
};

const runReleaseBundleCommand = async ({
  dir,
  distDir,
  out,
  skipBuild = false,
}: {
  dir?: string;
  distDir?: string;
  out?: string;
  skipBuild?: boolean;
}) => {
  const result = await bundleLocalRelease({
    cwd: path.resolve(dir || process.cwd()),
    distDir,
    out,
    skipBuild,
  });

  if (result.buildResult?.stdout.trim()) {
    console.log(result.buildResult.stdout.trimEnd());
  }
  if (result.buildResult?.stderr.trim()) {
    console.error(result.buildResult.stderr.trimEnd());
  }

  console.log(kleur.green("\n✓ Hosted release bundle created\n"));
  console.log(`Artifact: ${kleur.cyan(result.outputFile)}`);
  console.log(
    kleur.dim(
      `Hosted contract: / (host), /controller (controller), .airjam/release-manifest.json manifest`,
    ),
  );
  console.log(
    kleur.dim(
      `Validated ${result.validation.fileCount} files (${result.validation.extractedSizeBytes} bytes extracted)`,
    ),
  );
};

const runReleaseValidateCommand = async ({
  dir,
  distDir,
  bundle,
  skipBuild = false,
}: {
  dir?: string;
  distDir?: string;
  bundle?: string;
  skipBuild?: boolean;
}) => {
  const validation = await validateLocalRelease({
    cwd: path.resolve(dir || process.cwd()),
    distDir,
    bundlePath: bundle,
    skipBuild,
  });

  console.log(
    validation.ok
      ? kleur.green("\n✓ Hosted release validation passed\n")
      : kleur.red("\n✗ Hosted release validation failed\n"),
  );

  if (validation.source.kind === "bundle") {
    console.log(`Bundle: ${kleur.cyan(validation.source.bundlePath)}`);
  } else {
    console.log(`Project: ${kleur.cyan(validation.source.projectDir)}`);
    console.log(`Dist: ${kleur.cyan(validation.source.distDir)}`);
  }

  console.log(
    kleur.dim(
      `Validated ${validation.fileCount} files (${validation.extractedSizeBytes} bytes extracted)`,
    ),
  );

  if (validation.issues.length > 0) {
    console.log("");
    printReleaseIssues(validation.issues);
  }

  if (!validation.ok) {
    process.exitCode = 1;
  }
};

const runReleaseListCommand = async ({
  platformUrl,
  game,
}: {
  platformUrl?: string;
  game?: string;
}) => {
  if (game?.trim()) {
    const result = await listPlatformReleases({
      platformUrl,
      slugOrId: game.trim(),
    });

    console.log(
      kleur.green(
        `\n✓ Hosted releases for ${result.game.name}${result.game.slug ? ` (${result.game.slug})` : ""}\n`,
      ),
    );

    if (result.releases.length === 0) {
      console.log(kleur.dim("No hosted releases found."));
      return;
    }

    for (const release of result.releases) {
      console.log(
        `${kleur.cyan(release.id)}  ${kleur.yellow(release.status)}  ${release.versionLabel ?? "(untitled)"}  ${kleur.dim(release.createdAt)}  ${kleur.cyan(release.playUrl)}`,
      );
    }

    return;
  }

  const result = await listPlatformReleaseTargets({ platformUrl });
  console.log(kleur.green("\n✓ Hosted release targets\n"));

  if (result.games.length === 0) {
    console.log(kleur.dim("No owned hosted games found."));
    return;
  }

  for (const ownedGame of result.games) {
    console.log(
      `${kleur.cyan(ownedGame.id)}  ${ownedGame.slug ? kleur.yellow(ownedGame.slug) : kleur.dim("(no slug)")}  ${ownedGame.name}`,
    );
  }
};

const formatArcadeListing = ({
  status,
  reason,
}: PlatformMachineOwnedGameSummary["arcadeListing"]) => {
  const labels = {
    not_requested: "Not requested",
    awaiting_approval: "Waiting for approval",
    approved: "Listed in Arcade",
    rejected: "Not approved",
  };
  return status === "rejected" && reason
    ? `${labels[status]}: ${reason}`
    : labels[status];
};

const printHostedGame = ({
  game,
  heading,
}: {
  game: PlatformMachineOwnedGameSummary;
  heading: string;
}) => {
  console.log(kleur.green(`\n✓ ${heading}\n`));
  console.log(`ID: ${kleur.cyan(game.id)}`);
  console.log(`Name: ${kleur.cyan(game.name)}`);
  console.log(`Slug: ${kleur.cyan(game.slug ?? "(none)")}`);
  console.log(`Arcade visibility: ${kleur.cyan(game.arcadeVisibility)}`);
  console.log(
    `Arcade listing: ${kleur.cyan(formatArcadeListing(game.arcadeListing))}`,
  );
  console.log(`Description: ${kleur.cyan(game.description ?? "(none)")}`);
  console.log(`Preview URL: ${kleur.cyan(game.url ?? "(none)")}`);
  console.log(`Source URL: ${kleur.cyan(game.sourceUrl ?? "(none)")}`);
  console.log(`Template ID: ${kleur.cyan(game.templateId ?? "(none)")}`);
  console.log(`Created: ${kleur.cyan(game.createdAt)}`);
  console.log(`Updated: ${kleur.cyan(game.updatedAt)}`);
};

const resolveCreateGameInput = async ({
  dir,
  name,
  slug,
  description,
  previewUrl,
  sourceUrl,
  templateId,
  arcadeVisibility,
}: {
  dir?: string;
  name?: string;
  slug?: string;
  description?: string;
  previewUrl?: string;
  sourceUrl?: string;
  templateId?: string;
  arcadeVisibility?: "hidden" | "listed";
}) => {
  const localDefaults = dir
    ? await readLocalHostedGameDefaults({
        cwd: path.resolve(dir),
      })
    : null;

  const resolvedName =
    name?.trim() ||
    localDefaults?.metadata.name ||
    localDefaults?.template.name ||
    null;
  if (!resolvedName) {
    throw new Error(
      "Game name is required. Pass --name or point --dir at a game with declared metadata.",
    );
  }

  const resolvedSlug = slug?.trim() || localDefaults?.metadata.slug;
  const resolvedDescription =
    description !== undefined
      ? description.trim() || undefined
      : localDefaults?.metadata.description ||
        localDefaults?.template.description;
  const resolvedSourceUrl = sourceUrl?.trim() || localDefaults?.sourceUrl;
  const resolvedTemplateId = templateId?.trim() || localDefaults?.template.id;

  return {
    input: {
      name: resolvedName,
      ...(resolvedSlug ? { slug: resolvedSlug } : {}),
      ...(resolvedDescription ? { description: resolvedDescription } : {}),
      ...(previewUrl?.trim() ? { url: previewUrl.trim() } : {}),
      ...(resolvedSourceUrl ? { sourceUrl: resolvedSourceUrl } : {}),
      ...(resolvedTemplateId ? { templateId: resolvedTemplateId } : {}),
      ...(arcadeVisibility ? { arcadeVisibility } : {}),
    },
    localDefaults,
  };
};

const runGameListCommand = async ({
  platformUrl,
  json,
}: {
  platformUrl?: string;
  json?: boolean;
}) => {
  const result = await listPlatformGames({ platformUrl });
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  console.log(kleur.green("\n✓ Hosted games\n"));

  if (result.games.length === 0) {
    console.log(kleur.dim("No owned hosted games found."));
    return;
  }

  for (const game of result.games) {
    console.log(
      `${kleur.cyan(game.id)}  ${game.slug ? kleur.yellow(game.slug) : kleur.dim("(no slug)")}  ${game.name}  ${kleur.dim(game.arcadeVisibility)}  ${formatArcadeListing(game.arcadeListing)}`,
    );
  }
};

const runGameInspectCommand = async ({
  platformUrl,
  game,
  json,
}: {
  platformUrl?: string;
  game: string;
  json?: boolean;
}) => {
  const result = await inspectPlatformGame({
    platformUrl,
    slugOrId: game,
  });

  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  printHostedGame({
    game: result.game,
    heading: "Hosted game",
  });
};

const runGameCreateCommand = async ({
  platformUrl,
  dir,
  name,
  slug,
  description,
  previewUrl,
  sourceUrl,
  templateId,
  arcadeVisibility,
}: {
  platformUrl?: string;
  dir?: string;
  name?: string;
  slug?: string;
  description?: string;
  previewUrl?: string;
  sourceUrl?: string;
  templateId?: string;
  arcadeVisibility?: "hidden" | "listed";
}) => {
  const { input } = await resolveCreateGameInput({
    dir,
    name,
    slug,
    description,
    previewUrl,
    sourceUrl,
    templateId,
    arcadeVisibility,
  });

  const result = await createPlatformGame({
    platformUrl,
    input,
  });

  printHostedGame({
    game: result.game,
    heading: "Hosted game created",
  });
};

const resolveUpdateGamePatch = ({
  name,
  slug,
  description,
  clearDescription = false,
  previewUrl,
  clearPreviewUrl = false,
  sourceUrl,
  clearSourceUrl = false,
  templateId,
  clearTemplateId = false,
  arcadeVisibility,
}: {
  name?: string;
  slug?: string;
  description?: string;
  clearDescription?: boolean;
  previewUrl?: string;
  clearPreviewUrl?: boolean;
  sourceUrl?: string;
  clearSourceUrl?: boolean;
  templateId?: string;
  clearTemplateId?: boolean;
  arcadeVisibility?: "hidden" | "listed";
}) => {
  if (description !== undefined && clearDescription) {
    throw new Error(
      "Use either --description or --clear-description, not both.",
    );
  }
  if (previewUrl !== undefined && clearPreviewUrl) {
    throw new Error(
      "Use either --preview-url or --clear-preview-url, not both.",
    );
  }
  if (sourceUrl !== undefined && clearSourceUrl) {
    throw new Error("Use either --source-url or --clear-source-url, not both.");
  }
  if (templateId !== undefined && clearTemplateId) {
    throw new Error(
      "Use either --template-id or --clear-template-id, not both.",
    );
  }

  const patch = {
    ...(name?.trim() ? { name: name.trim() } : {}),
    ...(slug?.trim() ? { slug: slug.trim() } : {}),
    ...(description !== undefined
      ? { description: description.trim() || null }
      : clearDescription
        ? { description: null }
        : {}),
    ...(previewUrl !== undefined
      ? { url: previewUrl.trim() || null }
      : clearPreviewUrl
        ? { url: null }
        : {}),
    ...(sourceUrl !== undefined
      ? { sourceUrl: sourceUrl.trim() || null }
      : clearSourceUrl
        ? { sourceUrl: null }
        : {}),
    ...(templateId !== undefined
      ? { templateId: templateId.trim() || null }
      : clearTemplateId
        ? { templateId: null }
        : {}),
    ...(arcadeVisibility ? { arcadeVisibility } : {}),
  };

  if (Object.keys(patch).length === 0) {
    throw new Error("No hosted game changes were provided.");
  }

  return patch;
};

const runGameUpdateCommand = async ({
  platformUrl,
  game,
  name,
  slug,
  description,
  clearDescription,
  previewUrl,
  clearPreviewUrl,
  sourceUrl,
  clearSourceUrl,
  templateId,
  clearTemplateId,
  arcadeVisibility,
}: {
  platformUrl?: string;
  game: string;
  name?: string;
  slug?: string;
  description?: string;
  clearDescription?: boolean;
  previewUrl?: string;
  clearPreviewUrl?: boolean;
  sourceUrl?: string;
  clearSourceUrl?: boolean;
  templateId?: string;
  clearTemplateId?: boolean;
  arcadeVisibility?: "hidden" | "listed";
}) => {
  const result = await updatePlatformGame({
    platformUrl,
    slugOrId: game,
    input: resolveUpdateGamePatch({
      name,
      slug,
      description,
      clearDescription,
      previewUrl,
      clearPreviewUrl,
      sourceUrl,
      clearSourceUrl,
      templateId,
      clearTemplateId,
      arcadeVisibility,
    }),
  });

  printHostedGame({
    game: result.game,
    heading: "Hosted game updated",
  });
};

const runReleaseInspectCommand = async ({
  platformUrl,
  releaseId,
}: {
  platformUrl?: string;
  releaseId: string;
}) => {
  const result = await inspectPlatformRelease({
    platformUrl,
    releaseId,
  });
  const release = result.release;

  console.log(kleur.green("\n✓ Hosted release\n"));
  console.log(`Release: ${kleur.cyan(release.id)}`);
  console.log(`Game: ${kleur.cyan(release.game.name)}`);
  console.log(`Status: ${kleur.cyan(release.status)}`);
  console.log(`Version: ${kleur.cyan(release.versionLabel ?? "(untitled)")}`);
  console.log(`Created: ${kleur.cyan(release.createdAt)}`);
  console.log(`Play URL: ${kleur.cyan(release.playUrl)}`);
  if (release.hostUrl) {
    console.log(`Host URL: ${kleur.cyan(release.hostUrl)}`);
  }
  if (release.controllerUrl) {
    console.log(`Controller URL: ${kleur.cyan(release.controllerUrl)}`);
  }
  const formatGeneration = (generation: (typeof release.generations)[number]) =>
    `${kleur.cyan(generation.id)} (#${generation.sequence}, ${kleur.yellow(generation.status)})`;
  console.log(
    `Candidate generation: ${release.candidateGeneration ? formatGeneration(release.candidateGeneration) : kleur.dim("none")}`,
  );
  console.log(
    `Promoted generation: ${release.promotedGeneration ? formatGeneration(release.promotedGeneration) : kleur.dim("none")}`,
  );
  if (release.generations.length > 0) {
    console.log("");
    console.log(kleur.dim("Generation history:"));
    for (const generation of release.generations) {
      const observedSize = generation.observedSizeBytes
        ? `, ${generation.observedSizeBytes} bytes observed`
        : "";
      console.log(
        `- ${formatGeneration(generation)}: ${generation.originalFilename} (${generation.declaredSizeBytes} bytes declared${observedSize})`,
      );
    }
  }
  if (release.checks.length > 0) {
    console.log("");
    console.log(kleur.dim("Checks:"));
    for (const check of release.checks) {
      console.log(
        `- ${check.kind}: ${check.status} [generation ${check.generationId}]${check.summary ? ` (${check.summary})` : ""}`,
      );
    }
  }
};

const runReleaseSubmitCommand = async ({
  platformUrl,
  game,
  versionLabel,
  dir,
  distDir,
  bundle,
  skipBuild = false,
  waitForProcessing = false,
  processingTimeoutSeconds,
  publish = false,
}: {
  platformUrl?: string;
  game: string;
  versionLabel?: string;
  dir?: string;
  distDir?: string;
  bundle?: string;
  skipBuild?: boolean;
  waitForProcessing?: boolean;
  processingTimeoutSeconds?: number;
  publish?: boolean;
}) => {
  const resolvedCwd = path.resolve(dir || process.cwd());
  if (
    processingTimeoutSeconds !== undefined &&
    (!Number.isSafeInteger(processingTimeoutSeconds) ||
      processingTimeoutSeconds < 1)
  ) {
    throw new Error("--processing-timeout must be a positive integer.");
  }
  let result;

  try {
    result = await submitPlatformRelease({
      platformUrl,
      slugOrId: game,
      versionLabel,
      cwd: resolvedCwd,
      distDir,
      bundlePath: bundle,
      skipBuild,
      waitForProcessing,
      ...(processingTimeoutSeconds === undefined
        ? {}
        : { processingTimeoutMs: processingTimeoutSeconds * 1_000 }),
      publish,
    });
  } catch (error) {
    if (error instanceof AirJamPlatformApiError && error.code === "not_found") {
      let createHint =
        'Run `airjam game create --name "Your Game" --slug your-game` first.';

      try {
        const localDefaults = await readLocalHostedGameDefaults({
          cwd: resolvedCwd,
        });
        const hintedSlug = localDefaults.metadata.slug ?? game;
        createHint = `Run \`airjam game create --dir ${resolvedCwd}${platformUrl ? ` --platform-url ${platformUrl}` : ""}\` to register this local game first, then retry with \`--game ${hintedSlug}\`.`;
      } catch {
        // Best-effort hint only.
      }

      throw new Error(`No owned hosted game matched "${game}". ${createHint}`);
    }

    throw error;
  }

  console.log(kleur.green("\n✓ Hosted release submitted\n"));
  console.log(`Bundle: ${kleur.cyan(result.bundlePath)}`);
  console.log(`Draft: ${kleur.cyan(result.createdRelease.id)}`);
  console.log(
    `Created generation: ${kleur.cyan(result.createdGeneration.id)} (#${result.createdGeneration.sequence})`,
  );
  console.log(
    `Submitted generation: ${kleur.cyan(result.submittedGeneration.id)} (${kleur.yellow(result.submittedGeneration.status)})`,
  );
  console.log(
    `Processing job: ${kleur.cyan(result.processingJob.id)} (${kleur.yellow(result.processingJob.status)})`,
  );
  console.log(
    `Release status: ${kleur.yellow(result.submittedRelease.status)}`,
  );
  if (result.processedRelease) {
    console.log(
      `Processing complete: ${kleur.cyan(result.processedRelease.id)} (${kleur.yellow(result.processedRelease.status)})`,
    );
  } else {
    console.log(
      kleur.dim(
        `Inspect with: airjam release inspect --release ${result.submittedRelease.id}`,
      ),
    );
  }
  if (result.publishedRelease) {
    console.log(
      `Published: ${kleur.cyan(result.publishedRelease.id)} (${kleur.yellow(result.publishedRelease.status)})`,
    );
  }
};

const runReleaseUploadCommand = async ({
  platformUrl,
  releaseId,
  dir,
  bundle,
}: {
  platformUrl?: string;
  releaseId: string;
  dir?: string;
  bundle: string;
}) => {
  const result = await uploadPlatformReleaseGeneration({
    platformUrl,
    releaseId,
    cwd: path.resolve(dir || process.cwd()),
    bundlePath: bundle,
  });

  console.log(kleur.green("\n✓ Hosted release generation uploaded\n"));
  console.log(`Bundle: ${kleur.cyan(result.bundlePath)}`);
  console.log(`Release: ${kleur.cyan(result.release.id)}`);
  console.log(
    `Generation: ${kleur.cyan(result.generation.id)} (#${result.generation.sequence}, ${kleur.yellow(result.generation.status)})`,
  );
  console.log(
    kleur.dim(
      `Resume with: airjam release finalize --release ${result.release.id} --generation ${result.generation.id}`,
    ),
  );
};

const runReleaseFinalizeCommand = async ({
  platformUrl,
  releaseId,
  generationId,
}: {
  platformUrl?: string;
  releaseId: string;
  generationId: string;
}) => {
  const result = await finalizePlatformReleaseGeneration({
    platformUrl,
    releaseId,
    generationId,
  });

  console.log(kleur.green("\n✓ Hosted release processing queued\n"));
  console.log(`Release: ${kleur.cyan(result.release.id)}`);
  console.log(`Release status: ${kleur.yellow(result.release.status)}`);
  console.log(
    `Generation: ${kleur.cyan(result.generation.id)} (${kleur.yellow(result.generation.status)})`,
  );
  console.log(
    `Processing job: ${kleur.cyan(result.job.id)} (${kleur.yellow(result.job.status)})`,
  );
  console.log(
    kleur.dim(
      `Inspect with: airjam release inspect --release ${result.release.id}`,
    ),
  );
};

const runReleaseExportCommand = async ({
  platformUrl,
  releaseId,
  generationId,
  dir,
  out,
}: {
  platformUrl?: string;
  releaseId: string;
  generationId: string;
  dir?: string;
  out?: string;
}) => {
  const result = await exportPlatformReleaseGeneration({
    platformUrl,
    releaseId,
    generationId,
    cwd: path.resolve(dir || process.cwd()),
    out,
  });

  console.log(kleur.green("\n✓ Hosted release generation exported\n"));
  console.log(`Release: ${kleur.cyan(releaseId)}`);
  console.log(
    `Generation: ${kleur.cyan(result.generation.id)} (#${result.generation.sequence})`,
  );
  console.log(`Archive: ${kleur.cyan(result.outputFile)}`);
  console.log(`Size: ${kleur.cyan(`${result.sizeBytes} bytes`)}`);
};

const runReleasePublishCommand = async ({
  platformUrl,
  releaseId,
}: {
  platformUrl?: string;
  releaseId: string;
}) => {
  const result = await publishPlatformRelease({
    platformUrl,
    releaseId,
  });

  console.log(kleur.green("\n✓ Hosted release published\n"));
  console.log(`Release: ${kleur.cyan(result.release.id)}`);
  console.log(`Status: ${kleur.cyan(result.release.status)}`);
  console.log(`Play URL: ${kleur.cyan(result.release.playUrl)}`);
  if (result.release.hostUrl) {
    console.log(`Host URL: ${kleur.cyan(result.release.hostUrl)}`);
  }
};

const runAuthLoginCommand = async ({
  platformUrl,
  clientName,
}: {
  platformUrl?: string;
  clientName?: string;
}) => {
  console.log(kleur.cyan("\nStarting Air Jam platform login...\n"));

  let result: Awaited<ReturnType<typeof loginPlatformWithDeviceFlow>>;
  try {
    result = await loginPlatformWithDeviceFlow({
      platformUrl,
      clientName,
      onPrompt: async (authorization) => {
        console.log(
          `Verification URL: ${kleur.cyan(authorization.verificationUrl)}`,
        );
        console.log(`Approval code: ${kleur.cyan(authorization.userCode)}`);
        console.log(
          kleur.dim(
            "Sign in on the dashboard, approve the CLI request, and this command will finish automatically.\n",
          ),
        );
      },
    });
  } catch (error) {
    if (
      error instanceof AirJamPlatformApiError &&
      error.code === "access_denied"
    ) {
      console.error(
        kleur.yellow(
          "\nSign-in was cancelled in the browser. Nothing was signed in.\n",
        ),
      );
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  console.log(kleur.green("\n✓ Logged in to the Air Jam platform\n"));
  console.log(`Platform: ${kleur.cyan(result.authenticated.platformBaseUrl)}`);
  console.log(`User: ${kleur.cyan(result.authenticated.user.name)}`);
  console.log(`Email: ${kleur.cyan(result.authenticated.user.email)}`);
  console.log(
    `Session file: ${kleur.dim(getPlatformAuthStoragePath(result.storedSession.platformBaseUrl))}`,
  );
};

const runAuthWhoAmICommand = async ({
  platformUrl,
  json,
  all,
}: {
  platformUrl?: string;
  json?: boolean;
  all?: boolean;
}) => {
  if (all) {
    console.log(
      JSON.stringify(await listStoredPlatformMachineAuthStatuses(), null, 2),
    );
    return;
  }
  const profile = await getPlatformMachineProfile({ platformUrl });
  if (json) {
    console.log(JSON.stringify(profile, null, 2));
    return;
  }
  console.log(kleur.green("\n✓ Air Jam platform session is valid\n"));
  console.log(`Platform: ${kleur.cyan(profile.platformBaseUrl)}`);
  console.log(`User: ${kleur.cyan(profile.user.name)}`);
  console.log(`Email: ${kleur.cyan(profile.user.email)}`);
  console.log(`Role: ${kleur.cyan(profile.user.role)}`);
  console.log(`Expires: ${kleur.cyan(profile.session.expiresAt)}`);
  console.log(
    `Session file: ${kleur.dim(getPlatformAuthStoragePath(profile.platformBaseUrl))}`,
  );
};

const runAuthLogoutCommand = async ({
  platformUrl,
}: {
  platformUrl?: string;
}) => {
  platformUrl = (await resolvePlatformTarget(platformUrl)) ?? undefined;
  let storedSession;
  try {
    storedSession = await readStoredPlatformMachineSession(platformUrl);
  } catch (error) {
    if (!(error instanceof AirJamStoredPlatformSessionError)) throw error;
    await clearStoredPlatformMachineSession(platformUrl);
    console.log(
      kleur.yellow(
        "Removed an unreadable local Air Jam session. Its remote token could not be revoked.",
      ),
    );
    return;
  }
  if (!storedSession) {
    console.log(kleur.yellow("No stored Air Jam platform session was found."));
    return;
  }

  await logoutPlatformMachineSession({ platformUrl });
  console.log(kleur.green("\n✓ Logged out of the Air Jam platform\n"));
};

const buildProgram = () => {
  const program = new Command();

  program
    .name("airjam")
    .description("Operate Air Jam game projects")
    .version(AIR_JAM_CLI_VERSION)
    .action(() => {
      program.outputHelp();
    });

  const documentationCommand = program
    .command("docs")
    .description("Read the installed public creator documentation");
  documentationCommand
    .command("list")
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (options: { json: boolean }) => {
      const snapshot = await readDocumentationSnapshot();
      const documents = snapshot.documents.map(
        ({ content: _content, ...document }) => document,
      );
      if (options.json)
        process.stdout.write(
          `${JSON.stringify({ ...snapshot, documents }, null, 2)}\n`,
        );
      else
        for (const document of documents)
          console.log(`${document.page.href}: ${document.page.title}`);
    });
  documentationCommand
    .command("read <slug>")
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (slug: string, options: { json: boolean }) => {
      const snapshot = await readDocumentationSnapshot();
      const document = snapshot.documents.find(
        (entry) => entry.page.href === `/docs/${slug}`,
      );
      if (!document)
        throw new Error(
          `Unknown documentation page: ${slug}. Use "airjam docs list".`,
        );
      process.stdout.write(
        options.json
          ? `${JSON.stringify({ packageVersion: snapshot.packageVersion, document }, null, 2)}\n`
          : document.content,
      );
    });

  const aiPackCommand = program
    .command("ai-pack")
    .description("Inspect or update provenance-backed AI pack assets");

  aiPackCommand
    .command("status")
    .description("Show AI pack status for a project")
    .option("--dir <path>", "Project directory to inspect")
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (options: unknown) => {
      await runAiPackStatus(
        resolveActionOptions<{
          dir?: string;
          json?: boolean;
        }>(options),
      );
    });

  aiPackCommand
    .command("diff")
    .description("Show AI pack file differences for a project")
    .option("--dir <path>", "Project directory to inspect")
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (options: unknown) => {
      await runAiPackDiff(
        resolveActionOptions<{
          dir?: string;
          json?: boolean;
        }>(options),
      );
    });

  aiPackCommand
    .command("update")
    .description("Update managed AI pack assets for a project")
    .option("--dir <path>", "Project directory to inspect")
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (options: unknown) => {
      await runAiPackUpdate(
        resolveActionOptions<{
          dir?: string;
          json?: boolean;
        }>(options),
      );
    });

  aiPackCommand
    .command("repair")
    .description("Restore same-version managed files from the installed CLI")
    .option("--dir <path>", "Project directory to repair")
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (options: unknown) => {
      await runAiPackRepair(
        resolveActionOptions<{
          dir?: string;
          json?: boolean;
        }>(options),
      );
    });

  aiPackCommand.action(() => {
    aiPackCommand.outputHelp();
  });

  program
    .command("evaluate")
    .description(
      "Run the complete game evaluation: typecheck, lint, tests, and production build",
    )
    .option("--dir <path>", "Project directory to evaluate")
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{ dir?: string }>(options);
      const result = await runCompleteEvaluation({ cwd: input.dir });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (result.status !== "passed") {
        process.exitCode = 1;
      }
    });

  const gameCommand = program
    .command("game")
    .description("Manage hosted games and local game source");

  gameCommand
    .command("list")
    .description("List owned hosted games")
    .option("--json", "Print one machine-readable JSON document", false)
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      await runGameListCommand(
        resolveActionOptions<{
          platformUrl?: string;
          json?: boolean;
        }>(options),
      );
    });

  gameCommand
    .command("inspect")
    .description("Inspect one owned hosted game")
    .option("--json", "Print one machine-readable JSON document", false)
    .requiredOption("--game <slug-or-id>", "Owned hosted game slug or ID")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        json?: boolean;
        game: string;
      }>(options);

      await runGameInspectCommand({
        platformUrl: resolved.platformUrl,
        game: resolved.game,
        json: resolved.json,
      });
    });

  gameCommand
    .command("create")
    .description("Create a hosted game record for release publishing")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .option(
      "--dir <path>",
      "Local game project directory for metadata defaults",
    )
    .option("--name <name>", "Hosted game display name")
    .option("--slug <slug>", "Hosted game slug")
    .option("--description <text>", "Catalog description/tagline")
    .option("--preview-url <url>", "Private creator preview URL")
    .option("--source-url <url>", "Source repository URL")
    .option("--template-id <id>", "Template ID shown for developer actions")
    .option(
      "--arcade-visibility <visibility>",
      "Initial arcade visibility (hidden or listed)",
    )
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        dir?: string;
        name?: string;
        slug?: string;
        description?: string;
        previewUrl?: string;
        sourceUrl?: string;
        templateId?: string;
        arcadeVisibility?: "hidden" | "listed";
      }>(options);

      await runGameCreateCommand({
        platformUrl: resolved.platformUrl,
        dir: resolved.dir,
        name: resolved.name,
        slug: resolved.slug,
        description: resolved.description,
        previewUrl: resolved.previewUrl,
        sourceUrl: resolved.sourceUrl,
        templateId: resolved.templateId,
        arcadeVisibility: resolved.arcadeVisibility,
      });
    });

  gameCommand
    .command("update")
    .description("Update core hosted game metadata")
    .requiredOption("--game <slug-or-id>", "Owned hosted game slug or ID")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .option("--name <name>", "Hosted game display name")
    .option("--slug <slug>", "Hosted game slug")
    .option("--description <text>", "Catalog description/tagline")
    .option("--clear-description", "Clear the catalog description", false)
    .option("--preview-url <url>", "Private creator preview URL")
    .option("--clear-preview-url", "Clear the private preview URL", false)
    .option("--source-url <url>", "Source repository URL")
    .option("--clear-source-url", "Clear the source repository URL", false)
    .option("--template-id <id>", "Template ID shown for developer actions")
    .option("--clear-template-id", "Clear the template ID", false)
    .option(
      "--arcade-visibility <visibility>",
      "Arcade visibility (hidden or listed)",
    )
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        game: string;
        name?: string;
        slug?: string;
        description?: string;
        clearDescription?: boolean;
        previewUrl?: string;
        clearPreviewUrl?: boolean;
        sourceUrl?: string;
        clearSourceUrl?: boolean;
        templateId?: string;
        clearTemplateId?: boolean;
        arcadeVisibility?: "hidden" | "listed";
      }>(options);

      await runGameUpdateCommand({
        platformUrl: resolved.platformUrl,
        game: resolved.game,
        name: resolved.name,
        slug: resolved.slug,
        description: resolved.description,
        clearDescription: resolved.clearDescription,
        previewUrl: resolved.previewUrl,
        clearPreviewUrl: resolved.clearPreviewUrl,
        sourceUrl: resolved.sourceUrl,
        clearSourceUrl: resolved.clearSourceUrl,
        templateId: resolved.templateId,
        clearTemplateId: resolved.clearTemplateId,
        arcadeVisibility: resolved.arcadeVisibility,
      });
    });

  registerGameSettingsCommand(gameCommand);
  registerGameAppIdCommands(gameCommand);
  registerGameAnalyticsCommand(gameCommand);
  registerGameMediaCommands(gameCommand);

  gameCommand.action(() => {
    gameCommand.outputHelp();
  });

  const releaseCommand = program
    .command("release")
    .description("Work with hosted release bundles");

  releaseCommand
    .command("doctor")
    .description(
      "Inspect whether a project is ready for hosted release bundling",
    )
    .option("--dir <path>", "Project directory to inspect")
    .option("--dist-dir <path>", "Built static output directory")
    .action(async (options: unknown) => {
      await printReleaseDoctor(
        resolveActionOptions<{
          dir?: string;
          distDir?: string;
        }>(options),
      );
    });

  releaseCommand
    .command("bundle")
    .description("Create a hosted release zip from a built game project")
    .option("--dir <path>", "Project directory to bundle")
    .option("--dist-dir <path>", "Built static output directory")
    .option("--out <path>", "Output zip file path")
    .option(
      "--skip-build",
      "Reuse the existing dist directory without building",
      false,
    )
    .action(async (options: unknown) => {
      await runReleaseBundleCommand(
        resolveActionOptions<{
          dir?: string;
          distDir?: string;
          out?: string;
          skipBuild?: boolean;
        }>(options),
      );
    });

  releaseCommand
    .command("validate")
    .description(
      "Validate hosted release inputs or an existing hosted release zip",
    )
    .option("--dir <path>", "Project directory to inspect")
    .option("--dist-dir <path>", "Built static output directory")
    .option("--bundle <path>", "Existing hosted release zip to validate")
    .option(
      "--skip-build",
      "Reuse the existing dist directory without building",
      false,
    )
    .action(async (options: unknown) => {
      await runReleaseValidateCommand(
        resolveActionOptions<{
          dir?: string;
          distDir?: string;
          bundle?: string;
          skipBuild?: boolean;
        }>(options),
      );
    });

  releaseCommand
    .command("list")
    .description("List owned hosted games or releases for one hosted game")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .option("--game <slug-or-id>", "List releases for one owned hosted game")
    .action(async (options: unknown) => {
      await runReleaseListCommand(
        resolveActionOptions<{
          platformUrl?: string;
          game?: string;
        }>(options),
      );
    });

  releaseCommand
    .command("inspect")
    .description("Inspect one hosted release from the Air Jam platform")
    .requiredOption("--release <id>", "Hosted release ID to inspect")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        release: string;
      }>(options);
      await runReleaseInspectCommand({
        platformUrl: resolved.platformUrl,
        releaseId: resolved.release,
      });
    });

  releaseCommand
    .command("submit")
    .description("Bundle a game and submit it as a hosted release draft")
    .requiredOption("--game <slug-or-id>", "Owned hosted game slug or ID")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .option("--version-label <label>", "Optional hosted release version label")
    .option("--dir <path>", "Project directory to bundle")
    .option("--dist-dir <path>", "Built static output directory")
    .option("--bundle <path>", "Existing hosted release zip to submit")
    .option(
      "--skip-build",
      "Reuse the existing dist directory without building",
      false,
    )
    .option(
      "--wait",
      "Wait for durable processing to reach a terminal generation state",
      false,
    )
    .option(
      "--processing-timeout <seconds>",
      "Maximum processing wait; the durable job continues after a timeout",
      (value) => Number(value),
    )
    .option(
      "--publish",
      "Wait for successful processing and publish the ready release",
      false,
    )
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        game: string;
        versionLabel?: string;
        dir?: string;
        distDir?: string;
        bundle?: string;
        skipBuild?: boolean;
        wait?: boolean;
        processingTimeout?: number;
        publish?: boolean;
      }>(options);

      await runReleaseSubmitCommand({
        platformUrl: resolved.platformUrl,
        game: resolved.game,
        versionLabel: resolved.versionLabel,
        dir: resolved.dir,
        distDir: resolved.distDir,
        bundle: resolved.bundle,
        skipBuild: resolved.skipBuild,
        waitForProcessing: resolved.wait,
        processingTimeoutSeconds: resolved.processingTimeout,
        publish: resolved.publish,
      });
    });

  releaseCommand
    .command("upload")
    .description("Upload a bundle as a new immutable generation")
    .requiredOption("--release <id>", "Hosted release ID")
    .requiredOption("--bundle <path>", "Existing hosted release zip")
    .option("--dir <path>", "Directory used to resolve the bundle path")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        release: string;
        dir?: string;
        bundle: string;
      }>(options);
      await runReleaseUploadCommand({
        platformUrl: resolved.platformUrl,
        releaseId: resolved.release,
        dir: resolved.dir,
        bundle: resolved.bundle,
      });
    });

  releaseCommand
    .command("finalize")
    .description("Finalize one exact immutable release generation")
    .requiredOption("--release <id>", "Hosted release ID")
    .requiredOption("--generation <id>", "Immutable generation ID")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        release: string;
        generation: string;
      }>(options);
      await runReleaseFinalizeCommand({
        platformUrl: resolved.platformUrl,
        releaseId: resolved.release,
        generationId: resolved.generation,
      });
    });

  releaseCommand
    .command("publish")
    .description("Publish one ready hosted release")
    .requiredOption("--release <id>", "Hosted release ID to publish")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        release: string;
      }>(options);
      await runReleasePublishCommand({
        platformUrl: resolved.platformUrl,
        releaseId: resolved.release,
      });
    });

  releaseCommand
    .command("archive")
    .description(
      "Retire one owned hosted release so it can no longer be played",
    )
    .requiredOption("--release <id>", "Exact hosted release ID to archive")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        release: string;
      }>(options);
      const result = await archivePlatformRelease({
        platformUrl: resolved.platformUrl,
        releaseId: resolved.release,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  releaseCommand
    .command("export")
    .description("Download one exact immutable hosted release generation")
    .requiredOption("--release <id>", "Hosted release ID")
    .requiredOption("--generation <id>", "Immutable generation ID")
    .option("--dir <path>", "Directory used to resolve the output path")
    .option("--out <path>", "Output archive path; refuses to overwrite")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        platformUrl?: string;
        release: string;
        generation: string;
        dir?: string;
        out?: string;
      }>(options);
      await runReleaseExportCommand({
        platformUrl: resolved.platformUrl,
        releaseId: resolved.release,
        generationId: resolved.generation,
        dir: resolved.dir,
        out: resolved.out,
      });
    });

  releaseCommand.action(() => {
    releaseCommand.outputHelp();
  });

  const authCommand = program
    .command("auth")
    .description("Authenticate the local Air Jam CLI with the hosted platform");

  authCommand
    .command("login")
    .description("Start browser-assisted Air Jam CLI login")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .option("--client-name <name>", "Optional machine-readable client label")
    .action(async (options: unknown) => {
      await runAuthLoginCommand(
        resolveActionOptions<{
          platformUrl?: string;
          clientName?: string;
        }>(options),
      );
    });

  authCommand
    .command("whoami")
    .description("Verify the selected Air Jam platform session")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .option("--json", "Print one machine-readable JSON document", false)
    .option(
      "--all",
      "List all stored platform logins as JSON without network requests",
      false,
    )
    .action(async (options: unknown) => {
      await runAuthWhoAmICommand(
        resolveActionOptions<{
          platformUrl?: string;
          json?: boolean;
          all?: boolean;
        }>(options),
      );
    });

  authCommand
    .command("logout")
    .description("Revoke the current stored Air Jam platform session")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .action(async (options: unknown) => {
      await runAuthLogoutCommand(
        resolveActionOptions<{
          platformUrl?: string;
        }>(options),
      );
    });

  authCommand
    .command("status")
    .description("Inspect the selected local login without a network request")
    .option("--platform-url <url>", "Hosted Air Jam platform base URL")
    .option("--json", "Print one machine-readable JSON document", false)
    .option("--all", "List all stored platform logins as JSON", false)
    .action(
      async (options: {
        platformUrl?: string;
        all: boolean;
        json: boolean;
      }) => {
        if (options.all) {
          console.log(
            JSON.stringify(
              await listStoredPlatformMachineAuthStatuses(),
              null,
              2,
            ),
          );
          return;
        }
        const status = await getPlatformMachineAuthStatus(options.platformUrl);
        if (options.json) console.log(JSON.stringify(status, null, 2));
        else
          console.log(
            status.authenticated
              ? `Signed in to ${status.platformBaseUrl} as ${status.user?.email}.`
              : `No stored login${status.platformBaseUrl ? ` for ${status.platformBaseUrl}` : ""}.`,
          );
      },
    );

  registerAuthProfileCommand(authCommand);
  registerAuthSessionsCommand(authCommand);

  authCommand.action(() => {
    authCommand.outputHelp();
  });

  const mcpCommand = program
    .command("mcp")
    .description("Inspect or initialize project-local Air Jam MCP setup");

  mcpCommand
    .command("doctor")
    .description("Inspect the current project's Air Jam MCP setup")
    .option("--dir <path>", "Project directory to inspect")
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (options: unknown) => {
      await runMcpDoctor(
        resolveActionOptions<{
          dir?: string;
          json?: boolean;
        }>(options),
      );
    });

  mcpCommand
    .command("init")
    .description(
      `Add Air Jam to ${AIRJAM_PROJECT_MCP_FILE}, keeping everything else in it`,
    )
    .option("--dir <path>", "Project directory to inspect")
    .option(
      "--force",
      "Renew an existing airjam entry; every other entry stays",
      false,
    )
    .option("--json", "Print one machine-readable JSON document", false)
    .action(async (options: unknown) => {
      await runMcpInit(
        resolveActionOptions<{
          dir?: string;
          force?: boolean;
          json?: boolean;
        }>(options),
      );
    });

  mcpCommand
    .command("config")
    .description("Render a portable, Codex, or Claude Desktop MCP profile")
    .option("--dir <path>", "Project directory to inspect")
    .option(
      "--profile <profile>",
      "Profile to render (portable, codex, or claude-desktop); Codex supports CLI, IDE and app",
      "portable",
    )
    .option("--json", "Print the rendered profile metadata as JSON", false)
    .action(async (options: unknown) => {
      const resolved = resolveActionOptions<{
        dir?: string;
        profile?: "portable" | "codex" | "claude-desktop";
        json?: boolean;
      }>(options);
      await runMcpConfig(resolved);
    });

  mcpCommand.action(() => {
    mcpCommand.outputHelp();
  });

  const sessionCommand = program
    .command("session")
    .description(
      "Operate persistent semantic game sessions through stable JSON contracts",
    );

  const runCommand = sessionCommand
    .command("run")
    .description("Discover, start, inspect and stop bounded agent play runs");
  runCommand
    .command("profiles")
    .option("--dir <path>", "Project directory")
    .option("--game <id>", "Game ID in a monorepo")
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{ dir?: string; game?: string }>(
        options,
      );
      process.stdout.write(
        `${JSON.stringify(await listGameTestProfiles({ cwd: input.dir, gameId: input.game }), null, 2)}\n`,
      );
    });
  runCommand
    .command("start")
    .description(
      "Start an authored test or join the current room as a model player",
    )
    .requiredOption("--run-id <uuid>", "Stable caller-generated operation UUID")
    .option("--kind <kind>", "test or play", "test")
    .option("--profile <id>", "Authored scenario ID (test only)")
    .option("--policy <id>", "Scenario policy ID (test only)")
    .option(
      "--current",
      "Join the delegated current room; receive its private attachment through stdin",
    )
    .option(
      "--headless",
      "Play in a room with no page, on game time, as fast as the host runs",
    )
    .option("--dir <path>", "Project directory")
    .option("--game <id>", "Game ID in a monorepo")
    .option(
      "--duration-ms <ms>",
      "Maximum play time after startup (also limits simulation time when headless)",
      Number,
    )
    .option("--settings <json>", "Initial game settings JSON object")
    .option("--steps <count>", "Maximum policy decisions (test only)", Number)
    .option(
      "--seed <number>",
      "Policy random seed; a headless room also seeds the game with it",
      Number,
      0,
    )
    .option(
      "--intent <seat=text>",
      "Play intent text, or <seat=text> for each test seat",
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{
        runId: string;
        kind: string;
        profile?: string;
        policy?: string;
        dir?: string;
        game?: string;
        durationMs?: number;
        steps?: number;
        seed: number;
        settings?: string;
        current?: boolean;
        headless?: boolean;
        intent?: string[];
      }>(options);
      if (input.current && input.headless)
        throw new Error("Choose either --current or --headless.");
      if (input.kind !== "test" && input.kind !== "play")
        throw new Error("Choose --kind test or play.");
      if (
        input.kind === "play" &&
        (!input.current ||
          input.profile ||
          input.policy ||
          input.settings ||
          input.durationMs !== undefined ||
          input.steps !== undefined ||
          (input.intent?.length ?? 0) > 1)
      )
        throw new Error(
          "Play requires --current, at most one intent, and no test profile, policy, settings or budget.",
        );
      const testPolicy =
        input.kind === "test"
          ? (() => {
              if (!input.profile || !input.policy)
                throw new Error("Tests require --profile and --policy.");
              return { profileId: input.profile, policyId: input.policy };
            })()
          : undefined;
      const intents =
        input.kind === "test" && input.intent?.length
          ? Object.fromEntries(
              input.intent.map((entry) => {
                const separator = entry.indexOf("=");
                if (separator < 1)
                  throw new Error("Write each intent as <seat-id>=<text>.");
                return [entry.slice(0, separator), entry.slice(separator + 1)];
              }),
            )
          : undefined;
      let attachment;
      if (input.current) {
        if (process.stdin.isTTY)
          throw new Error(
            "Current-room play requires a private stdin attachment.",
          );
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of process.stdin) {
          const buffer = Buffer.from(chunk);
          bytes += buffer.byteLength;
          if (bytes > 16_384)
            throw new Error(
              "Current-room attachment exceeds its transfer allowance.",
            );
          chunks.push(buffer);
        }
        try {
          attachment = currentRoomAttachmentSchema.parse(
            JSON.parse(Buffer.concat(chunks).toString("utf8")),
          );
        } catch {
          throw new Error("Current-room attachment failed validation.");
        }
      }
      const result = await startGameRun(
        startGameRunSchema.parse({
          cwd: input.dir,
          runId: input.runId,
          gameId: input.game,
          seed: input.seed,
          ...(input.kind === "play"
            ? {
                kind: "play" as const,
                target: { kind: "current" as const },
                ...(input.intent?.[0] ? { intent: input.intent[0] } : {}),
              }
            : {
                kind: "test" as const,
                target: {
                  kind: input.current
                    ? ("current" as const)
                    : input.headless
                      ? ("headless" as const)
                      : ("owned" as const),
                },
                ...testPolicy,
                ...(input.settings
                  ? {
                      settings: airJamSettingsValuesSchema.parse(
                        parseJsonObject(input.settings),
                      ),
                    }
                  : {}),
                budget: {
                  durationMs: input.durationMs ?? 30_000,
                  steps: input.steps ?? 3000,
                },
                ...(intents ? { intents } : {}),
              }),
        }),
        attachment,
        (notice) => process.stderr.write(`${notice}\n`),
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });
  for (const [name, operation] of [
    ["read", readGameRun],
    ["stop", stopGameRun],
    ["cancel", cancelGameRun],
  ] as const) {
    runCommand
      .command(`${name} <run-id>`)
      .option("--dir <path>", "Project directory")
      .action(async (runId: string, options: unknown) => {
        const input = resolveActionOptions<{ dir?: string }>(options);
        process.stdout.write(
          `${JSON.stringify(await operation({ cwd: input.dir, runId }), null, 2)}\n`,
        );
      });
  }
  runCommand
    .command("replay <run-id>")
    .description(
      "Replay an ended headless run from its input log and compare where it ends",
    )
    .option("--dir <path>", "Project directory")
    .action(async (runId: string, options: unknown) => {
      const input = resolveActionOptions<{ dir?: string }>(options);
      process.stdout.write(
        `${JSON.stringify(await replayGameRun({ cwd: input.dir, runId }), null, 2)}\n`,
      );
    });
  runCommand
    .command("steer <run-id>")
    .description(
      "Change what one seat of an active run is trying to do; never sends a control",
    )
    .requiredOption("--seat <id>", "Seat to steer")
    .option("--intent <text>", "The seat's new goal in plain words")
    .option("--clear", "Remove the seat's goal")
    .option("--source <source>", "creator, agent or operator", "operator")
    .option("--dir <path>", "Project directory")
    .action(async (runId: string, options: unknown) => {
      const input = resolveActionOptions<{
        seat: string;
        intent?: string;
        clear?: boolean;
        source: "creator" | "agent" | "operator";
        dir?: string;
      }>(options);
      if (Boolean(input.clear) === (input.intent !== undefined))
        throw new Error("Give either --intent <text> or --clear.");
      process.stdout.write(
        `${JSON.stringify(
          await steerGameRun({
            cwd: input.dir,
            runId,
            seatId: input.seat,
            intent: input.clear ? null : (input.intent ?? null),
            source: input.source,
          }),
          null,
          2,
        )}\n`,
      );
    });
  runCommand
    .command("watch <run-id>")
    .description(
      "Stream live JPEG frames and producer heartbeats as NDJSON; disconnecting never stops the run",
    )
    .option("--dir <path>", "Project directory")
    .option("--surface <surface>", "host or controller:<seat-id>", "host")
    .action(async (runId: string, options: unknown) => {
      const input = resolveActionOptions<{ dir?: string; surface: string }>(
        options,
      );
      const surface = parseGameRunWatchSurface(input.surface);
      const cancellation = new AbortController();
      const writer = new GameRunWatchWriter(process.stdout);
      const stop = () => {
        writer.close();
        cancellation.abort();
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      process.stdout.on("error", stop);
      try {
        await watchGameRun(
          { cwd: input.dir, runId, surface },
          (event) => writer.send(event),
          cancellation.signal,
        );
      } catch (error) {
        if (!cancellation.signal.aborted) throw error;
      } finally {
        writer.close();
        process.off("SIGTERM", stop);
        process.off("SIGINT", stop);
        process.stdout.off("error", stop);
      }
    });
  runCommand
    .command("wait <run-id>")
    .description(
      "Wait for completion or a bounded timeout; disconnecting never stops the run",
    )
    .option("--dir <path>", "Project directory")
    .option("--timeout-ms <ms>", "Wait at most 30000 ms", Number, 25_000)
    .action(async (runId: string, options: unknown) => {
      const input = resolveActionOptions<{ dir?: string; timeoutMs: number }>(
        options,
      );
      process.stdout.write(
        `${JSON.stringify(await waitGameRun({ cwd: input.dir, runId, timeoutMs: input.timeoutMs }), null, 2)}\n`,
      );
    });
  runCommand
    .command("stop-all")
    .description(
      "Stop every active run in this project without starting an owner",
    )
    .option("--dir <path>", "Project directory")
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{ dir?: string }>(options);
      process.stdout.write(
        `${JSON.stringify(await stopAllGameRuns({ cwd: input.dir }), null, 2)}\n`,
      );
    });
  runCommand
    .command("list")
    .option("--dir <path>", "Project directory")
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{ dir?: string }>(options);
      process.stdout.write(
        `${JSON.stringify(await listGameRuns({ cwd: input.dir }), null, 2)}\n`,
      );
    });

  sessionCommand
    .command("open")
    .description("Open a persistent semantic game session")
    .option("--dir <path>", "Project directory")
    .option("--game <id>", "Game ID in a monorepo")
    .option(
      "--mode <mode>",
      "Dev mode (standalone-dev, arcade-dev, or arcade-test)",
    )
    .option("--secure", "Use secure local topology", false)
    .option("--room <id>", "Existing room ID")
    .option("--controller-url <url>", "Existing controller join URL")
    .option("--timeout-ms <ms>", "Connection timeout in milliseconds", Number)
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{
        dir?: string;
        game?: string;
        mode?: "standalone-dev" | "arcade-dev" | "arcade-test";
        secure?: boolean;
        room?: string;
        controllerUrl?: string;
        timeoutMs?: number;
      }>(options);
      const result = await openSession({
        dir: input.dir,
        gameId: input.game,
        mode: input.mode,
        secure: input.secure,
        roomId: input.room,
        controllerJoinUrl: input.controllerUrl,
        timeoutMs: input.timeoutMs,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionCommand
    .command("read")
    .description("Read runtime and semantic state from a persistent session")
    .argument("<session-id>", "Game session ID")
    .option("--dir <path>", "Project directory")
    .option("--timeout-ms <ms>", "Snapshot timeout in milliseconds", Number)
    .action(async (sessionId: string, options: unknown) => {
      const input = resolveActionOptions<{
        dir?: string;
        timeoutMs?: number;
      }>(options);
      const result = await readSession({
        dir: input.dir,
        gameSessionId: sessionId,
        timeoutMs: input.timeoutMs,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionCommand
    .command("settings-read <session-id>")
    .description("Read this host's settings values and revision")
    .option("--dir <path>", "Project directory")
    .action(async (gameSessionId: string, options: unknown) => {
      const { dir } = resolveActionOptions<{ dir?: string }>(options);
      process.stdout.write(
        `${JSON.stringify(await readGameSettings({ gameSessionId, cwd: dir }), null, 2)}\n`,
      );
    });
  sessionCommand
    .command("settings-update <session-id>")
    .description("Change live settings at an expected revision")
    .requiredOption("--patch <json>", "Settings patch JSON object")
    .requiredOption(
      "--expected-revision <number>",
      "Revision from settings-read",
      Number,
    )
    .option("--dir <path>", "Project directory")
    .action(async (gameSessionId: string, options: unknown) => {
      const input = resolveActionOptions<{
        dir?: string;
        patch: string;
        expectedRevision: number;
      }>(options);
      const parsed = gameSessionOperationSchemas["settings-update"].parse({
        gameSessionId,
        cwd: input.dir,
        patch: parseJsonObject(input.patch),
        expectedRevision: input.expectedRevision,
      });
      process.stdout.write(
        `${JSON.stringify(await updateGameSettings(parsed), null, 2)}\n`,
      );
    });

  sessionCommand
    .command("control")
    .description(
      "Send a fenced participant operation with an explicit lease and receipt",
    )
    .argument("<session-id>", "Game session ID")
    .requiredOption(
      "--command <json>",
      "JSON containing expected identity, lease and operation (input/action/release)",
    )
    .option("--dir <path>", "Project directory")
    .action(async (sessionId: string, options: unknown) => {
      const input = resolveActionOptions<{ dir?: string; command: string }>(
        options,
      );
      const result = await controlSessionParticipant({
        dir: input.dir,
        gameSessionId: sessionId,
        command: parseJsonObject(input.command),
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionCommand
    .command("input")
    .description("Send validated controller input through a persistent session")
    .argument("<session-id>", "Game session ID")
    .requiredOption("--input <json>", "Controller input JSON object")
    .option("--dir <path>", "Project directory")
    .action(async (sessionId: string, options: unknown) => {
      const input = resolveActionOptions<{ dir?: string; input: string }>(
        options,
      );
      const result = await sendSessionInput({
        dir: input.dir,
        gameSessionId: sessionId,
        input: parseJsonObject(input.input),
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionCommand
    .command("invoke")
    .description("Invoke one published semantic action")
    .argument("<session-id>", "Game session ID")
    .argument("<action-id>", "Published action ID, including its lane prefix")
    .option("--payload <json>", "JSON payload or plain string payload")
    .option("--dir <path>", "Project directory")
    .option("--timeout-ms <ms>", "Action timeout in milliseconds", Number)
    .action(async (sessionId: string, actionId: string, options: unknown) => {
      const input = resolveActionOptions<{
        dir?: string;
        payload?: string;
        timeoutMs?: number;
      }>(options);
      const result = await invokeSessionAction({
        dir: input.dir,
        gameSessionId: sessionId,
        actionId,
        ...(input.payload !== undefined
          ? { payload: parseJsonValue(input.payload) }
          : {}),
        timeoutMs: input.timeoutMs,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionCommand
    .command("capture")
    .description(
      "Capture canonical host and controller screenshots from a persistent session",
    )
    .argument("<session-id>", "Game session ID")
    .option("--dir <path>", "Project directory")
    .option("--timeout-ms <ms>", "Capture timeout in milliseconds", Number)
    .action(async (sessionId: string, options: unknown) => {
      const input = resolveActionOptions<{
        dir?: string;
        timeoutMs?: number;
      }>(options);
      const result = await captureSessionVisuals({
        dir: input.dir,
        gameSessionId: sessionId,
        timeoutMs: input.timeoutMs,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionCommand
    .command("close")
    .description("Close a persistent semantic game session")
    .argument("<session-id>", "Game session ID")
    .option("--dir <path>", "Project directory")
    .action(async (sessionId: string, options: unknown) => {
      const input = resolveActionOptions<{ dir?: string }>(options);
      const result = await closeSession({
        dir: input.dir,
        gameSessionId: sessionId,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  const sessionBrokerCommand = sessionCommand
    .command("broker")
    .description("Inspect or stop the project-local semantic session broker");

  sessionBrokerCommand
    .command("status")
    .description("Inspect broker health")
    .option("--dir <path>", "Project directory")
    .action(async (options: unknown) => {
      const result = await runSessionBrokerStatus(
        resolveActionOptions<{ dir?: string }>(options),
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionBrokerCommand
    .command("stop")
    .description("Close active sessions and stop the broker")
    .option("--dir <path>", "Project directory")
    .action(async (options: unknown) => {
      const result = await runSessionBrokerStop(
        resolveActionOptions<{ dir?: string }>(options),
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  sessionCommand.action(() => sessionCommand.outputHelp());

  registerRoomsCommand(program);
  registerMigrateCommand(program);

  program
    .command("status")
    .description(
      "Show this project's dev processes and who else holds its ports",
    )
    .option("--dir <path>", "Project directory to inspect")
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{ dir?: string }>(options);
      const status = await getDevStatus({ cwd: input.dir });
      console.log(JSON.stringify(status, null, 2));
    });

  const resetCommand = program
    .command("reset")
    .description("Reset local Air Jam development state");

  resetCommand
    .command("local")
    .description(
      "Stop this project's own dev processes and report anything else on its ports",
    )
    .option("--dir <path>", "Project directory to reset")
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{ dir?: string }>(options);
      const result = await resetLocalDev({ cwd: input.dir });
      console.log(JSON.stringify(result, null, 2));
    });

  const devCommand = program
    .command("dev")
    .description("Run project-local Air Jam game development")
    .argument("[passthrough...]", "Additional runtime flags")
    .allowExcessArguments(true)
    .allowUnknownOption(false)
    .option("--secure", "Start secure local game dev", false)
    .option(
      "--secure-mode <mode>",
      "Secure mode to use when --secure is enabled (local or tunnel)",
    )
    .option(
      "--preview-managed",
      "Advanced/internal: start foreground Vite with a background server",
      false,
    )
    .option("--web-only", "Start only the game app", false)
    .option("--server-only", "Start only the local Air Jam server", false)
    .option(
      "--allow-existing-game",
      "Keep using this project's own game when it already runs",
      false,
    )
    .addHelpText(
      "after",
      [
        "",
        "Network isolation:",
        "  VITE_PORT=<port>                 Game app port (default: 5173)",
        "  AIR_JAM_SERVER_PORT=<port>       Local server port (default: 4000)",
        "  AIR_JAM_BIND_HOST=<address>     Bind address (default: all interfaces)",
        "  VITE_AIR_JAM_PUBLIC_HOST=<url>   Explicit host/controller origin",
        "",
        "Set ports and the public origin when parallel agents or local projects need isolated dev stacks.",
        "A taken port fails the start and names two free ones for .env.local.",
      ].join("\n"),
    )
    .action(async () => {
      await runGameDevCli({
        argv: normalizeRuntimeCliArgv(process.argv.slice(3)),
      });
    });

  devCommand
    .command("start")
    .description("Start a managed Air Jam dev process and return JSON")
    .option("--dir <path>", "Project directory to start")
    .option("--game <id>", "Game ID in a monorepo")
    .option(
      "--mode <mode>",
      "Dev mode (standalone-dev, arcade-dev, or arcade-test)",
      "standalone-dev",
    )
    .option("--secure", "Use secure local topology", false)
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{
        dir?: string;
        game?: string;
        mode?: "standalone-dev" | "arcade-dev" | "arcade-test";
        secure?: boolean;
      }>(options);
      const result = await startDev({
        cwd: input.dir,
        gameId: input.game,
        mode: input.mode,
        secure: input.secure,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  devCommand
    .command("stop")
    .description("Stop managed Air Jam dev processes and return JSON")
    .option("--dir <path>", "Project directory to stop")
    .option("--process <id>", "Managed process ID")
    .option(
      "--mode <mode>",
      "Stop only one dev mode (standalone-dev, arcade-dev, or arcade-test)",
    )
    .action(async (options: unknown) => {
      const input = resolveActionOptions<{
        dir?: string;
        process?: string;
        mode?: "standalone-dev" | "arcade-dev" | "arcade-test";
      }>(options);
      const result = await stopDev({
        cwd: input.dir,
        processId: input.process,
        mode: input.mode,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    });

  program
    .command("secure:init")
    .description("Initialize local secure Air Jam game development")
    .argument("[passthrough...]", "Additional runtime flags")
    .allowExcessArguments(true)
    .allowUnknownOption(false)
    .option("--mode <mode>", "Secure mode to configure (local or tunnel)")
    .option("--hostname <hostname>", "Tunnel hostname for secure tunnel mode")
    .option("--tunnel <name>", "Cloudflare tunnel name for secure tunnel mode")
    .action(async () => {
      await runSecureInitCli({
        argv: normalizeRuntimeCliArgv(process.argv.slice(3)),
      });
    });

  program
    .command("topology")
    .description(
      "Print the resolved project runtime topology for the current game",
    )
    .allowUnknownOption(false)
    .requiredOption(
      "--mode <mode>",
      "Topology mode to inspect (standalone-dev, self-hosted-production, hosted-release)",
    )
    .option(
      "--secure",
      "Resolve standalone local topology using trusted local HTTPS",
      false,
    )
    .addHelpText(
      "after",
      "\nTopology honors VITE_PORT, AIR_JAM_SERVER_PORT, VITE_AIR_JAM_SERVER_URL, and VITE_AIR_JAM_PUBLIC_HOST.\n",
    )
    .action(async () => {
      await runProjectTopologyCli({
        argv: normalizeRuntimeCliArgv(process.argv.slice(3)),
      });
    });

  configurePlatformSelection(program);
  return program;
};

async function main() {
  const program = buildProgram();
  await program.parseAsync(process.argv);
}

main().catch((err) => {
  if (isEnvValidationError(err)) {
    console.error(
      formatEnvValidationError(err, {
        docsHint:
          "Fix the listed env values in .env.local (or CI/deployment env) and retry.",
      }),
    );
    process.exit(1);
    return;
  }

  console.error(kleur.red("Error:"), describeCliError(err));
  process.exit(1);
});
