import { useEffect } from "react";
import { useAirJamContext } from "../context/air-jam-context";
import { useAssertSessionScope } from "../context/session-scope";
import type { StandardMatchPhase } from "../lifecycle";

/**
 * Declares the game's match phase, which only the game knows. The Studio pictures the game while it is
 * `playing`, and agents read it from host observations; a game that declares none is never treated as in play.
 */
export function useHostMatchPhase(phase: StandardMatchPhase): void {
  useAssertSessionScope("host", "useHostMatchPhase");
  const { store } = useAirJamContext();
  useEffect(() => {
    store.getState().setMatchPhase(phase);
  }, [store, phase]);
  useEffect(() => () => store.getState().setMatchPhase(null), [store]);
}
