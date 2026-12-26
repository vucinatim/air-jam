// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { expect, it, vi } from "vitest";
import { useAirJamContext } from "../src/context/air-jam-context";
import { useHostMatchPhase } from "../src/hooks/use-host-match-phase";
import { resolveRuntimeTopology } from "../src/runtime-topology";
import { AIR_JAM_RUNTIME_CONTROL_KEY } from "../src/runtime/contracts/control";
import { AirJamHostRuntime } from "../src/runtime/session-runtimes";

vi.mock("../src/hooks/internal/use-host-runtime-api", () => ({
  useHostRuntimeApi: () => {
    const state = useAirJamContext().store.getState();
    if (state.run === 0) state.setRun(1);
    return { setObservationCapture: () => {} };
  },
}));

it("answers an agent request that is still pending when the game changes phase", async () => {
  const parent = document.body.appendChild(document.createElement("iframe"));
  const target = parent.contentWindow!;
  const originalParent = window.parent;
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: target,
  });
  const posted = vi.spyOn(target, "postMessage").mockImplementation(() => {});
  let finish: (value: object) => void = () => {
    throw new Error("The request never reached the game.");
  };
  Reflect.set(window, AIR_JAM_RUNTIME_CONTROL_KEY, {
    agent: () => new Promise<object>((resolve) => (finish = resolve)),
  });
  const topology = resolveRuntimeTopology({
    runtimeMode: "standalone-dev",
    surfaceRole: "host",
    appOrigin: "http://localhost",
    backendOrigin: "http://localhost",
    publicHost: "http://localhost",
    embedded: true,
    embedParentOrigin: "https://studio.test",
  });
  function Game() {
    const [phase, setPhase] = useState<"playing" | "ended">("playing");
    const { store } = useAirJamContext();
    useEffect(() => store.getState().setRoomId("ROOM"), [store]);
    useHostMatchPhase(phase);
    return <button onClick={() => setPhase("ended")}>Finish</button>;
  }
  const mounted = render(
    <AirJamHostRuntime
      captureStage={false}
      resolveEnv={false}
      topology={topology}
    >
      <Game />
    </AirJamHostRuntime>,
  );
  try {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: target,
        origin: "https://studio.test",
        data: {
          type: "AIRJAM_HOST_AGENT",
          requestId: "pending",
          request: {
            operation: "observe",
            scope: "diagnostic",
            roomId: "ROOM",
            controllerId: null,
            includeImage: true,
          },
        },
      }),
    );
    act(() => mounted.getByText("Finish").click());
    expect(
      posted.mock.calls.some(
        ([message]) => message.snapshot?.matchPhase === "ended",
      ),
    ).toBe(true);
    await act(async () => finish({ operation: "observe", observation: {} }));
    expect(
      posted.mock.calls.find(
        ([message]) => message.requestId === "pending",
      )?.[0].result,
    ).toMatchObject({ ok: true });
  } finally {
    mounted.unmount();
    Reflect.deleteProperty(window, AIR_JAM_RUNTIME_CONTROL_KEY);
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: originalParent,
    });
    parent.remove();
  }
});
