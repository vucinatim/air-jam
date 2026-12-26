// @vitest-environment jsdom
import { resolveRuntimeTopology } from "@air-jam/sdk/runtime-topology";
import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useAirJamHost } from "../src/hooks/use-air-jam-host";
import { useHostMatchPhase } from "../src/hooks/use-host-match-phase";
import * as browserHostEnvironment from "../src/runtime/browser-host-environment";
import { AirJamHostRuntime } from "../src/runtime/session-runtimes";
import {
  createMemoryEnvironment,
  createMemoryRoom,
} from "./fixtures/host-environment";

it("lets the room of a shell between matches sleep, in its first room and the next", () => {
  const { environment } = createMemoryEnvironment();
  const rooms = [
    createMemoryRoom("ROOM1", "instance-1"),
    createMemoryRoom("ROOM2", "instance-2"),
  ] as const;
  let opened = 0;
  environment.openRoom = () => rooms[opened++]!.room;
  let time = 0;
  let frame: ((now: number) => void) | undefined;
  environment.now = environment.date = () => time;
  environment.frames = (callback) => {
    frame = callback;
    return () => (frame = undefined);
  };
  vi.spyOn(
    browserHostEnvironment,
    "createBrowserHostEnvironment",
  ).mockReturnValue(environment);
  const drawn = vi.fn<(host: ReturnType<typeof useAirJamHost>) => void>();
  const host = () => drawn.mock.lastCall![0];
  const Shell = () => {
    drawn(useAirJamHost());
    useHostMatchPhase("lobby");
    return null;
  };
  const topology = resolveRuntimeTopology({
    runtimeMode: "standalone-dev",
    surfaceRole: "host",
    appOrigin: "http://localhost:3000",
    backendOrigin: "http://localhost:3001",
  });
  const view = render(
    <AirJamHostRuntime
      captureStage={false}
      resolveEnv={false}
      topology={topology}
    >
      <Shell />
    </AirJamHostRuntime>,
  );
  try {
    for (const { room, seat } of rooms) {
      expect(host().roomId).toBe(room.code);
      act(() => seat({ id: "p1", label: "One" }));
      const publish = vi.spyOn(room, "publish");
      act(() => {
        for (const end = time + 3_000; time < end; time += 50) frame?.(time);
      });
      expect(publish).not.toHaveBeenCalled();
      expect(host().matchPhase).toBe("lobby");
      if (room === rooms[0].room) act(() => void host().resetRoom());
    }
  } finally {
    view.unmount();
    vi.restoreAllMocks();
  }
});
