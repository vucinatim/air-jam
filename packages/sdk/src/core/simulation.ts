import type { PlayerProfile } from "../protocol";
import type { HostObservationContext } from "../runtime/contracts/observation";
import type { SettingsValues } from "./settings";

/** What one simulation step can read and do. */
export interface AirJamStepContext<
  TInput,
  TEvent,
  TSettings = Record<string, never>,
> {
  /** Steps taken since the run began, starting at 1. */
  tick: number;
  /** Game time in milliseconds at the end of this step, as actions read it. */
  now: number;
  settings: TSettings;
  stepMs: number;
  dtSeconds: number;
  /** Seeded randomness: the same seed and inputs replay the same game. */
  random: () => number;
  /** A player's controls for this step; released and centred before any input. */
  input: (controllerId: string) => TInput;
  players: readonly PlayerProfile[];
  /**
   * Players whose phone dropped and is trying to resume. They stay in
   * `players` meanwhile; each game decides whether to wait for them.
   */
  reconnectingPlayerIds: readonly string[];
  /** Reports something that happened, such as a hit, for sound and feedback. */
  emit: (event: TEvent) => void;
}

/**
 * A game's authoritative simulation: state the host advances in fixed steps
 * on the SDK's clock. Drawing reads it and never advances it, so the same
 * game runs in a browser, headless, or faster than real time. The clock only
 * steps while the room is playing: a paused game keeps its game time.
 */
export interface AirJamSimulation<
  TSim,
  TInput = unknown,
  TEvent = never,
  TSettings = Record<string, never>,
> {
  /** Milliseconds of game time per step. */
  stepMs: number;
  /**
   * A new simulation, as the run begins and again whenever the host's page
   * reloads: then the stores hold the match under way and `now` is its game
   * time, zero in a new run. What must outlive a reload belongs in a store.
   */
  create(context: {
    random: () => number;
    settings: TSettings;
    now: number;
  }): TSim;
  step(sim: TSim, context: AirJamStepContext<TInput, TEvent, TSettings>): void;
  /** A short room-timeline line for an emitted event; omit sounds, hits and haptics. */
  moment?(event: TEvent): string | null | undefined;
  /**
   * What agents and tests see of the simulation: plain JSON, read between
   * steps. The clock's tick is published with it.
   */
  observe?(
    sim: TSim,
    context: HostObservationContext & { settings: TSettings },
  ): Record<string, unknown>;
}

/**
 * A simulation, or a loader for one. A loader keeps the simulation's code,
 * such as a physics engine, out of the controller: only the host loads it,
 * before the first step.
 */
export type AirJamSimulationDeclaration<
  TSim = unknown,
  TInput = unknown,
  TEvent = unknown,
  TSettings = Record<string, never>,
> =
  | AirJamSimulation<TSim, TInput, TEvent, TSettings>
  | (() => Promise<AirJamSimulation<TSim, TInput, TEvent, TSettings>>);

export const defineAirJamSimulation = <
  TSim,
  TInput = unknown,
  TEvent = never,
  TSettings = Record<string, never>,
>(
  simulation: AirJamSimulation<TSim, TInput, TEvent, TSettings>,
): AirJamSimulation<TSim, TInput, TEvent, TSettings> => simulation;

/** Deterministic 32-bit generator (mulberry32). */
export const createSeededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

export interface SimulationFrame<TSim> {
  sim: TSim;
  tick: number;
  /** How far drawing is between the last step and the next, from 0 to 1. */
  alpha: number;
}

/** How closely real-time play keeps up: steps dropped mean slow motion. */
export interface SimulationPace {
  frames: number;
  wallMs: number;
  simulatedMs: number;
}

/** What the clock needs from the room its simulation is played in. */
export interface SimulationRoom<TInput, TSettings> {
  /** Called before each step with its tick, to sample input for it. */
  beginStep: (tick: number) => void;
  settings?: () => TSettings;
  input: (controllerId: string) => TInput;
  players: () => readonly PlayerProfile[];
  reconnectingPlayerIds: () => readonly string[];
  /** Whether game time passes now. */
  playing: () => boolean;
}

/** Game time one drawn frame can hold; a longer gap was a stall or a nap. */
export const MAX_FRAME_DELTA_MS = 250;
const MAX_STEPS_PER_FRAME = 5;

/**
 * Advances one simulation. Real-time play calls `frame` once per display
 * frame; tests and replays call `advance` with any amount of game time.
 */
export class SimulationClock<
  TSim,
  TInput = unknown,
  TEvent = never,
  TSettings extends SettingsValues = Record<string, never>,
