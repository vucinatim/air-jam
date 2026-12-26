import { getPlayerById } from "../content/players";
import { officeSettings } from "../contracts/settings";
import { createDefaultPlayerStats, pruneRecord } from "./space-store-helpers";
import type { SpaceGameState } from "./types";

type SpaceStoreSnapshot = Omit<SpaceGameState, "actions">;

const createPlayerSet = (playerIds: string[] | undefined): Set<string> =>
  new Set(playerIds ?? []);

const pruneDepartedState = (
  state: SpaceStoreSnapshot,
  playerIds: string[] | undefined,
) => {
  const playerIdSet = createPlayerSet(playerIds);
  const nextMoney = pruneRecord(state.money, playerIdSet);
  const nextAssignments = pruneRecord(state.playerAssignments, playerIdSet);
  const nextBusyPlayers = pruneRecord(state.busyPlayers, playerIdSet);
  const nextTaskProgress = pruneRecord(state.taskProgress, playerIdSet);
  const nextPlayerStats = pruneRecord(state.playerStats, playerIdSet);

  if (
    nextMoney === state.money &&
    nextAssignments === state.playerAssignments &&
    nextBusyPlayers === state.busyPlayers &&
    nextTaskProgress === state.taskProgress &&
    nextPlayerStats === state.playerStats
  ) {
    return state;
  }

  return {
    ...state,
    money: nextMoney,
    playerAssignments: nextAssignments,
    busyPlayers: nextBusyPlayers,
    taskProgress: nextTaskProgress,
    playerStats: nextPlayerStats,
  };
};

const createAssignedPlayerStats = (
  playerAssignments: SpaceStoreSnapshot["playerAssignments"],
): SpaceStoreSnapshot["playerStats"] =>
  Object.fromEntries(
    Object.keys(playerAssignments).map((playerId) => [
      playerId,
      createDefaultPlayerStats(),
    ]),
  );

const reduceResetRuntimeState = (
  state: SpaceStoreSnapshot,
  phase: SpaceStoreSnapshot["matchPhase"],
  playerIds: string[] | undefined,
) => {
  const baseState = playerIds ? pruneDepartedState(state, playerIds) : state;

  return {
    ...baseState,
    matchPhase: phase,
    money: {},
    totalMoneyPenalty: 0,
    busyPlayers: {},
    taskProgress: {},
    playerStats:
      phase === "playing"
        ? createAssignedPlayerStats(baseState.playerAssignments)
        : {},
    gameOver: false,
    lifecycleVersion: baseState.lifecycleVersion + 1,
  };
};

export const createInitialSpaceGameState = (): SpaceStoreSnapshot => ({
  matchPhase: "lobby",
  shiftStartedAtMs: 0,
  money: {},
  totalMoneyPenalty: 0,
  gameDurationMs: officeSettings.gameDurationMs.default,
  taskDurationMs: officeSettings.taskDurationMs.default,
  playerAssignments: {},
  busyPlayers: {},
  taskProgress: {},
  playerStats: {},
  gameOver: false,
  lifecycleVersion: 0,
});

export const reduceSyncPlayers = (
  state: SpaceStoreSnapshot,
  playerIds: string[] | undefined,
) =>
  // Somebody who drops out of a shift keeps their coworker and money until it ends.
  state.matchPhase === "playing" ? state : pruneDepartedState(state, playerIds);

export const reduceStartMatch = (
  state: SpaceStoreSnapshot,
  players: readonly { id: string; connected: boolean }[],
  now: number,
) => {
  const awake = players.filter((player) => player.connected);
  if (
    state.matchPhase !== "lobby" ||
    awake.length === 0 ||
    awake.some((player) => !state.playerAssignments[player.id])
  ) {
    return state;
  }

  return reduceRestartMatch(
    state,
    players.map((player) => player.id),
    now,
  );
};

export const reduceRestartMatch = (
  state: SpaceStoreSnapshot,
  playerIds: string[] | undefined,
  now: number,
) => ({
  ...reduceResetRuntimeState(state, "playing", playerIds),
  shiftStartedAtMs: now,
});

export const reduceReturnToLobby = (
  state: SpaceStoreSnapshot,
  playerIds: string[] | undefined,
) => reduceResetRuntimeState(state, "lobby", playerIds);

export const reduceFinishMatch = (state: SpaceStoreSnapshot) => {
  if (state.matchPhase !== "playing") {
    return state;
  }

  return {
    matchPhase: "ended" as const,
    busyPlayers: {},
    taskProgress: {},
    gameOver: true,
  };
};

export const reduceSelectCharacter = (
  state: SpaceStoreSnapshot,
  actorId: string | undefined,
  playerIds: string[] | undefined,
  playerId: string,
) => {
  if (!actorId || !getPlayerById(playerId)) {
    return state;
  }

  const prunedState = pruneDepartedState(state, playerIds);

  if (prunedState.playerAssignments[actorId] === playerId) {
    return prunedState;
  }

  const selectedByOtherController = Object.entries(
    prunedState.playerAssignments,
  ).some(
    ([controllerId, selectedPlayerId]) =>
      controllerId !== actorId && selectedPlayerId === playerId,
  );
  if (selectedByOtherController) {
    return prunedState;
  }

  return {
    playerAssignments: {
      ...prunedState.playerAssignments,
      [actorId]: playerId,
    },
  };
};
