/**
 * One headless room: the Air Jam room server on a loopback port, which
 * phones and agents join over the network, and the game's host core joined
 * straight into its rooms over the loopback link, with no page and no
 * drawing. The game's clock moves only when the owner advances it, so a test
 * plays on game time, as fast as the host runs.
 */
import {
  airJamInputLogSchema,
  createAirJamConfig,
  createConnectionStore,
  replayAirJamInputLog,
  type AirJamHostEnvironment,
} from "@air-jam/sdk/core";
import { AIRJAM_PRESENTATION_CHANNEL } from "@air-jam/sdk/room-protocol";
import {
  createLoopbackConnector,
  createRoomKey,
  HostRoomSession,
} from "@air-jam/sdk/room-session";
import {
  AIR_JAM_RUNTIME_CONTROL_KEY,
  type HostRuntimeControl,
} from "@air-jam/sdk/runtime-control";
import {
  resolveRuntimeTopology,
  runtimeTopologyToQueryParams,
} from "@air-jam/sdk/runtime-topology";
import { loadServerEnv } from "@air-jam/server";
import { createRoomServer } from "@air-jam/server/room-server";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import {
  HEADLESS_ROOM_IPC_MAX_BYTES,
  headlessRoomRequestSchema,
  type HeadlessRoomResponse,
} from "../headless-room-protocol.js";
import { loadAirJamGame } from "./load-game.js";

const STARTUP_MS = 10_000;

type Room = {
  agent: HostRuntimeControl["agent"];
  /** Null for a replay, which has already played. */
  advance: ((ms: number) => number) | null;
  saveInputLog: ((path: string) => Promise<SavedInputLog>) | null;
  close: () => Promise<void>;
};

type SavedInputLog = {
  sha256: string;
  ticks: number;
  stepMs: number;
  entries: number;
  full: boolean;
};

let room: Room | undefined;
let initializing = false;
let busy = false;

function send(message: HeadlessRoomResponse) {
  if (process.connected) process.send?.(message);
}

