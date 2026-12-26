import {
  createEmptyTeamCounts,
  getMatchReadiness,
  getTeamCounts,
  type TeamCounts,
} from "../../domain/match-readiness";
import { TEAM_IDS, type TeamId } from "../../domain/team";
import {
  MAX_TEAM_SLOTS,
  clampBotCount,
  getMaxBotsForTeam,
} from "../../domain/team-slots";
import type {
  MatchActionContext,
  MatchStateSnapshot,
  MatchSummary,
  TeamAssignment,
} from "./match-store-types";

const toPlayerIdSet = (playerIds: string[], actorId?: string): Set<string> => {
  const playerIdSet = new Set(playerIds);
  if (actorId) {
    playerIdSet.add(actorId);
  }
  return playerIdSet;
};

export const createInitialMatchState = (): MatchStateSnapshot => ({
  matchPhase: "lobby",
  pointsToWin: 3,
  botCounts: createEmptyTeamCounts(),
  teamAssignments: {},
  matchSummary: null,
  countdownSeconds: null,
  countdownStartedAtMs: null,
  matchStartedAtMs: null,
  scores: createEmptyTeamCounts(),
});

export const pruneDepartedAssignments = (
  assignments: Record<string, TeamAssignment>,
  playerIdSet: Set<string>,
): Record<string, TeamAssignment> => {
  let changed = false;
  const nextAssignments: Record<string, TeamAssignment> = {};

  Object.entries(assignments).forEach(([playerId, assignment]) => {
    if (playerIdSet.has(playerId)) {
      nextAssignments[playerId] = assignment;
      return;
    }
    changed = true;
  });

  return changed ? nextAssignments : assignments;
};

export const getHumanCounts = (
  assignments: Record<string, TeamAssignment>,
): TeamCounts => {
  return getTeamCounts(Object.values(assignments));
};

const getEffectiveCountForTeam = (
  humanCounts: TeamCounts,
  botCounts: TeamCounts,
  teamId: TeamId,
): number => {
  return humanCounts[teamId] + botCounts[teamId];
};

export const isTeamFull = (
  humanCounts: TeamCounts,
  botCounts: TeamCounts,
  teamId: TeamId,
): boolean => {
  return (
    getEffectiveCountForTeam(humanCounts, botCounts, teamId) >= MAX_TEAM_SLOTS
  );
};

export const clampBotCounts = (
  botCounts: TeamCounts,
  humanCounts: TeamCounts,
): TeamCounts => {
  return TEAM_IDS.reduce((acc, teamId) => {
    const maxBotsForTeam = getMaxBotsForTeam(humanCounts[teamId]);
    acc[teamId] = Math.min(maxBotsForTeam, clampBotCount(botCounts[teamId]));
    return acc;
  }, createEmptyTeamCounts());
};

export const autoAssignTeam = (
  assignments: Record<string, TeamAssignment>,
  botCounts: TeamCounts,
): TeamId | null => {
  const humanCounts = getHumanCounts(assignments);
  const sortedTeams = TEAM_IDS.slice().sort((a, b) => {
    return (
      getEffectiveCountForTeam(humanCounts, botCounts, a) -
      getEffectiveCountForTeam(humanCounts, botCounts, b)
    );
  });

  for (const teamId of sortedTeams) {
    if (!isTeamFull(humanCounts, botCounts, teamId)) {
      return teamId;
    }
  }

  return null;
};

export const ensureAssignments = (
  assignments: Record<string, TeamAssignment>,
  playerIdSet: Set<string>,
  botCounts: TeamCounts,
): Record<string, TeamAssignment> => {
  let changed = false;
  const nextAssignments = { ...assignments };

  Array.from(playerIdSet).forEach((playerId) => {
    if (nextAssignments[playerId]) {
      return;
    }

    const targetTeam = autoAssignTeam(nextAssignments, botCounts);
    if (!targetTeam) {
      return;
    }

    nextAssignments[playerId] = { teamId: targetTeam };
    changed = true;
  });

  return changed ? nextAssignments : assignments;
};

