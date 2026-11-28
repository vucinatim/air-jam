import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ControllerRuntime } from "../src/core/controller-runtime";
import { readPreviewControllerParent } from "../src/preview/identity";
import type { ControllerAgentRequest } from "../src/runtime/contracts/controller-agent";
import { publishEmbeddedControllerAgent } from "../src/runtime/controller-agent-bridge";
import { pressControllerDocument } from "../src/runtime/controller-press";

vi.mock("../src/preview/identity", () => ({
  readPreviewControllerParent: vi.fn(),
}));
vi.mock("../src/runtime/controller-press", () => ({
  pressControllerDocument: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture() {
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  const parent = { postMessage: vi.fn() };
  vi.mocked(readPreviewControllerParent).mockReturnValue({
    window: parent as unknown as Window,
    origin: "https://studio.example",
  });
  const runtime = {
    store: { getState: () => ({ roomId: "ABCD", controllerId: "phone" }) },
  } as unknown as ControllerRuntime;
  const close = publishEmbeddedControllerAgent(runtime);
  const send = (
    request: ControllerAgentRequest = {
      operation: "press",
      action: { kind: "tap", x: 0.5, y: 0.5 },
      roomId: "ABCD",
      controllerId: "phone",
    },
    source = parent,
    origin = "https://studio.example",
  ) =>
    events.dispatchEvent(
      Object.assign(new Event("message"), {
        source,
        origin,
        data: {
          type: "AIRJAM_CONTROLLER_AGENT",
          requestId: "press",
          request,
        },
      }),
    );
  return { parent, send, close };
}

it("presses only from the configured parent for this phone, reports busy and returns its capture", async () => {
  let finish!: (
    result: Awaited<ReturnType<typeof pressControllerDocument>>,
  ) => void;
  vi.mocked(pressControllerDocument).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const f = fixture();
  const request: ControllerAgentRequest = {
    operation: "press",
    roomId: "ABCD",
    controllerId: "phone",
    action: { kind: "tap", x: 0.5, y: 0.5 },
  };
  try {
    f.send(request, f.parent, "https://other.example");
    f.send(request, { postMessage: vi.fn() });
    f.send({ ...request, roomId: "WXYZ" });
    f.send({ ...request, controllerId: "guest" });
    expect(f.parent.postMessage).not.toHaveBeenCalled();
    f.send(request);
    await vi.dynamicImportSettled();
    expect(pressControllerDocument).toHaveBeenCalledExactlyOnceWith(
      request.action,
      expect.any(AbortSignal),
    );
    f.send(request);
    expect(f.parent.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ press: { status: "missed", reason: "busy" } }),
      "https://studio.example",
    );
    class Bitmap {
      width = 100;
      height = 200;
      close = vi.fn();
    }
    vi.stubGlobal("ImageBitmap", Bitmap);
    const bitmap = new Bitmap() as unknown as ImageBitmap;
    const result = {
      press: { status: "done", target: { tag: "button" } },
      capture: { status: "captured", bitmap },
    } as const;
    finish(result);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.parent.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining(result),
      "https://studio.example",
      [bitmap],
    );
  } finally {
    f.close();
  }
});