async function openRoom(
  configPath: string,
  seed: number,
  settings?: Record<string, string | number | boolean>,
) {
  const app = await loadAirJamGame(configPath);
  const server = createRoomServer({
    host: "127.0.0.1",
    port: 0,
    envConfig: loadServerEnv({
      NODE_ENV: "test",
      AIR_JAM_AUTH_MODE: "disabled",
    }),
  });
  const origin = `http://127.0.0.1:${await server.start()}`;
  const topology = (surfaceRole: "host" | "controller") =>
    resolveRuntimeTopology({
      runtimeMode: "self-hosted-production",
      surfaceRole,
      appOrigin: origin,
      backendOrigin: origin,
      socketOrigin: origin,
      publicHost: origin,
      embedded: false,
      proxyStrategy: "none",
      secureTransport: false,
    });
  const connector = createLoopbackConnector(server.rooms);
  let nowMs = 0;
  const controlTarget = {};
  const environment: AirJamHostEnvironment = {
    embedded: null,
    requestedRoomId: null,
    runMode: "standalone",
    defaultStoreDomain: "default",
    presentationChannel: AIRJAM_PRESENTATION_CHANNEL,
    controlTarget,
    openRoom: (options) =>
      new HostRoomSession({
        ...options,
        connector,
        deviceWakeEvents: null,
        heartbeat: null,
      }),
    createKey: createRoomKey,
    readResume: () => null,
    writeResume: () => {},
    requestHostGrant: () =>
      Promise.reject(new Error("A headless room runs without host grants.")),
    controllerUrls: async (roomId) => {
      const url = new URL(app.controllerPath, origin);
      url.searchParams.set("room", roomId);
      for (const [key, value] of Object.entries(
        runtimeTopologyToQueryParams(topology("controller")),
      ))
        url.searchParams.set(key, value);
      return { localControllerUrl: url.toString(), joinUrl: "" };
    },
    reportError: () => {},
    emitDevEvent: () => {},
    setDevLogContext: () => {},
    seed: () => seed,
    now: () => nowMs,
    date: () => nowMs,
  };
  const store = createConnectionStore();
  // The game's own SDK builds its host, so its stores and host share one runtime.
  const runtime = app.createHostRuntime(
    {
      config: createAirJamConfig({
        topology: topology("host"),
        maxPlayers: app.metadata.maxPlayers,
      }),
      store,
      environment,
    },
    // A game with a simulation keeps the input log that replays the run.
    { seed, settings },
  );
  const stop = runtime.start();
  const close = async () => {
    stop();
    await server.stop();
  };
  try {
    await runtime.ready;
    const joined = await new Promise<{
      roomId: string;
      localControllerUrl: string;
    }>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("room_startup_timeout: The host never joined.")),
        STARTUP_MS,
      );
      const check = () => {
        const state = store.getState();
        if (
          state.connectionStatus === "connected" &&
          state.roomId &&
          state.localControllerUrl
        ) {
          clearTimeout(timer);
          unsubscribe();
          resolve({
            roomId: state.roomId,
            localControllerUrl: state.localControllerUrl,
          });
        } else if (state.lastError) {
          clearTimeout(timer);
          unsubscribe();
          reject(new Error(`room_unavailable: ${state.lastError}`));
        }
      };
      const unsubscribe = store.subscribe(check);
      check();
    });
    room = {
      agent: (request) => {
        const control = Reflect.get(
          controlTarget,
          AIR_JAM_RUNTIME_CONTROL_KEY,
        ) as HostRuntimeControl | undefined;
        if (!control)
          throw new Error(
            "room_unavailable: The game publishes nothing agents can read.",
          );
        return control.agent(request);
      },
      advance: (ms) => {
        nowMs += ms;
        runtime.simulation?.advance(ms);
        return nowMs;
      },
      saveInputLog: app.simulation
        ? async (path) => {
            const log = runtime.inputLog();
            const source = `${JSON.stringify(log)}\n`;
            await writeFile(path, source, { mode: 0o600 });
            return {
              sha256: createHash("sha256").update(source).digest("hex"),
              ticks: log.ticks,
              stepMs: log.stepMs,
              entries: log.entries.length,
              full: runtime.inputLogFull,
            };
          }
        : null,
      close,
    };
    return {
      gameId: app.metadata.slug,
      roomId: joined.roomId,
      controllerJoinUrl: joined.localControllerUrl,
      nowMs,
      recordsInputLog: Boolean(app.simulation),
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function replayRoom(configPath: string, logPath: string) {
  const app = await loadAirJamGame(configPath);
  const log = airJamInputLogSchema.parse(
    JSON.parse(await readFile(logPath, "utf8")),
  );
  const replayed = await replayAirJamInputLog(app.createHostRuntime, log);
  room = {
    agent: replayed.agent,
    advance: null,
    saveInputLog: null,
    close: async () => replayed.stop(),
  };
  return {
    gameId: app.metadata.slug,
    roomId: replayed.roomId,
    ticks: log.ticks,
  };
}

process.on("disconnect", () => {
  void (room?.close() ?? Promise.resolve()).finally(() => process.exit(0));
});
process.on("message", (message: unknown) => {
  void (async () => {
    if (
      Buffer.byteLength(JSON.stringify(message)) > HEADLESS_ROOM_IPC_MAX_BYTES
    )
      throw new Error("Oversized headless room request.");
    const request = headlessRoomRequestSchema.parse(message);
    if (busy)
      return send({ kind: "error", id: request.id, message: "room_busy" });
    busy = true;
    try {
      if (request.kind === "initialize") {
        if (room || initializing)
          throw new Error("The headless room is already open.");
        initializing = true;
        send({
          kind: "initialized",
          id: request.id,
          ...(await openRoom(
            request.configPath,
            request.seed,
            request.settings,
          )),
        });
        return;
      }
      if (request.kind === "replay") {
        if (room || initializing)
          throw new Error("The headless room is already open.");
        initializing = true;
        send({
          kind: "replayed",
          id: request.id,
          ...(await replayRoom(request.configPath, request.logPath)),
        });
        return;
      }
      if (!room) throw new Error("The headless room is not open.");
      if (request.kind === "agent")
        send({
          kind: "agent",
          id: request.id,
          response: await room.agent(request.request),
        });
      else if (request.kind === "saveInputLog") {
        if (!room.saveInputLog)
          throw new Error(
            "no_input_log: This room keeps no input log; its game declares no simulation.",
          );
        send({
          kind: "savedInputLog",
          id: request.id,
          ...(await room.saveInputLog(request.path)),
        });
      } else {
        if (!room.advance)
          throw new Error("replay_finished: A replay has already played.");
        send({
          kind: "advanced",
          id: request.id,
          nowMs: room.advance(request.ms),
        });
      }
    } catch (error) {
      send({
        kind: "error",
        id: request.id,
        message: (error instanceof Error ? error.message : String(error)).slice(
          0,
          2000,
        ),
      });
    } finally {
      busy = false;
    }
  })().catch((error) => {
    console.error(error);
    process.exit(1);
  });
});
send({ kind: "ready" });
