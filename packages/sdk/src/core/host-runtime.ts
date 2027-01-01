import type { AirJamInput, AirJamInputState } from "@air-jam/engine/input";
import type { StoreApi } from "zustand/vanilla";
import type { AnyAirJamAgentContract } from "../agent/agent-contract";
import { emitAirJamDiagnostic } from "../diagnostics";
import { standardMatchPhaseSchema } from "../lifecycle";
import type { AirJamPlayer, RoomCode } from "../protocol";
import { AIRJAM_DEV_LOG_EVENTS } from "../protocol";
import {
  controllerLeasedControlSchema,
  leasedControlRequestSchema,
  type ControllerLeasedControlAck,
} from "../protocol/leased-control";
import { playerColorSchema } from "../protocol/room/frames";
import {
  AIRJAM_CONTROL_CHANNEL,
  AIRJAM_LEASED_CONTROL_REQUEST,
  presentationDocumentSchema,
  presentationRequestSchema,
  roomCodeSchema,
  type ChannelCopy,
  type HapticSignalPayload,
  type PresentationDocument,
  type RunDocument,
  type RuntimeState,
  type SeatId,
  type SoundSignalPayload,
  type StateDocument,
  type ToastSignalPayload,
} from "../room-protocol";
import type { PublishOptions } from "../room-session/channel-state";
import type { HostRoom, RoomRequest } from "../room-session/host-room-session";
import type { RoomSessionStatus } from "../room-session/session-link";
import type { ResolvedAirJamRuntimeTopology } from "../runtime-topology";
import {
  applyHostRuntimeLeasedControl,
  clearHostRuntimeParticipant,
  registerHostAgentContract,
  registerHostRuntimeParticipantReceiver,
} from "../runtime/contracts/control";
import type { HostObservationSurface } from "../runtime/contracts/observation";
import { HostClipRecorder } from "../runtime/host-clip-recorder";
import { registerHostObservationSurface } from "../runtime/host-observation";
import { trackHostSimulation } from "../runtime/host-pace";
import {
  describeHostRuntimeFault,
  hostRuntimeFault,
} from "../runtime/host-runtime-fault";
import { publishEmbeddedGameSettings } from "../settings/embedded-game-settings";
import type { AirJamConfig } from "./config";
import {
  getReconnectingPlayerIds,
  type AirJamConnectionState,
} from "./connection-store";
import type { AirJamDevRuntimeEventDetail } from "./dev-events";
import type { AirJamHostEnvironment } from "./environment";
import { HostInput } from "./host-input";
import { HostRun } from "./host-run";
import type {
  AirJamInputLog,
  AirJamInputLogCut,
  AirJamInputLogEvent,
  AirJamInputLogStart,
} from "./input-log";
import { resolvePhoneJoinUrl } from "./phone-join-url";
import type {
  AirJamStoreRequest,
  AirJamStoreRoom,
  AttachableStore,
  StoreActionCall,
} from "./replicated-store";
import { awaitRoomConfirmation, type RoomActionAck } from "./room-action-ack";
import { SCREEN_LINK_QUIET_MS } from "./room-situation";
import {
  acceptedSettings,
  HostSettings,
  type AirJamSettings,
  type SettingsValues,
} from "./settings";
import type {
  AirJamSimulation,
  AirJamSimulationDeclaration,
} from "./simulation";
import {
  describeUnauthorisedRoom,
  describeUnopenedRoom,
} from "./unopened-room";

export interface HostRuntimeOptions {
  roomId?: string;
  /** Seeds the simulation; a recorded seed and inputs replay the same game. */
  seed?: number;
  settings?: SettingsValues;
  onPlayerJoin?: (player: AirJamPlayer) => void;
  onPlayerLeave?: (controllerId: string) => void;
}

export interface HostRuntimeDependencies {
  config: AirJamConfig;
  store: StoreApi<AirJamConnectionState>;
  /** The orientation fixed by the game declaration, if any. */
  fixedControllerOrientation?: "landscape" | null;
  /** The game's declared controls, read in simulation steps. */
  input?: AirJamInput;
  settings?: AirJamSettings;
  environment: AirJamHostEnvironment;
  /** The game's replicated stores; they sync while the runtime runs. */
  stores: readonly AttachableStore[];
  /** The game's simulation, advanced on the SDK clock while the runtime runs. */
  simulation?: AirJamSimulationDeclaration<
    unknown,
    unknown,
    unknown,
    SettingsValues
  >;
  /** The game's agent contract, published for its room while the runtime runs. */
  agent?: { contract: AnyAirJamAgentContract; gameId: string };
}

/** Builds a game's host core from what its platform provides. */
export type HostRuntimeFactory = (
  dependencies: Omit<
    HostRuntimeDependencies,
    | "stores"
    | "simulation"
    | "agent"
    | "input"
    | "settings"
    | "fixedControllerOrientation"
  >,
  options?: HostRuntimeOptions,
) => HostRuntime;

export type HostObservationCapture = NonNullable<
  HostObservationSurface["capture"]
>;

/** Calls `changed` whenever the room's seats or link change. */
const followRoom = (room: HostRoom, changed: () => void): (() => void) => {
  const releases = [room.on("seats", changed), room.on("status", changed)];
  return () => {
    for (const release of releases) release();
  };
};

/** Closes that mean this host's room is gone, so it opens a new one. */
const ROOM_GONE = new Set<string>(["not-found", "closed"]);

/** How often a run's time is saved with its room while somebody plays. */
const RUN_SAVED_EVERY_MS = 1_000;

