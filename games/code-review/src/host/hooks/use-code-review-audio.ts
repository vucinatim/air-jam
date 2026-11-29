import { useAudio } from "@air-jam/sdk";
import { useCallback, useEffect, useRef } from "react";
import type { CodeReviewSfxId, CodeReviewSoundId } from "../../game/assets";
import type { CodeReviewMatchPhase } from "../../game/stores/code-review-store-types";

export const useCodeReviewAudio = (matchPhase: CodeReviewMatchPhase) => {
  const audio = useAudio<CodeReviewSoundId>();

  const playSfx = useCallback(
    (key: CodeReviewSfxId) => {
      audio.play(key);
    },
    [audio],
  );

  const playSfxRef = useRef(playSfx);
  useEffect(() => {
    playSfxRef.current = playSfx;
  }, [playSfx]);

  const playSfxFromRef = useCallback((key: CodeReviewSfxId) => {
    playSfxRef.current(key);
  }, []);

  const previousMatchPhaseRef = useRef(matchPhase);
  useEffect(() => {
    if (
      previousMatchPhaseRef.current !== "playing" &&
      matchPhase === "playing"
    ) {
      playSfx("bell");
    }
    previousMatchPhaseRef.current = matchPhase;
  }, [matchPhase, playSfx]);

  return {
    playSfxFromRef,
  };
};
