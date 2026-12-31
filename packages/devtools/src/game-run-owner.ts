import type {
  ControllerLeasedControl,
  ControllerLeasedControlAck,
} from "@air-jam/sdk/protocol";
import { PARTICIPANT_CONTROL_DEADLINE_MS } from "@air-jam/sdk/protocol";
import {
  CLIP_MAX_BYTES,
  CLIP_MAX_DURATION_MS,
  clipFailureReason,
  clipFrameSchema,
  clipImageBytes,
  describeHostRuntimeFault,
  readHostClip,
  readHostInputLog,
  sameHostRuntimeIdentity,
  type ClipArtifact,
  type HostAgentRequest,
  type HostAgentResponse,
  type HostObservation,
} from "@air-jam/sdk/runtime-control";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  rmdir,
  type FileHandle,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertSealableGameProject } from "./context.js";
import type { ControllerDisconnection } from "./controller-protocol.js";
import { CurrentRoomStopped } from "./current-room-host.js";
import type { DecisionAnswer, DecisionProvider } from "./decision-provider.js";
import {
  gameBuildIdentitySchema,
  type PinnedGameBuild,
} from "./game-build-protocol.js";
import {
  gameChangedSince,
  sealGameBuild,
  verifyPinnedGameBuild,
} from "./game-build.js";
import {
  currentRoomAttachmentSchema,
  gameRunAddressSchema,
  gameRunRecordSchema,
  gameRunSessionIdentitySchema,
  gameRunSteerSchema,
  MAXIMUM_GAME_RUN_MS,
  MAXIMUM_GAME_RUN_STEERING_CHANGES,
  MAXIMUM_GAME_RUN_TRACE_BYTES,
  startGameRunSchema,
  type AirJamGameRunCancellation,
  type AirJamGameRunRecord,
  type CurrentRoomAttachment,
  type GameRunSteerOptions,
  type StartGameRunOptions,
} from "./game-run-protocol.js";
import { readGameRunArtifact } from "./game-run-record.js";
import type { renderGameRunReplayClip } from "./game-run-replay-clip.js";
import {
  gameRunWatchRequestSchema,
  type GameRunWatchEvent,
  type GameSurfaceWatcher,
} from "./game-run-watch.js";
import { inspectGame } from "./games.js";
import { startHeadlessRoom, type HeadlessRoom } from "./headless-room.js";
import {
  assertProcessScopesConfirmed,
  type ProcessScopeObserver,
} from "./managed-process-scope.js";
import { verifyPolicyArtifacts } from "./policy-artifacts.js";
import { startTestProfileProcess } from "./test-profile-process.js";
import type {
  AirJamDecisionQuestion,
  AirJamPlayControl,
  AirJamPolicyDecision,
  AirJamRunPlayers,
  AirJamRunReceipt,
  AirJamScenarioVerdict,
  AirJamTestProfileDescription,
} from "./testing.js";
import { PLAY_RUN_PLAYER } from "./testing.js";
import type {
  AirJamGameInspection,
  AirJamGameSessionSummary,
  CloseGameSessionResult,
} from "./types.js";

function withClosingPicture(clip: ClipArtifact, observation?: HostObservation) {
  if (
    observation?.visual.status !== "captured" ||
    !sameHostRuntimeIdentity(clip.identity, observation.identity)
  )
    return clip;
  const last = clip.frames.at(-1);
  if (!last || last.data === observation.visual.image.data) return clip;
  const replacing = last.atMs === clip.durationMs;
  const { data, mimeType, width, height } = observation.visual.image;
  const closing = clipFrameSchema.safeParse({
    index: replacing ? last.index : last.index + 1,
    atMs: clip.durationMs,
    width,
    height,
    mimeType,
    data,
  });
  if (!closing.success) return clip;
  const frames = replacing ? clip.frames.slice(0, -1) : [...clip.frames];
  frames.push(closing.data);
  let bytes = frames.reduce(
    (sum, frame) => sum + clipImageBytes(frame.data),
    0,
  );
  const maxFrames = Math.ceil(CLIP_MAX_DURATION_MS / clip.frameIntervalMs);
  let dropped = 0;
  for (const frame of frames) {
    if (frames.length - dropped <= maxFrames && bytes <= CLIP_MAX_BYTES) break;
    bytes -= clipImageBytes(frame.data);
    dropped++;
  }
  return {
    ...clip,
    frames: frames.slice(dropped),
    droppedFrames: clip.droppedFrames + dropped,
  };
}

type HostObservationIdentity = HostObservation["identity"];
type AnsweredDecision = DecisionAnswer & {
  control: AirJamPlayControl;
  durationMs: number;
  note?: "Only option; no model asked.";
};

type EndReason = NonNullable<AirJamGameRunRecord["end"]>["reason"];
/** Answers below this confidence count as unsure; this many in a row is a stretch. */
const LOW_CONFIDENCE = 0.6;
const LOW_CONFIDENCE_STRETCH = 3;
const missingClipMessage: Record<
  Exclude<ReturnType<typeof clipFailureReason>, "headless">,
  string
> = {
  busy: "All of the browser's recording slots were busy.",
  unsupported: "The browser could not record this game.",
  "surface-unavailable": "The game did not provide a picture to record.",
  "capture-failed": "The recorder could not capture the game's picture.",
  "runtime-replaced": "The game was replaced before its clip could be saved.",
  "host-unavailable": "The recording host did not return a clip.",
};
function failureReason(message: string): EndReason {
  return /trace_budget/.test(message)
    ? "trace_budget"
    : /runtime_replaced|observation_replaced|stale_identity/.test(message)
      ? "runtime_replaced"
      : /seat_replaced/.test(message)
        ? "seat_replaced"
        : "error";
}
export type { AirJamGameRunRecord } from "./game-run-protocol.js";

export type GameRunParticipant = {
  watch: GameSurfaceWatcher;
  controllerId: string;
  checkConnected: () => Promise<void>;
  observe: (options: {
    scope: "player" | "diagnostic";
    includeImage: boolean;
    expected?: HostObservationIdentity;
  }) => Promise<HostObservation>;
  control: (
    request: Pick<ControllerLeasedControl, "expected" | "lease" | "operation">,
  ) => Promise<ControllerLeasedControlAck>;
  close: () => Promise<ControllerDisconnection>;
  forceClose: () => Promise<ControllerDisconnection>;
};
/**
 * The time a run plays on. A live room plays on the wall clock; a headless
 * room's clock is game time, which moves only while the run waits on it.
 */
export type GameRunClock = {
  now: () => number;
  wait: (ms: number, signal?: AbortSignal) => Promise<void>;
};
export const wallClock: GameRunClock = {
  now: () => performance.now(),
  wait: (ms, signal) => delay(ms, undefined, { signal }),
};
export type GameRunSession = Omit<
  GameRunParticipant,
  "controllerId" | "close" | "forceClose"
> & {
  summary: AirJamGameSessionSummary;
  clock: GameRunClock;
  watchHost: GameSurfaceWatcher;
  requestHost?: (
    request: HostAgentRequest,
    timeoutMs: number,
  ) => Promise<HostAgentResponse>;
  renderReplayClip?: (
    request: Omit<
      Parameters<typeof renderGameRunReplayClip>[0],
      "projectDir" | "manifestPath"
    >,
  ) => Promise<ClipArtifact>;
  readParticipants: () => Promise<{ roomId: string; controllerIds: string[] }>;
  addParticipant: () => Promise<GameRunParticipant>;
  invokeHost: (actionId: string, input: unknown) => Promise<unknown>;
  close: () => Promise<CloseGameSessionResult>;
  forceClose: () => Promise<CloseGameSessionResult>;
};
type RunSeat = {
  id: string;
  controllerId: string;
  participant: Pick<
    GameRunParticipant,
    "observe" | "control" | "checkConnected" | "watch"
  >;
  extra?: GameRunParticipant;
  expected?: HostObservationIdentity;
  leaseId: string;
  sequence: number;
  policyCursor: number;
  misses: number;
  staleDecisions: number;
  lowConfidenceStreak: number;
  /** The model's answer to this seat's latest question, for its policy. */
  lastAnswer: { choice: string; confidence: number } | null;
};
type Run = {
  record: AirJamGameRunRecord;
  players?: AirJamRunPlayers;
  /** The host's simulation pace when play began, to measure play against. */
  paceStart?: NonNullable<HostObservation["pace"]>;
  attachment?: CurrentRoomAttachment;
  /** The room a headless run plays in, owned by this run. */
  room?: HeadlessRoom;
  /** The session clock's reading when play began. */
  playStartedAt?: number;
  clipReady?: Promise<boolean>;
  replayClip?: { firstTick?: number };
  fromTick?: number;
  lastHostObservation?: { tick: number | null; replay: boolean };
  directory: string;
  abort: AbortController;
  session?: GameRunSession;
  build?: PinnedGameBuild;
  scopes: Array<() => Promise<void>>;
  watches: Map<string, Promise<void>>;
  policy?: Awaited<ReturnType<typeof startTestProfileProcess>>;
  evaluator?: Awaited<ReturnType<typeof startTestProfileProcess>>;
  evaluation?: Promise<AirJamScenarioVerdict>;
  evaluationCursor: number;
  playEvaluationSent: boolean;
  receiptIndex: number;
  effects: Set<Promise<ControllerLeasedControlAck>>;
  seats: RunSeat[];
  receipts: AirJamRunReceipt[];
  startup?: Promise<void>;
  startupSteps: Set<string>;
  admission?: Promise<void>;
  persistence: Promise<void>;
  tracing: Promise<void>;
  /** Open while the run writes its trace; null once the trace is sealed. */
  traceFile?: FileHandle | null;
  traceBytes: number;
  traceTruncated: boolean;
  termination?: Promise<void>;
  finished: AbortController;
  closed?: CloseGameSessionResult;
  deadline: number;
  timer?: ReturnType<typeof setTimeout>;
};

