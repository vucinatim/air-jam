import { useEffect } from "react";
import { useAirJamContext } from "../context/air-jam-context";
import { useAssertSessionScope } from "../context/session-scope";
import type { StandardMatchPhase } from "../lifecycle";

/**
 * Reports the match phase the game keeps in its own state to the host's observers (its preview snapshot and
 * observations), separate from runtime pause. One declaration per host; unmounting it clears the phase.
 */
export function useHostMatchPhase(phase: StandardMatchPhase): void {
  useAssertSessionScope("host", "useHostMatchPhase");
  const { store } = useAirJamContext();
  useEffect(() => {
    store.getState().setMatchPhase(phase);
  }, [store, phase]);
  useEffect(() => () => store.getState().setMatchPhase(null), [store]);
}