/** The phases in which no time runs that a reload could lose, so an idle room may sleep. */
const BETWEEN_MATCHES = new Set<string | null>(["lobby", "ended"]);

/** A picture that stood still this long was asleep or hidden; a heavy scene stalls for less. */
const PICTURE_GONE_MS = 5_000;

/** Nobody answers a waiting match sooner; what comes before was sent while the screen slept. */
const ANSWERS_AFTER_MS = 1_000;

/** A match among agents alone has nobody to wait for. */
const isPerson = (seat: AirJamPlayer | null): boolean =>
  seat !== null && seat.kind !== "agent";

/** The phases in which a match waits for its people after the screen was away. */
const MATCH_UNDER_WAY = new Set<string | null>(["countdown", "playing"]);

/**
 * The host side of one Air Jam room: it opens or reclaims the room, follows
 * its players, receives their input and answers their requests, and
 * publishes the room's presentation and the game's stores. A run of the game
 * lives exactly as long as its room: a page that returns to the room goes on
 * with the run it holds, and a new room starts a new one. It owns no
 * rendering; bindings subscribe to its connection store.
 */
export class HostRuntime {
  /**
   * Settles once the declared simulation is loaded, at once when it needs no
   * loading, and rejects if loading fails.
   */
  readonly ready: Promise<void>;
  readonly store: StoreApi<AirJamConnectionState>;
  /** The input lane; null when the game declares no controls. */
  readonly input: HostInput | null;
  private readonly hostSettings: HostSettings;
  readonly settings: Pick<HostSettings, "declaration" | "read" | "subscribe">;
  private readonly config: AirJamConfig;
  private readonly orientation: "portrait" | "landscape";
  private readonly environment: AirJamHostEnvironment;
  private readonly stores: readonly AttachableStore[];
  private readonly declaresSimulation: boolean;
  private simulationDeclaration: AirJamSimulation<
    unknown,
    unknown,
    unknown,
    SettingsValues
  > | null = null;
  /** The run being played; null until a returning page hears whether its room still has one. */
  private run: HostRun | null = null;
  /** Game time when the run was last saved with its room. */
  private runSavedAt = 0;
  private stopFrames: (() => void) | null = null;
  private readonly agent: HostRuntimeDependencies["agent"];
  private capture: HostObservationCapture | null = null;
  private readonly clips = new HostClipRecorder({
    capture: () => this.capture,
    now: () => this.environment.now(),
    onCaptureError: (error) =>
      this.emitRuntimeEvent({
        event: AIRJAM_DEV_LOG_EVENTS.runtime.clipCaptureFailed,
        code: "clip_capture_failed",
        level: "error",
        message: error instanceof Error ? error.message : String(error),
        roomId: this.roomId ?? undefined,
      }),
  });
  private options: HostRuntimeOptions;
  private running = false;
  private currentRoom: HostRoom | null = null;
  private roomLocked = false;
  /** This page had a room open, so a lost link is an interruption and not a first try. */
  private hadRoom = false;
  /** Since when this screen has been away from its room; null while it is there. */
  private awaySince: number | null = null;
  /** When the last frame was drawn, by date. */
  private drawnAt: number | null = null;
  /** The last room ended with players in it; they need this one's code. */
  private renewed = false;
  private releaseRoom: (() => void) | null = null;
  /** Set while a match waits for its people. */
  private waiting: {
    readonly since: number;
    /** Each player's controls as first heard since; only a change is somebody there. */
    readonly resting: Map<SeatId, string>;
  } | null = null;
  /** Runs while a match under way has nobody at it. */
  private deserted: ReturnType<typeof setTimeout> | null = null;
  /** Takes a channel back from the room's copy; false when the game no longer reads it. */
  private readonly restorers = new Map<
    string,
    (copy: ChannelCopy) => boolean
  >();
  private readonly answerers = new Map<
    string,
    (request: AirJamStoreRequest) => unknown
  >();
  /** Every channel's latest document, so a new room starts with all of them. */
  private readonly published = new Map<
    string,
    { document: StateDocument; options: PublishOptions }
  >();
  /** Who the game knows of; null for somebody who left while this host was away. */
  private knownSeats = new Map<SeatId, AirJamPlayer | null>();
  private joinUrlKey: string | null = null;
  /** Why the current room's last grant request failed. */
  private grantRefusal: string | null = null;
  private topology: ResolvedAirJamRuntimeTopology;
  private releaseRoomControl: (() => void) | null = null;
  private releaseObservation: (() => void) | null = null;

  constructor(
    dependencies: HostRuntimeDependencies,
    options: HostRuntimeOptions = {},
  ) {
    this.hostSettings = new HostSettings(dependencies.settings, {
      ...acceptedSettings(
        dependencies.settings ?? {},
        dependencies.environment.launchSettings ?? {},
      ),
      ...options.settings,
    });
    this.settings = Object.freeze({
      declaration: this.hostSettings.declaration,
      read: this.hostSettings.read,
      subscribe: this.hostSettings.subscribe,
    });
    this.config = dependencies.config;
    this.topology = dependencies.config.topology;
    this.store = dependencies.store;
    if (dependencies.input && !dependencies.simulation)
      throw new Error(
        "A game reads its declared input in simulation steps. Declare a simulation with defineAirJamGame({ simulation }).",
      );
    this.input = dependencies.input
      ? new HostInput(dependencies.input, () => this.environment.now())
      : null;
    this.environment = dependencies.environment;
    this.stores = dependencies.stores;
    this.agent = dependencies.agent;
    this.options = options;
    this.orientation = dependencies.fixedControllerOrientation ?? "portrait";
    const declared = dependencies.simulation;
    this.declaresSimulation = Boolean(declared);
    if (typeof declared === "function")
      this.ready = declared().then((simulation) => {
        this.simulationDeclaration = simulation;
        if (this.run) this.simulateRun(this.run);
        if (!this.running) return;
        this.stopFrames = this.startFrames();
        const roomId = this.roomId;
        if (roomId) this.bindObservation(roomId);
      });
    else {
      this.simulationDeclaration = declared ?? null;
      this.ready = Promise.resolve();
    }
  }

