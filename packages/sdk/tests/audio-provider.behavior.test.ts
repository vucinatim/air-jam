// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostSessionProvider } from "../src/context/session-providers";
import { resolveProjectRuntimeTopology } from "../src/runtime-topology";
import { createBridgeHandshake } from "../src/runtime/iframe-bridge";
import { DEFAULT_SURFACE_SETTINGS } from "../src/settings/platform-settings";

const howlerCtx = Object.assign(new EventTarget(), {
  state: "running" as "running" | "suspended",
  resume: vi.fn(async () => {
    howlerCtx.state = "running";
    howlerCtx.dispatchEvent(new Event("statechange"));
  }),
});
const createAudioContext = vi.fn(() => howlerCtx);
const howler = {
  ctx: howlerCtx as typeof howlerCtx | null,
  _autoResume: vi.fn(() => {
    howlerCtx.state = "running";
    howlerCtx.dispatchEvent(new Event("statechange"));
  }),
  stop: vi.fn(),
  volume: vi.fn(),
  mute: vi.fn(),
  pos: vi.fn(),
  orientation: vi.fn(),
};

const sounds = vi.hoisted(() => ({
  instances: [] as {
    play: ReturnType<typeof vi.fn>;
    unload: ReturnType<typeof vi.fn>;
    volume: ReturnType<typeof vi.fn>;
  }[],
}));

vi.mock("howler", () => ({
  Howl: class MockHowl {
    constructor() {
      howler.ctx ??= createAudioContext();
      sounds.instances.push(this);
    }

    unload = vi.fn(() => {
      this.loaded = false;
    });
    private loaded = true;
    play = vi.fn(() => (this.loaded ? 1 : null));
    state = () => "loading";
    volume = vi.fn();
    loop = vi.fn();
    rate = vi.fn();
    once = vi.fn();
    stop = vi.fn();
    pos = vi.fn();
    pannerAttr = vi.fn();
    mute = vi.fn();
  },
  Howler: howler,
}));

const mocked = vi.hoisted(() => ({
  useAirJamContext: vi.fn(),
}));

vi.mock("../src/context/air-jam-context", async () => {
  const actual = await vi.importActual<
    typeof import("../src/context/air-jam-context")
  >("../src/context/air-jam-context");

  return {
    ...actual,
    useAirJamContext: mocked.useAirJamContext,
  };
});

const manifest = {
  hit: { src: ["/sounds/hit.wav"] },
};

const createWrapper = async () => {
  const hooks = await import("../src/audio/hooks");
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      HostSessionProvider,
      null,
      createElement(hooks.AudioRuntime, { manifest, children }),
    );

  return { hooks, wrapper };
};

