import {
  ROOMS_CHECK_SCENARIOS,
  runRoomsCheck,
} from "@air-jam/devtools/rooms-check";
import { DEFAULT_ROOM_LIMITS } from "@air-jam/sdk/room-protocol";
import { createServerLogger, loadServerEnv } from "@air-jam/server";
import type { RoomGate } from "@air-jam/server/room";
import { createRoomServer } from "@air-jam/server/room-server";
import type { AddressInfo } from "node:net";
import { afterAll, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";

const PAGE_ORIGIN = "https://play.example";
const LOAD_ROOM_CAP = 4;
const spent = new Set<string>();
let loadRoomsOpened = 0;

/**
 * As a hosted gate does: each grant opens one room, from the page it was
 * given to, and load hosts past the cap queue.
 */
const gate: RoomGate = {
  admit: ({ hello, origin }) => {
    const credential = hello.credential;
    if (origin !== PAGE_ORIGIN || !credential?.startsWith("grant-"))
      return { outcome: "refuse", reason: "unauthorised" };
    const loadHost = hello.key.startsWith("load-host-");
    if (loadHost && loadRoomsOpened >= LOAD_ROOM_CAP)
      return { outcome: "wait", position: 1 };
    if (spent.has(credential))
      return { outcome: "refuse", reason: "unauthorised" };
    spent.add(credential);
    if (loadHost) loadRoomsOpened += 1;
    return {
      outcome: "open",
      limits: { ...DEFAULT_ROOM_LIMITS, hostGraceMs: 5_000 },
      labels: {},
      activity: null,
      activityChangeable: true,
    };
  },
};

// The server notices silence within seconds and closes an abandoned room in
// five, so every scenario runs in seconds while keeping its meaning.
const server = createRoomServer({
  envConfig: loadServerEnv({}),
  devLogCollector: false,
  logger: createServerLogger(undefined, undefined, null, { level: "silent" }),
  heartbeat: { intervalMs: 1_000, silenceMs: 6_000 },
  allowedOrigins: [PAGE_ORIGIN],
  gate,
});

afterAll(() => server.stop());

/**
 * The real rooms behind a front door that breaks three rules: any host key
 * opens the last room, locks are forgotten and private fields are not marked.
 */
const startCarelessServer = async (roomsPort: number) => {
  let hostKey: string | undefined;
  const careless = (text: string): string | null => {
    if (!text.startsWith("{")) return text;
    const frame = JSON.parse(text);
    if (frame.type === "hello") frame.key = hostKey ??= frame.key;
    if (frame.type === "room" && "locked" in frame) return null;
    if (frame.type === "state") delete frame.private;
    return JSON.stringify(frame);
  };
  const front = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  front.on("connection", (device, request) => {
    const isHost = request.url?.startsWith("/v1/host");
    if (request.url === "/v1/host") hostKey = undefined;
    const room = new WebSocket(`ws://127.0.0.1:${roomsPort}${request.url}`, {
      origin: request.headers.origin,
    });
    const opened = new Promise((resolve) => room.once("open", resolve));
    device.on("message", async (data, isBinary) => {
      await opened;
      const message = isBinary
        ? data
        : isHost
          ? careless(data.toString())
          : data.toString();
      if (message !== null) room.send(message);
    });
    room.on("message", (data, isBinary) =>
      device.send(isBinary ? data : data.toString()),
    );
    room.on("close", (code) =>
      code >= 4000 ? device.close(code) : device.terminate(),
    );
    room.on("error", () => device.terminate());
    device.on("close", () => room.terminate());
  });
  await new Promise((resolve) => front.once("listening", resolve));
  return front;
};

it("passes every room acceptance scenario against the Node room server", async () => {
  const port = await server.start(0);
  const report = await runRoomsCheck({
    url: `http://127.0.0.1:${port}`,
    origin: PAGE_ORIGIN,
    hostCredentialCommand: `"${process.execPath}" -p "'grant-' + crypto.randomUUID()"`,
    connectionsPerMinute: 6_000,
    scenarios: ROOMS_CHECK_SCENARIOS,
    briefFreezeMs: 1_500,
    stallMs: 4_000,
    idleMs: 8_000,
    crowdDurationMs: 2_000,
    load: {
      rooms: LOAD_ROOM_CAP + 1,
      phonesPerRoom: 4,
      durationMs: 2_000,
      workers: 2,
    },
  });
  expect(
    report.scenarios.flatMap((result) =>
      result.passed ? [] : [`${result.scenario}: ${result.failure}`],
    ),
  ).toEqual([]);
  const load = report.scenarios.find((result) => result.scenario === "load");
  expect(load?.measurements).toMatchObject({
    admission: { opened: LOAD_ROOM_CAP, queued: 1, unanswered: 0 },
    phones: LOAD_ROOM_CAP * 4,
    window: { heldMs: 2_000, interruptions: 0 },
  });
}, 180_000);

it("fails a rooms server that lets in a wrong host key, forgets the lock and leaks private entries", async () => {
  const front = await startCarelessServer(await server.start(0));
  try {
    const report = await runRoomsCheck({
      url: `http://127.0.0.1:${(front.address() as AddressInfo).port}`,
      origin: PAGE_ORIGIN,
      hostCredentialCommand: `"${process.execPath}" -p "'grant-' + crypto.randomUUID()"`,
      scenarios: ["join", "wrong-host-key", "locked-room", "private-state"],
    });
    expect(report.passed).toBe(false);
    expect(report.scenarios.map(({ failure }) => failure)).toEqual([
      undefined,
      "A host with a wrong key took the room.",
      "A new phone joined a locked room.",
      expect.stringMatching(/was sent the private entry of p\d/),
    ]);
  } finally {
    front.close();
  }
}, 120_000);
