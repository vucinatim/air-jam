// @vitest-environment jsdom

import { PlatformSettingsRuntime, usePlatformSettings } from "@air-jam/sdk";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useYouTubePlayer } from "../../../src/host/youtube/use-youtube-player";
import {
  sendYouTubeCommand,
  setYouTubeVolume,
} from "../../../src/host/youtube/youtube-commands";

vi.mock("@air-jam/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@air-jam/sdk")>()),
  useSimulation: () => ({ sim: { timeMs: 0 } }),
}));

vi.mock("../../../src/host/youtube/youtube-commands", () => ({
  parseYouTubeMessageData: vi.fn(),
  sendYouTubeCommand: vi.fn(),
  setYouTubeVolume: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("applies Settings volume, music and mute to an active clip independently of effects", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  let settings: ReturnType<typeof usePlatformSettings>;
  let player: ReturnType<typeof useYouTubePlayer>;
  const skipRound = vi.fn();
  function Clip() {
    const platformSettings = usePlatformSettings();
    const youtubePlayer = useYouTubePlayer({
      phase: "round-active",
      embedUrl: "https://www.youtube.com/embed/test",
      currentRound: null,
      roundReveal: null,
      revealDurationSec: 10,
      skipRound,
    });
    useEffect(() => {
      settings = platformSettings;
      player = youtubePlayer;
    }, [platformSettings, youtubePlayer]);
    return <iframe ref={youtubePlayer.youtubePlayerRef} title="Music clip" />;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        <PlatformSettingsRuntime surface="screen">
          <Clip />
        </PlatformSettingsRuntime>,
      );
    });
    await act(async () => {
      settings.setRoom({ volume: 50, music: 40, effects: 80, muted: false });
      player.onIframeLoad();
    });
    await act(async () => vi.advanceTimersByTime(80));
    expect(setYouTubeVolume).toHaveBeenLastCalledWith(expect.anything(), 20);

    await act(async () => settings.setRoom({ effects: 0 }));
    expect(setYouTubeVolume).toHaveBeenLastCalledWith(expect.anything(), 20);

    for (const patch of [{ muted: true }, { muted: false, music: 0 }]) {
      await act(async () => settings.setRoom(patch));
      await act(async () => vi.advanceTimersByTime(80));
      expect(sendYouTubeCommand).toHaveBeenLastCalledWith(
        expect.anything(),
        "mute",
      );
      expect(setYouTubeVolume).toHaveBeenLastCalledWith(expect.anything(), 0);
    }

    await act(async () => settings.setRoom({ music: 60 }));
    await act(async () => vi.advanceTimersByTime(80));
    expect(sendYouTubeCommand).toHaveBeenLastCalledWith(
      expect.anything(),
      "unMute",
    );
    expect(setYouTubeVolume).toHaveBeenLastCalledWith(expect.anything(), 30);
  } finally {
    await act(async () => root.unmount());
  }
});
