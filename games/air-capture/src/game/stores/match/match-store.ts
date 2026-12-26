import { createAirJamStore, type AirJamActionContext } from "@air-jam/sdk/core";
import type { AirCaptureSettings } from "../../contracts/settings";
import type { TeamCounts } from "../../domain/match-readiness";
import type { TeamId } from "../../domain/team";
import {
  createInitialMatchState,
  reduceEndMatch,
  reduceFinishCountdown,
  reduceJoinTeam,
  reduceRestartMatch,
  reduceReturnToLobby,
  reduceSetBotCount,
  reduceSetCountdownSeconds,
  reduceSetPointsToWin,
  reduceStartMatch,
  reduceSyncPlayers,
} from "./match-store-state";
import type {
  MatchPhase,
  MatchStateSnapshot,
  MatchSummary,
  TeamAssignment,
} from "./match-store-types";

interface PrototypeMatchState {
  matchPhase: MatchPhase;
  pointsToWin: number;
  botCounts: TeamCounts;
  teamAssignments: Record<string, TeamAssignment>;
  matchSummary: MatchSummary | null;
  countdownSeconds: number | null;
  countdownStartedAtMs: number | null;
  matchStartedAtMs: number | null;
  scores: Record<TeamId, number>;

  actions: {
    syncPlayers: (
      ctx: AirJamActionContext,
      payload: { playerIds: string[] },
    ) => void;
    joinTeam: (ctx: AirJamActionContext, payload: { teamId: TeamId }) => void;
    setTeamBotCount: (
      ctx: AirJamActionContext,
      payload: { teamId: TeamId; count: number },
    ) => void;
    setPointsToWin: (
      _ctx: AirJamActionContext,
      payload: { pointsToWin: number },
    ) => void;
    startMatch: (
      _ctx: AirJamActionContext<AirCaptureSettings>,
      _payload: undefined,
    ) => void;
    setCountdownSeconds: (
      ctx: AirJamActionContext,
      payload: { seconds: number },
    ) => void;
    setScores: (
      ctx: AirJamActionContext,
      payload: { scores: Record<TeamId, number> },
    ) => void;
    finishCountdown: (ctx: AirJamActionContext, _payload: undefined) => void;
    restartMatch: (
      _ctx: AirJamActionContext<AirCaptureSettings>,
      _payload: undefined,
    ) => void;
    returnToLobby: (_ctx: AirJamActionContext, _payload: undefined) => void;
    endMatch: (
      ctx: AirJamActionContext,
      payload: { winner: TeamId; finalScores: Record<TeamId, number> },
    ) => void;
  };
}

const idsOf = (players: readonly { id: string }[]) =>
  players.map((player) => player.id);

export const prototypeMatchStore = createAirJamStore<PrototypeMatchState>(
  (set) => ({
    ...createInitialMatchState(),

    actions: {
      syncPlayers: (_ctx, { playerIds }) =>
        set((state) =>
          reduceSyncPlayers(state as MatchStateSnapshot, {
            playerIds,
          }),
        ),

      joinTeam: ({ actorId, players }, { teamId }) =>
        set((state) =>
          reduceJoinTeam(
            state as MatchStateSnapshot,
            { actorId, playerIds: idsOf(players) },
            { teamId },
          ),
        ),

      setTeamBotCount: ({ players, role }, { teamId, count }) =>
        set((state) =>
          reduceSetBotCount(
            state as MatchStateSnapshot,
            { playerIds: idsOf(players), role },
            { teamId, count },
          ),
        ),

      setPointsToWin: (_ctx, { pointsToWin }) =>
        set((state) =>
          reduceSetPointsToWin(state as MatchStateSnapshot, { pointsToWin }),
        ),

      startMatch: ({ players, settings, now }) =>
        set((state) =>
          reduceStartMatch(
            state as MatchStateSnapshot,
            { playerIds: idsOf(players) },
            settings.matchCountdownDurationMs,
            now,
          ),
        ),

      setCountdownSeconds: ({ role }, { seconds }) =>
        set((state) =>
          role === "host"
            ? reduceSetCountdownSeconds(state as MatchStateSnapshot, seconds)
            : state,
        ),

      setScores: ({ role }, { scores }) =>
        set((state) => (role === "host" ? { scores } : state)),

      finishCountdown: ({ now }) =>
        set((state) => reduceFinishCountdown(state as MatchStateSnapshot, now)),

      restartMatch: ({ settings, now }) =>
        set((state) =>
          reduceRestartMatch(
            state as MatchStateSnapshot,
            settings.matchCountdownDurationMs,
            now,
          ),
        ),

      returnToLobby: () =>
        set((state) => reduceReturnToLobby(state as MatchStateSnapshot)),

      endMatch: ({ now }, { winner, finalScores }) =>
        set((state) =>
          reduceEndMatch(
            state as MatchStateSnapshot,
            { winner, finalScores },
            now,
          ),
        ),
    },
  }),
);

export type { MatchPhase, MatchSummary, TeamAssignment };