export const areTeamCountsEqual = (a: TeamCounts, b: TeamCounts): boolean => {
  return TEAM_IDS.every((teamId) => a[teamId] === b[teamId]);
};

export const reduceSyncPlayers = (
  state: MatchStateSnapshot,
  { playerIds = [] }: MatchActionContext,
): MatchStateSnapshot => {
  const playerIdSet = toPlayerIdSet(playerIds);
  // Somebody who drops out of a match keeps their team until it ends.
  const underWay =
    state.matchPhase === "countdown" || state.matchPhase === "playing";
  const prunedAssignments = underWay
    ? state.teamAssignments
    : pruneDepartedAssignments(state.teamAssignments, playerIdSet);
  const completedAssignments = ensureAssignments(
    prunedAssignments,
    playerIdSet,
    state.botCounts,
  );

  const humanCounts = getHumanCounts(completedAssignments);
  const normalizedBotCounts = clampBotCounts(state.botCounts, humanCounts);

  if (
    completedAssignments === state.teamAssignments &&
    areTeamCountsEqual(normalizedBotCounts, state.botCounts)
  ) {
    return state;
  }

  return {
    ...state,
    teamAssignments: completedAssignments,
    botCounts: normalizedBotCounts,
  };
};

export const reduceJoinTeam = (
  state: MatchStateSnapshot,
  { actorId, playerIds = [] }: MatchActionContext,
  { teamId }: { teamId: TeamId },
): MatchStateSnapshot => {
  if (state.matchPhase !== "lobby" || !actorId) {
    return state;
  }

  const playerIdSet = toPlayerIdSet(playerIds, actorId);
  const prunedAssignments = pruneDepartedAssignments(
    state.teamAssignments,
    playerIdSet,
  );
  const nextAssignments = { ...prunedAssignments };
  const currentAssignment = nextAssignments[actorId];

  if (currentAssignment?.teamId === teamId) {
    if (prunedAssignments === state.teamAssignments) {
      return state;
    }
    return {
      ...state,
      teamAssignments: prunedAssignments,
    };
  }

  if (currentAssignment) {
    delete nextAssignments[actorId];
  }

  const humanCountsWithoutActor = getHumanCounts(nextAssignments);
  if (isTeamFull(humanCountsWithoutActor, state.botCounts, teamId)) {
    if (prunedAssignments === state.teamAssignments) {
      return state;
    }
    return {
      ...state,
      teamAssignments: prunedAssignments,
    };
  }

  nextAssignments[actorId] = { teamId };

  return {
    ...state,
    teamAssignments: nextAssignments,
  };
};

export const reduceSetBotCount = (
  state: MatchStateSnapshot,
  { playerIds = [], role }: MatchActionContext,
  { teamId, count }: { teamId: TeamId; count: number },
): MatchStateSnapshot => {
  const canAdjustBots =
    state.matchPhase === "lobby" ||
    (state.matchPhase === "playing" && role === "host");
  if (!canAdjustBots) {
    return state;
  }

  const playerIdSet = toPlayerIdSet(playerIds);
  const prunedAssignments = pruneDepartedAssignments(
    state.teamAssignments,
    playerIdSet,
  );
  const completedAssignments = ensureAssignments(
    prunedAssignments,
    playerIdSet,
    state.botCounts,
  );
  const humanCounts = getHumanCounts(completedAssignments);

  const maxBotsForTeam = getMaxBotsForTeam(humanCounts[teamId]);
  const clampedRequested = Math.min(maxBotsForTeam, clampBotCount(count));

  const proposedBotCounts: TeamCounts = {
    ...state.botCounts,
    [teamId]: clampedRequested,
  };

  const normalizedBotCounts = clampBotCounts(proposedBotCounts, humanCounts);

  if (
    completedAssignments === state.teamAssignments &&
    areTeamCountsEqual(normalizedBotCounts, state.botCounts)
  ) {
    return state;
  }

  return {
    ...state,
    teamAssignments: completedAssignments,
    botCounts: normalizedBotCounts,
  };
};

