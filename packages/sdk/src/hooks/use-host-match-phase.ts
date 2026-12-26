import { useEffect } from "react";
import { useStore } from "zustand";
import { useAirJamContext } from "../context/air-jam-context";
import { useAssertSessionScope } from "../context/session-scope";
import type { StandardMatchPhase } from "../lifecycle";

/**
 * Reports the match phase the game keeps in its own state to the host's observers (its preview snapshot and
 * observations), separate from runtime pause. One declaration per host, for every run it stays mounted through; unmounting it clears the phase.
 */
export function useHostMatchPhase(phase: StandardMatchPhase): void {
  useAssertSessionScope("host", "useHostMatchPhase");
  const { store } = useAirJamContext();
  const run = useStore(store, (state) => state.run);
  // A run begins without a phase, so each one is told.
  useEffect(() => {
    store.getState().setMatchPhase(phase);
  }, [store, phase, run]);
  useEffect(() => () => store.getState().setMatchPhase(null), [store]);
}
