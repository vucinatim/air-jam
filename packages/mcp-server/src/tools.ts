import { inspectProject } from "@air-jam/devtools/context";
import {
  getDevStatus,
  getTopology,
  resetLocalDev,
  startDev,
  stopDev,
} from "@air-jam/devtools/dev";
import {
  gameRunAddressSchema,
  gameRunDiscoverySchema,
  gameRunSteerSchema,
  gameRunWaitSchema,
  startGameRunSchema,
  startPlayGameRunSchema,
  startTestGameRunSchema,
} from "@air-jam/devtools/game-runs";
import {
  captureGameSessionVisuals,
  closeGameSession,
  controlGameSessionParticipant,
  gameSessionOperationSchemas,
  invokeGameSessionAction,
  listGameRuns,
  listGameTestProfiles,
  observeGameSession,
  openGameSession,
  readGameRun,
  readGameSession,
  readGameSettings,
  replayGameRun,
  sendGameSessionInput,
  startGameRun,
  steerGameRun,
  stopGameRun,
  updateGameSettings,
  waitGameRun,
} from "@air-jam/devtools/game-session";
import { inspectGame, listGames } from "@air-jam/devtools/games";
import { readDevLogs } from "@air-jam/devtools/logs";
import {
  getPlatformMachineAuthStatus,
  listStoredPlatformMachineAuthStatuses,
  platformEnvironmentNames,
  resolveExplicitPlatformUrl,
} from "@air-jam/devtools/platform-auth";
import {
  runCompleteEvaluation,
  runQualityGate,
} from "@air-jam/devtools/quality";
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
} from "@air-jam/devtools/release";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import toolContract from "../tool-contract.json" with { type: "json" };

type AirJamProjectMode = "monorepo" | "standalone-game" | "unknown";
type AirJamQualityGate =
  | "typecheck"
  | "lint"
  | "test"
  | "build"
  | "format-check"
  | "scaffold-smoke"
  | "release-check";

export type AirJamMcpToolCall = { signal?: AbortSignal };

export type AirJamMcpToolDefinition = {
  description: string;
  inputSchema: z.ZodTypeAny;
  run: (
    args: never,
    call?: AirJamMcpToolCall,
  ) => Promise<Pick<CallToolResult, "content">>;
};

const withJsonText = <T>(value: T) => ({
  content: [
    {
      type: "text" as const,
      text: JSON.stringify(value, null, 2),
    },
  ],
});

const buildQualityGateSchema = (projectMode: AirJamProjectMode) =>
  z.object({
    cwd: z.string().optional(),
    gate:
      projectMode === "monorepo"
        ? z.enum([
            "typecheck",
            "lint",
            "test",
            "build",
            "format-check",
            "scaffold-smoke",
            "release-check",
          ] satisfies [AirJamQualityGate, ...AirJamQualityGate[]])
        : z.enum([
            "typecheck",
            "lint",
            "test",
            "build",
            "format-check",
          ] satisfies [AirJamQualityGate, ...AirJamQualityGate[]]),
    packageFilter: z.string().optional(),
  });

const buildStartDevSchema = (projectMode: AirJamProjectMode) =>
  z.object({
    cwd: z.string().optional(),
    gameId: z.string().optional(),
    mode:
      projectMode === "monorepo"
        ? z.enum(["standalone-dev", "arcade-dev", "arcade-test"]).optional()
        : z.literal("standalone-dev").optional(),
    secure: z.boolean().optional(),
  });

const buildTopologySchema = (projectMode: AirJamProjectMode) =>
  z.object({
    cwd: z.string().optional(),
    gameId: z.string().optional(),
    mode:
      projectMode === "monorepo"
        ? z.enum(["standalone-dev", "arcade-dev", "arcade-test"]).optional()
        : z.literal("standalone-dev").optional(),
    secure: z.boolean().optional(),
  });

const buildGameSessionModeSchema = (projectMode: AirJamProjectMode) =>
  projectMode === "monorepo"
    ? z.enum(["standalone-dev", "arcade-dev", "arcade-test"]).optional()
    : z.literal("standalone-dev").optional();