  /** The exception that stopped this host's display loop, if any. */
  get fault(): HostRun["fault"] {
    return this.run?.fault ?? null;
  }

  /**
   * The run's simulation clock, a new one with every run; null before the
   * run, while the simulation loads or when the game declares none.
   */
  get simulation(): HostRun["clock"] {
    return this.run?.clock ?? null;
  }

  /**
   * The room this host holds while it runs: what a launcher serves its
   * embedded game's frame from, and what it tells which activity is on screen.
   */
  get room(): HostRoom | null {
    return this.currentRoom;
  }

  /**
   * Game time in milliseconds since the run began: the steps taken when the
   * game declares a simulation, else the time it played.
   */
  readonly now = (): number => this.run?.timeMs ?? 0;

  /** Whether this match's input log has reached its time or entry limit. */
  get inputLogFull(): boolean {
    return this.run?.logFull ?? false;
  }

  /** Everything that reached this simulated game, from its real seed. */
  inputLog(cut?: AirJamInputLogCut): AirJamInputLog {
    if (!this.run)
      throw new Error("replay_loading: This host is still finding its room.");
    return this.run.log(this.environment.defaultStoreDomain, cut);
  }

  readonly updateSettings = (
    patch: SettingsValues,
    expectedRevision: number,
  ) => {
    if (this.simulation?.stepping)
      throw new Error(
        "AJ_SETTING_INVALID: Settings change between simulation steps.",
      );
    // The input log starts from the settings the simulation was created with.
    if (this.declaresSimulation && !this.simulation)
      throw new Error(
        "AJ_SETTING_INVALID: Settings change once the game's simulation has loaded.",
      );
    const updated = this.hostSettings.update(
      patch,
      expectedRevision,
      (revision) => {
        this.recordRoomEvent("settings", { patch: { ...patch }, revision });
      },
    );
    this.publishPresentation();
    return updated;
  };

  /** The room this host is in or asking for, if any. */
  get roomId(): RoomCode | null {
    return this.currentRoom?.code ?? this.requestedCode ?? null;
  }

  /** The code the page asked for, which a local server honours. */
  private get requestedCode(): RoomCode | undefined {
    if (this.environment.requestedRoomId)
      return this.environment.requestedRoomId;
    if (this.options.roomId)
      return roomCodeSchema.parse(this.options.roomId.toUpperCase());
    return undefined;
  }

  setOptions(options: HostRuntimeOptions): void {
    this.options = options;
  }

  setTopology(topology: ResolvedAirJamRuntimeTopology): void {
    if (JSON.stringify(this.topology) === JSON.stringify(topology)) return;
    this.topology = topology;
    this.joinUrlKey = null;
    this.refreshJoinUrl(true);
  }

  /** Opens or reclaims the room and keeps it until the returned stop is called. */
  start(): () => void {
    if (this.running) throw new Error("Host runtime is already running.");
    this.running = true;
    const initial = this.store.getState();
    initial.setMode(this.environment.runMode);
    initial.setRole("host");
    initial.setError(undefined);
    this.environment.setDevLogContext({
      role: "host",
      roomId: this.roomId ?? undefined,
    });
    const storeRoom = this.storeRoom();
    const detachStores = this.stores.map((store) =>
      store.attach({
        room: storeRoom,
        connection: this.store,
        defaultStoreDomain: this.environment.defaultStoreDomain,
        controlTarget: this.environment.controlTarget,
        now: this.now,
        emitDevEvent: (detail) => this.environment.emitDevEvent(detail),
        settings: () => this.settings.read().values,
      }),
    );
    const stopFollowingPhase = this.store.subscribe((state, previous) => {
      if (state.matchPhase !== previous.matchPhase) this.publishPresentation();
    });
    // The platform that frames this game draws its settings and changes them.
    const stopOfferingSettings = this.environment.embedded
      ? publishEmbeddedGameSettings({
          declaration: this.hostSettings.declaration,
          read: this.hostSettings.read,
          subscribe: this.hostSettings.subscribe,
          update: this.updateSettings,
        })
      : () => {};
    const stopRecordingActions = this.recordActions();
    const resume = this.environment.readResume();
    // A page that may be returning to a run waits for its room to say.
    if (!resume && !this.environment.embedded) this.beginRun();
    this.openRoom(resume);
    this.refreshJoinUrl();
    return () => {
      stopFollowingPhase();
      stopOfferingSettings();
      this.clips.dispose();
      for (const stop of stopRecordingActions) stop();
      this.stopFrames?.();
      this.stopFrames = null;
      this.closeRoom();
      for (const detach of detachStores) detach();
      this.run = null;
      this.knownSeats.clear();
      if (this.deserted) clearTimeout(this.deserted);
      this.releaseRoomControl?.();
      this.releaseRoomControl = null;
      this.joinUrlKey = null;
      this.environment.setDevLogContext({
        role: undefined,
        roomId: undefined,
        traceId: undefined,
      });
      this.running = false;
    };
  }

