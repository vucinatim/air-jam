// @vitest-environment jsdom
import { resolveRuntimeTopology } from "@air-jam/sdk/runtime-topology";
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AirJamContext } from "../src/context/air-jam-context";
import { createConnectionStore } from "../src/core/connection-store";
import { useRoomNotice } from "../src/hooks/use-room-notice";
import { resolveAirJamConfig } from "../src/runtime/air-jam-config";

afterEach(() => {
  vi.useRealTimers();
});

it("stays quiet through a blink that follows a longer interruption", () => {
  vi.useFakeTimers();
  const store = createConnectionStore();
  store.setState({ role: "host" });
  const topology = resolveRuntimeTopology({
    runtimeMode: "standalone-dev",
    surfaceRole: "host",
    appOrigin: "http://localhost:3000",
    backendOrigin: "http://localhost:3001",
  });
  const config = resolveAirJamConfig({ topology, resolveEnv: false });
  const value = { config, store };
  const { result } = renderHook(() => useRoomNotice(), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(AirJamContext.Provider, { value }, children),
  });
  const become = (kind: "reconnecting" | "settled", ms: number) => {
    act(() => store.getState().setSituation({ kind }));
    act(() => vi.advanceTimersByTime(ms));
  };
  become("reconnecting", 3_000);
  expect(result.current).not.toBeNull();
  become("settled", 5_000);
  become("reconnecting", 0);
  expect(result.current).toBeNull();
});
