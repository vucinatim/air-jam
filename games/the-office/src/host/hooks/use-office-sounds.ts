/**
 * Sound manager hook for playing game sound effects.
 * Uses the Air Jam SDK audio runtime so platform sound settings
 * apply consistently across first-party games.
 */

import { useAudio } from "@air-jam/sdk";
import { useCallback } from "react";
import type { OfficeSoundId } from "../../game/assets";

/** Available sound effect types */
type SoundType = OfficeSoundId;

/**
 * Hook for managing game sound effects.
 * Returns functions to play specific sound types.
 */
export function useOfficeSounds() {
  const audio = useAudio<SoundType>();

  /**
   * Play a sound effect by type.
   */
  const play = useCallback(
    (type: SoundType) => {
      audio.play(type);
    },
    [audio],
  );

  /**
   * Play task start sound
   */
  const playTaskStart = useCallback(() => {
    play("task-start");
  }, [play]);

  /**
   * Play task complete sound
   */
  const playTaskComplete = useCallback(() => {
    play("task-complete");
  }, [play]);

  /**
   * Play new order spawned sound
   */
  const playNewOrder = useCallback(() => {
    play("new-order");
  }, [play]);

  /**
   * Play game over sound
   */
  const playGameOver = useCallback(() => {
    play("game-over");
  }, [play]);

  /**
   * Play order timeout/expiration sound
   */
  const playOrderTimeout = useCallback(() => {
    play("order-timeout");
  }, [play]);

  return {
    playTaskStart,
    playTaskComplete,
    playNewOrder,
    playGameOver,
    playOrderTimeout,
  };
}