describe("AudioRuntime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sounds.instances.length = 0;
    howler.ctx = howlerCtx;
    howlerCtx.state = "running";
    mocked.useAirJamContext.mockReturnValue({
      getSocket: () => null,
      store: {
        getState: () => ({ role: "host", roomId: "room-1" }),
        subscribe: () => () => {},
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("unloads the old runtime before a remount plays each sound once", async () => {
    const { hooks, wrapper } = await createWrapper();
    const first = renderHook(() => hooks.useAudio<"hit">(), { wrapper });
    await act(async () => {});
    act(() => {
      expect(first.result.current.play("hit")).toBe(1);
    });
    const firstSound = sounds.instances[0];

    first.unmount();
    expect(firstSound.unload).toHaveBeenCalledTimes(1);

    const second = renderHook(() => hooks.useAudio<"hit">(), { wrapper });
    await act(async () => {});
    act(() => {
      expect(second.result.current.play("hit")).toBe(1);
    });
    expect(sounds.instances).toHaveLength(2);
    expect(firstSound.play).toHaveBeenCalledTimes(1);
    expect(sounds.instances[1].play).toHaveBeenCalledTimes(1);
    expect(sounds.instances[1].unload).not.toHaveBeenCalled();
    second.unmount();
    expect(sounds.instances[1].unload).toHaveBeenCalledTimes(1);
  });

  it("starts audio only at first play or idle, even through StrictMode", async () => {
    howler.ctx = null;
    howlerCtx.state = "suspended";
    howler._autoResume.mockImplementationOnce(() => {});
    const callbacks = new Map<number, () => void>();
    let callbackId = 0;
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
      callbacks.set(++callbackId, callback);
      return callbackId;
    });
    vi.stubGlobal("cancelIdleCallback", (id: number) => callbacks.delete(id));

    const { hooks, wrapper } = await createWrapper();
    const mount = () =>
      renderHook(() => hooks.useAudio<"hit">(), {
        wrapper,
        reactStrictMode: true,
      });

    const runtime = mount();
    expect(sounds.instances).toHaveLength(0);
    expect(createAudioContext).not.toHaveBeenCalled();
    expect(callbacks.size).toBe(1);

    await act(async () => window.dispatchEvent(new MouseEvent("click")));
    expect(sounds.instances).toHaveLength(0);

    act(() => {
      expect(runtime.result.current.play("hit")).toBe(1);
    });
    expect(createAudioContext).toHaveBeenCalledTimes(1);
    expect(sounds.instances).toHaveLength(1);
    runtime.unmount();
    expect(sounds.instances[0].unload).toHaveBeenCalledTimes(1);
    expect(callbacks.size).toBe(0);

    howler.ctx = null;
    const idleRuntime = mount();
    expect(sounds.instances).toHaveLength(1);
    expect(createAudioContext).toHaveBeenCalledTimes(1);
    await act(async () => callbacks.forEach((callback) => callback()));
    expect(sounds.instances).toHaveLength(2);
    expect(createAudioContext).toHaveBeenCalledTimes(2);
    idleRuntime.unmount();
  });

  it("replaces the manifest's sounds without remounting consumers", async () => {
    const hooks = await import("../src/audio/hooks");
    let currentManifest = manifest;
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        HostSessionProvider,
        null,
        createElement(hooks.AudioRuntime, {
          manifest: currentManifest,
          children,
        }),
      );
    const runtime = renderHook(
      () => ({ audio: hooks.useAudio<"hit">(), identity: useState({})[0] }),
      { wrapper },
    );
    expect(runtime.result.current.audio.play("hit")).toBe(1);
    const identity = runtime.result.current.identity;

    currentManifest = { hit: { src: ["/sounds/new-hit.wav"] } };
    runtime.rerender();

    expect(runtime.result.current.identity).toBe(identity);
    expect(sounds.instances[0].unload).toHaveBeenCalledTimes(1);
    expect(runtime.result.current.audio.play("hit")).toBe(1);
    expect(sounds.instances).toHaveLength(2);
    expect(sounds.instances[1].play).toHaveBeenCalledTimes(1);
    runtime.unmount();
    expect(sounds.instances[1].unload).toHaveBeenCalledTimes(1);
  });

  it("throws outside an audio runtime", async () => {
    const hooks = await import("../src/audio/hooks");
    expect(() => renderHook(() => hooks.useAudio())).toThrow(
      "useAudio must be used within an AudioRuntime",
    );
  });

  it("exposes blocked and ready runtime states with an explicit retry path", async () => {
    vi.resetModules();
    vi.stubGlobal("requestIdleCallback", () => 1);
    vi.stubGlobal("cancelIdleCallback", () => {});
    howler.ctx = null;
    howlerCtx.state = "suspended";
    howlerCtx.resume.mockRejectedValueOnce(new DOMException("Resume failed"));

    const { hooks, wrapper } = await createWrapper();
    const runtime = renderHook(
      () => ({
        status: hooks.useAudioRuntimeStatus(),
        controls: hooks.useAudioRuntimeControls(),
      }),
      {
        wrapper,
      },
    );

    await act(async () => {
      expect(await runtime.result.current.controls.retry()).toBe(false);
    });
    expect(runtime.result.current.status).toBe("blocked");
    expect(createAudioContext).toHaveBeenCalledTimes(1);

    await act(async () => {
      expect(await runtime.result.current.controls.retry()).toBe(true);
    });
    expect(runtime.result.current.status).toBe("ready");
    runtime.unmount();
  });

  // A frame that reloads itself (an edit, a restart) has no referrer; the
  // platform it answers is the one its topology declares.
  it("plays nothing in an embedded runtime until its declared platform's settings arrive", async () => {
    const { hooks, wrapper: standalone } = await createWrapper();
    const first = renderHook(
      () => ({
        audio: hooks.useAudio<"hit">(),
        status: hooks.useAudioRuntimeStatus(),
      }),
      { wrapper: standalone },
    );
    act(() => {
      first.result.current.audio.play("hit");
    });
    expect(first.result.current.status).toBe("ready");
    first.unmount();
    sounds.instances.length = 0;

    const originalParent = window.parent;
    const mockParent = {
      postMessage: vi.fn(),
    };
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: mockParent,
    });

    const { PlatformSettingsBoundary } =
      await import("../src/settings/platform-settings-runtime");
    const topology = resolveProjectRuntimeTopology({
      runtimeMode: "hosted-release",
      surfaceRole: "host",
      appOrigin: "https://game.example",
      embedded: true,
      embedParentOrigin: "https://platform.example",
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(HostSessionProvider, {
        topology,
        children: createElement(PlatformSettingsBoundary, {
          surface: "screen",
          children: createElement(hooks.AudioRuntime, { manifest, children }),
        }),
      });

    try {
      const playOnReady = vi.fn();
      const runtime = renderHook(
        () => {
          const audio = hooks.useAudio<"hit">();
          const status = hooks.useAudioRuntimeStatus();
          const controls = hooks.useAudioRuntimeControls();
          useEffect(() => {
            if (status === "ready") playOnReady(audio.play("hit"));
          }, [audio, status]);
          return { audio, status, controls };
        },
        {
          wrapper,
        },
      );

      expect(runtime.result.current.status).toBe("idle");

      await act(async () => {
        expect(await runtime.result.current.controls.retry()).toBe(false);
        expect(runtime.result.current.audio.play("hit")).toBeNull();
      });
      expect(sounds.instances).toHaveLength(0);

      expect(runtime.result.current.status).toBe("idle");
      expect(mockParent.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "AIRJAM_SETTINGS_READY" }),
        "https://platform.example",
      );

      const channel = new MessageChannel();
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin: "https://platform.example",
            source: mockParent as unknown as MessageEventSource,
            data: {
              type: "AIRJAM_BRIDGE_INIT",
              payload: {
                handshake: createBridgeHandshake({
                  sdkVersion: "1.0.0",
                  runtimeKind: "arcade-runtime",
                }),
              },
            },
            ports: [channel.port2],
          }),
        );
      });
      channel.port1.postMessage({
        type: "AIRJAM_SETTINGS_SYNC",
        payload: {
          settings: {
            ...DEFAULT_SURFACE_SETTINGS,
            audio: { volume: 0.2, music: 0.05, effects: 0.9 },
          },
        },
      });

      await waitFor(() => {
        expect(runtime.result.current.status).toBe("ready");
      });
      expect(playOnReady).toHaveBeenCalledExactlyOnceWith(1);
      expect(sounds.instances[0].volume).toHaveBeenCalledWith(
        expect.closeTo(0.18),
        1,
      );
    } finally {
      Object.defineProperty(window, "parent", {
        configurable: true,
        value: originalParent,
      });
    }
  });
});
