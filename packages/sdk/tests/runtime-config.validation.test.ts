import {
  AIR_JAM_RUNTIME_TOPOLOGY_WINDOW_KEY,
  resolveProjectRuntimeTopology,
  resolveRuntimeTopology,
  runtimeTopologyToQueryParams,
} from "@air-jam/sdk/runtime-topology";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  onAirJamDiagnostic,
  resetAirJamDiagnosticsForTests,
  setAirJamDiagnosticsEnabled,
} from "../src/diagnostics";
import { createRuntimeErrorReporter } from "../src/protocol/runtime-reporting";
import { resolveAirJamConfig } from "../src/runtime/air-jam-config";
import { env } from "../src/runtime/create-air-jam-app";

const originalEnv = { ...process.env };
const originalWindow = globalThis.window;

describe("runtime config validation", () => {
  beforeEach(() => {
    resetAirJamDiagnosticsForTests();
    setAirJamDiagnosticsEnabled(true);
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    resetAirJamDiagnosticsForTests();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: Window }).window;
    } else {
      globalThis.window = originalWindow;
      delete (globalThis.window as unknown as Record<string, unknown>)[
        AIR_JAM_RUNTIME_TOPOLOGY_WINDOW_KEY
      ];
    }
  });

  it("throws actionable error when resolveEnv is disabled and topology is missing", () => {
    expect(() =>
      resolveAirJamConfig({
        resolveEnv: false,
      }),
    ).toThrow("[AirJam][AJ_CONFIG_MISSING_RUNTIME_TOPOLOGY]");
  });

  it("emits actionable error diagnostic in production when app ID is missing", () => {
    process.env.NODE_ENV = "production";
    delete process.env.VITE_AIR_JAM_APP_ID;
    delete process.env.NEXT_PUBLIC_AIR_JAM_APP_ID;

    const codes: string[] = [];
    const unsubscribe = onAirJamDiagnostic((diagnostic) => {
      codes.push(diagnostic.code);
    });

    const resolved = resolveAirJamConfig({
      topology: resolveRuntimeTopology({
        runtimeMode: "self-hosted-production",
        surfaceRole: "host",
        appOrigin: "https://play.example.com",
        backendOrigin: "https://api.example.com",
      }),
    });

    expect(resolved.appId).toBeUndefined();
    expect(codes).toContain("AJ_CONFIG_MISSING_APP_ID");
    unsubscribe();
  });

  it("ignores removed legacy app ID env names", () => {
    process.env.NODE_ENV = "development";
    process.env.NEXT_PUBLIC_AIR_JAM_PUBLIC_KEY = "legacy-key";
    process.env.VITE_AIR_JAM_PUBLIC_KEY = "legacy-vite-key";
    delete process.env.NEXT_PUBLIC_AIR_JAM_APP_ID;
    delete process.env.VITE_AIR_JAM_APP_ID;

    const resolved = resolveAirJamConfig({
      topology: resolveRuntimeTopology({
        runtimeMode: "self-hosted-production",
        surfaceRole: "host",
        appOrigin: "https://play.example.com",
        backendOrigin: "https://api.example.com",
      }),
    });

    expect(resolved.appId).toBeUndefined();
  });

  it("resolves host grant endpoint from environment", () => {
    process.env.NODE_ENV = "production";
    process.env.NEXT_PUBLIC_AIR_JAM_HOST_GRANT_ENDPOINT =
      "https://example.com/api/airjam/host-grant";

    const resolved = resolveAirJamConfig({
      topology: resolveRuntimeTopology({
        runtimeMode: "self-hosted-production",
        surfaceRole: "host",
        appOrigin: "https://play.example.com",
        backendOrigin: "https://api.example.com",
      }),
    });

    expect(resolved.hostGrantEndpoint).toBe(
      "https://example.com/api/airjam/host-grant",
    );
  });

  it("fetches grants from the platform that runs the hosted rooms, and only there", () => {
    const hostOn = (backendOrigin: string) =>
      resolveAirJamConfig({
        topology: resolveRuntimeTopology({
          runtimeMode: "self-hosted-production",
          surfaceRole: "host",
          appOrigin: "https://my-game.example",
          backendOrigin,
        }),
        appId: "aj_app_mine",
      }).hostGrantEndpoint;
    expect(hostOn("https://rooms.airjam.io")).toBe(
      "https://airjam.io/api/airjam/host-grant",
    );
    expect(hostOn("https://rooms.beta.airjam.io")).toBe(
      "https://beta.airjam.io/api/airjam/host-grant",
    );
    expect(hostOn("https://rooms.my-game.example")).toBeUndefined();
  });

  it("knows hosted rooms behind the dev server's relay", () => {
    const { hostGrantEndpoint } = resolveAirJamConfig({
      topology: resolveProjectRuntimeTopology({
        runtimeMode: "standalone-dev",
        surfaceRole: "host",
        appOrigin: "http://192.168.0.20:5173",
        backendOrigin: "https://rooms.airjam.io",
      }),
      resolveEnv: false,
    });
    expect(hostGrantEndpoint).toBe("https://airjam.io/api/airjam/host-grant");
  });

  it("sends crash reports to the platform only on Air Jam's hosted rooms", () => {
    const reporterOn = (backendOrigin: string) =>
      resolveAirJamConfig({
        topology: resolveRuntimeTopology({
          runtimeMode: "self-hosted-production",
          surfaceRole: "controller",
          appOrigin: "https://my-game.example",
          backendOrigin,
        }),
      }).reportError;
    const sent: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push([url, init]);
      return new Response(null, { status: 202 });
    });
    const report = { reportId: "report" } as never;
    reporterOn("https://rooms.airjam.io")?.(report);
    expect(sent).toEqual([
      [
        "https://airjam.io/api/airjam/runtime-errors",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify(report),
          credentials: "omit",
          keepalive: true,
        }),
      ],
    ]);
    expect(reporterOn("https://rooms.my-game.example")).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("sends a report again while the platform has not yet recorded its room, and only then", async () => {
    vi.useFakeTimers();
    const answers = [404, 404, 202, 500];
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      bodies.push(init?.body);
      return new Response(null, { status: answers.shift() });
    });
    const report = createRuntimeErrorReporter({
      endpoint: "https://platform.test/runtime-errors",
      credentials: "omit",
    });
    report({ reportId: "first" } as never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(bodies).toEqual(
      Array(3).fill(JSON.stringify({ reportId: "first" })),
    );
    report({ reportId: "second" } as never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(bodies).toHaveLength(4);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("accepts explicit vite env input at the app boundary", () => {
    const runtime = env.vite({
      VITE_AIR_JAM_SERVER_URL: "https://api.example.com",
      VITE_AIR_JAM_APP_ID: "aj_app_test",
      VITE_AIR_JAM_HOST_GRANT_ENDPOINT:
        "https://example.com/api/airjam/host-grant",
      VITE_AIR_JAM_PUBLIC_HOST: "https://play.example.com",
    });

    expect(runtime).toEqual({
      topology: resolveRuntimeTopology({
        runtimeMode: "self-hosted-production",
        surfaceRole: "host",
        appOrigin: "https://play.example.com",
        backendOrigin: "https://api.example.com",
        publicHost: "https://play.example.com",
      }),
      appId: "aj_app_test",
      hostGrantEndpoint: "https://example.com/api/airjam/host-grant",
      resolveEnv: false,
    });
  });

  it("takes a deployed game's address from its page, and its rooms from the build", () => {
    globalThis.window = {
      location: { origin: "https://my-game.example", search: "" },
    } as unknown as Window & typeof globalThis;

    const config = resolveAirJamConfig(
      env.vite({
        VITE_AIR_JAM_SERVER_URL: "https://rooms.airjam.io",
        // Blank, as copying .env.example leaves it.
        VITE_AIR_JAM_HOST_GRANT_ENDPOINT: "",
      }),
    );

    expect(config.topology).toMatchObject({
      runtimeMode: "self-hosted-production",
      appOrigin: "https://my-game.example",
      socketOrigin: "https://rooms.airjam.io",
      publicHost: "https://my-game.example",
    });
    expect(config.hostGrantEndpoint).toBe(
      "https://airjam.io/api/airjam/host-grant",
    );
  });

  it("prefers an explicit window bootstrap topology over runtime inference", () => {
    globalThis.window = {
      location: {
        search: "",
      },
    } as unknown as Window & typeof globalThis;
    (globalThis.window as unknown as Record<string, unknown>)[
      AIR_JAM_RUNTIME_TOPOLOGY_WINDOW_KEY
    ] = {
      runtimeMode: "hosted-release",
      surfaceRole: "host",
      appOrigin: "https://play.example.com",
      backendOrigin: "https://api.example.com",
      publicHost: "https://play.example.com",
      assetBasePath: "/releases/g/game-1/r/release-1",
      secureTransport: true,
      embedded: false,
      proxyStrategy: "none",
    };

    const resolved = resolveAirJamConfig({});

    expect(resolved.topology).toEqual(
      resolveRuntimeTopology({
        runtimeMode: "hosted-release",
        surfaceRole: "host",
        appOrigin: "https://play.example.com",
        backendOrigin: "https://api.example.com",
        publicHost: "https://play.example.com",
        assetBasePath: "/releases/g/game-1/r/release-1",
        secureTransport: true,
        embedded: false,
        proxyStrategy: "none",
      }),
    );
  });

  it("uses complete development surface topology over baked Vite defaults for host and controller", () => {
    const defaults = resolveRuntimeTopology({
      runtimeMode: "standalone-dev",
      surfaceRole: "host",
      appOrigin: "http://human.localhost:8791",
      backendOrigin: "http://127.0.0.1:4000",
      proxyStrategy: "dev-proxy",
    });
    const contained = resolveRuntimeTopology({
      ...defaults,
      appOrigin: "http://127.0.0.1:5173",
      socketOrigin: "http://127.0.0.1:5173",
      publicHost: undefined,
    });
    globalThis.window = {
      location: {
        origin: contained.appOrigin,
        search: `?${new URLSearchParams(runtimeTopologyToQueryParams(contained))}`,
      },
    } as unknown as Window & typeof globalThis;
    const runtime = env.vite({
      DEV: true,
      VITE_AIR_JAM_RUNTIME_TOPOLOGY: JSON.stringify(defaults),
    });
    expect(resolveAirJamConfig(runtime).topology).toEqual(contained);
    expect(
      resolveAirJamConfig({ ...runtime, surfaceRole: "controller" }).topology,
    ).toEqual({ ...contained, surfaceRole: "controller" });
    expect(resolveAirJamConfig({ topology: defaults }).topology).toEqual(
      defaults,
    );
    process.env.AIR_JAM_RUNTIME_TOPOLOGY = JSON.stringify(defaults);
    expect(resolveAirJamConfig({}).topology).toEqual(contained);
  });

  it("keeps production defaults authoritative over URL topology and rejects incomplete development overrides", () => {
    const defaults = resolveRuntimeTopology({
      runtimeMode: "self-hosted-production",
      surfaceRole: "host",
      appOrigin: "https://game.example.com",
      backendOrigin: "https://backend.example.com",
    });
    globalThis.window = {
      location: {
        origin: defaults.appOrigin,
        search: "?aj_topology_app_origin=http://127.0.0.1:5173",
      },
    } as unknown as Window & typeof globalThis;
    expect(
      env.vite({
        DEV: false,
        VITE_AIR_JAM_RUNTIME_TOPOLOGY: JSON.stringify(defaults),
      }).topology,
    ).toEqual(defaults);
    expect(() =>
      env.vite({
        DEV: true,
        VITE_AIR_JAM_RUNTIME_TOPOLOGY: JSON.stringify({
          ...defaults,
          runtimeMode: "standalone-dev",
        }),
      }),
    ).toThrow("search params are incomplete");
    globalThis.window.location.search = `?${new URLSearchParams(runtimeTopologyToQueryParams(defaults))}`;
    expect(() =>
      env.vite({
        DEV: true,
        VITE_AIR_JAM_RUNTIME_TOPOLOGY: JSON.stringify({
          ...defaults,
          runtimeMode: "standalone-dev",
        }),
      }),
    ).toThrow("must use a local development mode");
  });
});
