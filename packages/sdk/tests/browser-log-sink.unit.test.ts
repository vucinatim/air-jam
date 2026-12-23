// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureDevBrowserLogSink,
  resolveBrowserConsoleCategory,
} from "../src/dev/browser-log-sink";

const originalConsole = {
  debug: console.debug,
  info: console.info,
  log: console.log,
  warn: console.warn,
  error: console.error,
};

describe("browser log sink", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
      })),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    console.debug = originalConsole.debug;
    console.info = originalConsole.info;
    console.log = originalConsole.log;
    console.warn = originalConsole.warn;
    console.error = originalConsole.error;
    delete (
      globalThis as {
        __airJamBrowserLogSink__?: unknown;
        __airJamDevLogContext__?: unknown;
        __airJamHostTraceId__?: unknown;
      }
    ).__airJamDevLogContext__;
    delete (
      globalThis as {
        __airJamBrowserLogSink__?: unknown;
        __airJamDevLogContext__?: unknown;
        __airJamHostTraceId__?: unknown;
      }
    ).__airJamHostTraceId__;
    (
      globalThis as {
        __airJamBrowserLogSink__?: { dispose?: () => void };
      }
    ).__airJamBrowserLogSink__?.dispose?.();
    delete (
      globalThis as {
        __airJamBrowserLogSink__?: unknown;
      }
    ).__airJamBrowserLogSink__;
  });

  it("categorizes known Air Jam, framework, browser, and app console messages", () => {
    expect(resolveBrowserConsoleCategory(["[Arcade] Launching game"])).toBe(
      "airjam",
    );
    expect(
      resolveBrowserConsoleCategory([
        "%c >> query #1 %cgame.getAllPublic%c %O",
      ]),
    ).toBe("framework");
    expect(resolveBrowserConsoleCategory(["[Fast Refresh] rebuilding"])).toBe(
      "framework",
    );
    expect(
      resolveBrowserConsoleCategory([
        'Image with src "/images/airjam-logo.png" was detected as the Largest Contentful Paint',
      ]),
    ).toBe("browser");
    expect(resolveBrowserConsoleCategory(["Custom game debug message"])).toBe(
      "app",
    );
  });

  it("sends explicit unload runtime events through navigator.sendBeacon", async () => {
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(window.navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });

    ensureDevBrowserLogSink({
      backendOrigin: "http://localhost:3001",
      appId: "aj_app_test",
    });

    window.dispatchEvent(new Event("pagehide"));

    const calls = sendBeacon.mock.calls as unknown[][];
    const unloadCall = calls.find(
      (call) => call[0] === "http://localhost:3001/__airjam/dev/browser-unload",
    );
    expect(unloadCall).toBeTruthy();
    const body = unloadCall?.[1];
    expect(typeof body).toBe("string");
    const payload = JSON.parse(body as string) as {
      entry: Record<string, unknown>;
    };
    expect(payload.entry).toMatchObject({
      source: "runtime",
      event: "runtime.window.pagehide",
      message: "Window pagehide observed",
    });
    expect(typeof payload.entry.sourceSeq).toBe("number");
  });

  it("updates early browser error batches when explicit config becomes available", async () => {
    const fetchMock = vi.mocked(fetch);

    ensureDevBrowserLogSink({});

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "DeviceOrientationEvent is not defined",
      }),
    );

    await vi.advanceTimersByTimeAsync(250);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost:3000/__airjam/dev/browser-logs",
    );

    ensureDevBrowserLogSink({
      backendOrigin: "http://localhost:3001",
      appId: "aj_app_test",
    });

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Second controller failure",
      }),
    );

    await vi.advanceTimersByTimeAsync(250);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [endpoint, init] = fetchMock.mock.calls[1] ?? [];
    expect(endpoint).toBe("http://localhost:3001/__airjam/dev/browser-logs");
    expect(init && typeof init === "object" && "body" in init).toBe(true);

    const payload = JSON.parse((init as RequestInit).body as string) as {
      entries: Array<Record<string, unknown>>;
      metadata: Record<string, unknown>;
    };

    expect(payload.metadata.appId).toBe("aj_app_test");
    expect(payload.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "window-error",
          level: "error",
          message: "Second controller failure",
        }),
      ]),
    );
  });

  it("falls back to the same-origin dev proxy when no explicit server URL is provided", async () => {
    const fetchMock = vi.mocked(fetch);

    ensureDevBrowserLogSink({});

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Controller render failed",
      }),
    );

    await vi.advanceTimersByTimeAsync(250);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [endpoint, init] = fetchMock.mock.calls[0] ?? [];
    expect(endpoint).toBe("http://localhost:3000/__airjam/dev/browser-logs");
    expect(init && typeof init === "object" && "body" in init).toBe(true);

    const payload = JSON.parse((init as RequestInit).body as string) as {
      entries: Array<Record<string, unknown>>;
    };

    expect(payload.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "window-error",
          message: "Controller render failed",
        }),
      ]),
    );
  });

  it("prefers the app origin for proxied runtimes instead of direct backend origin", async () => {
    const fetchMock = vi.mocked(fetch);

    ensureDevBrowserLogSink({
      appOrigin: "http://192.168.0.33:3000",
      backendOrigin: "http://127.0.0.1:4000",
      proxyStrategy: "platform-proxy",
      appId: "aj_app_test",
    });

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Controller proxy log test",
      }),
    );

    await vi.advanceTimersByTimeAsync(250);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://192.168.0.33:3000/__airjam/dev/browser-logs",
    );
  });

  it("posts to the dev server that served the page, whatever address the phones use", async () => {
    ensureDevBrowserLogSink({
      appOrigin: "http://192.168.0.33:5173",
      proxyStrategy: "dev-proxy",
    });
    await vi.advanceTimersByTimeAsync(250);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(
      `${window.location.origin}/__airjam/dev/browser-logs`,
    );
  });

  it("keeps logs through a network outage and sends them once it is back", async () => {
    const fetchMock = vi.mocked(fetch);
    const reported = vi.fn();
    console.error = reported;
    ensureDevBrowserLogSink({});
    const logError = (message: string) =>
      window.dispatchEvent(new ErrorEvent("error", { message }));
    const sentMessages = () =>
      fetchMock.mock.calls.flatMap(([, init]) =>
        (
          JSON.parse((init as RequestInit).body as string) as {
            entries: Array<{ message?: string }>;
          }
        ).entries.map((entry) => entry.message),
      );

    logError("before the drop");
    await vi.advanceTimersByTimeAsync(250);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    logError("during the drop");
    await vi.advanceTimersByTimeAsync(250);
    expect(reported).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(
      sentMessages().filter((message) => message === "during the drop"),
    ).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(reported).not.toHaveBeenCalled();
  });

  it("reports an endpoint that has never been reachable", async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    const reported = vi.fn();
    console.error = reported;
    ensureDevBrowserLogSink({});

    window.dispatchEvent(new ErrorEvent("error", { message: "first" }));
    await vi.advanceTimersByTimeAsync(250);

    expect(reported).toHaveBeenCalledWith(
      "[AirJam][AJ_BROWSER_LOG_SINK_POST_FAILED]",
      expect.objectContaining({ reason: "Failed to fetch" }),
    );
  });

  it("does not install the browser log sink for hosted release runtimes", async () => {
    const fetchMock = vi.mocked(fetch);

    ensureDevBrowserLogSink({
      backendOrigin: "http://localhost:3001",
      topology: {
        runtimeMode: "hosted-release",
        embedded: false,
      },
    });

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "Published release error",
      }),
    );

    await vi.advanceTimersByTimeAsync(250);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      (
        globalThis as {
          __airJamBrowserLogSink__?: unknown;
        }
      ).__airJamBrowserLogSink__,
    ).toBeUndefined();
  });
});
