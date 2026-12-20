import { z } from "zod";

export const standardMatchPhaseSchema = z.enum([
  "lobby",
  "countdown",
  "playing",
  "ended",
]);
export type StandardMatchPhase = z.infer<typeof standardMatchPhaseSchema>;
export type ShellMatchPhase = Exclude<StandardMatchPhase, "countdown">;

export const toShellMatchPhase = (
  phase: StandardMatchPhase,
): ShellMatchPhase => {
  if (phase === "countdown") {
    return "playing";
  }
  return phase;
};