const RELEASE_PROJECT_INPUT_SCHEMA = z.object({
  cwd: z.string().optional(),
  distDir: z.string().optional(),
});

const RELEASE_PLATFORM_INPUT_SCHEMA = z.object({
  platformUrl: z.string().url().optional(),
  environment: z.enum(platformEnvironmentNames).optional(),
});

const AUTH_STATUS_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  all: z.boolean().optional(),
});

const RELEASE_VALIDATE_INPUT_SCHEMA = RELEASE_PROJECT_INPUT_SCHEMA.extend({
  bundle: z.string().optional(),
  skipBuild: z.boolean().optional(),
});

const RELEASE_BUNDLE_INPUT_SCHEMA = RELEASE_PROJECT_INPUT_SCHEMA.extend({
  out: z.string().optional(),
  skipBuild: z.boolean().optional(),
});

const RELEASE_LIST_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  game: z.string().optional(),
});

const RELEASE_INSPECT_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  releaseId: z.string().min(1),
});

const RELEASE_SUBMIT_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  game: z.string().min(1),
  versionLabel: z.string().optional(),
  cwd: z.string().optional(),
  distDir: z.string().optional(),
  bundle: z.string().optional(),
  skipBuild: z.boolean().optional(),
  waitForProcessing: z.boolean().optional(),
  processingTimeoutSeconds: z.number().int().min(1).max(3_600).optional(),
  publish: z.boolean().optional(),
});

const RELEASE_UPLOAD_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  releaseId: z.string().min(1),
  cwd: z.string().optional(),
  bundle: z.string().min(1),
});

const RELEASE_FINALIZE_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  releaseId: z.string().min(1),
  generationId: z.string().min(1),
});

const RELEASE_EXPORT_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  releaseId: z.string().min(1),
  generationId: z.string().min(1),
  cwd: z.string().optional(),
  out: z.string().optional(),
});

const RELEASE_MUTATION_INPUT_SCHEMA = RELEASE_PLATFORM_INPUT_SCHEMA.extend({
  releaseId: z.string().min(1),
});

export const READ_LOGS_INPUT_SCHEMA = z.object({
  cwd: z.string().optional(),
  view: z.string().optional(),
  source: z.string().optional(),
  trace: z.string().optional(),
  room: z.string().optional(),
  controller: z.string().optional(),
  event: z.string().optional(),
  process: z.string().optional(),
  level: z.string().optional(),
  runtime: z.string().optional(),
  epoch: z.number().int().optional(),
  consoleCategory: z.string().optional(),
  file: z.string().optional(),
  tail: z.number().int().nonnegative().optional(),
});

export const INSPECT_GAME_INPUT_SCHEMA = z.object({
  cwd: z.string().optional(),
  gameId: z.string().optional(),
});

export const STOP_DEV_INPUT_SCHEMA = z.object({
  cwd: z.string().optional(),
  processId: z.string().optional(),
  mode: z.enum(["standalone-dev", "arcade-dev", "arcade-test"]).optional(),
});