export class GameRunOwner {
  private runs = new Map<string, Run>();
  private admissions = new Set<Promise<unknown>>();
  private draining = false;
  private stoppingAll: Promise<AirJamGameRunRecord[]> | undefined;
  private directory: string;
  constructor(
    private readonly options: {
      projectDir: string;
      ownerInstanceId: string;
      openSession: (options: {
        runId: string;
        gameId?: string;
        game?: AirJamGameInspection;
        settings?: Record<string, number | boolean | string>;
        attachment?: CurrentRoomAttachment;
        build?: PinnedGameBuild;
        room?: HeadlessRoom;
        onScope: ProcessScopeObserver;
      }) => Promise<GameRunSession>;
      sessionClosed: (gameSessionId: string) => void;
      decisions?: DecisionProvider;
    },
  ) {
    this.directory = path.join(
      options.projectDir,
      ".airjam",
      "artifacts",
      "runs",
    );
  }

  private persist(run: Run) {
    const source = `${JSON.stringify(gameRunRecordSchema.parse(run.record), null, 2)}\n`;
    const pending = run.persistence.then(async () => {
      const temporary = path.join(run.directory, "record.pending.json");
      await open(temporary, "w", 0o600).then(async (file) => {
        try {
          await file.writeFile(source);
        } finally {
          await file.close();
        }
      });
      await rename(temporary, path.join(run.directory, "record.json"));
    });
    run.persistence = pending.catch(() => undefined);
    return pending;
  }
  private trace(run: Run, event: Record<string, unknown>, diagnostic = false) {
    const bytes = Buffer.from(
      `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`,
    );
    const writing = run.tracing.then(async () => {
      const limit = run.abort.signal.aborted
        ? MAXIMUM_GAME_RUN_TRACE_BYTES
        : MAXIMUM_GAME_RUN_TRACE_BYTES - 131_072;
      if (run.traceBytes + bytes.byteLength > limit) {
        if (diagnostic) return;
        run.traceTruncated = true;
        if (run.abort.signal.aborted) return;
        throw new Error("trace_budget: Run trace reached its byte allowance.");
      }
      if (run.traceFile === null)
        throw new Error("trace_closed: The run trace is already sealed.");
      run.traceFile ??= await open(
        path.join(run.directory, "trace.ndjson"),
        "a",
        0o600,
      );
      await run.traceFile.writeFile(bytes);
      run.traceBytes += bytes.byteLength;
    });
    // The caller receives failures; the journal must still accept teardown events.
    run.tracing = writing.catch(() => undefined);
    return writing;
  }
  private copy(record: AirJamGameRunRecord): AirJamGameRunRecord {
    return structuredClone(record);
  }
  private quiescent(run: Run) {
    return (
      run.record.state === "ended" &&
      run.record.cleanup?.processesClosed === true &&
      (!run.session ||
        (run.record.cleanup.close?.closed &&
          run.record.cleanup.participantsClosed))
    );
  }
  private observeScopes(run: Run): ProcessScopeObserver {
    return (close) => {
      run.scopes.push(close);
      if (run.abort.signal.aborted)
        void close().catch((error) => console.error(error));
    };
  }
  private prune() {
    const ended = [...this.runs.values()].filter((run) => this.quiescent(run));
    for (const expired of ended.slice(0, Math.max(0, ended.length - 32)))
      this.runs.delete(expired.record.runId);
  }

  async discover(
    gameId?: string,
  ): Promise<{ gameId: string; profiles: AirJamTestProfileDescription[] }> {
    if (this.draining || this.stoppingAll)
      throw new Error("owner_stopping: Profile discovery admission is closed.");
    if ([...this.runs.values()].some((run) => !this.quiescent(run)))
      throw new Error(
        "run_busy: Wait for the current run to finish before inspecting profiles.",
      );
    assertProcessScopesConfirmed();
    const discovery = (async () => {
      const game = await this.game(gameId);
      await mkdir(this.directory, { recursive: true });
      const policy = await startTestProfileProcess({
        rootDir: game.rootDir,
        configPath: game.configPath,
        seed: 0,
        role: "discover",
        logPath: path.join(this.directory, "discovery.log"),
      });
      try {
        return { gameId: game.id, profiles: policy.profiles };
      } finally {
        await policy.stop();
      }
    })();
    this.admissions.add(discovery);
    try {
      return await discovery;
    } finally {
      this.admissions.delete(discovery);
    }
  }
  private async game(gameId?: string) {
    const game = await inspectGame({ cwd: this.options.projectDir, gameId });
    if (!game?.configPath)
      throw new Error("Choose a game that publishes an Air Jam config.");
    return { ...game, configPath: game.configPath };
  }

