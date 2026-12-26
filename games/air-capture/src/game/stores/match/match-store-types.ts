import type { TeamCounts } from "../../domain/match-readiness";
import type { TeamId } from "../../domain/team";

export type MatchPhase = "lobby" | "countdown" | "playing" | "ended";

export interface TeamAssignment {
  teamId: TeamId;
}

export interface MatchSummary {
  winner: TeamId;
  finalScores: Record<TeamId, number>;
  pointsToWin: number;
  durationMs: number;
}

export interface MatchStateSnapshot {
  matchPhase: MatchPhase;
  pointsToWin: number;
  botCounts: TeamCounts;
  teamAssignments: Record<string, TeamAssignment>;
  matchSummary: MatchSummary | null;
  /** Whole seconds left in the countdown, kept by the simulation on game time. */
  countdownSeconds: number | null;
  /** Game time the countdown began. */
  countdownStartedAtMs: number | null;
  /** Game time the current match started. */
  matchStartedAtMs: number | null;
  /** Flags brought home, as the simulation counts them. */
  scores: Record<TeamId, number>;
}

export interface MatchActionContext {
  actorId?: string;
  playerIds?: string[];
  role?: "host" | "controller";
}
