// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveProjectRuntimeTopology } from "../src/runtime-topology";
import { registerHostRuntimeActionStore } from "../src/runtime/contracts/control";
import { createHostRuntimeInspectionContract } from "../src/runtime/contracts/inspection";
import {
  publishEmbeddedHostPreview,
  readHostPreviewSnapshot,
  requestHostPreviewSnapshot,
} from "../src/runtime/preview-inspection-bridge";

const topology = resolveProjectRuntimeTopology({
  runtimeMode: "standalone-dev",
  surfaceRole: "host",
  appOrigin: "https://game.example",
  embedded: true,
  embedParentOrigin: "https://studio.example",
});
const originalParent = window.parent;
afterEach(() => {
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: originalParent,
  });
  Object.defineProperty(document, "referrer", {
    configurable: true,
    value: "",
  });
});

describe("embedded host presentation inspection", () => {
  it.each(["", "https://game.example/after-reload"])(
    "uses the declared parent when the current referrer is %s",
    (referrer) => {
      const parent = { postMessage: vi.fn() } as unknown as Window;
      Object.defineProperty(window, "parent", {
        configurable: true,
        value: parent,
      });
      Object.defineProperty(document, "referrer", {
        configurable: true,
        value: referrer,
      });
      const inspection = createHostRuntimeInspectionContract({
        roomId: "ROOM",
        joinUrl: "https://game.example/controller?room=ROOM",
        localControllerUrl: "https://game.example/controller?room=ROOM",
        joinUrlStatus: "ready",
        connectionStatus: "connected",
        players: [],
        mode: "standalone",
        runtimeState: "playing",
        matchPhase: null,
      });
      const close = publishEmbeddedHostPreview(inspection, topology);
      expect(parent.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "AIRJAM_HOST_PREVIEW_SNAPSHOT",
          snapshot: expect.objectContaining({ hostReveal: true }),
        }),
        "https://studio.example",
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          source: parent,
          origin: "https://game.example",
          data: { type: "AIRJAM_HOST_PREVIEW_INSPECT" },
        }),
      );
      expect(parent.postMessage).toHaveBeenCalledTimes(1);
      window.dispatchEvent(
        new MessageEvent("message", {
          source: parent,
          origin: "https://studio.example",
          data: { type: "AIRJAM_HOST_PREVIEW_INSPECT" },
        }),
      );
      expect(parent.postMessage).toHaveBeenCalledTimes(2);
      close();
    },
  );

  it("pushes store replacements without a room change or parent request", () => {
    const parent = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: parent,
    });
    Object.defineProperty(document, "referrer", {
      configurable: true,
      value: "https://studio.example/studio",
    });
    const inspection = createHostRuntimeInspectionContract({
      roomId: "ROOM",
      joinUrl: "https://game.example/controller?room=ROOM",
      localControllerUrl: "https://game.example/controller?room=ROOM",
      joinUrlStatus: "ready",
      connectionStatus: "connected",
      players: [],
      mode: "standalone",
      runtimeState: "playing",
      matchPhase: null,
    });
    const cleanup = publishEmbeddedHostPreview(inspection, topology);
    const binding = { roomId: "ROOM", storeDomain: "game", invoke: vi.fn() };
    const closeFirst = registerHostRuntimeActionStore(window, {
      ...binding,
      dispatchParticipant: vi.fn(),
      contractStoreDomain: "default",
      read: () => ({ data: {}, revision: 0 }),
      stateEpoch: "first",
    });
    const first = vi.mocked(parent.postMessage).mock.calls.at(-1)?.[0];
    const closeReplacement = registerHostRuntimeActionStore(window, {
      ...binding,
      dispatchParticipant: vi.fn(),
      contractStoreDomain: "default",
      read: () => ({ data: {}, revision: 0 }),
      stateEpoch: "replacement",
    });
    const replacement = vi.mocked(parent.postMessage).mock.calls.at(-1)?.[0];
    expect(replacement.snapshot.documentId).toBe(first.snapshot.documentId);
    expect(replacement.snapshot.roomId).toBe(first.snapshot.roomId);
    expect(replacement.snapshot.stateEpochs).toEqual([
      { storeDomain: "game", epoch: "replacement" },
    ]);
    closeFirst();
    expect(
      vi.mocked(parent.postMessage).mock.calls.at(-1)?.[0].snapshot.stateEpochs,
    ).toEqual(replacement.snapshot.stateEpochs);
    closeReplacement();
    expect(
      vi.mocked(parent.postMessage).mock.calls.at(-1)?.[0].snapshot.stateEpochs,
    ).toEqual([]);
    cleanup();
    const count = vi.mocked(parent.postMessage).mock.calls.length;
    const closeLater = registerHostRuntimeActionStore(window, {
      ...binding,
      dispatchParticipant: vi.fn(),
      contractStoreDomain: "default",
      read: () => ({ data: {}, revision: 0 }),
      stateEpoch: "later",
    });
    expect(parent.postMessage).toHaveBeenCalledTimes(count);
    closeLater();
  });
  it("publishes the canonical host snapshot and replies only to its embedding parent", () => {
    const parent = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: parent,
    });
    Object.defineProperty(document, "referrer", {
      configurable: true,
      value: "https://studio.example/studio",
    });
    const inspection = createHostRuntimeInspectionContract({
      roomId: "ROOM",
      joinUrl: "https://game.example/controller?room=ROOM",
      localControllerUrl: "https://game.example/controller?room=ROOM",
      joinUrlStatus: "ready",
      connectionStatus: "connected",
      players: [],
      mode: "standalone",
      runtimeState: "paused",
      matchPhase: "playing",
      controllerOrientation: "landscape",
    });
    const cleanup = publishEmbeddedHostPreview(inspection, topology);
    const send = (source: Window, origin: string, requestId?: string) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          origin,
          data: { type: "AIRJAM_HOST_PREVIEW_INSPECT", requestId },
        }),
      );
    expect(parent.postMessage).toHaveBeenCalledTimes(1);
    send(window, "https://studio.example");
    send(parent, "https://attacker.example");
    expect(parent.postMessage).toHaveBeenCalledTimes(1);
    send(parent, "https://studio.example");
    expect(parent.postMessage).toHaveBeenCalledTimes(2);
    const [data] = vi.mocked(parent.postMessage).mock.calls[0];
    expect(
      readHostPreviewSnapshot(
        new MessageEvent("message", {
          data,
          source: window,
          origin: "https://game.example",
        }),
        window,
        "https://game.example",
      ),
    ).toMatchObject({
      roomId: "ROOM",
      connectionStatus: "connected",
      controllerOrientation: "landscape",
      matchPhase: "playing",
    });
    // The answer names its request, so the editor knows every earlier snapshot has arrived.
    send(parent, "https://studio.example", "shot");
    expect(
      vi.mocked(parent.postMessage).mock.calls.at(-1)?.[0].snapshot.requestId,
    ).toBe("shot");
    cleanup();
    send(parent, "https://studio.example");
    expect(parent.postMessage).toHaveBeenCalledTimes(3);
  });

  it("rejects spoofed senders, malformed state and cross-origin or different-room join URLs", () => {
    const snapshot = {
      roomId: "ROOM",
      joinUrl: "https://game.example/controller?room=ROOM",
      localControllerUrl: "https://game.example/controller?room=ROOM",
      joinUrlStatus: "ready",
      connectionStatus: "connected",
      controllers: [],
    };
    const read = (
      value: unknown,
      source: Window = window,
      origin = "https://game.example",
    ) =>
      readHostPreviewSnapshot(
        new MessageEvent("message", {
          data: { type: "AIRJAM_HOST_PREVIEW_SNAPSHOT", snapshot: value },
          source,
          origin,
        }),
        window,
        "https://game.example",
      );
    expect(read(snapshot)).not.toBeNull();
    expect(read({ ...snapshot, matchPhase: "warmup" })).toBeNull();
    expect(
      read({ ...snapshot, joinUrl: "http://192.168.1.2:3101/join?room=ROOM" }),
    ).not.toBeNull();
    expect(
      read({ ...snapshot, joinUrl: "", joinUrlStatus: "unavailable" }),
    ).not.toBeNull();
    expect(
      read({ ...snapshot, controllerOrientation: "landscape" }),
    ).not.toBeNull();
    expect(read({ ...snapshot, controllerOrientation: "sideways" })).toBeNull();
    expect(
      read({
        ...snapshot,
        stateEpochs: [{ storeDomain: "game", epoch: "one" }],
        documentId: "document-one",
      }),
    ).not.toBeNull();
    expect(
      read({
        ...snapshot,
        stateEpochs: Array.from({ length: 65 }, () => ({
          storeDomain: "game",
          epoch: "one",
        })),
      }),
    ).toBeNull();
    expect(read({ ...snapshot, documentId: "x".repeat(129) })).toBeNull();
    expect(
      read({
        ...snapshot,
        stateEpochs: [
          { storeDomain: "game", epoch: "one" },
          { storeDomain: "game", epoch: "two" },
        ],
      }),
    ).toBeNull();
    expect(
      read({ ...snapshot, stateEpochs: [{ storeDomain: "game", epoch: "" }] }),
    ).toBeNull();
    expect(
      read({
        ...snapshot,
        joinUrl: "https://game.example/custom-controls?room=ROOM",
        localControllerUrl: "https://game.example/custom-controls?room=ROOM",
      }),
    ).not.toBeNull();
    const arcadeLink = {
      ...snapshot,
      localControllerUrl: "https://arcade.example/controller?room=ROOM",
    };
    expect(read(arcadeLink)).toBeNull();
    expect(
      readHostPreviewSnapshot(
        new MessageEvent("message", {
          data: { type: "AIRJAM_HOST_PREVIEW_SNAPSHOT", snapshot: arcadeLink },
          source: window,
          origin: "https://game.example",
        }),
        window,
        "https://game.example",
        "https://arcade.example",
      ),
    ).not.toBeNull();
    expect(read(snapshot, {} as Window)).toBeNull();
    expect(read(snapshot, window, "https://attacker.example")).toBeNull();
    expect(read({ ...snapshot, connectionStatus: "success" })).toBeNull();
    expect(
      read({
        ...snapshot,
        joinUrl: "https://relay.example/join?room=ROOM",
        localControllerUrl: "https://attacker.example/controller?room=ROOM",
      }),
    ).toBeNull();
    expect(
      read({
        ...snapshot,
        joinUrl: "https://game.example/controller?room=ELSE",
        localControllerUrl: "https://game.example/controller?room=ELSE",
      }),
    ).toBeNull();
    expect(read({ ...snapshot, joinUrl: "javascript:alert(1)" })).toBeNull();
  });

  it("requests inspection using an exact target origin", () => {
    const target = { postMessage: vi.fn() } as unknown as Window;
    requestHostPreviewSnapshot(target, "https://game.example");
    expect(target.postMessage).toHaveBeenCalledWith(
      { type: "AIRJAM_HOST_PREVIEW_INSPECT" },
      "https://game.example",
    );
  });
});