  async start(
    input: StartGameRunOptions,
    attachment?: CurrentRoomAttachment,
  ): Promise<AirJamGameRunRecord> {
    if (this.draining || this.stoppingAll)
      throw new Error("owner_stopping: Run admission is closed.");
    const request = startGameRunSchema.parse({
      ...input,
      cwd: this.options.projectDir,
    });
    const existing = this.runs.get(request.runId);
    if (existing) {
      if (JSON.stringify(existing.record.request) !== JSON.stringify(request))
        throw new Error(
          "run_conflict: Run ID was admitted with a different request.",
        );
      await existing.admission;
      return this.copy(existing.record);
    }
    if (request.target.kind === "current" && !attachment)
      throw new Error(
        "current_attachment_required: Current-room play requires a delegated editor.",
      );
    if (request.target.kind !== "current" && attachment)
      throw new Error(
        "unexpected_attachment: Owned and headless tests do not accept current-room access.",
      );
    const current = attachment
      ? currentRoomAttachmentSchema.parse(attachment)
      : undefined;
    if ([...this.runs.values()].some((run) => !this.quiescent(run)))
      throw new Error(
        "run_busy: This project already has an active or unclosed run.",
      );
    assertProcessScopesConfirmed();
    const priorAdmissions = [...this.admissions];
    const run: Run = {
      attachment: current,
      scopes: [],
      watches: new Map(),
      record: {
        version: 1,
        runId: request.runId,
        ownerInstanceId: this.options.ownerInstanceId,
        request,
        state: "starting",
        startedAt: new Date().toISOString(),
        seats: [],
        evidence: {
          observation: null,
          error: null,
          clip: {
            status: "not-captured",
            reason:
              request.target.kind === "headless"
                ? "headless"
                : "host-unavailable",
          },
        },
        counters: {
          steps: 0,
          applied: 0,
          rejected: 0,
          unconfirmed: 0,
          missed: 0,
        },
      },
      directory: path.join(this.directory, request.runId),
      abort: new AbortController(),
      seats: [],
      startupSteps: new Set(["the game had not been resolved"]),
      evaluationCursor: 0,
      playEvaluationSent: false,
      receiptIndex: 0,
      effects: new Set(),
      receipts: [],
      deadline: performance.now() + MAXIMUM_GAME_RUN_MS,
      persistence: Promise.resolve(),
      tracing: Promise.resolve(),
      traceBytes: 0,
      traceTruncated: false,
      finished: new AbortController(),
    };
    this.runs.set(request.runId, run);
    const admission = (async () => {
      await Promise.allSettled(priorAdmissions);
      assertProcessScopesConfirmed();
      await mkdir(this.directory, { recursive: true });
      try {
        await mkdir(run.directory, { mode: 0o700 });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "EEXIST"
        )
          throw error;
        try {
          await readFile(path.join(run.directory, "cancelled.json"));
          throw new Error(
            "run_cancelled: This run ID was fenced before admission.",
          );
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !("code" in error) ||
            error.code !== "ENOENT"
          )
            throw error;
        }
        const retained = gameRunRecordSchema.parse(
          JSON.parse(
            await readFile(path.join(run.directory, "record.json"), "utf8"),
          ),
        );
        if (retained.ownerInstanceId !== this.options.ownerInstanceId)
          throw new Error(
            "run_id_reused: A previous owner admitted this run ID.",
          );
        if (JSON.stringify(retained.request) !== JSON.stringify(request))
          throw new Error(
            "run_conflict: Run ID was admitted with a different request.",
          );
        if (retained.state !== "ended")
          throw new Error(
            "run_receipt_invalid: Retained run has no live activity or terminal receipt.",
          );
        run.record = retained;
        return;
      }
      if (request.target.kind === "owned") {
        try {
          await assertSealableGameProject(this.options.projectDir);
        } catch (error) {
          await rmdir(run.directory);
          throw error;
        }
      }
      await this.persist(run);
    })();
    run.admission = admission;
    this.admissions.add(admission);
    try {
      await admission;
    } catch (error) {
      this.runs.delete(request.runId);
      throw error;
    } finally {
      this.admissions.delete(admission);
    }
    if (run.record.state === "ended") {
      this.prune();
      return this.copy(run.record);
    }
    if (run.abort.signal.aborted || this.draining) {
      await this.terminate(
        run,
        "owner_stopping",
        "Run admission stopped before startup.",
      );
      return this.copy(run.record);
    }
    run.timer = setTimeout(
      () => {
        void this.terminate(
          run,
          run.record.request.kind === "play" ? "safety_deadline" : "budget",
          run.record.request.kind === "play"
            ? "Play reached its ten-minute safety deadline."
            : this.startupBudgetMessage(run),
        ).catch((error) => console.error(error));
      },
      Math.max(0, run.deadline - performance.now()),
    );
    run.startup = this.initialize(run);
    void run.startup.then(
      () => {
        if (!run.abort.signal.aborted)
          void this.play(run).catch((error) => this.failed(run, error));
      },
      (error) => this.failed(run, error),
    );
    return this.copy(run.record);
  }

  async read(runId: string): Promise<AirJamGameRunRecord> {
    const run = this.runs.get(runId);
    if (run) {
      if (run.record.state === "ended") await run.termination;
      return this.copy(run.record);
    }
    const source = await readFile(
      path.join(this.directory, runId, "record.json"),
      "utf8",
    );
    const record = gameRunRecordSchema.parse(JSON.parse(source));
    if (
      record.ownerInstanceId !== this.options.ownerInstanceId &&
      record.state !== "ended"
    )
      return {
        ...record,
        state: "ended" as const,
        end: {
          reason: "owner_lost" as const,
          ...(record.request.kind === "test"
            ? { outcome: "inconclusive" as const }
            : {}),
          message:
            "The session owner was replaced. This run cannot resume and has no confirmed teardown.",
        },
      };
    return record;
  }
  /** Work under way, however long it takes: admission, sealing, play or unconfirmed teardown. */
  busy() {
    return (
      this.admissions.size > 0 ||
      [...this.runs.values()].some((run) => !this.quiescent(run))
    );
  }
  list(): AirJamGameRunRecord[] {
    return [...this.runs.values()].map((run) => this.copy(run.record));
  }
  async wait(
    runId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<AirJamGameRunRecord> {
    const run = this.runs.get(runId);
    if (!run || run.record.state === "ended") return this.read(runId);
    const cancellation = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, cancellation.signal])
      : cancellation.signal;
    let completed = () => {};
    const finished = new Promise<void>((resolve) => {
      completed = resolve;
      run.finished.signal.addEventListener("abort", completed, { once: true });
    });
    try {
      await Promise.race([
        finished,
        delay(timeoutMs, undefined, { signal: combined }),
      ]);
      return await this.read(runId);
    } finally {
      cancellation.abort();
      run.finished.signal.removeEventListener("abort", completed);
    }
  }
  async stop(
    runId: string,
    reason: EndReason = "stopped",
  ): Promise<AirJamGameRunRecord> {
    const run = this.runs.get(runId);
    if (!run || run.record.state === "ended") return this.read(runId);
    run.record.stopRequestedAt ??= new Date().toISOString();
    await this.terminate(
      run,
      reason,
      reason === "stopped" ? "Stopped by the caller." : reason,
    );
    return this.copy(run.record);
  }
  /**
   * Change what one seat is trying to do while its run is active. Steering only
   * changes the intent its policy reads; controls still come from the policy.
   * Each change is recorded with its time and source.
   */
  async steer(input: GameRunSteerOptions): Promise<AirJamGameRunRecord> {
    const { runId, seatId, intent, source } = gameRunSteerSchema.parse(input);
    const run = this.runs.get(runId);
    if (
      !run ||
      run.abort.signal.aborted ||
      run.record.state === "ended" ||
      run.record.state === "stopping"
    )
      throw new Error("run_not_active: Only an active test can be steered.");
    if (!run.record.seats.length)
      throw new Error(
        "run_not_active: Seats are not ready yet; give starting goals as intents.",
      );
    const seat = run.record.seats.find(
      (candidate) => candidate.seatId === seatId,
    );
    if (!seat)
      throw new Error(`run_seat_unknown: Run ${runId} has no seat ${seatId}.`);
    const steering = (run.record.steering ??= []);
    if (steering.length >= MAXIMUM_GAME_RUN_STEERING_CHANGES)
      throw new Error(
        `steering_limit: A run records at most ${MAXIMUM_GAME_RUN_STEERING_CHANGES} steering changes.`,
      );
    seat.intent = intent;
    steering.push({ at: new Date().toISOString(), seatId, intent, source });
    await this.trace(run, { kind: "steer", seatId, intent, source });
    await this.persist(run);
    return this.copy(run.record);
  }
  stopAll(): Promise<AirJamGameRunRecord[]> {
    return (this.stoppingAll ??= (async () => {
      await Promise.allSettled(this.admissions);
      const pending = [...this.runs.values()].filter(
        (run) => !this.quiescent(run),
      );
      const records = await Promise.all(
        pending.map((run) => this.stop(run.record.runId)),
      );
      assertProcessScopesConfirmed();
      return records;
    })().finally(() => {
      this.stoppingAll = undefined;
    }));
  }
  async cancel(runId: string): Promise<AirJamGameRunCancellation> {
    gameRunAddressSchema.parse({ runId });
    const result = (record: AirJamGameRunRecord | null) => ({
      runId,
      ownerInstanceId: this.options.ownerInstanceId,
      fenced: true as const,
      record,
    });
    if (this.runs.has(runId)) return result(await this.stop(runId));
    assertProcessScopesConfirmed();
    await mkdir(this.directory, { recursive: true });
    const directory = path.join(this.directory, runId);
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "EEXIST"
      )
        throw error;
      if (this.runs.has(runId)) return result(await this.stop(runId));
      try {
        return result(await this.read(runId));
      } catch (readError) {
        if (
          !(readError instanceof Error) ||
          !("code" in readError) ||
          readError.code !== "ENOENT"
        )
          throw readError;
      }
    }
    const marker = await open(
      path.join(directory, "cancelled.json"),
      "wx",
      0o600,
    ).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return null;
      throw error;
    });
    if (marker) {
      try {
        await marker.writeFile(
          JSON.stringify({ runId, cancelledAt: new Date().toISOString() }),
        );
      } finally {
        await marker.close();
      }
    }
    return result(null);
  }
  async closeSession(runId: string, reason: EndReason) {
    const run = this.runs.get(runId);
    if (!run)
      throw new Error(
        "run_session_unavailable: No live activity owns this session.",
      );
    await this.terminate(run, reason, reason);
    if (!this.quiescent(run) || !run.closed?.closed)
      throw new Error(
        "run_cleanup_unconfirmed: Local runtime teardown was not confirmed.",
      );
    return run.closed;
  }
  async drain() {
    this.draining = true;
    await Promise.allSettled(this.admissions);
    const results = await Promise.allSettled(
      [...this.runs.values()].map((run) =>
        this.terminate(run, "owner_stopping", "Session owner is stopping."),
      ),
    );
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length)
      throw new AggregateError(failures, "Run cleanup failed.");
    if ([...this.runs.values()].some((run) => !this.quiescent(run)))
      throw new Error(
        "run_cleanup_unconfirmed: An owned process scope did not close.",
      );
    assertProcessScopesConfirmed();
  }

  private startupBudgetMessage(run: Run) {
    return run.startupSteps.size
      ? `The test reached its startup deadline before play began: ${[...run.startupSteps].join("; ")}.`
      : "The test reached its startup deadline before play began.";
  }

  private async initialize(run: Run) {
    const game = await this.game(run.record.request.gameId);
    if (run.abort.signal.aborted) return;
    run.startupSteps.delete("the game had not been resolved");
    await this.trace(run, { kind: "game_resolved", gameId: game.id });
    if (run.record.request.target.kind === "owned") {
      run.startupSteps.add("the build had not been sealed or reused");
      run.build = await sealGameBuild({
        projectDir: game.rootDir,
        configRelative: path.relative(game.rootDir, game.configPath),
        runDirectory: run.directory,
        signal: run.abort.signal,
        onScope: this.observeScopes(run),
        onBuildLog: (receipt) => {
          run.record.evidence ??= { observation: null, error: null };
          run.record.evidence.buildLog = {
            ...receipt,
            path: `.airjam/artifacts/runs/${run.record.runId}/build.log`,
          };
        },
      });
      run.record.build = {
        ...gameBuildIdentitySchema.parse(run.build.manifest),
        integrity: "sealed",
      };
      run.startupSteps.delete("the build had not been sealed or reused");
      await this.trace(run, {
        kind: "build_sealed",
        build: run.record.build,
        reused: run.build.reused,
      });
      await this.persist(run);
    }
    if (run.abort.signal.aborted) return;
    const common = {
      rootDir: run.build?.rootDir ?? game.rootDir,
      ...(run.build ? { toolingRootDir: run.build.rootDir } : {}),
      configPath: run.build?.configPath ?? game.configPath,
      runKind: run.record.request.kind,
      ...(run.record.request.kind === "test"
        ? { profileId: run.record.request.profileId }
        : {}),
      seed: run.record.request.seed,
      onScope: this.observeScopes(run),
      startupSignal: run.abort.signal,
    };
    // The room starts alongside the profile processes; it needs only the game.
    const room =
      run.record.request.target.kind === "headless"
        ? startHeadlessRoom({
            rootDir: common.rootDir,
            configPath: common.configPath,
            seed: run.record.request.seed,
            settings:
              run.record.request.kind === "test"
                ? run.record.request.settings
                : undefined,
            logPath: path.join(run.directory, "room.log"),
            onScope: common.onScope,
            startupSignal: run.abort.signal,
          })
        : undefined;
    room?.catch(() => undefined);
    const request = run.record.request;
    let profile: AirJamTestProfileDescription | undefined;
    if (request.kind === "test") {
      run.startupSteps.add("the evaluator had not started");
      run.evaluator = await startTestProfileProcess({
        ...common,
        role: "evaluator",
        logPath: path.join(run.directory, "evaluator.log"),
      });
      if (run.abort.signal.aborted) return;
      run.startupSteps.delete("the evaluator had not started");
      await this.trace(run, { kind: "evaluator_started" });
      profile = run.evaluator.profiles.find(
        (candidate) => candidate.id === request.profileId,
      );
      if (!profile) throw new Error("Unknown test profile.");
      const seats = profile.seats;
      const unknownIntent = Object.keys(request.intents ?? {}).find(
        (seatId) => !seats.some((seat) => seat.id === seatId),
      );
      if (unknownIntent)
        throw new Error(
          `run_intent_invalid: Profile ${profile.id} has no seat ${unknownIntent}.`,
        );
      run.record.profile = profile;
    }
    const players = profile ?? PLAY_RUN_PLAYER;
    run.players = players;
    if (run.attachment && players.seats.length > run.attachment.seats)
      throw new Error(
        "current_profile_invalid: The creator's room issued too few seats.",
      );
    const policy =
      request.kind === "test"
        ? profile?.policies.find(
            (candidate) => candidate.id === request.policyId,
          )
        : { id: "model", label: "Decision model", artifacts: undefined };
    if (!policy) throw new Error("Unknown test policy.");
    run.startupSteps.add("the policy had not been prepared");
    const artifacts =
      policy.artifacts === undefined
        ? undefined
        : await verifyPolicyArtifacts({
            projectDir: common.rootDir,
            manifestPath: path.join(common.rootDir, policy.artifacts),
            artifactRootDir: process.env.AIRJAM_TEST_ARTIFACTS_DIR,
            signal: run.abort.signal,
          });
    run.record.policyArtifacts = artifacts?.receipt;
    const preparing = (async () => {
      const initializing = performance.now();
      run.policy = await startTestProfileProcess({
        ...common,
        role: "policy",
        initializationDeadline: run.deadline,
        ...(artifacts ? { artifacts } : {}),
        policyId: policy.id,
        logPath: path.join(run.directory, "policy.log"),
      });
      if (run.abort.signal.aborted) return;
      run.record.policyInitializationMs = performance.now() - initializing;
      run.record.policyPreparation = run.policy.preparation;
      run.startupSteps.delete("the policy had not been prepared");
      await this.trace(run, {
        kind: "policy_prepared",
        initializationMs: run.record.policyInitializationMs,
        preparation: run.policy.preparation,
        ...(artifacts ? { artifacts: artifacts.receipt } : {}),
      });
    })();
    run.startupSteps.add("the session had not opened");
    const attaching = (async () => {
      if (run.abort.signal.aborted) return;
      if (room) {
        run.room = await room;
        if (run.abort.signal.aborted) return;
      }
      run.session = await this.options.openSession({
        runId: run.record.runId,
        gameId: game.id,
        game,
        settings:
          run.record.request.kind === "test"
            ? run.record.request.settings
            : undefined,
        attachment: run.attachment,
        build: run.build,
        room: run.room,
        onScope: this.observeScopes(run),
      });
      if (run.abort.signal.aborted) return;
      run.startupSteps.delete("the session had not opened");
      await this.trace(run, {
        kind: "session_opened",
        gameSessionId: run.session.summary.gameSessionId,
      });
      run.startupSteps.add("the participants had not become ready");
      run.record.session = gameRunSessionIdentitySchema.parse(
        run.session.summary,
      );
      if (
        run.attachment &&
        (run.session.summary.semanticAccess !== "delegated-host" ||
          run.session.summary.roomId !==
            new URL(run.attachment.controllerJoinUrl).searchParams.get("room"))
      )
        throw new Error(
          "current_room_scope: The delegated participant did not attach to its authorized room.",
        );
      for (const [index, description] of players.seats.entries()) {
        if (index > 0 && run.abort.signal.aborted) return;
        const extra =
          index === 0 ? undefined : await run.session.addParticipant();
        const controllerId =
          extra?.controllerId ?? run.session.summary.controllerId;
        run.seats.push({
          id: description.id,
          controllerId,
          participant: extra ?? run.session,
          extra,
          leaseId: randomUUID(),
          sequence: 0,
          policyCursor: 0,
          misses: 0,
          staleDecisions: 0,
          lowConfidenceStreak: 0,
          lastAnswer: null,
        });
        run.record.seats.push({
          seatId: description.id,
          controllerId,
          intent:
            request.kind === "play"
              ? (request.intent ?? null)
              : (request.intents?.[description.id] ?? null),
          counters: {
            decisions: 0,
            applied: 0,
            rejected: 0,
            unconfirmed: 0,
            timeout: 0,
            blocked: 0,
            effects: 0,
          },
        });
      }
      if (run.abort.signal.aborted) return;
      run.record.state = "setup";
      for (const seat of run.seats) {
        const first = await this.observe(run, seat, false);
        seat.expected = first.identity;
        this.seatRecord(run, seat).expected = first.identity;
        if (seat === run.seats[0]) {
          run.record.expected = first.identity;
          run.fromTick = first.ticks.after ?? 0;
        }
        if (run.abort.signal.aborted) return;
        if (
          (await this.control(run, seat, first, { kind: "release" }, "setup"))
            .status !== "applied"
        )
          throw new Error(
            "Participant control handshake was not acknowledged.",
          );
      }
      const expectedParticipants = run.seats.map((seat) => seat.controllerId);
      const participantsDeadline = performance.now() + 5000;
      let participants = await run.session.readParticipants();
      while (
        !expectedParticipants.every((id) =>
          participants.controllerIds.includes(id),
        )
      ) {
        if (run.abort.signal.aborted) return;
        if (performance.now() >= participantsDeadline)
          throw new Error(
            "seat_replaced: The connected room roster did not include every run player.",
          );
        await delay(25);
        participants = await run.session.readParticipants();
      }
      if (run.abort.signal.aborted) return;
      if (
        participants.roomId !== run.session.summary.roomId ||
        (run.record.request.target.kind !== "current" &&
          participants.controllerIds.length !== expectedParticipants.length)
      )
        throw new Error(
          "seat_replaced: Owned room membership does not match its controlled players.",
        );
      run.startupSteps.delete("the participants had not become ready");
      run.record.rosterJoinedAt = new Date().toISOString();
      await this.trace(run, {
        kind: "participants_ready",
        gameSessionId: run.session.summary.gameSessionId,
        expected: run.record.expected,
        ...participants,
      });
    })();
    const startup = await Promise.allSettled([preparing, attaching]);
    for (const result of startup)
      if (result.status === "rejected") throw result.reason;
    if (run.abort.signal.aborted) return;
    const session = run.session;
    if (!session)
      throw new Error("Run participant attachment did not complete.");
    run.startupSteps.add("the profile setup had not finished");
    if (
      !(await this.runProfileSteps(run, session, profile?.setup ?? [], "setup"))
    )
      return;
    await this.persist(run);
    run.startupSteps.delete("the profile setup had not finished");
  }
  /**
   * A profile's setup or hand-back steps, in order. Setup stops with the run
   * and its startup budget and retries a stale participant action until then;
   * hand-back runs after play has stopped and retries a stale action twice.
   * Returns false when setup stopped early.
   */
  private async runProfileSteps(
    run: Run,
    session: GameRunSession,
    steps: AirJamTestProfileDescription["setup"],
    phase: "setup" | "cleanup",
  ) {
    const name = phase === "setup" ? "Setup" : "Hand-back";
    for (const step of steps) {
      if (phase === "setup" && run.abort.signal.aborted) return false;
      if (step.lane === "host") {
        const result = await session.invokeHost(step.actionId, step.input);
        await this.trace(run, {
          kind: phase === "setup" ? "host_setup" : "host_hand_back",
          actionId: step.actionId,
          result,
        });
        continue;
      }
      const seat = run.seats.find((candidate) => candidate.id === step.seatId);
      if (!seat) throw new Error(`${name} seat is not initialized.`);
      for (let attempt = 1; ; attempt++) {
        if (phase === "setup") {
          if (run.abort.signal.aborted) return false;
          if (performance.now() >= run.deadline) {
            // Teardown waits for startup, so it cannot be awaited here.
            void this.terminate(
              run,
              "budget",
              this.startupBudgetMessage(run),
            ).catch((error) => console.error(error));
            return false;
          }
        }
        const observation = await this.observe(run, seat, false);
        const receipt = await this.control(
          run,
          seat,
          observation,
          {
            kind: "action",
            actionId: step.actionId,
            input: step.input,
            deadlineMs: this.deadline(observation),
          },
          phase,
        );
        if (
          receipt.status === "rejected" &&
          receipt.reason === "stale_decision" &&
          (phase === "setup" || attempt < 3)
        )
          continue;
        if (
          receipt.status !== "applied" ||
          receipt.operation.kind !== "action" ||
          !receipt.operation.result.ok
        )
          throw new Error(`${name} action ${step.actionId} was not accepted.`);
        break;
      }
    }
    return true;
  }
  async watch(
    input: unknown,
    onEvent: (event: GameRunWatchEvent) => void,
    signal: AbortSignal,
  ) {
    const request = gameRunWatchRequestSchema.parse(input);
    assertProcessScopesConfirmed();
    const run = this.runs.get(request.runId);
    if (
      !run ||
      run.record.request.target.kind !== "owned" ||
      !run.session ||
      !["setup", "playing"].includes(run.record.state)
    )
      throw new Error(
        "run_watch_unavailable: Only an active owned game can be watched.",
      );
    const surfaceKey = JSON.stringify(request.surface);
    if (run.watches.has(surfaceKey))
      throw new Error(
        "run_watch_duplicate: This surface already has a producer.",
      );
    if (run.watches.size >= 2)
      throw new Error("run_watch_limit: At most two surfaces can be produced.");
    const watcher =
      request.surface.kind === "host"
        ? run.session.watchHost
        : (() => {
            const seat = run.seats.find(
              (candidate) =>
                request.surface.kind === "controller" &&
                candidate.id === request.surface.seatId,
            );
            if (!seat)
              throw new Error(
                "run_watch_seat: This player does not belong to the run.",
              );
            return seat.participant.watch;
          })();
    const active = AbortSignal.any([signal, run.abort.signal]);
    active.throwIfAborted();
    run.record.watched = true;
    const operation = (async () => {
      await this.persist(run);
      await this.trace(
        run,
        { kind: "watch_started", surface: request.surface },
        true,
      );
      try {
        await watcher((event) => {
          if (active.aborted) return;
          onEvent(
            event.type === "ready"
              ? { ...event, runId: request.runId, surface: request.surface }
              : event,
          );
        }, active);
      } catch (error) {
        await this.trace(
          run,
          {
            kind: "watch_failed",
            surface: request.surface,
            message: error instanceof Error ? error.message : String(error),
          },
          true,
        );
        throw error;
      } finally {
        await this.trace(
          run,
          { kind: "watch_stopped", surface: request.surface },
          true,
        );
      }
    })();
    run.watches.set(surfaceKey, operation);
    try {
      await operation;
    } finally {
      run.watches.delete(surfaceKey);
    }
  }
  private seatRecord(run: Run, seat: RunSeat) {
    const record = run.record.seats.find(
      (candidate) => candidate.seatId === seat.id,
    );
    if (!record) throw new Error("Run seat has no receipt record.");
    return record;
  }
  private elapsed(run: Run) {
    if (!run.session || run.playStartedAt === undefined)
      throw new Error("Run play has not started.");
    return run.session.clock.now() - run.playStartedAt;
  }
  /**
   * Answer a seat's question and keep that seat's running summary of how the
   * model played it: what it chose, what it missed, and stretches where it
   * stayed unsure, which often means the brief or the game was unclear.
   */
  private async answerFor(
    run: Run,
    seat: RunSeat,
    question: AirJamDecisionQuestion,
    deadline: number,
  ) {
    const record = this.seatRecord(run, seat);
    const answers = (record.answers ??= {
      asked: 0,
      answered: 0,
      missed: 0,
      lowConfidence: 0,
      lowConfidenceStretches: 0,
      choices: {},
    });
    answers.asked++;
    let answer: AnsweredDecision;
    try {
      answer = await this.answer(run, question, deadline);
    } catch (error) {
      answers.missed++;
      throw error;
    }
    answers.answered++;
    answers.choices[answer.choice] = (answers.choices[answer.choice] ?? 0) + 1;
    if (answer.note) {
      answers.automatic = (answers.automatic ?? 0) + 1;
      return answer;
    }
    if (answer.confidence < LOW_CONFIDENCE) {
      answers.lowConfidence++;
      if (++seat.lowConfidenceStreak === LOW_CONFIDENCE_STRETCH)
        answers.lowConfidenceStretches++;
    } else seat.lowConfidenceStreak = 0;
    return answer;
  }
  /**
   * Take the only option directly, or put the question to the run's decision
   * model and map its choice back to the option's own control.
   * It shares the policy's decision deadline, and
   * a late, failed or undeclared answer is a missed decision, never a fallback.
   */
  private async answer(
    run: Run,
    question: AirJamDecisionQuestion,
    deadline: number,
  ): Promise<AnsweredDecision> {
    const options = Object.entries(question.options);
    if (options.length === 1) {
      const [choice, option] = options[0];
      return {
        choice,
        confidence: 1,
        control: option.control,
        durationMs: 0,
        note: "Only option; no model asked.",
      };
    }
    const decisions = this.options.decisions;
    if (!decisions)
      throw new Error(
        "decision_provider_unavailable: This run's policy asks a decision model, but none is configured.",
      );
    const remaining = deadline - performance.now();
    if (remaining <= 0)
      throw new Error("policy_timeout: Decision exceeded its deadline.");
    run.record.decisionModel ??= decisions.model;
    const started = performance.now();
    const timeout = AbortSignal.timeout(Math.ceil(remaining));
    let answered: DecisionAnswer;
    try {
      answered = await decisions.ask(
        question,
        AbortSignal.any([run.abort.signal, timeout]),
      );
    } catch (error) {
      if (timeout.aborted)
        throw new Error(
          "policy_timeout: Decision model exceeded its deadline.",
        );
      throw new Error(
        `decision_failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const option = Object.hasOwn(question.options, answered.choice)
      ? question.options[answered.choice]
      : undefined;
    if (!option)
      throw new Error(
        "decision_failed: Decision model chose an option the policy did not offer.",
      );
    return {
      ...answered,
      control: option.control,
      durationMs: performance.now() - started,
    };
  }
  private async startClip(run: Run) {
    run.record.evidence ??= { observation: null, error: null };
    if (run.room) {
      run.record.evidence.clip = { status: "not-captured", reason: "headless" };
      return false;
    }
    const expected = run.record.expected;
    try {
      if (!run.session?.requestHost || !expected)
        throw new Error("No host-agent request path is available.");
      const response = await run.session.requestHost(
        {
          operation: "clip-start",
          roomId: expected.roomId,
          runtimeId: expected.runtimeId,
          clipId: run.record.runId,
        },
        5000,
      );
      if (
        response.operation !== "clip-start" ||
        response.clipId !== run.record.runId
      )
        throw new Error("Invalid clip start response.");
      await this.trace(
        run,
        {
          kind: "clip-start",
          clipId: run.record.runId,
        },
        true,
      ).catch(() => {});
      return true;
    } catch (error) {
      run.record.evidence.clip = {
        status: "not-captured",
        reason: clipFailureReason(error),
      };
      await this.trace(
        run,
        {
          kind: "clip-failure",
          reason: clipFailureReason(error),
          message: error instanceof Error ? error.message : String(error),
        },
        true,
      ).catch(() => {});
      return false;
    }
  }

  private async readLiveClip(run: Run) {
    run.record.evidence ??= { observation: null, error: null };
    run.record.evidence.clip ??= {
      status: "not-captured",
      reason: run.room ? "headless" : "host-unavailable",
    };
    if (!(await run.clipReady)) return;
    try {
      const session = run.session;
      const expected = run.record.expected;
      if (!session?.requestHost || !expected)
        throw new Error("No recording host is available.");
      const result = await readHostClip(
        (request) => session.requestHost!(request, 5000),
        run.record.runId,
        expected,
      );
      if (result.status === "not-captured") {
        run.record.evidence.clip = result;
        return;
      }
      return result.artifact;
    } catch (error) {
      await this.recordLiveClipFailure(run, error);
    }
  }

  private async recordLiveClipFailure(run: Run, error: unknown) {
    run.record.evidence ??= { observation: null, error: null };
    const reason = clipFailureReason(error);
    run.record.evidence.clip = { status: "not-captured", reason };
    await this.trace(
      run,
      {
        kind: "clip-failure",
        reason,
        message: error instanceof Error ? error.message : String(error),
      },
      true,
    ).catch(() => {});
  }

  private async saveClip(run: Run, artifact: ClipArtifact) {
    const source = `${JSON.stringify(artifact)}\n`;
    const file = await open(path.join(run.directory, "clip.json"), "w", 0o600);
    try {
      await file.writeFile(source);
    } finally {
      await file.close();
    }
    run.record.evidence ??= { observation: null, error: null };
    run.record.evidence.clip = {
      status: "captured",
      path: `.airjam/artifacts/runs/${run.record.runId}/clip.json`,
      sha256: createHash("sha256").update(source).digest("hex"),
      bytes: Buffer.byteLength(source),
      frames: artifact.frames.length,
      durationMs: artifact.durationMs,
    };
  }

  private async finishReplayClip(run: Run, lastTick: number | undefined) {
    const startedAt = run.record.playStartedAt;
    const firstTick = run.replayClip?.firstTick;
    const session = run.session;
    const evidence = run.record.evidence;
    if (
      !session?.renderReplayClip ||
      !startedAt ||
      !evidence ||
      !run.replayClip
    )
      return;
    try {
      if (
        !evidence.inputLog ||
        evidence.inputLog.full ||
        !evidence.observation ||
        firstTick === undefined ||
        lastTick === undefined
      )
        throw new Error("The test did not retain a complete replay of play.");
      const artifact = await session.renderReplayClip({
        directory: run.directory,
        clipId: run.record.runId,
        startedAt,
        firstTick,
        lastTick,
        inputLogHash: evidence.inputLog.sha256,
        observationHash: evidence.observation.sha256,
      });
      await this.saveClip(run, artifact);
      await this.trace(
        run,
        {
          kind: "clip-replayed",
          firstTick,
          lastTick,
          frames: artifact.frames.length,
        },
        true,
      ).catch(() => {});
    } catch (error) {
      evidence.clip = { status: "not-captured", reason: "capture-failed" };
      const message = error instanceof Error ? error.message : String(error);
      await this.trace(
        run,
        { kind: "clip-failure", reason: "capture-failed", message },
        true,
      ).catch(() => {});
    }
  }

  private deadline(observation: HostObservation) {
    if (!observation.clock)
      throw new Error("Host does not advertise command admission deadlines.");
    return observation.clock.startedAtMs + PARTICIPANT_CONTROL_DEADLINE_MS;
  }
  private async observe(
    run: Run,
    seat: RunSeat,
    includeImage: boolean,
    diagnostic = false,
  ) {
    if (!run.players) throw new Error("Run players are not initialized.");
    let observation: HostObservation;
    try {
      observation = await seat.participant.observe({
        scope: diagnostic ? "diagnostic" : run.players.scope,
        includeImage,
        expected: seat.expected,
      });
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !/^(evaluation_timeout|current_host_unavailable):/.test(error.message)
      )
        throw error;
      const phase =
        run.record.state === "playing"
          ? "during play"
          : run.abort.signal.aborted
            ? "while collecting the final result"
            : "before play began";
      const lastTick = run.lastHostObservation?.tick;
      const last =
        lastTick == null
          ? "No simulation tick was observed."
          : `The last observed simulation tick was ${lastTick}.`;
      throw new Error(
        `The run could not read the game host ${phase}. ${last} Check the host log for a game error or an interrupted browser session.`,
        { cause: error },
      );
    }
    if (
      seat.expected &&
      !sameHostRuntimeIdentity(seat.expected, observation.identity)
    )
      throw new Error(
        "runtime_replaced: Observed a different host generation.",
      );
    if (observation.controllerId !== seat.controllerId)
      throw new Error(
        "seat_replaced: Observation belongs to a different player.",
      );
    run.lastHostObservation = {
      tick: observation.ticks.after,
      replay: observation.capabilities?.replay === 1,
    };
    if (
      run.record.state === "playing" &&
      run.replayClip &&
      observation.ticks.after !== null
    )
      run.replayClip.firstTick ??= observation.ticks.after;
    this.trackPace(run, observation);
    return observation;
  }
  /** Measures game time against wall time over successive observations during play. */
  private trackPace(run: Run, observation: HostObservation) {
    const pace = observation.pace;
    if (run.record.state !== "playing" || !pace) return;
    if (!run.paceStart || pace.wallMs < run.paceStart.wallMs) {
      run.paceStart = pace;
      return;
    }
    const wallMs = pace.wallMs - run.paceStart.wallMs;
    if (wallMs < 1000) return;
    run.record.hostPace = {
      framesPerSecond:
        Math.round(((pace.frames - run.paceStart.frames) / wallMs) * 10_000) /
        10,
      simulationSpeed:
        Math.round(
          ((pace.simulatedMs - run.paceStart.simulatedMs) / wallMs) * 100,
        ) / 100,
    };
  }
  private pruneReceipts(run: Run) {
    run.receipts = run.receipts.filter(
      (receipt) =>
        (run.record.request.kind === "test" &&
          receipt.index > run.evaluationCursor) ||
        receipt.sequence >
          (run.seats.find((seat) => seat.id === receipt.seatId)?.policyCursor ??
            0),
    );
  }
  private async evaluationObservation(run: Run, includeImage: boolean) {
    const primary = run.seats[0];
    if (!primary?.expected || run.seats.some((seat) => !seat.expected))
      throw new Error("Run has no fully initialized observation seats.");
    const checkSeats = () =>
      Promise.all(run.seats.map((seat) => seat.participant.checkConnected()));
    await checkSeats();
    const observation = await this.observe(
      run,
      primary,
      includeImage,
      run.record.request.kind === "test",
    );
    await checkSeats();
    return observation;
  }
  private control(
    run: Run,
    seat: RunSeat,
    observation: Pick<HostObservation, "id" | "identity">,
    operation: ControllerLeasedControl["operation"],
    phase: "setup" | "play" | "cleanup",
  ) {
    if (phase !== "cleanup" && run.abort.signal.aborted)
      return Promise.reject(
        new Error("run_stopped: No new effects after Stop."),
      );
    const pending = this.applyControl(run, seat, observation, operation, phase);
    run.effects.add(pending);
    void pending
      .finally(() => run.effects.delete(pending))
      .catch(() => undefined);
    return pending;
  }
  private async applyControl(
    run: Run,
    seat: RunSeat,
    observation: Pick<HostObservation, "id" | "identity">,
    operation: ControllerLeasedControl["operation"],
    phase: "setup" | "play" | "cleanup",
  ) {
    const request = {
      expected: observation.identity,
      lease: { id: seat.leaseId, sequence: ++seat.sequence },
      operation,
    };
    const send = () => {
      if (operation.kind !== "release")
        run.record.lastInputAt = new Date().toISOString();
      return seat.participant.control(request);
    };
    let attempts: 1 | 2 = 1;
    let acknowledgement = await send();
    if (acknowledgement.status === "unconfirmed") {
      await this.trace(run, {
        kind: "control_attempt",
        seatId: seat.id,
        phase,
        observationId: observation.id,
        sequence: seat.sequence,
        operation,
        receipt: acknowledgement,
      });
      if (operation.kind === "release" || !run.abort.signal.aborted) {
        attempts = 2;
        acknowledgement = await send();
      }
    }
    if (
      phase === "cleanup" &&
      operation.kind === "release" &&
      acknowledgement.status === "applied"
    )
      run.record.releaseAcknowledgedAt = new Date().toISOString();
    run.record.counters[
      acknowledgement.status === "applied"
        ? "applied"
        : acknowledgement.status === "rejected"
          ? "rejected"
          : "unconfirmed"
    ]++;
    this.seatRecord(run, seat).counters[
      acknowledgement.status === "applied"
        ? "applied"
        : acknowledgement.status === "rejected"
          ? "rejected"
          : "unconfirmed"
    ]++;
    if (
      phase === "play" &&
      acknowledgement.status === "applied" &&
      operation.kind !== "release" &&
      (acknowledgement.operation.kind !== "action" ||
        acknowledgement.operation.result.ok)
    )
      this.seatRecord(run, seat).counters.effects++;
    const receipt: AirJamRunReceipt = {
      index: ++run.receiptIndex,
      seatId: seat.id,
      phase,
      sequence: seat.sequence,
      attempts,
      operation,
      acknowledgement,
    };
    run.receipts.push(receipt);
    await this.trace(run, {
      kind: "control",
      observationId: observation.id,
      ...receipt,
    });
    return acknowledgement;
  }
  private evaluate(
    run: Run,
    phase: "play" | "final",
    observation?: HostObservation,
  ) {
    if (run.evaluation)
      throw new Error("evaluator_busy: A previous evaluation is pending.");
    const primary = run.seats[0];
    const evaluator = run.evaluator;
    if (!primary || !evaluator)
      throw new Error("Scenario evaluator is not initialized.");
    const through = run.receiptIndex;
    const receipts = run.receipts.filter(
      (receipt) =>
        receipt.index > run.evaluationCursor && receipt.index <= through,
    );
    const pending = (async () => {
      const sample =
        observation ?? (await this.evaluationObservation(run, false));
      run.evaluationCursor = through;
      if (phase === "play") run.playEvaluationSent = true;
      const verdict = await evaluator.evaluate(
        {
          phase,
          observation: sample,
          seats: run.seats.map((seat) => ({
            seatId: seat.id,
            controllerId: seat.controllerId,
          })),
          receipts,
          elapsedMs: this.elapsed(run),
        },
        1000,
      );
      run.record.evaluation ??= {};
      run.record.evaluation[phase] = verdict;
      await this.trace(run, {
        kind: "evaluation",
        phase,
        observationId: sample.id,
        through,
        verdict,
      });
      this.pruneReceipts(run);
      return verdict;
    })();
    run.evaluation = pending;
    void pending
      .finally(() => {
        if (run.evaluation === pending) run.evaluation = undefined;
      })
      .catch(() => undefined);
    return pending;
  }
  private async play(run: Run) {
    const profile = run.players;
    const request = run.record.request;
    const policy = run.policy;
    const primary = run.seats[0];
    if (!profile || !policy || !primary)
      throw new Error("Run policy is not initialized.");
    const session = run.session;
    if (!session) throw new Error("Run session is not open.");
    const clock = session.clock;
    run.record.state = "playing";
    await this.persist(run);
    if (run.abort.signal.aborted) return;
    run.playStartedAt = clock.now();
    run.record.playStartedAt = new Date().toISOString();
    if (request.kind === "test") {
      clearTimeout(run.timer);
      run.deadline = performance.now() + request.budget.durationMs;
      run.timer = setTimeout(() => {
        void this.terminate(
          run,
          "budget",
          "Run reached its bounded play budget.",
        ).catch((error) => console.error(error));
      }, request.budget.durationMs);
    }
    if (
      request.kind === "test" &&
      session.renderReplayClip &&
      run.lastHostObservation?.replay &&
      run.lastHostObservation.tick !== null
    )
      run.replayClip = {};
    else run.clipReady = this.startClip(run);
    const inFlight = new Map<string, Promise<void>>();
    let lastTick: number | null = null;
    let progressedAt = clock.now();
    while (!run.abort.signal.aborted) {
      const roundStarted = clock.now();
      if (
        request.kind === "test" &&
        (this.elapsed(run) >= request.budget.durationMs ||
          (run.record.counters.steps >= request.budget.steps &&
            inFlight.size === 0))
      )
        return this.terminate(
          run,
          "budget",
          "Run reached its bounded play budget.",
        );
      if (request.kind === "test") {
        let verdict: AirJamScenarioVerdict;
        try {
          verdict = await this.evaluate(run, "play");
        } catch (error) {
          if (run.abort.signal.aborted) return;
          if (
            !(error instanceof Error) ||
            !/^policy_(timeout|busy):/.test(error.message)
          )
            throw error;
          return this.terminate(
            run,
            "evaluator_unresponsive",
            error instanceof Error ? error.message : String(error),
          );
        }
        if (run.abort.signal.aborted) return;
        if (verdict.status === "failed")
          return this.terminate(
            run,
            "failed",
            verdict.message ?? "Scenario failed.",
          );
        if (verdict.status === "passed") {
          const tested = run.record.seats.every(
            (seat) => seat.counters.effects > 0,
          );
          return this.terminate(
            run,
            tested ? "completed" : "untested_seat",
            tested
              ? (verdict.message ?? "Scenario passed.")
              : "The scenario passed before every seat produced an applied play effect.",
          );
        }
      }
      for (const seat of run.seats) {
        if (run.abort.signal.aborted) return;
        if (inFlight.has(seat.id)) continue;
        if (
          request.kind === "test" &&
          run.record.counters.steps >= request.budget.steps
        )
          break;
        const started = performance.now();
        const observation = await this.observe(
          run,
          seat,
          run.record.request.target.kind === "owned" && profile.includeImage,
        );
        if (run.abort.signal.aborted) return;
        const tick = observation.ticks.after;
        if (tick !== lastTick) {
          lastTick = tick;
          progressedAt = clock.now();
        }
        const fault = observation.host?.after?.fault;
        if (
          observation.host?.after?.connectionStatus !== "connected" ||
          observation.host.after.runtimeState !== "playing" ||
          (tick !== null && clock.now() - progressedAt > 5000)
        )
          return this.terminate(
            run,
            "host_not_advancing",
            fault
              ? `The observed host stopped advancing: ${describeHostRuntimeFault(fault)}`
              : "The observed host stopped advancing.",
            fault ?? undefined,
          );
        const step = ++run.record.counters.steps;
        const counters = this.seatRecord(run, seat).counters;
        const decisionStarted = performance.now();
        const decisionDeadline =
          decisionStarted +
          Math.min(
            profile.timing.decisionMs,
            Math.max(1, run.deadline - decisionStarted),
          );
        const decision = (async () => {
          if (policy.busy()) {
            counters.blocked++;
            throw new Error("policy_busy: Previous decision has not returned.");
          }
          const receipts = run.receipts.filter(
            (receipt) =>
              receipt.seatId === seat.id &&
              receipt.sequence > seat.policyCursor,
          );
          seat.policyCursor = seat.sequence;
          counters.decisions++;
          return policy.decide(
            {
              observation,
              seatId: seat.id,
              intent: this.seatRecord(run, seat).intent,
              answer: seat.lastAnswer,
              step,
              elapsedMs: this.elapsed(run),
              receipts,
            },
            decisionDeadline - decisionStarted,
          );
        })();
        const pending = this.playDecision(run, seat, {
          observation,
          step,
          started,
          decisionStarted,
          decisionDeadline,
          decision,
        })
          .catch((error) => this.failed(run, error))
          .finally(() => {
            inFlight.delete(seat.id);
          });
        inFlight.set(seat.id, pending);
        // The policy helper has one IPC channel; model answers run outside it.
        await decision.catch(() => undefined);
      }
      if (
        inFlight.size > 0 &&
        (inFlight.size === run.seats.length ||
          (request.kind === "test" &&
            run.record.counters.steps >= request.budget.steps))
      )
        await Promise.race(inFlight.values());
      await clock
        .wait(
          Math.max(0, profile.timing.intervalMs - (clock.now() - roundStarted)),
          run.abort.signal,
        )
        .catch((error) => {
          if (!run.abort.signal.aborted) throw error;
        });
    }
  }
  private async playDecision(
    run: Run,
    seat: RunSeat,
    {
      observation,
      step,
      started,
      decisionStarted,
      decisionDeadline,
      decision: pendingDecision,
    }: {
      observation: HostObservation;
      step: number;
      started: number;
      decisionStarted: number;
      decisionDeadline: number;
      decision: Promise<AirJamPolicyDecision>;
    },
  ) {
    const profile = run.players;
    if (!profile) throw new Error("Run players are not initialized.");
    const request = run.record.request;
    const tick = observation.ticks.after;
    const counters = this.seatRecord(run, seat).counters;
    let control: AirJamPlayControl;
    try {
      const decision = await pendingDecision;
      if (run.abort.signal.aborted) return;
      let answer: AnsweredDecision | undefined;
      if ("ask" in decision) {
        // A missed answer must not leave the previous choice to act on.
        seat.lastAnswer = null;
        answer = await this.answerFor(
          run,
          seat,
          decision.ask,
          decisionDeadline,
        );
        if (run.abort.signal.aborted) return;
        control = answer.control;
        seat.lastAnswer = {
          choice: answer.choice,
          confidence: answer.confidence,
        };
      } else control = decision.control;
      if (run.abort.signal.aborted) return;
      await this.trace(run, {
        kind: "policy_decision",
        seatId: seat.id,
        step,
        durationMs: performance.now() - decisionStarted,
        ...(decision.diagnostics ? { diagnostics: decision.diagnostics } : {}),
        ...(answer
          ? {
              answer: {
                choice: answer.choice,
                confidence: answer.confidence,
                durationMs: answer.durationMs,
                control: answer.control,
                ...(answer.note ? { note: answer.note } : {}),
              },
            }
          : {}),
      });
      this.pruneReceipts(run);
    } catch (error) {
      if (run.abort.signal.aborted) return;
      if (
        !(error instanceof Error) ||
        !/^(policy_(timeout|busy)|decision_failed):/.test(error.message)
      )
        throw error;
      if (error.message.startsWith("policy_timeout:")) counters.timeout++;
      run.record.counters.missed++;
      const reason = error.message.slice(0, 300);
      await this.trace(run, {
        kind: "decision_missed",
        seatId: seat.id,
        step,
        reason,
      });
      await this.control(run, seat, observation, { kind: "release" }, "play");
      if (++seat.misses >= 3)
        return this.terminate(
          run,
          "policy_unresponsive",
          `Seat ${seat.id} missed three consecutive decision opportunities. Last: ${reason}`,
        );
      return;
    }
    if (run.abort.signal.aborted) return;
    seat.misses = 0;
    const operation: ControllerLeasedControl["operation"] =
      control.kind === "release"
        ? { kind: "release" }
        : control.kind === "input"
          ? {
              ...control,
              ttlMs: profile.timing.inputTtlMs,
              deadlineMs: this.deadline(observation),
            }
          : { ...control, deadlineMs: this.deadline(observation) };
    if (
      operation.kind === "action" &&
      request.kind === "test" &&
      !run.record.profile?.actions.includes(operation.actionId)
    )
      throw new Error(
        "policy_action_forbidden: Decision requested an action outside the profile.",
      );
    const receipt = await this.control(
      run,
      seat,
      observation,
      operation,
      "play",
    );
    if (receipt.status === "unconfirmed")
      throw new Error(`control_unconfirmed: ${receipt.reason}`);
    if (receipt.status === "rejected") {
      if (receipt.reason === "stale_identity")
        return this.terminate(
          run,
          "runtime_replaced",
          "The game runtime was replaced.",
        );
      if (receipt.reason !== "stale_decision")
        throw new Error(`control_rejected: ${receipt.reason}`);
      run.record.counters.missed++;
      await this.control(run, seat, observation, { kind: "release" }, "play");
      if (++seat.staleDecisions >= 3)
        return this.terminate(
          run,
          "decision_latency",
          `Seat ${seat.id} repeatedly arrived too late to apply.`,
        );
    } else seat.staleDecisions = 0;
    await this.trace(run, {
      kind: "decision",
      seatId: seat.id,
      step,
      observationId: observation.id,
      tick,
      durationMs: performance.now() - started,
    });
  }
  private failed(run: Run, error: unknown) {
    if (run.abort.signal.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    const stopped = error instanceof CurrentRoomStopped;
    if (stopped) run.record.stopRequestedAt ??= new Date().toISOString();
    void this.terminate(
      run,
      stopped ? "stopped" : failureReason(message),
      message,
    ).catch((failure) => console.error(failure));
  }
  private terminate(
    run: Run,
    reason: EndReason,
    message: string,
    hostFault?: NonNullable<AirJamGameRunRecord["end"]>["hostFault"],
  ) {
    return (run.termination ??= (async () => {
      run.record.abortedAt = new Date().toISOString();
      run.abort.abort();
      clearTimeout(run.timer);
      run.record.state = "stopping";
      run.record.end = {
        reason,
        ...(run.record.request.kind === "test"
          ? { outcome: "inconclusive" as const }
          : {}),
        message,
        ...(hostFault ? { hostFault } : {}),
      };
      const liveClip = this.readLiveClip(run);
      const lastPlayTick = run.lastHostObservation?.tick ?? undefined;
      const cleanup: NonNullable<AirJamGameRunRecord["cleanup"]> = {
        seats: [],
        errors: [],
        participantsClosed: true,
      };
      const attempt = async <T>(operation: () => Promise<T>) => {
        try {
          return await operation();
        } catch (error) {
          cleanup.errors.push(
            error instanceof Error ? error.message : String(error),
          );
          return undefined;
        }
      };
      await attempt(async () => {
        await run.admission;
        await run.startup;
      });
      await Promise.allSettled([...run.watches.values()]);
      const policy = run.policy;
      if (policy && run.record.request.kind === "test")
        await attempt(() => policy.stop());
      await Promise.allSettled([...run.effects]);
      const evaluationInFlight = run.evaluation;
      if (evaluationInFlight) await attempt(() => evaluationInFlight);
      if (run.session) {
        const session = run.session;
        for (const seat of run.seats) {
          const seatCleanup: NonNullable<
            AirJamGameRunRecord["cleanup"]
          >["seats"][number] = { seatId: seat.id };
          cleanup.seats.push(seatCleanup);
          if (seat.expected) {
            const expected = seat.expected;
            seatCleanup.release = await attempt(() =>
              this.control(
                run,
                seat,
                { identity: expected, id: "cleanup" },
                { kind: "release" },
                "cleanup",
              ),
            );
          }
          seat.policyCursor = seat.sequence;
        }
        let finalObservation: HostObservation | undefined;
        if (run.record.request.kind === "test") {
          const primary = run.seats[0];
          try {
            if (!primary || !run.players)
              throw new Error("Run has no initialized observation seat.");
            const before = await this.evaluationObservation(run, false);
            const settleUntil = session.clock.now() + 2000;
            let settled: HostObservation;
            do {
              await session.clock.wait(run.players.timing.intervalMs);
              settled = await this.evaluationObservation(run, false);
            } while (
              before.ticks.after !== null &&
              settled.ticks.after === before.ticks.after &&
              session.clock.now() < settleUntil
            );
            if (
              before.ticks.after !== null &&
              settled.ticks.after === before.ticks.after
            ) {
              const fault = settled.host?.after?.fault;
              if (fault) run.record.end.hostFault = fault;
              throw new Error(
                fault
                  ? `The host did not advance after input release: ${describeHostRuntimeFault(fault)}`
                  : "The host did not advance after input release.",
              );
            }
            finalObservation = await this.evaluationObservation(run, true);
            if (!run.room && run.record.expected) {
              const result = await readHostInputLog(
                (request) => {
                  if (!session.requestHost)
                    throw new Error(
                      "host_unavailable: Studio couldn't reach the game.",
                    );
                  return session.requestHost(request, 5000);
                },
                run.record.expected,
                {
                  scope: finalObservation.scope,
                  controllerId: finalObservation.controllerId,
                },
              );
              run.record.evidence ??= { observation: null, error: null };
              if (result.status === "not-replayable")
                run.record.evidence.replay = {
                  reason: result.reason,
                  message: result.message,
                };
              else {
                if (!result.observation)
                  throw new Error(
                    "The recording has no cut-bound observation.",
                  );
                // Keep the screen capture, with state sampled at the log cut.
                finalObservation = {
                  ...result.observation,
                  visual: finalObservation.visual,
                };
                const inputSource = `${JSON.stringify(result.log)}\n`;
                const file = await open(
                  path.join(run.directory, "input-log.json"),
                  "w",
                  0o600,
                );
                try {
                  await file.writeFile(inputSource);
                } finally {
                  await file.close();
                }
                run.record.evidence.inputLog = {
                  path: `.airjam/artifacts/runs/${run.record.runId}/input-log.json`,
                  sha256: createHash("sha256")
                    .update(inputSource)
                    .digest("hex"),
                  ticks: result.log.ticks,
                  stepMs: result.log.stepMs,
                  entries: result.log.entries.length,
                  fromTick: run.fromTick ?? 0,
                  full: result.full,
                };
              }
            }
            const source = `${JSON.stringify(finalObservation)}\n`;
            const file = await open(
              path.join(run.directory, "final-observation.json"),
              "w",
              0o600,
            );
            try {
              await file.writeFile(source);
            } finally {
              await file.close();
            }
            run.record.evidence = {
              ...run.record.evidence,
              observation: {
                path: `.airjam/artifacts/runs/${run.record.runId}/final-observation.json`,
                sha256: createHash("sha256").update(source).digest("hex"),
              },
              error: null,
            };
            const saveInputLog = run.room?.saveInputLog;
            if (saveInputLog)
              run.record.evidence.inputLog = {
                path: `.airjam/artifacts/runs/${run.record.runId}/input-log.json`,
                fromTick: run.fromTick ?? 0,
                ...(await saveInputLog(
                  path.join(run.directory, "input-log.json"),
                )),
              };
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            run.record.evidence = {
              ...run.record.evidence,
              observation: null,
              error: message,
            };
            if (run.record.end.reason === "completed")
              run.record.end = {
                reason: failureReason(message),
                outcome: "inconclusive",
                message,
                ...(run.record.end.hostFault
                  ? { hostFault: run.record.end.hostFault }
                  : {}),
              };
          }
          if (finalObservation && run.evaluator && run.playEvaluationSent)
            await attempt(() => this.evaluate(run, "final", finalObservation));
          const evaluator = run.evaluator;
          if (evaluator) await attempt(() => evaluator.stop());
        }
        const clip = await liveClip;
        if (clip) {
          try {
            await this.saveClip(
              run,
              withClosingPicture(
                clip,
                reason === "completed" ? finalObservation : undefined,
              ),
            );
          } catch (error) {
            await this.recordLiveClipFailure(run, error);
          }
        }
        // A test in the creator's room hands it back before its players leave,
        // so the room no longer plays on without them.
        if (
          run.record.request.kind === "test" &&
          run.record.request.target.kind === "current" &&
          run.record.profile &&
          run.seats.length > 0 &&
          run.seats.every((seat) => seat.expected)
        ) {
          const steps = run.record.profile.handBack;
          cleanup.handBack = steps
            ? (await attempt(() =>
                this.runProfileSteps(run, session, steps, "cleanup"),
              ))
              ? "returned"
              : "failed"
            : "undeclared";
        }
        for (const seat of run.seats.slice(1)) {
          const extra = seat.extra;
          if (!extra)
            throw new Error("Additional run seat has no owned participant.");
          let disconnected = await attempt(() => extra.close());
          if (!disconnected)
            disconnected = await attempt(() => extra.forceClose());
          if (!disconnected) cleanup.participantsClosed = false;
          const receipt = cleanup.seats.find(
            (candidate) => candidate.seatId === seat.id,
          );
          if (!receipt) throw new Error("Run seat has no cleanup receipt.");
          receipt.disconnection = disconnected;
          await attempt(() =>
            this.trace(run, {
              kind: "seat_left",
              seatId: seat.id,
              disconnection: disconnected,
            }),
          );
        }
        let closed = await attempt(() => session.close());
        if (!closed?.closed) {
          cleanup.forced = true;
          closed = await attempt(() => session.forceClose());
        }
        if (closed) {
          run.closed = closed;
          cleanup.close = {
            closed: closed.closed,
            disconnection: closed.disconnection,
          };
          run.record.session = gameRunSessionIdentitySchema.parse(
            closed.session,
          );
        }
      }
      if (policy && run.record.request.kind === "play")
        await attempt(() => policy.stop());
      const evaluator = run.evaluator;
      if (!run.session && evaluator) await attempt(() => evaluator.stop());
      if (cleanup.close?.closed) await this.finishReplayClip(run, lastPlayTick);
      const scopes = await Promise.allSettled(
        run.scopes.map((close) => close()),
      );
      cleanup.processesClosed = scopes.every(
        (result) => result.status === "fulfilled",
      );
      try {
        assertProcessScopesConfirmed();
      } catch (error) {
        cleanup.processesClosed = false;
        cleanup.errors.push(
          error instanceof Error ? error.message : String(error),
        );
      }
      for (const result of scopes)
        if (result.status === "rejected")
          cleanup.errors.push(
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
          );
      const evaluation = run.record.evaluation;
      if (
        evaluation?.play?.status === "failed" ||
        evaluation?.final?.status === "failed"
      ) {
        run.record.end = {
          reason: "failed",
          outcome: "failed",
          message:
            (evaluation.final?.status === "failed"
              ? evaluation.final
              : evaluation.play
            )?.message ?? "Scenario failed.",
        };
      } else if (run.record.end.reason === "completed") {
        const released =
          cleanup.seats.length === run.record.seats.length &&
          cleanup.seats.every((seat) => seat.release?.status === "applied");
        run.record.end.outcome =
          evaluation?.final?.status === "passed" &&
          run.record.evidence?.observation &&
          cleanup.errors.length === 0 &&
          cleanup.close?.closed &&
          released &&
          cleanup.participantsClosed &&
          cleanup.processesClosed
            ? "passed"
            : "inconclusive";
        if (run.record.end.outcome === "inconclusive")
          run.record.end.message =
            cleanup.errors[0] ??
            (!released
              ? "Cleanup did not confirm every input release."
              : "The final evaluation did not confirm the earlier pass.");
      }
      if (run.build && run.record.build) {
        try {
          await verifyPinnedGameBuild(run.build);
          run.record.build.integrity = "verified";
        } catch (error) {
          run.record.build.integrity = "changed";
          run.record.end = {
            reason: "runtime_replaced",
            ...(run.record.request.kind === "test"
              ? { outcome: "inconclusive" as const }
              : {}),
            message: error instanceof Error ? error.message : String(error),
          };
        }
        // Left out when the game could not be read; that says nothing about the test.
        run.record.build.gameChangedSince = await gameChangedSince(
          run.build,
        ).catch((error) => {
          console.error(error);
          return undefined;
        });
      }
      run.record.cleanup = cleanup;
      run.record.endedAt = new Date().toISOString();
      run.record.state = "ended";
      if (run.traceTruncated)
        run.record.end = {
          reason: "trace_budget",
          ...(run.record.request.kind === "test"
            ? { outcome: "inconclusive" as const }
            : {}),
          message:
            "Trace byte allowance was exhausted; evidence is incomplete.",
        };
      const { end, hostPace, evidence } = run.record;
      const clip = evidence?.clip;
      const replayRendered = run.replayClip && clip?.status === "captured";
      if (hostPace && (end.outcome === "passed" || replayRendered)) {
        const pace = Math.round(hostPace.simulationSpeed * 100);
        end.message += ` The game advanced at ${pace}% of real time.`;
        if (pace < 100)
          end.message +=
            " The seats made decisions in real time, so this result reflects slower play.";
      }
      if (replayRendered) {
        end.message += " The clip was rendered from the match's saved inputs.";
      } else if (
        end.outcome === "passed" &&
        clip?.status === "not-captured" &&
        clip.reason !== "headless"
      ) {
        const reason =
          run.replayClip && clip.reason === "capture-failed"
            ? "The test could not render a clip from its saved inputs."
            : missingClipMessage[clip.reason];
        end.message += ` No clip was saved. ${reason}`;
      }
      await attempt(() =>
        this.trace(run, { kind: "ended", end: run.record.end, cleanup }),
      );
      await attempt(async () => {
        await run.tracing;
        const file = run.traceFile;
        run.traceFile = null;
        await file?.close();
      });
      await attempt(async () => {
        const bytes = await readGameRunArtifact(
          this.options.projectDir,
          run.record.runId,
          "trace.ndjson",
          MAXIMUM_GAME_RUN_TRACE_BYTES,
        );
        if (!bytes) throw new Error("Run trace is missing.");
        run.record.evidence ??= { observation: null, error: null };
        run.record.evidence.trace = {
          path: `.airjam/artifacts/runs/${run.record.runId}/trace.ndjson`,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          bytes: bytes.byteLength,
          truncated: run.traceTruncated,
        };
      });
      if (
        run.record.end.outcome === "passed" &&
        (cleanup.errors.length || run.traceTruncated)
      )
        run.record.end = {
          reason: run.traceTruncated ? "trace_budget" : "error",
          outcome: "inconclusive",
          message: cleanup.errors[0] ?? "Trace byte allowance was exhausted.",
        };
      await this.persist(run);
      if (run.session && cleanup.close?.closed && cleanup.participantsClosed)
        this.options.sessionClosed(run.session.summary.gameSessionId);
      this.prune();
    })().finally(() => run.finished.abort()));
  }
}
