import type { HostRuntimeFault } from "../runtime/contracts/observation";
import { HostTimeline } from "../runtime/host-timeline";
import {
  InputRecorder,
  type AirJamInputLog,
  type AirJamInputLogCut,
  type AirJamInputLogEvent,
  type AirJamInputLogStart,
} from "./input-log";
import type { SettingsValues } from "./settings";
import {
  MAX_FRAME_DELTA_MS,
  SimulationClock,
  type AirJamSimulation,
  type SimulationRoom,
} from "./simulation";

type HostSimulation = AirJamSimulation<
  unknown,
  unknown,
  unknown,
  SettingsValues
>;
type HostClock = SimulationClock<unknown, unknown, unknown, SettingsValues>;

export interface HostRunOptions {
  /** Seeds the simulation's randomness. */
  readonly seed: number;
  /** The settings the run begins with. */
  readonly settings: SettingsValues;
  /** Whether the game declares a simulation, whose steps are then its time. */
  readonly simulated: boolean;
  /** Where the page that had this run before left it. */
  readonly start?: AirJamInputLogStart & { readonly timeMs: number };
  /** The host's clock. */
  readonly now: () => number;
  /** Whether the host draws frames; without them its owner moves the clock in jumps. */
  readonly drawn: boolean;
  /** Whether game time passes now. */
  readonly playing: () => boolean;
}

/** Game time without a simulation: what passes on the host's clock while the game plays and draws. */
class PlayClock {
  private readAt: number;
  private wasPlaying: boolean;
  /** Game time that may still pass before the next frame. */
  private leftMs = 0;

  constructor(
    private readonly options: Pick<HostRunOptions, "now" | "drawn" | "playing">,
    private playedMs: number,
  ) {
    this.readAt = options.now();
    this.wasPlaying = options.playing();
    this.frame();
  }

  frame(): void {
    this.read();
    this.leftMs = this.options.drawn
      ? MAX_FRAME_DELTA_MS
      : Number.POSITIVE_INFINITY;
  }

  /** Read at every change of whether the game plays, so each stretch counts as it was. */
  read(): number {
    const now = this.options.now();
    if (this.wasPlaying) {
      const passedMs = Math.min(now - this.readAt, this.leftMs);
      this.playedMs += passedMs;
      this.leftMs -= passedMs;
    }
    this.readAt = now;
    this.wasPlaying = this.options.playing();
    return this.playedMs;
  }
}

/**
 * One run of a game: everything the host keeps that begins with its room and
 * ends with it. The next run gets a new one, so nothing crosses over; a page
 * that returns to the room goes on where the last one stood.
 */
export class HostRun {
  /** The exception that stopped this run's display loop, if any. */
  fault: HostRuntimeFault | null = null;
  private readonly recorder: InputRecorder | null;
  private readonly timeline: HostTimeline | null;
  private simulation: HostSimulation | null = null;
  private current: HostClock | null = null;
  private stepAt = 0;
  private readonly playClock: PlayClock | null;

  constructor(private readonly options: HostRunOptions) {
    this.recorder = options.simulated ? new InputRecorder(options.start) : null;
    this.timeline = options.simulated ? new HostTimeline(Date.now()) : null;
    this.playClock = options.simulated
      ? null
      : new PlayClock(options, options.start?.timeMs ?? 0);
  }

  /** The run's clock; null while its simulation loads, or when the game declares none. */
  get clock(): HostClock | null {
    return this.current;
  }

  /** Game time in milliseconds since the run began, on whichever page it was played. */
  get timeMs(): number {
    return (
      this.playClock?.read() ??
      this.current?.timeMs ??
      this.options.start?.timeMs ??
      0
    );
  }

  /** Whether the input log has reached its time or entry limit. */
  get logFull(): boolean {
    return this.recorder?.full ?? false;
  }

  /** Creates the game's simulation for this run. */
  simulate(
    simulation: HostSimulation,
    room: Omit<
      SimulationRoom<unknown, SettingsValues>,
      "beginStep" | "playing"
    > & {
      /** The controls that changed since the last step. */
      sample(): readonly { controllerId: string; input: unknown }[];
      stepping(tick: number): void;
    },
  ): void {
    this.simulation = simulation;
    this.timeline?.start(Date.now());
    const clock: HostClock = new SimulationClock(
      simulation,
      {
        ...room,
        playing: this.options.playing,
        beginStep: (tick) => {
          this.stepAt = Date.now();
          room.stepping(tick);
          this.recorder?.flush(
            tick,
            room.sample().map(({ controllerId, input }) => ({
              event: "input" as const,
              payload: structuredClone({ seat: controllerId, input }),
            })),
            simulation.stepMs,
          );
        },
      },
      this.options.seed,
      this.options.start?.tick,
    );
    this.current = clock;
    clock.onEvent((event) =>
      this.timeline?.moment(
        simulation.moment?.(event),
        clock.ticks,
        this.stepAt,
      ),
    );
  }

  /** Moves the run on by one display frame, and notes how the picture keeps up. */
  frame(now: number): void {
    this.playClock?.frame();
    if (!this.current) return;
    this.current.frame(now);
    this.timeline?.frame(Date.now(), this.current.pace);
  }

  /** Wall time belongs only to entries the bounded recorder actually accepted. */
  record(event: AirJamInputLogEvent, payload: object): void {
    const recorder = this.recorder;
    if (!recorder) return;
    const index = recorder.entryCount;
    recorder.record(event, payload);
    if (recorder.entryCount > index) this.timeline?.record(index, Date.now());
  }

  /** Everything that reached this run, from its real seed. */
  log(storeDomain: string, cut?: AirJamInputLogCut): AirJamInputLog {
    if (!this.recorder)
      throw new Error(
        "replay_unsupported: This game has no simulation, so its matches cannot be replayed; record a clip instead.",
      );
    if (!this.simulation)
      throw new Error(
        "replay_loading: This game's simulation is still loading.",
      );
    return this.recorder.log(
      {
        seed: this.options.seed,
        settings: this.options.settings,
        stepMs: this.simulation.stepMs,
        storeDomain,
      },
      cut,
    );
  }

  readTimeline(storeDomain: string) {
    return this.timeline && this.simulation
      ? {
          status: "available" as const,
          ...this.timeline.read(this.log(storeDomain), Date.now()),
        }
      : {
          status: "unavailable" as const,
          reason: this.options.simulated
            ? ("simulation-loading" as const)
            : ("no-simulation" as const),
        };
  }
}