> {
  readonly seed: number;
  readonly sim: TSim;
  readonly pace: SimulationPace = { frames: 0, wallMs: 0, simulatedMs: 0 };
  private tick: number;
  private drawingDeferred = 0;
  private inStep = false;
  private accumulatorMs = 0;
  private lastFrameAt: number | null = null;
  private readonly random: () => number;
  private readonly eventListeners = new Set<(event: TEvent) => void>();
  private readonly frameListeners = new Set<
    (frame: SimulationFrame<TSim>) => void
  >();

  constructor(
    private readonly simulation: AirJamSimulation<
      TSim,
      TInput,
      TEvent,
      TSettings
    >,
    private readonly room: SimulationRoom<TInput, TSettings>,
    seed: number,
    /** Steps the run had taken when this clock takes it over. */
    startTick = 0,
  ) {
    this.seed = seed >>> 0;
    this.tick = startTick;
    this.random = createSeededRandom(this.seed);
    this.sim = simulation.create({
      random: this.random,
      settings: this.settings,
      now: this.timeMs,
    });
  }

  private get settings(): TSettings {
    return this.room.settings?.() ?? ({} as TSettings);
  }

  get ticks(): number {
    return this.tick;
  }

  /** Whether a step is running, so what it causes is told apart from what reaches it. */
  get stepping(): boolean {
    return this.inStep;
  }

  /** Milliseconds of game time per step. */
  get stepMs(): number {
    return this.simulation.stepMs;
  }

  /** Game time in milliseconds: the steps taken so far. */
  get timeMs(): number {
    return this.tick * this.simulation.stepMs;
  }

  /**
   * Runs as many whole steps as `ms` of game time holds, without a cap. Time
   * that passes while the room is paused is not game time.
   */
  advance(ms: number): void {
    this.accumulatorMs += ms;
    this.runSteps(Number.POSITIVE_INFINITY);
    this.notifyFrame();
  }

  /**
   * Advances by real elapsed time, dropping steps a slow device cannot run.
   * Frames keep drawing while the room is paused, and resuming does not count
   * the paused gap.
   */
  frame(now: number): void {
    if (!this.playing) {
      this.lastFrameAt = null;
      this.accumulatorMs = 0;
      this.notifyFrame();
      return;
    }
    const elapsedMs =
      this.lastFrameAt === null ? 0 : Math.max(0, now - this.lastFrameAt);
    this.lastFrameAt = now;
    const stepMs = this.simulation.stepMs;
    this.accumulatorMs += Math.min(
      elapsedMs,
      Math.max(stepMs, MAX_FRAME_DELTA_MS),
    );
    const steps = this.runSteps(MAX_STEPS_PER_FRAME);
    if (steps === MAX_STEPS_PER_FRAME) this.accumulatorMs = 0;
    this.pace.frames += 1;
    this.pace.wallMs += elapsedMs;
    this.pace.simulatedMs += steps * stepMs;
    this.notifyFrame();
  }

  /** Forgets the last frame time, so a resumed loop does not count the gap. */
  rest(): void {
    this.lastFrameAt = null;
  }

  onEvent(listener: (event: TEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onFrame(listener: (frame: SimulationFrame<TSim>) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  private get playing(): boolean {
    return this.room.playing();
  }

  private runSteps(maxSteps: number): number {
    let steps = 0;
    while (
      this.playing &&
      this.accumulatorMs >= this.simulation.stepMs &&
      steps < maxSteps
    ) {
      this.accumulatorMs -= this.simulation.stepMs;
      this.step();
      steps += 1;
    }
    if (!this.playing) this.accumulatorMs = 0;
    return steps;
  }

  private step(): void {
    this.room.beginStep(this.tick + 1);
    this.tick += 1;
    const stepMs = this.simulation.stepMs;
    this.inStep = true;
    try {
      this.simulation.step(this.sim, {
        tick: this.tick,
        now: this.timeMs,
        settings: this.settings,
        stepMs,
        dtSeconds: stepMs / 1000,
        random: this.random,
        input: this.room.input,
        players: this.room.players(),
        reconnectingPlayerIds: this.room.reconnectingPlayerIds(),
        emit: (event) => {
          for (const listener of this.eventListeners) listener(event);
        },
      });
    } finally {
      this.inStep = false;
    }
  }

  /** Batch replay steps without drawing intermediate states. */
  batch(advance: () => void): void {
    this.drawingDeferred += 1;
    try {
      advance();
    } finally {
      this.drawingDeferred -= 1;
      this.notifyFrame();
    }
  }

  /** The current drawing position; reading it never advances the game. */
  readFrame(): SimulationFrame<TSim> {
    return {
      sim: this.sim,
      tick: this.tick,
      alpha: Math.min(1, this.accumulatorMs / this.simulation.stepMs),
    };
  }

  private notifyFrame(): void {
    if (this.drawingDeferred || this.frameListeners.size === 0) return;
    const frame = this.readFrame();
    for (const listener of this.frameListeners) listener(frame);
  }
}