export const reduceSetPointsToWin = (
  state: MatchStateSnapshot,
  { pointsToWin }: { pointsToWin: number },
): MatchStateSnapshot => {
  if (state.matchPhase !== "lobby") {
    return state;
  }

  const clamped = Math.max(1, Math.min(10, Math.round(pointsToWin)));
  if (clamped === state.pointsToWin) {
    return state;
  }

  return {
    ...state,
    pointsToWin: clamped,
  };
};

export const reduceStartMatch = (
  state: MatchStateSnapshot,
  { playerIds = [] }: MatchActionContext,
  countdownDurationMs: number,
  nowMs: number,
): MatchStateSnapshot => {
  if (state.matchPhase !== "lobby") {
    return state;
  }

  const playerIdSet = toPlayerIdSet(playerIds);
  const prunedAssignments = pruneDepartedAssignments(
    state.teamAssignments,
    playerIdSet,
  );
  const completedAssignments = ensureAssignments(
    prunedAssignments,
    playerIdSet,
    state.botCounts,
  );
  const humanCounts = getHumanCounts(completedAssignments);
  const normalizedBotCounts = clampBotCounts(state.botCounts, humanCounts);

  const readiness = getMatchReadiness(humanCounts, normalizedBotCounts);

  if (!readiness.canStart) {
    if (
      completedAssignments === state.teamAssignments &&
      areTeamCountsEqual(normalizedBotCounts, state.botCounts)
    ) {
      return state;
    }

    return {
      ...state,
      teamAssignments: completedAssignments,
      botCounts: normalizedBotCounts,
    };
  }

  return {
    ...state,
    matchPhase: "countdown",
    teamAssignments: completedAssignments,
    botCounts: normalizedBotCounts,
    matchSummary: null,
    countdownSeconds: countdownDurationMs / 1000,
    countdownStartedAtMs: nowMs,
    matchStartedAtMs: null,
  };
};

export const reduceSetCountdownSeconds = (
  state: MatchStateSnapshot,
  seconds: number,
): MatchStateSnapshot =>
  state.matchPhase === "countdown" && state.countdownSeconds !== seconds
    ? { ...state, countdownSeconds: seconds }
    : state;

export const reduceFinishCountdown = (
  state: MatchStateSnapshot,
  nowMs: number,
): MatchStateSnapshot => {
  if (state.matchPhase !== "countdown") {
    return state;
  }

  return {
    ...state,
    matchPhase: "playing",
    countdownSeconds: null,
    countdownStartedAtMs: null,
    matchStartedAtMs: nowMs,
  };
};

export const reduceRestartMatch = (
  state: MatchStateSnapshot,
  countdownDurationMs: number,
  nowMs: number,
): MatchStateSnapshot => {
  if (state.matchPhase !== "ended") {
    return state;
  }

  return {
    ...state,
    matchPhase: "countdown",
    matchSummary: null,
    countdownSeconds: countdownDurationMs / 1000,
    countdownStartedAtMs: nowMs,
    matchStartedAtMs: null,
  };
};

export const reduceReturnToLobby = (
  state: MatchStateSnapshot,
): MatchStateSnapshot => {
  return {
    ...state,
    matchPhase: "lobby",
    countdownSeconds: null,
    countdownStartedAtMs: null,
    matchSummary: null,
    matchStartedAtMs: null,
  };
};

export const reduceEndMatch = (
  state: MatchStateSnapshot,
  {
    winner,
    finalScores,
  }: {
    winner: TeamId;
    finalScores: Record<TeamId, number>;
  },
  nowMs: number,
): MatchStateSnapshot => {
  if (state.matchPhase !== "playing") {
    return state;
  }

  const durationMs =
    state.matchStartedAtMs === null
      ? 0
      : Math.max(0, nowMs - state.matchStartedAtMs);

  const matchSummary: MatchSummary = {
    winner,
    finalScores,
    pointsToWin: state.pointsToWin,
    durationMs,
  };

  return {
    ...state,
    matchPhase: "ended",
    countdownSeconds: null,
    countdownStartedAtMs: null,
    matchStartedAtMs: null,
    matchSummary,
  };
};
