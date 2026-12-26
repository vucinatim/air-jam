/**
 * Networked pong store.
 *
 * This is the "state lane" — replicated, host-authoritative game state shared
 * between the host and every controller. Action handlers run on the host.
 * When a controller calls `actions.joinTeam(...)`, the SDK RPCs it to the
 * host, runs the reducer there, and broadcasts the updated state back to all
 * controllers.
 *
 * The reducers themselves are pure functions in `./pong-store-state` so they
 * can be unit-tested without a running session.
 */
import { createAirJamStore } from "@air-jam/sdk/core";
import {
  createInitialPongState,
  reduceJoinTeam,
  reduceRestartMatch,
  reduceReturnToLobby,
  reduceScorePoint,
  reduceSetBotCount,
  reduceSetPointsToWin,
  reduceStartMatch,
} from "./pong-store-state";
import type { PongState } from "./pong-store-types";

export const pongStore = createAirJamStore<PongState>((set) => ({
  ...createInitialPongState(),

  actions: {
    joinTeam: ({ actorId, players }, { team }) => {
      set((state) => {
        return reduceJoinTeam(state, {
          actorId,
          playerIds: players.map((player) => player.id),
          team,
        });
      });
    },

    setPointsToWin: (_ctx, { pointsToWin }) =>
      set((state) => reduceSetPointsToWin(state, pointsToWin)),

    setBotCount: ({ players }, { team, count }) =>
      set((state) =>
        reduceSetBotCount(state, {
          playerIds: players.map((player) => player.id),
          team,
          count,
        }),
      ),

    startMatch: ({ players, now }) =>
      set((state) =>
        reduceStartMatch(
          state,
          players.map((player) => player.id),
          now,
        ),
      ),

    restartMatch: ({ now }) => set((state) => reduceRestartMatch(state, now)),

    returnToLobby: () => set((state) => reduceReturnToLobby(state)),

    scorePoint: ({ role, now }, { team }) =>
      set((state) =>
        role === "host" ? reduceScorePoint(state, team, now) : state,
      ),

    callServe: ({ role, now }) =>
      set((state) =>
        role === "host" && state.matchPhase === "playing"
          ? { serveCalledAtMs: now }
          : state,
      ),

    beginRally: ({ role }) =>
      set((state) => (role === "host" ? { serveCalledAtMs: null } : state)),
  },
}));