export const buildToolDefinitions = ({
  projectMode,
}: {
  projectMode: AirJamProjectMode;
}): Record<string, AirJamMcpToolDefinition> => {
  const runQualityGateInputSchema = buildQualityGateSchema(projectMode);
  const startDevInputSchema = buildStartDevSchema(projectMode);
  const topologyInputSchema = buildTopologySchema(projectMode);
  const openGameSessionInputSchema = gameSessionOperationSchemas.open.extend({
    mode: buildGameSessionModeSchema(projectMode),
  });
  const captureGameSessionInputSchema = gameSessionOperationSchemas.capture;
  const gameSessionInputSchema = gameSessionOperationSchemas.close;
  const sendGameSessionInputSchema = gameSessionOperationSchemas.input;
  const readGameSessionInputSchema = gameSessionOperationSchemas.read;
  const observeGameSessionInputSchema = gameSessionOperationSchemas.observe;
  const invokeGameSessionActionInputSchema = gameSessionOperationSchemas.invoke;

  return {
    "airjam.inspect_project": {
      description:
        "Inspect the current Air Jam project, detect monorepo vs standalone mode, and list available Air Jam capability groups.",
      inputSchema: z.object({
        cwd: z.string().optional(),
      }),
      run: async ({ cwd }: { cwd?: string }) =>
        withJsonText(await inspectProject({ cwd })),
    },
    "airjam.list_games": {
      description:
        "List Air Jam games visible from the current project. In the monorepo this returns first-party repo games; in a generated project it returns the current game.",
      inputSchema: z.object({
        cwd: z.string().optional(),
      }),
      run: async ({ cwd }: { cwd?: string }) =>
        withJsonText(await listGames({ cwd })),
    },
    "airjam.inspect_game": {
      description:
        "Inspect one Air Jam game, including config path, inferred controller route, agent-facing metadata, and available quality gates.",
      inputSchema: INSPECT_GAME_INPUT_SCHEMA,
      run: async ({ cwd, gameId }: { cwd?: string; gameId?: string }) =>
        withJsonText(await inspectGame({ cwd, gameId })),
    },
    "airjam.read_logs": {
      description:
        "Read the canonical Air Jam unified dev log stream. Start with view=signal and a bounded tail before adding more filters.",
      inputSchema: READ_LOGS_INPUT_SCHEMA,
      run: async (input: z.infer<typeof READ_LOGS_INPUT_SCHEMA>) =>
        withJsonText(await readDevLogs({ ...input, tail: input.tail ?? 200 })),
    },
    "airjam.run_quality_gate": {
      description:
        "Run one Air Jam quality gate such as typecheck, test, or build.",
      inputSchema: runQualityGateInputSchema,
      run: async (input: z.infer<typeof runQualityGateInputSchema>) =>
        withJsonText(await runQualityGate(input)),
    },
    "airjam.evaluate": {
      description:
        "Run the complete Air Jam game evaluation: typecheck, lint, tests, and a production build. Returns every gate result in one stable document.",
      inputSchema: z.object({ cwd: z.string().optional() }),
      run: async ({ cwd }: { cwd?: string }) =>
        withJsonText(await runCompleteEvaluation({ cwd })),
    },
    "airjam.auth_status": {
      description:
        "Inspect the locally stored Air Jam platform machine session used for hosted release operations.",
      inputSchema: AUTH_STATUS_INPUT_SCHEMA,
      run: async (input: z.infer<typeof AUTH_STATUS_INPUT_SCHEMA>) => {
        const platformUrl = resolveExplicitPlatformUrl(input);
        return withJsonText(
          input.all
            ? await listStoredPlatformMachineAuthStatuses()
            : await getPlatformMachineAuthStatus(platformUrl),
        );
      },
    },
    "airjam.release_doctor": {
      description:
        "Inspect a standalone Air Jam game project for hosted release readiness and return structured local doctor output.",
      inputSchema: RELEASE_PROJECT_INPUT_SCHEMA,
      run: async ({
        cwd,
        distDir,
      }: z.infer<typeof RELEASE_PROJECT_INPUT_SCHEMA>) =>
        withJsonText(await inspectLocalRelease({ cwd, distDir })),
    },
    "airjam.release_validate": {
      description:
        "Validate hosted release inputs for a standalone Air Jam game project or an existing hosted release zip.",
      inputSchema: RELEASE_VALIDATE_INPUT_SCHEMA,
      run: async ({
        cwd,
        distDir,
        bundle,
        skipBuild,
      }: z.infer<typeof RELEASE_VALIDATE_INPUT_SCHEMA>) =>
        withJsonText(
          await validateLocalRelease({
            cwd,
            distDir,
            bundlePath: bundle,
            skipBuild,
          }),
        ),
    },
    "airjam.release_bundle": {
      description:
        "Build and bundle a hosted release zip from a standalone Air Jam game project. A running build cannot be interrupted: a cancel takes effect when it ends, and writes no zip. If your client gave up during a long build, call again with skipBuild to reuse its output.",
      inputSchema: RELEASE_BUNDLE_INPUT_SCHEMA,
      run: async (
        {
          cwd,
          distDir,
          out,
          skipBuild,
        }: z.infer<typeof RELEASE_BUNDLE_INPUT_SCHEMA>,
        { signal }: AirJamMcpToolCall = {},
      ) =>
        withJsonText(
          await bundleLocalRelease({
            cwd,
            distDir,
            out,
            skipBuild,
            signal,
          }),
        ),
    },
    "airjam.release_list": {
      description:
        "List owned hosted games or, when given a game slug or id, list its hosted releases.",
      inputSchema: RELEASE_LIST_INPUT_SCHEMA,
      run: async ({
        platformUrl,
        environment,
        game,
      }: z.infer<typeof RELEASE_LIST_INPUT_SCHEMA>) =>
        withJsonText(
          game
            ? await listPlatformReleases({
                platformUrl: resolveExplicitPlatformUrl({
                  platformUrl,
                  environment,
                }),
                slugOrId: game,
              })
            : await listPlatformReleaseTargets({
                platformUrl: resolveExplicitPlatformUrl({
                  platformUrl,
                  environment,
                }),
              }),
        ),
    },
    "airjam.release_inspect": {
      description: "Inspect one hosted release on the Air Jam platform.",
      inputSchema: RELEASE_INSPECT_INPUT_SCHEMA,
      run: async ({
        platformUrl,
        environment,
        releaseId,
      }: z.infer<typeof RELEASE_INSPECT_INPUT_SCHEMA>) =>
        withJsonText(
          await inspectPlatformRelease({
            platformUrl: resolveExplicitPlatformUrl({
              platformUrl,
              environment,
            }),
            releaseId,
          }),
        ),
    },
    "airjam.release_upload": {
      description:
        "Upload an existing hosted release zip as a new immutable generation and return the exact generation needed for resumable finalization. A cancelled or timed-out call returns nothing; airjam.release_inspect shows which generations the release has.",
      inputSchema: RELEASE_UPLOAD_INPUT_SCHEMA,
      run: async (
        {
          platformUrl,
          environment,
          releaseId,
          cwd,
          bundle,
        }: z.infer<typeof RELEASE_UPLOAD_INPUT_SCHEMA>,
        { signal }: AirJamMcpToolCall = {},
      ) =>
        withJsonText(
          await uploadPlatformReleaseGeneration({
            platformUrl: resolveExplicitPlatformUrl({
              platformUrl,
              environment,
            }),
            releaseId,
            cwd,
            bundlePath: bundle,
            signal,
          }),
        ),
    },
    "airjam.release_finalize": {
      description:
        "Durably enqueue processing for one exact immutable hosted release generation and return its job; use release inspection to follow or recover it.",
      inputSchema: RELEASE_FINALIZE_INPUT_SCHEMA,
      run: async ({
        platformUrl,
        environment,
        releaseId,
        generationId,
      }: z.infer<typeof RELEASE_FINALIZE_INPUT_SCHEMA>) =>
        withJsonText(
          await finalizePlatformReleaseGeneration({
            platformUrl: resolveExplicitPlatformUrl({
              platformUrl,
              environment,
            }),
            releaseId,
            generationId,
          }),
        ),
    },
    "airjam.release_export": {
      description:
        "Download one exact immutable hosted release generation without overwriting an existing local archive. A cancelled or failed download leaves no partial file behind.",
      inputSchema: RELEASE_EXPORT_INPUT_SCHEMA,
      run: async (
        {
          platformUrl,
          environment,
          releaseId,
          generationId,
          cwd,
          out,
        }: z.infer<typeof RELEASE_EXPORT_INPUT_SCHEMA>,
        { signal }: AirJamMcpToolCall = {},
      ) =>
        withJsonText(
          await exportPlatformReleaseGeneration({
            platformUrl: resolveExplicitPlatformUrl({
              platformUrl,
              environment,
            }),
            releaseId,
            generationId,
            cwd,
            out,
            signal,
          }),
        ),
    },
    "airjam.release_submit": {
      description:
        "Bundle a standalone Air Jam game if needed, upload it as a hosted release draft, enqueue durable processing, optionally wait, and optionally publish after readiness. Waiting and publishing can take minutes, and many clients cancel a call by themselves after 60 seconds. If yours might, leave out waitForProcessing and publish, follow the release with airjam.release_inspect, and call airjam.release_publish once it is ready. A cancelled call returns nothing. It stops at the next step and publishes nothing, unless the publish request was already sent: that can still take effect, or the platform may refuse it. What was already uploaded stays. So after a cancel, never assume and never submit again blindly: find the release with airjam.release_list, look at it with airjam.release_inspect, and go on from there.",
      inputSchema: RELEASE_SUBMIT_INPUT_SCHEMA,
      run: async (
        {
          platformUrl,
          environment,
          game,
          versionLabel,
          cwd,
          distDir,
          bundle,
          skipBuild,
          waitForProcessing,
          processingTimeoutSeconds,
          publish,
        }: z.infer<typeof RELEASE_SUBMIT_INPUT_SCHEMA>,
        { signal }: AirJamMcpToolCall = {},
      ) =>
        withJsonText(
          await submitPlatformRelease({
            platformUrl: resolveExplicitPlatformUrl({
              platformUrl,
              environment,
            }),
            slugOrId: game,
            versionLabel,
            cwd,
            distDir,
            bundlePath: bundle,
            skipBuild,
            waitForProcessing,
            ...(processingTimeoutSeconds === undefined
              ? {}
              : { processingTimeoutMs: processingTimeoutSeconds * 1_000 }),
            publish,
            signal,
          }),
        ),
    },
    "airjam.release_publish": {
      description:
        "Publish one ready hosted release on the Air Jam platform. Once sent, a publish cannot be called back, not even by cancelling. If this call is cancelled, times out or loses its answer, the game may be live: look with airjam.release_inspect before publishing again.",
      inputSchema: RELEASE_MUTATION_INPUT_SCHEMA,
      run: async (
        {
          platformUrl,
          environment,
          releaseId,
        }: z.infer<typeof RELEASE_MUTATION_INPUT_SCHEMA>,
        { signal }: AirJamMcpToolCall = {},
      ) =>
        withJsonText(
          await publishPlatformRelease({
            platformUrl: resolveExplicitPlatformUrl({
              platformUrl,
              environment,
            }),
            releaseId,
            signal,
          }),
        ),
    },
    "airjam.release_archive": {
      description:
        "Retire one exact owned hosted release so it can no longer be played.",
      inputSchema: RELEASE_MUTATION_INPUT_SCHEMA,
      run: async ({
        platformUrl,
        environment,
        releaseId,
      }: z.infer<typeof RELEASE_MUTATION_INPUT_SCHEMA>) =>
        withJsonText(
          await archivePlatformRelease({
            platformUrl: resolveExplicitPlatformUrl({
              platformUrl,
              environment,
            }),
            releaseId,
          }),
        ),
    },
    "airjam.start_dev": {
      description:
        "Start this project's local dev stack, or join its own game when it already runs, and return the managed process id (null for a game started by hand) plus resolved topology. A port taken by anything else fails and names two free ports for .env.local; write those two lines and call this again.",
      inputSchema: startDevInputSchema,
      run: async (input: z.infer<typeof startDevInputSchema>) =>
        withJsonText(await startDev(input)),
    },
    "airjam.stop_dev": {
      description:
        "Stop one or more Air Jam dev processes previously started by devtools.",
      inputSchema: STOP_DEV_INPUT_SCHEMA,
      run: async (input: z.infer<typeof STOP_DEV_INPUT_SCHEMA>) =>
        withJsonText(await stopDev(input)),
    },
    "airjam.status": {
      description:
        "List this project's dev processes and everything else that holds its ports, with process number, program, folder and whether it is ours.",
      inputSchema: z.object({
        cwd: z.string().optional(),
      }),
      run: async ({ cwd }: { cwd?: string }) =>
        withJsonText(await getDevStatus({ cwd })),
    },
    "airjam.reset_local": {
      description:
        "Stop this project's own dev processes, including ones a crash left behind. Anything else on its ports is reported and left running.",
      inputSchema: z.object({
        cwd: z.string().optional(),
      }),
      run: async ({ cwd }: { cwd?: string }) =>
        withJsonText(await resetLocalDev({ cwd })),
    },
    "airjam.topology": {
      description:
        "Return the resolved runtime topology and endpoint summary for the current project mode.",
      inputSchema: topologyInputSchema,
      run: async (input: z.infer<typeof topologyInputSchema>) =>
        withJsonText(await getTopology(input)),
    },
    "airjam.list_game_test_profiles": {
      description:
        "Discover authored game scenarios and their code, random or model policies. Runs own bounded participant lifetimes, with actual host observations and retained receipts.",
      inputSchema: gameRunDiscoverySchema,
      run: async (input) => withJsonText(await listGameTestProfiles(input)),
    },
    "airjam.start_game_run": {
      description:
        "Start an authored test (kind=test, profile, policy and budget) or a profile-free model player (kind=play, current room only, optional intent, ten-minute safety deadline and no verdict). Supply a stable UUID runId; retries return the same admission. Play requires the creator's granted current room. Tests may also target owned or headless rooms. Target headless plays with no page on game time, far faster than real time; owned plays the built page. Read or stop by runId.",
      inputSchema: z.object({
        ...z.object(startTestGameRunSchema.shape).partial().shape,
        ...z.object(startPlayGameRunSchema.shape).partial().shape,
        kind: z.enum(["test", "play"]).default("test"),
        runId: startTestGameRunSchema.shape.runId,
        target: startTestGameRunSchema.shape.target,
      }),
      run: async (input) => {
        const notices: string[] = [];
        const result = withJsonText(
          await startGameRun(
            startGameRunSchema.parse(input),
            undefined,
            (notice) => notices.push(notice),
          ),
        );
        // The agent is the only one who can pass these words on to the creator.
        for (const notice of notices)
          result.content.push({
            type: "text",
            text: `Tell the creator:\n${notice}`,
          });
        return result;
      },
    },
    "airjam.read_game_run": {
      description:
        "Read a run's actual state, controller ownership, counters, terminal reason and cleanup/evidence receipts.",
      inputSchema: gameRunAddressSchema,
      run: async (input) => withJsonText(await readGameRun(input)),
    },
    "airjam.wait_game_run": {
      description:
        "Wait for a terminal run or a bounded timeout. Returns the actual record; a timeout or disconnected client never stops the run.",
      inputSchema: gameRunWaitSchema,
      run: async (input) => withJsonText(await waitGameRun(input)),
    },
    "airjam.replay_game_run": {
      description:
        "Replay an ended headless run from its recorded input log on a fresh copy of the game, with no server or page, and report whether it ends where the run ended: the same agent view, simulation and step.",
      inputSchema: gameRunAddressSchema,
      run: async (input) => withJsonText(await replayGameRun(input)),
    },
    "airjam.stop_game_run": {
      description:
        "Stop a policy run, release its inputs, retain a final actual observation, and disconnect its owned controllers/host. Idempotent.",
      inputSchema: gameRunAddressSchema,
      run: async (input) => withJsonText(await stopGameRun(input)),
    },
    "airjam.steer_game_run": {
      description:
        "Change what one seat of an active run is trying to do, in words its decision-model policy reads, or clear it with null. Never sends a control; the policy still decides. Each change is recorded on the run with its time and source.",
      inputSchema: gameRunSteerSchema,
      run: async (input) => withJsonText(await steerGameRun(input)),
    },
    "airjam.list_game_runs": {
      description:
        "List activities admitted by this project's current session owner.",
      inputSchema: gameRunDiscoverySchema.pick({ cwd: true }),
      run: async (input) => withJsonText(await listGameRuns(input)),
    },
    "airjam.open_game_session": {
      description:
        "Open a separate owned test host with a virtual controller and live semantic actions. Omit roomId/controllerJoinUrl for semantic testing. Explicit room attachments are participant-only: inputs and raw controller tools, no semantic source interpretation or host actions.",
      inputSchema: openGameSessionInputSchema,
      run: async (input: z.infer<typeof openGameSessionInputSchema>) =>
        withJsonText(await openGameSession(input)),
    },
    "airjam.control_game_session_participant": {
      description:
        "Send a bounded agent participant input, semantic action or release through the actual room. Requires a fresh observed runtime identity and explicit controller-lifetime lease/sequence. Never grants host actions. Retry an unconfirmed command with the identical lease, sequence and envelope; never invent a new sequence to repeat an uncertain action.",
      inputSchema: gameSessionOperationSchemas.control,
      run: async (input: z.infer<typeof gameSessionOperationSchemas.control>) =>
        withJsonText(await controlGameSessionParticipant(input)),
    },
    "airjam.send_game_session_input": {
      description:
        "Send a player's declared controls through a previously opened Air Jam game session: a button true or false (false then true is one press), an axis a number from -1 to 1, a stick an { x, y }.",
      inputSchema: sendGameSessionInputSchema,
      run: async (input: z.infer<typeof sendGameSessionInputSchema>) =>
        withJsonText(await sendGameSessionInput(input)),
    },
    "airjam.read_game_session": {
      description:
        "Read authoritative live state and current semantic actions from an owned game host. Requires semanticAccess=owned-host; never interprets local source for someone else's room.",
      inputSchema: readGameSessionInputSchema,
      run: async (input: z.infer<typeof readGameSessionInputSchema>) =>
        withJsonText(await readGameSession(input)),
    },
    "airjam.observe_game_session": {
      description:
        "Observe fresh live semantic and host-local state from an owned game, with a bounded real render image when supported. Returns runtime identity, sample interval and surface coverage. Does not join a player or invoke actions; unsupported images are explicit.",
      inputSchema: observeGameSessionInputSchema,
      run: async (input: z.infer<typeof observeGameSessionInputSchema>) => {
        const observation = await observeGameSession(input);
        const { visual, ...metadata } = observation;
        if (visual.status !== "captured") return withJsonText(observation);
        const { data, ...image } = visual.image;
        return {
          content: [
            ...withJsonText({
              ...metadata,
              visual: { status: "captured", image },
            }).content,
            { type: "image" as const, mimeType: image.mimeType, data },
          ],
        };
      },
    },
    "airjam.read_game_settings": {
      description:
        "Read the current settings and revision from an owned live game host.",
      inputSchema: gameSessionOperationSchemas["settings-read"],
      run: async (
        input: z.infer<(typeof gameSessionOperationSchemas)["settings-read"]>,
      ) => withJsonText(await readGameSettings(input)),
    },
    "airjam.update_game_settings": {
      description:
        "Atomically change live settings on an owned game host using its current revision. Non-live settings require a new room.",
      inputSchema: gameSessionOperationSchemas["settings-update"],
      run: async (
        input: z.infer<(typeof gameSessionOperationSchemas)["settings-update"]>,
      ) => withJsonText(await updateGameSettings(input)),
    },
    "airjam.invoke_game_session_action": {
      description:
        "Invoke one discovered game-session action by its unified session action id, without manually choosing between player-semantic and host-staging internals.",
      inputSchema: invokeGameSessionActionInputSchema,
      run: async (input: z.infer<typeof invokeGameSessionActionInputSchema>) =>
        withJsonText(await invokeGameSessionAction(input)),
    },
    "airjam.capture_game_session_visuals": {
      description:
        "Capture canonical host and controller screenshots from the browser runtime owned by an open game session.",
      inputSchema: captureGameSessionInputSchema,
      run: async (input: z.infer<typeof captureGameSessionInputSchema>) =>
        withJsonText(await captureGameSessionVisuals(input)),
    },
    "airjam.close_game_session": {
      description:
        "Close one previously opened Air Jam game session and disconnect its virtual controller.",
      inputSchema: gameSessionInputSchema,
      run: async (input: z.infer<typeof gameSessionInputSchema>) =>
        withJsonText(await closeGameSession(input)),
    },
  } as const;
};

export type AirJamMcpToolDefinitions = ReturnType<typeof buildToolDefinitions>;

export const getRegisteredToolNamesForProjectMode = (
  projectMode: AirJamProjectMode,
): ReadonlyArray<keyof AirJamMcpToolDefinitions> => {
  const mode =
    projectMode === "monorepo" || projectMode === "standalone-game"
      ? projectMode
      : "unknown";
  return toolContract[mode] as ReadonlyArray<keyof AirJamMcpToolDefinitions>;
};
