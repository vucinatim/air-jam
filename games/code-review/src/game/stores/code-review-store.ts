import { createAirJamStore } from "@air-jam/sdk/core";
import {
  createInitialCodeReviewState,
  reduceFinishMatch,
  reduceJoinTeam,
  reduceResetGame,
  reduceResetToLobby,
  reduceScorePoint,
  reduceSetBotCount,
  reduceStartMatch,
  reduceSyncPlayers,
} from "./code-review-store-state";
import type { CodeReviewGameState } from "./code-review-store-types";

const idsOf = (players: readonly { id: string }[]) =>
  players.map((player) => player.id);

export const gameStore = createAirJamStore<CodeReviewGameState>((set) => ({
  ...createInitialCodeReviewState(),

  actions: {
    startMatch: ({ players }) =>
      set((state) => reduceStartMatch(state, idsOf(players))),

    resetToLobby: () => set((state) => reduceResetToLobby(state)),

    finishMatch: ({ role }) =>
      set((state) => {
        if (role !== "host" || state.matchPhase !== "playing") {
          return state;
        }

        return reduceFinishMatch(state);
      }),

    syncPlayers: ({ role }, { playerIds }) =>
      set((state) => {
        if (role !== "host") {
          return state;
        }

        return reduceSyncPlayers(state, playerIds);
      }),

    joinTeam: ({ actorId, players }, { team }) =>
      set((state) => reduceJoinTeam(state, actorId, idsOf(players), team)),

    setBotCount: ({ players }, { team, count }) =>
      set((state) => reduceSetBotCount(state, idsOf(players), team, count)),

    resetGame: ({ role }) =>
      set((state) => {
        if (role !== "host") {
          return state;
        }

        return reduceResetGame();
      }),

    scorePoint: ({ role }, { team }) =>
      set((state) => {
        if (role !== "host") {
          return state;
        }

        return reduceScorePoint(state, team);
      }),
  },
}));
