import { getMatchReadiness } from "../domain/match-readiness";
import { type TeamId } from "../domain/team";
import {
  clampBotCount,
  getTeamCounts,
  getTeamHumanCount,
  normalizeTeamAssignments,
  type BotCounts,
} from "../domain/team-slots";
import type { PongState, TeamAssignment } from "./pong-store-types";

const MAX_TEAM_SLOTS = 2;

const toPlayerIdSet = (playerIds: string[], actorId?: string): Set<string> => {
  const playerIdSet = new Set(playerIds);
  if (actorId) {
    playerIdSet.add(actorId);
  }
  return playerIdSet;
};

const pruneDepartedAssignments = (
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

const getMaxBotsForTeam = (
  assignments: Record<string, TeamAssignment>,
  team: TeamId,
  requestedCount: number,
): number => {
  const humanCount = getTeamHumanCount(assignments, team);
  return Math.min(MAX_TEAM_SLOTS - humanCount, clampBotCount(requestedCount));
};

export const reduceJoinTeam = (
  state: PongState,
  {
    actorId,
    playerIds,
    team,
  }: {
    actorId?: string;
    playerIds: string[];
    team: TeamId;
  },
): Partial<PongState> | PongState => {
  const playerId = actorId;
  if (!playerId || state.matchPhase !== "lobby") {
    return state;
  }

  const playerIdSet = toPlayerIdSet(playerIds, playerId);
  const prunedAssignments = normalizeTeamAssignments(
    pruneDepartedAssignments(state.teamAssignments, playerIdSet),
  );
  const newAssignments = { ...prunedAssignments };
  const currentAssignment = newAssignments[playerId];

  if (currentAssignment?.team === team) {
    return prunedAssignments === state.teamAssignments
      ? state
      : { teamAssignments: prunedAssignments };
  }

  if (currentAssignment) {
    delete newAssignments[playerId];
  }

  const normalizedAssignments = normalizeTeamAssignments(newAssignments);
  const humanCount = getTeamHumanCount(normalizedAssignments, team);
  const totalOccupancy = humanCount + state.botCounts[team];

  if (totalOccupancy >= MAX_TEAM_SLOTS) {
    return prunedAssignments === state.teamAssignments
      ? state
      : { teamAssignments: prunedAssignments };
  }

  newAssignments[playerId] = {
    team,
    position: humanCount === 0 ? "front" : "back",
  };

  return { teamAssignments: normalizeTeamAssignments(newAssignments) };
};

export const reduceSetPointsToWin = (
  state: PongState,
  pointsToWin: number,
): Partial<PongState> | PongState => {
  if (state.matchPhase !== "lobby") {
    return state;
  }

  const clamped = Math.max(1, Math.min(21, Math.round(pointsToWin)));
  return state.pointsToWin === clamped ? state : { pointsToWin: clamped };
};

export const reduceSetBotCount = (
  state: PongState,
  {
    playerIds,
    team,
    count,
  }: {
    playerIds: string[];
    team: TeamId;
    count: number;
  },
): Partial<PongState> | PongState => {
  if (state.matchPhase !== "lobby") {
    return state;
  }

  const playerIdSet = toPlayerIdSet(playerIds);
  const teamAssignments = normalizeTeamAssignments(
    pruneDepartedAssignments(state.teamAssignments, playerIdSet),
  );
  const nextCount = Math.min(
    Math.max(0, getMaxBotsForTeam(teamAssignments, team, count)),
    MAX_TEAM_SLOTS,
  );
  const nextBotCounts: BotCounts = {
    ...state.botCounts,
    [team]: nextCount,
  };

  if (
    state.botCounts[team] === nextCount &&
    teamAssignments === state.teamAssignments
  ) {
    return state;
  }

  return {
    botCounts: nextBotCounts,
    teamAssignments,
  };
};

export const reduceStartMatch = (
  state: PongState,
  playerIds: string[],
  nowMs: number,
): Partial<PongState> | PongState => {
  if (state.matchPhase !== "lobby") {
    return state;
  }

  const playerIdSet = toPlayerIdSet(playerIds);
  const teamAssignments = pruneDepartedAssignments(
    state.teamAssignments,
    playerIdSet,
  );
  const teamCounts = getTeamCounts(Object.values(teamAssignments));
  const { canStart } = getMatchReadiness(teamCounts, state.botCounts);

  if (!canStart) {
    return teamAssignments === state.teamAssignments
      ? state
      : { teamAssignments };
  }

  return {
    scores: { team1: 0, team2: 0 },
    matchPhase: "playing",
    matchSummary: null,
    matchStartedAtMs: nowMs,
    serveCalledAtMs: nowMs,
    teamAssignments,
  };
};