  /**
   * Lets agents receive an image of what the host draws. Pass null when the
   * drawing surface goes away.
   */
  readonly setObservationCapture = (
    capture: HostObservationCapture | null,
  ): void => {
    if (capture !== this.capture) this.clips.dispose();
    if (Boolean(capture) === Boolean(this.capture)) {
      this.capture = capture;
      return;
    }
    this.capture = capture;
    const roomId = this.roomId;
    if (this.running && roomId) this.bindObservation(roomId);
  };

  readonly setRuntimeState = (runtimeState: RuntimeState): void => {
    this.waiting = null;
    this.turnRuntime(runtimeState, false);
  };

  private turnRuntime(runtimeState: RuntimeState, awaitsPeople: boolean): void {
    const state = this.store.getState();
    const previous = state.runtimeState;
    if (previous === runtimeState && state.awaitsPeople === awaitsPeople)
      return;
    state.setRuntimeState(runtimeState, awaitsPeople);
    if (previous === runtimeState) return this.publishPresentation();
    this.recordRoomEvent("runtime", { runtimeState });
    this.emitRuntimeEvent({
      event: AIRJAM_DEV_LOG_EVENTS.runtime.phaseTransition,
      message: "Host runtime phase transition",
      roomId: this.roomId ?? undefined,
      data: { from: previous, to: runtimeState },
    });
    this.publishPresentation();
  }

  readonly pauseRuntime = (): void => this.setRuntimeState("paused");

  readonly resumeRuntime = (): void => this.setRuntimeState("playing");

  readonly sendSignal = ((
    type: "HAPTIC" | "TOAST",
    payload: HapticSignalPayload | ToastSignalPayload,
    targetId?: string,
  ): void => {
    this.currentRoom?.signal(
      type === "HAPTIC" ? "haptic" : "toast",
      payload,
      targetId,
    );
  }) as {
    (type: "HAPTIC", payload: HapticSignalPayload, targetId?: string): void;
    (type: "TOAST", payload: ToastSignalPayload, targetId?: string): void;
  };

  /** Plays a sound on one phone or every phone. */
  readonly playSoundOnControllers = (
    sound: SoundSignalPayload,
    targetId?: string,
  ): void => {
    this.currentRoom?.signal("sound", sound, targetId);
  };

  /** Frees a player's seat; settles once the room confirms it left. */
  readonly removeController = (
    controllerId: string,
  ): Promise<RoomActionAck> => {
    const room = this.currentRoom;
    if (!room || room.status.phase !== "open")
      return Promise.resolve({
        ok: false,
        message: "The host is not connected to a room.",
      });
    if (!room.seats.some((seat) => seat.id === controllerId))
      return Promise.resolve({
        ok: false,
        message: "That player is not in the room.",
      });
    const confirmation = awaitRoomConfirmation({
      follow: (changed) => followRoom(room, changed),
      confirmed: () => !room.seats.some((seat) => seat.id === controllerId),
      lost: () => room.status.phase !== "open",
      unconfirmed: "The room did not confirm the player left.",
    });
    room.remove(controllerId);
    return confirmation;
  };

  /**
   * Gives a player the colour the game shows them in, so the screen's
   * player bar, its controller windows and the player's own phone show
   * them the same way. A player no longer in the room is left alone.
   */
  readonly setPlayerColor = (controllerId: string, color: string): void => {
    const valid = playerColorSchema.parse(color);
    const room = this.currentRoom;
    if (!room?.seats.some((seat) => seat.id === controllerId)) return;
    room.setColor(controllerId, valid);
  };

  /** Whether new players may join; held across reconnects and new rooms. */
  readonly setRoomLocked = (locked: boolean): void => {
    this.roomLocked = locked;
    this.currentRoom?.configure({ locked });
  };

  /** Applies an action a recorded match applied between steps, as a replay does. */
  readonly replayAction = (call: StoreActionCall): void => {
    for (const store of this.stores) store.replayAction(call);
  };

  /**
   * Ends this room for every device and opens a new one with a new code;
   * settles once the new room welcomes this host.
   */
  readonly resetRoom = (): Promise<RoomActionAck> => {
    if (!this.running)
      return Promise.resolve({
        ok: false,
        message: "The host is not running.",
      });
    this.emitRuntimeEvent({
      event: AIRJAM_DEV_LOG_EVENTS.runtime.hostResetRoomRequested,
      message: "Host ended its room to open a new one",
      roomId: this.roomId ?? undefined,
    });
    this.currentRoom?.end();
    this.replaceRoom();
    const room = this.currentRoom;
    if (!room)
      return Promise.resolve({ ok: false, message: "No new room opened." });
    return awaitRoomConfirmation({
      follow: (changed) => followRoom(room, changed),
      confirmed: () => room.status.phase === "open",
      lost: () => room.status.phase === "closed",
      unconfirmed: "The new room did not open.",
    });
  };

  /** The view replicated stores have of this host's room. */
  private storeRoom(): AirJamStoreRoom {
    return {
      role: "host",
      publish: (channel, document, options) => {
        this.published.set(channel, { document, options });
        this.currentRoom?.publish(channel, document, options);
      },
      onRestore: (channel, restore) => {
        this.restorers.set(channel, restore);
        return () => this.restorers.delete(channel);
      },
      answer: (channel, answer) => {
        this.answerers.set(channel, answer);
        return () => this.answerers.delete(channel);
      },
    };
  }

