/**
 * Pong's authoritative simulation, stepped by the SDK clock on the host. It
 * owns everything that decides the match: ball and paddles, the serve
 * countdown, reacting to match phase changes, and scoring. The host screen
 * only draws it, so the match also runs headless and faster than real time.
 */
import { defineAirJamSimulation } from "@air-jam/sdk/core";
import type { PongInput } from "../contracts/input";
import type { PongSettings } from "../contracts/settings";
import { getAwaitedPlayers } from "../domain/awaited-players";
import type { TeamId } from "../domain/team";
import { pongStore, type PongState } from "../stores";
import { FIELD_HEIGHT, FIELD_WIDTH } from "./constants";
import {
  captureRuntimeStateStep,
  createRuntimeState,
  createRuntimeStateBuffers,
  resetRuntimeStateBufferBall,
  resetRuntimeStateBuffers,
  type RuntimeStateBuffers,
} from "./runtime-state";
import { stepGame } from "./simulation";

export const PONG_STEP_MS = 1000 / 60;

export interface PongGoal {
  sequence: number;
  serve: number;
  tick: number;
  ballX: number;
  team: TeamId;
  before: Record<TeamId, number>;
  after: Record<TeamId, number>;
}

export interface PongSimulationState {
  buffers: RuntimeStateBuffers;
  /** Seconds left before the serve, or null when the ball is in play. */
  countdown: number | null;
  /** Steps of play, not counting the lobby. */
  tick: number;
  serve: number;
  awaitingServe: boolean;
  /** Seated players whose phone dropped; the match holds until they are back. */
  waitingFor: string[];
  /** The screen came back to a match whose rally went with the page. */
  resumed: boolean;
  goals: PongGoal[];
  previousPhase: PongState["matchPhase"];
}

export type PongSimulationEvent =
  | { type: "paddle-hit"; team: TeamId; playerId: string | null }
  | { type: "score"; team: TeamId };

/** Whole seconds until the ball of the serve last called leaves; null once it has. */
const serveCountdown = (
  nowMs: number,
  { countdownSeconds }: PongSettings,
): number | null => {
  const { serveCalledAtMs } = pongStore.getState();
  if (serveCalledAtMs === null) return null;
  const remaining = countdownSeconds - (nowMs - serveCalledAtMs) / 1000;
  return remaining > 0 ? Math.ceil(remaining) : null;
};

export const pongSimulation = defineAirJamSimulation<
  PongSimulationState,
  PongInput,
  PongSimulationEvent,
  PongSettings
>({
  stepMs: PONG_STEP_MS,
  create: ({ settings, now }) => {
    const { matchPhase } = pongStore.getState();
    return {
      buffers: createRuntimeStateBuffers(settings.ballSpeed),
      countdown: serveCountdown(now, settings),
      tick: 0,
      serve: 0,
      awaitingServe: false,
      waitingFor: [],
      resumed: matchPhase === "playing",
      goals: [],
      previousPhase: matchPhase,
    };
  },
  step: (sim, context) => {
    const { matchPhase, teamAssignments, botCounts } = pongStore.getState();
    if (sim.previousPhase !== matchPhase) {
      if (matchPhase === "playing")
        resetRuntimeStateBuffers(
          sim.buffers,
          createRuntimeState(context.settings.ballSpeed),
        );
      if (sim.previousPhase === "ended" && matchPhase === "lobby")
        resetRuntimeStateBufferBall(
          sim.buffers,
          context.random,
          context.settings.ballSpeed,
        );
    }
    sim.previousPhase = matchPhase;

    const isPlaying = matchPhase === "playing";
    const wasWaiting = sim.waitingFor.length > 0;
    sim.waitingFor = isPlaying
      ? getAwaitedPlayers(
          context.players,
          context.reconnectingPlayerIds,
          teamAssignments,
        ).map((player) => player.id)
      : [];
    if (matchPhase === "lobby" || sim.waitingFor.length > 0) return;
    const { now, settings } = context;
    // An interrupted rally scores nobody: play restarts from a fresh serve
    // after the usual countdown. One still counting when the screen left goes on.
    if (
      isPlaying &&
      (wasWaiting || (sim.resumed && serveCountdown(now, settings) === null))
    ) {
      resetRuntimeStateBufferBall(
        sim.buffers,
        context.random,
        settings.ballSpeed,
      );
      void pongStore.actions.callServe();
    }
    sim.resumed = false;

    const counting = sim.countdown !== null;
    sim.countdown = serveCountdown(now, settings);
    if (counting && sim.countdown === null && isPlaying)
      resetRuntimeStateBufferBall(
        sim.buffers,
        context.random,
        settings.ballSpeed,
      );

    sim.tick += 1;
    if (sim.awaitingServe && !sim.buffers.current.awaitingServe) sim.serve += 1;
    captureRuntimeStateStep(sim.buffers);
    stepGame({
      state: sim.buffers.current,
      settings: context.settings,
      players: [...context.players],
      teamAssignments,
      getInput: context.input,
      isPlaying,
      countdown: sim.countdown,
      botCounts,
      deltaSeconds: context.dtSeconds,
      onPaddleHit: (event) => context.emit({ type: "paddle-hit", ...event }),
      onScore: (team) => {
        const before = { ...pongStore.getState().scores };
        void pongStore.actions.scorePoint({ team });
        const previous = sim.goals.at(-1)?.sequence ?? 0;
        sim.goals = [
          ...sim.goals.slice(-15),
          {
            sequence: previous + 1,
            serve: sim.serve,
            tick: sim.tick,
            ballX: sim.buffers.current.ballX,
            team,
            before,
            after: { ...pongStore.getState().scores },
          },
        ];
        context.emit({ type: "score", team });
      },
    });
    sim.awaitingServe = sim.buffers.current.awaitingServe;
  },
  observe: (sim) => ({
    field: { width: FIELD_WIDTH, height: FIELD_HEIGHT },
    simulation: { ...sim.buffers.current },
    countdown: sim.countdown,
    waitingFor: sim.waitingFor,
    goals: sim.goals,
  }),
});
