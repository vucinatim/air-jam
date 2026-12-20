import {
  toShellMatchPhase as toSdkShellMatchPhase,
  type ShellMatchPhase,
  type StandardMatchPhase,
} from "@air-jam/sdk";
import type { GamePhase } from "./types";

export const toStandardMatchPhase = (phase: GamePhase): StandardMatchPhase => {
  switch (phase) {
    case "lobby":
      return "lobby";
    case "match-countdown":
      return "countdown";
    case "round-active":
    case "round-reveal":
      return "playing";
    case "game-over":
      return "ended";
  }
};

export const toShellMatchPhase = (phase: GamePhase): ShellMatchPhase =>
  toSdkShellMatchPhase(toStandardMatchPhase(phase));