  private publishPresentation(): void {
    this.store.getState().setControllerOrientation(this.orientation);
    const run = this.run;
    if (!run) return;
    const { runtimeState, awaitsPeople, matchPhase } = this.store.getState();
    this.runSavedAt = run.timeMs;
    const document: PresentationDocument = {
      runtimeState,
      ...(awaitsPeople ? { waiting: true } : {}),
      orientation: this.orientation,
      run: {
        timeMs: run.timeMs,
        ...(run.clock ? { tick: run.clock.ticks } : {}),
        savedAt: this.environment.date(),
        ...(matchPhase ? { matchPhase } : {}),
        settings: { ...this.settings.read().values },
        seats: Object.fromEntries(
          [...this.knownSeats.keys()].map((id) => [id, {}]),
        ),
      },
    };
    const channel = this.environment.presentationChannel;
    this.published.set(channel, { document, options: {} });
    this.currentRoom?.publish(channel, document, {});
  }

  /**
   * Starts a run: a new one with everything as the game first declares it, or
   * the one the room still holds, whose stores are already restored.
   */
  private beginRun(
    held?: Omit<RunDocument, "seats"> &
      Pick<AirJamInputLogStart, "seats" | "copies">,
  ): void {
    this.stopFrames?.();
    this.stopFrames = null;
    if (held) this.hostSettings.restore(held.settings);
    else {
      for (const store of this.stores) store.reset();
      const state = this.store.getState();
      state.resetRuntimeState();
      state.setMatchPhase(null);
    }
    const run = new HostRun({
      seed: this.options.seed ?? this.environment.seed(),
      settings: this.settings.read().values,
      simulated: this.declaresSimulation,
      now: this.environment.now,
      drawn: this.environment.frames !== undefined,
      playing: () =>
        this.store.getState().runtimeState === "playing" && !this.peopleTold,
      ...(held
        ? {
            start: {
              timeMs: held.timeMs,
              tick: held.tick ?? 0,
              seats: held.seats,
              copies: held.copies,
            },
          }
        : {}),
    });
    this.run = run;
    this.simulateRun(run);
    this.store.getState().setRun(this.store.getState().run + 1);
    this.publishPresentation();
    this.stopFrames = this.startFrames();
  }

  private simulateRun(run: HostRun): void {
    const simulation = this.simulationDeclaration;
    if (!simulation) return;
    run.simulate(simulation, {
      sample: () => this.input?.sample() ?? [],
      stepping: () => this.saveRunWhenDue(run),
      input: (controllerId) => this.input?.read(controllerId) ?? {},
      players: () => this.store.getState().players,
      reconnectingPlayerIds: () =>
        getReconnectingPlayerIds(this.store.getState().players),
      settings: () => this.settings.read().values,
    });
  }

  private saveRunWhenDue(run: HostRun): void {
    const { matchPhase, players } = this.store.getState();
    if (
      run.timeMs - this.runSavedAt >= RUN_SAVED_EVERY_MS &&
      !BETWEEN_MATCHES.has(matchPhase) &&
      players.some((player) => player.connected)
    )
      this.publishPresentation();
  }

  /** The screen has been away long enough that everybody was told. */
  private get peopleTold(): boolean {
    return (
      this.awaySince !== null &&
      this.environment.date() - this.awaySince >= SCREEN_LINK_QUIET_MS
    );
  }

  /** The room welcomed this page for the first time: its run goes on here, or it gets this page's. */
  private enterRoom(room: HostRoom): void {
    const copies = new Map(room.roomCopies.map((copy) => [copy.channel, copy]));
    const presentation = presentationDocumentSchema.safeParse(
      copies.get(this.environment.presentationChannel)?.document,
    );
    const held = presentation.data?.run;
    // Every store or none: a store whose shape changed makes it another game.
    const whole =
      held !== undefined &&
      [...this.restorers].every(([channel, restore]) => {
        const copy = copies.get(channel);
        return copy !== undefined && restore(copy);
      });
    if (!presentation.success || !whole) {
      if (!this.run || copies.size > 0) this.beginRun();
      return;
    }
    const phase = standardMatchPhaseSchema.safeParse(held.matchPhase);
    const state = this.store.getState();
    const { runtimeState, waiting } = presentation.data;
    state.setRuntimeState(runtimeState, waiting);
    state.setMatchPhase(phase.success ? phase.data : null);
    const seats = [...room.seats];
    const here = new Map(seats.map((seat) => [seat.id, seat]));
    this.knownSeats = new Map(
      Object.keys(held.seats).map((id) => [id, here.get(id) ?? null]),
    );
    this.beginRun({
      ...held,
      seats: seats.filter((seat) => this.knownSeats.has(seat.id)),
      copies: [this.environment.presentationChannel, ...this.restorers.keys()]
        .map((channel) => copies.get(channel))
        .filter((copy) => copy !== undefined),
    });
    this.followSeats(seats);
    this.waitForPeople(this.environment.date() - held.savedAt);
  }

  /**
   * After an absence people noticed, a match under way holds until somebody
   * is at it: until they resume it, or do anything else.
   */
  private waitForPeople(awayMs: number): void {
    const { matchPhase, runtimeState, awaitsPeople } = this.store.getState();
    if (
      !awaitsPeople &&
      (awayMs < SCREEN_LINK_QUIET_MS ||
        runtimeState === "paused" ||
        !MATCH_UNDER_WAY.has(matchPhase) ||
        ![...this.knownSeats.values()].some(isPerson))
    )
      return;
    this.turnRuntime("paused", true);
    this.waiting = { since: this.environment.date(), resting: new Map() };
  }

  /** A player did something; a phone's first controls only say where they rest. */
  private somebodyActs(seat: SeatId, controls?: AirJamInputState): void {
    if (!this.waiting) return;
    const { since, resting } = this.waiting;
    const early = this.environment.date() - since < ANSWERS_AFTER_MS;
    if (controls) {
      const touched = JSON.stringify(controls);
      const rest = resting.get(seat);
      if (early || rest === undefined) resting.set(seat, touched);
      if (rest === undefined || rest === touched) return;
    }
    if (!early) this.resumeRuntime();
  }

  /** Follows whether a drawn match still has anybody at it. */
  private watchForDesertion(seats: readonly AirJamPlayer[]): void {
    if (this.deserted) clearTimeout(this.deserted);
    this.deserted =
      this.environment.frames &&
      seats.length > 0 &&
      !seats.some((seat) => seat.connected)
        ? setTimeout(
            () => this.waitForPeople(SCREEN_LINK_QUIET_MS),
            SCREEN_LINK_QUIET_MS,
          )
        : null;
  }

  /** Since when nobody has seen this screen play, now that its link is gone. */
  private lastSeen(): number {
    return this.drawnAt ?? this.environment.date();
  }

  /** The room is over and the run with it; everybody who was in it has left. */
  private replaceRoom(): void {
    this.closeRoom();
    this.environment.writeResume(null);
    this.followSeats([]);
    this.beginRun();
    this.openRoom(null);
  }

  /** Opens a session to a new room, or to the one `resume` names. */
  private openRoom(resume: ReturnType<AirJamHostEnvironment["readResume"]>) {
    // An embedded host's room is its parent's, already granted; only a host
    // that opens its own room proves it may.
    const endpoint = this.environment.embedded
      ? undefined
      : this.config.hostGrantEndpoint;
    this.grantRefusal = null;
    const key = resume?.key ?? this.environment.createKey();
    const room = this.environment.openRoom({
      key,
      code: resume?.code ?? this.requestedCode,
      instance: resume?.instance,
      seats: this.config.maxPlayers,
      ...(this.input ? { input: this.input.declaration } : {}),
      ...(endpoint
        ? {
            credential: () => this.requestHostGrant(endpoint),
          }
        : {}),
    });
    this.currentRoom = room;
    let entered = false;
    if (this.roomLocked) room.configure({ locked: true });
    for (const [channel, { document, options }] of this.published)
      room.publish(channel, document, options);
    const releases = [
      room.on("status", (status) => {
        const first = status.phase === "open" && !entered;
        entered ||= first;
        this.followStatus(room, key, status, first);
      }),
      room.on("seats", (seats) => this.followSeats(seats)),
      room.on("input", ({ seat, state }) => {
        this.somebodyActs(seat, state);
        this.input?.receive(seat, state);
      }),
      room.on("inputBaseline", (seat) => this.input?.release(seat)),
      room.on("request", (request) => this.answer(room, request)),
    ];
    this.releaseRoom = () => {
      for (const release of releases) release();
      room.close();
    };
    entered = room.status.phase === "open";
    this.followStatus(room, key, room.status, entered);
  }

  private async requestHostGrant(endpoint: string): Promise<string> {
    this.grantRefusal = null;
    try {
      return await this.environment.requestHostGrant(
        endpoint,
        this.config.appId,
      );
    } catch (error) {
      if (error instanceof Error) this.grantRefusal = error.message;
      throw error;
    }
  }

  private closeRoom(): void {
    this.releaseRoom?.();
    this.releaseRoom = null;
    this.currentRoom = null;
  }

  private followStatus(
    room: HostRoom,
    key: string,
    status: RoomSessionStatus,
    /** The room answers this page for the first time. */
    first: boolean,
  ): void {
    if (room !== this.currentRoom) return;
    const state = this.store.getState();
    if (status.phase !== "open" && this.hadRoom)
      this.awaySince ??= this.lastSeen();
    this.emitRuntimeEvent({
      event: AIRJAM_DEV_LOG_EVENTS.runtime.roomStatus,
      message: `Host room ${status.phase}`,
      roomId: room.code ?? undefined,
      data: { ...status },
    });
    switch (status.phase) {
      case "connecting":
        state.setStatus("connecting");
        state.setSituation({ kind: this.hadRoom ? "reconnecting" : "joining" });
        return;
      case "waiting":
        state.setStatus("connecting");
        state.setQueuePosition(status.position);
        state.setSituation({ kind: "queued", position: status.position });
        return;
      case "reconnecting":
        state.setStatus("reconnecting");
        state.setQueuePosition(null);
        state.setSituation({
          kind: this.hadRoom
            ? "reconnecting"
            : status.reason === "try-later"
              ? "busy"
              : "unreachable",
        });
        // Before its first room a host has nothing to come back to: say what it
        // waits for, past a first miss that the next try repairs.
        if (
          state.roomId === null &&
          !this.environment.embedded &&
          status.attempt > 1
        )
          state.setError(
            this.grantRefusal ?? describeUnopenedRoom(this.topology),
          );
        return;
      case "open": {
        const code = room.code;
        const instance = room.instance;
        if (!code || !instance) return;
        state.setQueuePosition(null);
        state.setError(undefined);
        state.setRoomId(code);
        state.setStatus("connected");
        this.hadRoom = true;
        state.setSituation({ kind: this.renewed ? "renewed" : "settled" });
        this.environment.writeResume({ key, code, instance });
        this.environment.setDevLogContext({ role: "host", roomId: code });
        const awayMs =
          this.awaySince === null
            ? 0
            : this.environment.date() - this.awaySince;
        this.awaySince = null;
        if (first) this.enterRoom(room);
        else this.waitForPeople(awayMs);
        this.bindRoomControl();
        this.refreshJoinUrl();
        return;
      }
      case "closed": {
        state.setStatus("disconnected");
        state.setQueuePosition(null);
        if (status.reason === "owner") return;
        // An embedded host's room is its parent's; the parent replaces it.
        if (
          ROOM_GONE.has(status.reason) &&
          this.running &&
          !this.environment.embedded
        ) {
          this.renewed ||= this.knownSeats.size > 0;
          this.replaceRoom();
          return;
        }
        // Whatever run this page came back for is out of reach now.
        if (!this.run) this.beginRun();
        state.setSituation({ kind: "ended", reason: status.reason });
        const message =
          this.grantRefusal ??
          (status.reason === "unauthorised" && !this.environment.embedded
            ? describeUnauthorisedRoom(
                this.topology,
                Boolean(this.config.hostGrantEndpoint),
              )
            : `The room closed the connection: ${status.reason}.`);
        emitAirJamDiagnostic({
          code: "AJ_HOST_BOOTSTRAP_FAILED",
          severity: "error",
          message,
          details: { reason: status.reason, roomId: room.code ?? null },
        });
        state.setError(message);
        return;
      }
    }
  }

  private followSeats(seats: readonly AirJamPlayer[]): void {
    const roomId = this.roomId;
    const next = new Map(seats.map((seat) => [seat.id, seat]));
    for (const seat of seats) {
      const known = this.knownSeats.get(seat.id);
      if (JSON.stringify(known) === JSON.stringify(seat)) continue;
      this.recordRoomEvent("seat", { seat });
      if (!seat.connected) this.input?.release(seat.id);
      if (!this.knownSeats.has(seat.id))
        setTimeout(() => this.options.onPlayerJoin?.(seat), 0);
    }
    for (const id of this.knownSeats.keys()) {
      if (next.has(id)) continue;
      this.recordRoomEvent("left", { seat: id });
      this.input?.clearInput(id);
      if (roomId)
        clearHostRuntimeParticipant(this.environment.controlTarget, roomId, id);
      this.options.onPlayerLeave?.(id);
    }
    const changed =
      next.size !== this.knownSeats.size ||
      [...next.keys()].some((id) => !this.knownSeats.has(id));
    this.knownSeats = next;
    const state = this.store.getState();
    state.setPlayers(seats);
    this.watchForDesertion(seats);
    if (changed) this.publishPresentation();
    if (this.renewed && seats.length > 0) {
      this.renewed = false;
      if (state.situation.kind === "renewed")
        state.setSituation({ kind: "settled" });
    }
  }

  /** Answers a phone's request on a channel this host holds; others are not its to answer. */
  private answer(room: HostRoom, request: RoomRequest): void {
    const respond = (result: unknown) =>
      room.respond(request.seat, request.id, result);
    if (request.channel === this.environment.presentationChannel) {
      const parsed = presentationRequestSchema.safeParse(request.name);
      if (!parsed.success) return respond({ ok: false });
      this.setRuntimeState(parsed.data === "pause" ? "paused" : "playing");
      return respond({ runtimeState: this.store.getState().runtimeState });
    }
    if (request.channel === AIRJAM_CONTROL_CHANNEL) {
      if (request.name !== AIRJAM_LEASED_CONTROL_REQUEST) return;
      return respond(this.applyLeasedControl(request));
    }
    const answer = this.answerers.get(request.channel);
    if (!answer) return;
    this.somebodyActs(request.seat);
    respond(
      answer({
        seat: request.seat,
        name: request.name,
        payload: request.payload,
      }),
    );
  }

  private applyLeasedControl(request: RoomRequest): ControllerLeasedControlAck {
    const roomId = this.roomId;
    const parsed = leasedControlRequestSchema.safeParse(request.payload);
    if (!parsed.success || !roomId)
      return { status: "rejected", reason: "invalid_request" };
    const control = controllerLeasedControlSchema.safeParse({
      ...parsed.data,
      roomId,
      controllerId: request.seat,
    });
    if (!control.success)
      return { status: "rejected", reason: "invalid_request" };
    try {
      return applyHostRuntimeLeasedControl(
        this.environment.controlTarget,
        control.data,
      );
    } catch (error) {
      emitAirJamDiagnostic({
        code: "AJ_PARTICIPANT_CONTROL_RUNTIME_UNAVAILABLE",
        severity: "error",
        message:
          error instanceof Error
            ? error.message
            : "Participant control runtime is unavailable.",
        details: { roomId },
      });
      return { status: "unconfirmed", reason: "runtime_unavailable" };
    }
  }

  private startFrames(): () => void {
    const run = this.run;
    const clock = run?.clock;
    const frames = this.environment.frames;
    const loading = this.declaresSimulation && !clock;
    if (!run || loading || !frames || !this.running) return () => {};
    clock?.rest();
    const tracked = clock ? trackHostSimulation(clock.pace) : null;
    const stop = frames((now) => {
      if (run.fault) return;
      this.noteDrawn();
      try {
        run.frame(now);
        this.saveRunWhenDue(run);
      } catch (error) {
        const fault = hostRuntimeFault(error);
        run.fault = fault;
        stop();
        this.emitRuntimeEvent({
          event: AIRJAM_DEV_LOG_EVENTS.runtime.hostFrameFault,
          level: "error",
          message: describeHostRuntimeFault(fault),
          roomId: this.roomId ?? undefined,
          data: { fault },
        });
      }
    });
    return () => {
      stop();
      tracked?.release();
    };
  }

  private noteDrawn(): void {
    const now = this.environment.date();
    const stillMs = now - (this.drawnAt ?? now);
    this.drawnAt = now;
    if (stillMs >= PICTURE_GONE_MS) this.waitForPeople(stillMs);
  }

  private refreshJoinUrl(preserveLocalControllerUrl = false): void {
    if (!this.running) return;
    const state = this.store.getState();
    const roomId = this.currentRoom?.code ?? null;
    if (!roomId) {
      this.joinUrlKey = null;
      state.setJoinUrls("", "", "loading");
      return;
    }
    const key = `${roomId}\0${JSON.stringify(this.topology)}`;
    if (key === this.joinUrlKey) return;
    this.joinUrlKey = key;
    state.setJoinUrls(
      "",
      preserveLocalControllerUrl ? state.localControllerUrl : "",
      this.topology.publicHost ? "loading" : "unavailable",
    );
    this.environment.controllerUrls(roomId, this.topology).then(
      ({ joinUrl, localControllerUrl }) => {
        if (this.joinUrlKey !== key) return;
        const phoneUrl = this.topology.publicHost
          ? (resolvePhoneJoinUrl(
              this.environment.embedded?.joinUrl ?? joinUrl,
            ) ?? "")
          : "";
        this.store
          .getState()
          .setJoinUrls(
            phoneUrl,
            this.environment.embedded?.localControllerUrl ?? localControllerUrl,
            phoneUrl ? "ready" : "unavailable",
          );
      },
      () => {
        if (this.joinUrlKey === key)
          this.store.getState().setJoinUrls("", "", "unavailable");
      },
    );
  }

  private emitRuntimeEvent({
    level = "info",
    ...detail
  }: Omit<AirJamDevRuntimeEventDetail, "role" | "event"> & {
    event: (typeof AIRJAM_DEV_LOG_EVENTS.runtime)[keyof typeof AIRJAM_DEV_LOG_EVENTS.runtime];
  }): void {
    this.environment.emitDevEvent({ ...detail, level, role: "host" });
  }

  private recordRoomEvent(event: AirJamInputLogEvent, payload: object): void {
    this.run?.record(event, payload);
  }

  /** Records store actions applied between steps; a step's own actions replay with it. */
  private recordActions(): (() => void)[] {
    if (!this.declaresSimulation) return [];
    return this.stores.map((store) =>
      store.subscribeHostActions(
        ({ actionName, payload, storeDomain, context }) => {
          if (this.simulation?.stepping) return;
          this.recordRoomEvent("action", {
            actionName,
            payload,
            storeDomain,
            actor: { id: context.actorId, role: context.role },
          });
        },
        { includeRejected: true },
      ),
    );
  }

  /** Admission control for controllers this host leases to agents and tools. */
  private bindRoomControl(): void {
    const roomId = this.roomId;
    if (!roomId) return;
    this.releaseRoomControl?.();
    this.releaseRoomControl = null;
    const target = this.environment.controlTarget;
    const unregisterContract = this.agent
      ? registerHostAgentContract(target, {
          roomId,
          gameId: this.agent.gameId,
          contract: this.agent.contract,
          players: () => this.store.getState().players,
          settings: { read: this.settings.read, update: this.updateSettings },
        })
      : null;
    this.bindObservation(roomId);
    const unregister = registerHostRuntimeParticipantReceiver(target, roomId, {
      seats: () => {
        const room = this.currentRoom;
        return room?.instance
          ? { instance: room.instance, seats: this.store.getState().players }
          : null;
      },
      now: this.now,
      clips: this.clips,
      timeline: () =>
        this.run?.readTimeline(this.environment.defaultStoreDomain) ?? {
          status: "unavailable",
          reason: "simulation-loading",
        },
      inputLog: (cut) => this.inputLog(cut),
      inputLogFull: () => this.inputLogFull,
      ...(this.declaresSimulation && { replay: true as const }),
      input: this.input ?? undefined,
      readState: () => {
        const state = this.store.getState();
        return {
          runtimeState: state.runtimeState,
          connectionStatus: state.connectionStatus,
          fault: this.fault,
        };
      },
      readMatchPhase: () => this.store.getState().matchPhase,
      isParticipant: (controllerId) =>
        this.store
          .getState()
          .players.some(
            (player) => player.id === controllerId && player.connected,
          ),
    });
    this.releaseRoomControl = () => {
      unregister();
      this.releaseObservation?.();
      this.releaseObservation = null;
      unregisterContract?.();
    };
  }

  /** Publishes what the simulation declares agents see, and the host's image. */
  private bindObservation(roomId: RoomCode): void {
    this.clips.dispose();
    this.releaseObservation?.();
    this.releaseObservation = null;
    const simulation = this.simulationDeclaration;
    const clock = this.simulation;
    if (!clock && !this.capture) return;
    this.releaseObservation = registerHostObservationSurface(
      this.environment.controlTarget,
      roomId,
      {
        read: (context) =>
          simulation?.observe && clock
            ? {
                state: simulation.observe(clock.sim, {
                  ...context,
                  settings: this.settings.read().values,
                }),
                tick: clock.ticks,
              }
            : { state: {}, ...(clock ? { tick: clock.ticks } : {}) },
        ...(this.capture
          ? { capture: (options) => this.capture?.(options) ?? null }
          : {}),
      },
    );
  }
}
