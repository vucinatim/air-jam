import type { AirJamInput } from "@air-jam/sdk/core";
import {
  DEFAULT_ROOM_LIMITS,
  encodeInputPayload,
  encodePhoneInputFrame,
} from "@air-jam/sdk/room-protocol";
import {
  createLoopbackConnector,
  createPortConnector,
  DEFAULT_REQUEST_TIMEOUT_MS,
  HostRoomSession,
  PhoneInputLane,
  PhoneRoomSession,
  RoomCredentialUnavailableError,
  serveRoomPort,
  type PhoneSessionOptions,
} from "@air-jam/sdk/room-session";
import { describe, expect, it } from "vitest";
import {
  createMasterKeyRoomGate,
  createOpenRoomGate,
} from "../src/room/gate.js";
import {
  createNetwork,
  createRooms,
  ManualClock,
  settle,
} from "./helpers/room-session-harness.js";

const HOST_KEY = "host-key-00000001";
const PHONE_KEY = "phone-key-0000001";
const controls: AirJamInput = {
  move: { kind: "stick", name: "move", keepDirection: false },
  jump: { kind: "button", name: "jump", mode: "pressed" },
};
const controlsAt = (x: number, presses = 0, down = false) => ({
  move: { x, y: 0 },
  jump: { down, presses },
});

const openRoom = async () => {
  const clock = new ManualClock();
  const rooms = createRooms(clock);
  const network = createNetwork(rooms);
  const common = {
    connector: network.connector,
    clock,
    random: () => 0.5,
    deviceWakeEvents: null,
  };
  const host = new HostRoomSession({
    ...common,
    key: HOST_KEY,
    seats: 4,
    input: controls,
  });
  await clock.advance();
  const code = host.code;
  if (code === undefined) throw new Error("The host has no room.");
  const join = (key = PHONE_KEY, options: Partial<PhoneSessionOptions> = {}) =>
    new PhoneRoomSession({ ...common, key, code, input: controls, ...options });
  return { clock, rooms, network, common, host, join };
};

const parsedText = (sent: ReadonlyArray<string | Uint8Array>) =>
  sent.flatMap((data) =>
    typeof data === "string" && data !== "ping"
      ? [JSON.parse(data) as { type: string }]
      : [],
  );

describe("room sessions over a loopback room", () => {
  it("lets a phone join, send input and requests, and mirror the host's state", async () => {
    const { clock, host, join } = await openRoom();
    const inputs: unknown[] = [];
    host.on("input", (input) => inputs.push(input));
    host.on("request", (request) =>
      host.respond(request.seat, request.id, { echoed: request.payload }),
    );
    host.publish("game", { phase: "lobby", scores: { p1: 0 } });
    const player = join(PHONE_KEY, { profile: { label: "Ana" } });
    await clock.advance();

    expect(player.status).toEqual({ phase: "open" });
    expect(player.seat).toBe("p1");
    expect(
      host.seats.map((seat) => [seat.id, seat.label, seat.connected]),
    ).toEqual([["p1", "Ana", true]]);
    expect(player.channel("game")).toEqual({
      phase: "lobby",
      scores: { p1: 0 },
    });

    player.sendInput(controlsAt(0.5, 1, true));
    host.publish("game", { phase: "playing", scores: { p1: 0 } });
    await clock.advance(20);
    // Joining sends the untouched controls, then the change.
    expect(inputs).toEqual([
      { seat: "p1", state: controlsAt(0, 0, false) },
      { seat: "p1", state: controlsAt(0.5, 1, true) },
    ]);
    expect(player.channel("game")).toEqual({
      phase: "playing",
      scores: { p1: 0 },
    });

    const outcome = player.request("game", "ready", 7);
    await clock.advance();
    await expect(outcome).resolves.toEqual({
      status: "answered",
      result: { echoed: 7 },
    });
  });

  it("sends state as patches after a document and gives a reloading host its copies back", async () => {
    const { clock, network, common, host } = await openRoom();
    const hostLink = network.links[0];
    const padding = "x".repeat(200);
    host.publish("game", { round: 1, padding }, { fingerprint: "v1" });
    await clock.advance();
    host.publish("game", { round: 2, padding }, { fingerprint: "v1" });
    await clock.advance(20);
    expect(
      parsedText(hostLink?.sent ?? []).filter(
        (frame) => frame.type === "state",
      ),
    ).toEqual([
      {
        type: "state",
        channel: "game",
        revision: 1,
        document: { round: 1, padding },
        fingerprint: "v1",
      },
      {
        type: "state",
        channel: "game",
        revision: 2,
        base: 1,
        set: [[["round"], 2]],
        unset: [],
      },
    ]);

    host.close();
    const reloaded = new HostRoomSession({
      ...common,
      key: HOST_KEY,
      seats: 4,
      code: host.code,
      instance: host.instance,
    });
    await clock.advance();
    expect(reloaded.code).toBe(host.code);
    expect(reloaded.roomCopies).toEqual([
      {
        channel: "game",
        revision: 2,
        document: { round: 2, padding },
        fingerprint: "v1",
      },
    ]);
  });

  it("fetches a fresh credential for each room it opens and sends none when it returns", async () => {
    const clock = new ManualClock();
    const network = createNetwork(
      createRooms(clock, createMasterKeyRoomGate("master-key")),
    );
    const common = {
      connector: network.connector,
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
    };
    let fetched = 0;
    const host = new HostRoomSession({
      ...common,
      key: HOST_KEY,
      seats: 2,
      credential: async () => {
        fetched += 1;
        return "master-key";
      },
    });
    await clock.advance();
    network.links[0]?.break();
    await clock.advance(250);
    expect(host.status).toEqual({ phase: "open" });
    expect(fetched).toBe(1);
    const hellos = network.links.map((link) =>
      JSON.parse(String(link.sent[0])),
    );
    expect(hellos.map((hello) => hello.credential)).toEqual([
      "master-key",
      undefined,
    ]);

    const refused = new HostRoomSession({
      ...common,
      key: "host-key-00000002",
      seats: 2,
      credential: () => Promise.reject(new Error("signed out")),
    });
    await clock.advance();
    expect(refused.status).toEqual({ phase: "closed", reason: "unauthorised" });
  });

  it("asks for its credential again when the one who gives it could not be reached", async () => {
    const clock = new ManualClock();
    const network = createNetwork(
      createRooms(clock, createMasterKeyRoomGate("master-key")),
    );
    let asked = 0;
    const host = new HostRoomSession({
      connector: network.connector,
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
      key: HOST_KEY,
      seats: 2,
      credential: async () => {
        asked += 1;
        if (asked === 1) throw new RoomCredentialUnavailableError("502");
        return "master-key";
      },
    });
    await clock.advance();
    expect(host.status.phase).toBe("reconnecting");
    await clock.advance(250);
    expect(host.status).toEqual({ phase: "open" });
  });

  it("resumes a dropped phone in its seat and stops a replaced one for good", async () => {
    const { clock, network, host, join } = await openRoom();
    const player = join();
    await clock.advance();
    network.links.at(-1)?.break();
    await clock.advance();
    expect(player.status).toEqual({
      phase: "reconnecting",
      attempt: 1,
      reason: null,
    });
    expect(host.seats[0]?.connected).toBe(false);

    await clock.advance(250);
    expect(player.status).toEqual({ phase: "open" });
    expect(player.seat).toBe("p1");
    expect(host.seats[0]?.connected).toBe(true);

    const secondTab = join(PHONE_KEY, { instance: player.instance });
    await clock.advance(10_000);
    expect(player.status).toEqual({ phase: "closed", reason: "replaced" });
    expect(secondTab.seat).toBe("p1");
    expect(host.seats.map((seat) => [seat.id, seat.connected])).toEqual([
      ["p1", true],
    ]);
  });

  it("settles requests the host cannot answer as unconfirmed, busy or refused", async () => {
    const { clock, network, host, join } = await openRoom();
    const player = join();
    await clock.advance();

    const leased = player.request("control", "lease", 1, { exclusive: true });
    await expect(
      player.request("control", "lease", 2, { exclusive: true }),
    ).resolves.toEqual({ status: "busy" });
    await clock.advance();
    network.links.at(-1)?.break();
    await expect(leased).resolves.toEqual({ status: "unconfirmed" });

    await clock.advance(250);
    const slow = player.request("game", "ready", 1, { timeoutMs: 1_000 });
    await clock.advance(1_000);
    await expect(slow).resolves.toEqual({ status: "unconfirmed" });

    host.close();
    await clock.advance();
    const away = player.request("game", "ready");
    await clock.advance();
    await expect(away).resolves.toEqual({
      status: "refused",
      reason: "host-away",
    });
  });

  it("sends button edges at once and stick movement once per interval, ignoring tremor", async () => {
    const { clock, network, join } = await openRoom();
    const player = join();
    await clock.advance();
    const inputFrames = () =>
      (network.links.at(-1)?.sent ?? []).filter(
        (data): data is Uint8Array => typeof data !== "string",
      );

    player.sendInput(controlsAt(0.5));
    player.sendInput(controlsAt(0.6));
    await clock.advance();
    expect(inputFrames()).toHaveLength(1);

    player.sendInput(controlsAt(0.7, 1, true));
    await clock.advance(9);
    expect(inputFrames()).toHaveLength(2);

    player.sendInput(controlsAt(0.71, 1, true));
    await clock.advance(16);
    expect(inputFrames()).toHaveLength(2);

    player.sendInput(controlsAt(1, 1, true));
    await clock.advance();
    expect(inputFrames().at(-1)).toEqual(
      encodePhoneInputFrame(
        encodeInputPayload(controls, controlsAt(1, 1, true)),
      ),
    );
    expect(inputFrames()).toHaveLength(3);
  });

  it("spaces stick movement by the room's input rate when it is slower than the interval", () => {
    const lane = new PhoneInputLane(controls);
    lane.update(controlsAt(0));
    lane.take(0);
    lane.update(controlsAt(0.5));
    expect(lane.due(16, 100)).toBe(100);
  });

  it("plays no press made while the host was away, and each one after, though the phone reloaded meanwhile", async () => {
    const { clock, network, host, join } = await openRoom();
    const presses: number[] = [];
    host.on("input", ({ state }) =>
      presses.push((state.jump as { presses: number }).presses),
    );
    const before = join();
    await clock.advance(20);
    before.sendInput(controlsAt(0, 50));
    await clock.advance(20);
    network.links[0]?.break();
    before.close();
    // Another session with the same key is another page: a reload.
    const reloaded = join();
    await clock.advance(20);
    reloaded.sendInput(controlsAt(0, 1, true));
    await clock.advance(1_000);
    expect(host.status).toEqual({ phase: "open" });
    expect(presses.at(-1)).toBe(50);
    reloaded.sendInput(controlsAt(0, 2, true));
    await clock.advance(20);
    expect(presses.at(-1)).toBe(51);
  });

  it.each([
    { awayMs: 1_000, played: 3 },
    { awayMs: 8_000, played: 1 },
  ])(
    "plays taps made while a phone was away only when it is soon back: $awayMs ms",
    async ({ awayMs, played }) => {
      const { clock, network, host, join } = await openRoom();
      let presses = 0;
      host.on("input", ({ state }) => {
        presses = (state.jump as { presses: number }).presses;
      });
      const player = join();
      player.sendInput(controlsAt(0, 1));
      await clock.advance(20);
      expect(presses).toBe(1);

      network.down = true;
      network.links.at(-1)?.break();
      player.sendInput(controlsAt(0, 3));
      await clock.advance(awayMs);
      network.down = false;
      await clock.advance(5_000);
      expect(presses).toBe(played);

      player.sendInput(controlsAt(0, 4));
      await clock.advance(20);
      expect(presses).toBe(played + 1);
    },
  );

  it("plays a tap from a phone that returns after the screen only once the phone's controls have come back", async () => {
    const { clock, network, host, join } = await openRoom();
    let presses = 0;
    host.on("input", ({ state }) => {
      presses = (state.jump as { presses: number }).presses;
    });
    const player = join();
    player.sendInput(controlsAt(0, 1));
    await clock.advance(20);

    network.down = true;
    network.links.at(-1)?.break();
    await clock.advance(1_000);
    network.links[0]?.break();
    network.down = false;
    await clock.advance(300);
    expect(host.status.phase).toBe("open");
    expect(player.status.phase).toBe("reconnecting");
    player.sendInput(controlsAt(0, 2));
    await clock.advance(5_000);
    expect(player.status.phase).toBe("open");
    expect(presses).toBe(1);

    player.sendInput(controlsAt(0, 3));
    await clock.advance(20);
    expect(presses).toBe(2);
  });

  it("does not take back a channel dropped while the host's link was down", async () => {
    const { clock, network, rooms, host } = await openRoom();
    host.publish("old", { round: 1 });
    await clock.advance(20);
    network.links[0]?.break();
    await clock.advance();
    host.drop("old");
    await clock.advance(250);
    expect(host.status).toEqual({ phase: "open" });
    for (let index = 0; index < DEFAULT_ROOM_LIMITS.channels; index += 1)
      host.publish(`c${index}`, {});
    await clock.advance(1_000);
    expect(rooms.describe()[0]?.channels).toHaveLength(
      DEFAULT_ROOM_LIMITS.channels,
    );
  });

  it("keeps the room when a game answers, signals or asks with more than a frame holds", async () => {
    const { clock, host, join } = await openRoom();
    const asked: unknown[] = [];
    host.on("request", (request) => {
      asked.push(request.name);
      host.respond(request.seat, request.id, "x".repeat(9_000));
    });
    const player = join();
    await clock.advance();

    host.signal("toast", "x".repeat(9_000));
    const large = player.request("game", "draw", "x".repeat(9_000));
    const answered = player.request("game", "look");
    await clock.advance(DEFAULT_REQUEST_TIMEOUT_MS);
    await expect(large).resolves.toEqual({ status: "unconfirmed" });
    await expect(answered).resolves.toEqual({ status: "unconfirmed" });
    expect(asked).toEqual(["look"]);
    expect(host.status).toEqual({ phase: "open" });
    expect(player.status).toEqual({ phase: "open" });
  });

  it("measures what waited for the room by the limits the room states", async () => {
    const clock = new ManualClock();
    const limits = { ...DEFAULT_ROOM_LIMITS, frameBytes: 512, stateBytes: 512 };
    const rooms = createRooms(clock, createOpenRoomGate(limits));
    const common = { connector: createLoopbackConnector(rooms), clock };
    const host = new HostRoomSession({ ...common, key: HOST_KEY, seats: 4 });
    host.publish("heavy", { text: "x".repeat(600) });
    host.publish("light", { round: 1 });
    await clock.advance(1_000);
    expect(host.status).toEqual({ phase: "open" });

    const asked: string[] = [];
    host.on("request", ({ seat, id, name }) => {
      asked.push(name);
      host.respond(seat, id, null);
    });
    const player = new PhoneRoomSession({
      ...common,
      key: PHONE_KEY,
      code: host.code ?? "",
    });
    const large = player.request("game", "draw", "x".repeat(600));
    const small = player.request("game", "look");
    await clock.advance();
    await expect(large).resolves.toEqual({ status: "unconfirmed" });
    await expect(small).resolves.toEqual({ status: "answered", result: null });
    expect(asked).toEqual(["look"]);
    expect(player.status).toEqual({ phase: "open" });
    expect([...player.documents().keys()]).toEqual(["light"]);
  });

  it("holds input behind a stalled link and sends only the latest once it drains", async () => {
    const { clock, network, join } = await openRoom();
    const player = join();
    await clock.advance();
    const link = network.links.at(-1);
    if (!link) throw new Error("The phone has no link.");
    const inputFrames = () =>
      link.sent.filter((data): data is Uint8Array => typeof data !== "string");

    const joined = inputFrames().length;
    link.stalled = true;
    for (let presses = 1; presses <= 5; presses += 1) {
      player.sendInput(controlsAt(0, presses, presses % 2 === 1));
      await clock.advance(50);
    }
    expect(inputFrames()).toHaveLength(joined);

    link.stalled = false;
    await clock.advance(16);
    expect(inputFrames().slice(joined)).toEqual([
      encodePhoneInputFrame(
        encodeInputPayload(controls, controlsAt(0, 5, true)),
      ),
    ]);
  });

  it("replaces a link that stops answering, and reconnects at once when the device wakes", async () => {
    const { clock, network, join } = await openRoom();
    let wake = () => {};
    const player = join(PHONE_KEY, {
      deviceWakeEvents: (callback) => {
        wake = callback;
        return () => {};
      },
    });
    await clock.advance();
    network.links.at(-1)?.mute();
    await clock.advance(30_000);
    expect(player.status).toEqual({
      phase: "reconnecting",
      attempt: 1,
      reason: null,
    });

    wake();
    await clock.advance();
    expect(player.status).toEqual({ phase: "open" });
    expect(player.seat).toBe("p1");
  });

  it("tries again when a link's hello goes unanswered, without waiting for the room to give up", async () => {
    const { clock, network, join } = await openRoom();
    const player = join();
    // The welcome never arrives, as when the hello was lost on the way.
    network.links.at(-1)?.mute();
    await clock.advance(5_000);
    expect(player.status).toEqual({
      phase: "reconnecting",
      attempt: 1,
      reason: null,
    });
    await clock.advance(1_000);
    expect(player.status).toEqual({ phase: "open" });
    expect(player.seat).toBe("p1");
  });

  it("gives up a link that never opens, at once when the device wakes", async () => {
    const { clock, network, join } = await openRoom();
    let dials = 0;
    let wake = () => {};
    const player = join(PHONE_KEY, {
      // The first two attempts reach a network that swallows them.
      connector: (address, handlers) => {
        dials += 1;
        if (dials > 2) return network.connector(address, handlers);
        return { send: () => {}, buffered: () => false, close: () => {} };
      },
      deviceWakeEvents: (callback) => {
        wake = callback;
        return () => {};
      },
    });
    await clock.advance(1_000);
    expect(player.status).toEqual({ phase: "connecting" });
    wake();
    expect(dials).toBe(2);
    await clock.advance(10_000);
    expect(player.status).toEqual({
      phase: "reconnecting",
      attempt: 1,
      reason: null,
    });
    await clock.advance(1_000);
    expect(player.status).toEqual({ phase: "open" });
  });

  it("tells a player within moments that a silent link carries nothing, and gives it up no sooner", async () => {
    const { clock, network, join } = await openRoom();
    const player = join();
    const answering: boolean[] = [];
    player.on("answering", (value) => answering.push(value));
    await clock.advance(5_000);
    player.sendInput(controlsAt(0, 1, true));
    await clock.advance(600);
    expect(answering).toEqual([]);

    network.links[1]?.mute();
    await clock.advance(1_000);
    player.sendInput(controlsAt(0, 2, true));
    await clock.advance(500);
    expect(answering).toEqual([false]);
    await clock.advance(12_000);
    expect(player.status).toEqual({ phase: "open" });
    await clock.advance(20_000);
    expect(network.links).toHaveLength(3);
    expect(answering).toEqual([false, true]);
    expect(player.status).toEqual({ phase: "open" });
  });

  it("keeps a host's signals within the room's rate: repeated buzzes thin out, another message still arrives", async () => {
    const { clock, network, host, join } = await openRoom();
    const players = [PHONE_KEY, "phone-key-000002", "phone-key-000003"].map(
      (key) => join(key),
    );
    const buzzes = [0, 0, 0];
    const turn: number[] = [];
    players.forEach((player, index) =>
      player.on("signal", ({ payload }) => {
        if (payload === "turn") turn.push(clock.now());
        else buzzes[index] = (buzzes[index] ?? 0) + 1;
      }),
    );
    await clock.advance();
    const sent = network.links[0]?.sent.length ?? 0;
    const started = clock.now();
    for (let ms = 0; ms < 3_000; ms += 10) {
      for (const player of players)
        host.signal("haptic", "tap", player.seat ?? undefined);
      if (ms === 1_000)
        host.signal("haptic", "turn", players[2]?.seat ?? undefined);
      await clock.advance(10);
    }
    const rate = host.limits.framesPerSecond;
    expect((network.links[0]?.sent.length ?? 0) - sent).toBeLessThanOrEqual(
      rate * 3,
    );
    expect(turn).toHaveLength(1);
    expect((turn[0] ?? 0) - started).toBeLessThan(1_150);
    expect(Math.min(...buzzes)).toBeGreaterThan(30);
  });

  it("carries a frame's session over a MessagePort through the page that serves it", async () => {
    const { clock, rooms, host } = await openRoom();
    const channel = new MessageChannel();
    const stopServing = serveRoomPort(
      channel.port1,
      createLoopbackConnector(rooms),
    );
    const player = new PhoneRoomSession({
      connector: createPortConnector(channel.port2),
      clock,
      deviceWakeEvents: null,
      key: PHONE_KEY,
      code: host.code ?? "",
    });
    for (let turn = 0; turn < 20 && player.status.phase !== "open"; turn += 1)
      await settle();
    expect(player.seat).toBe("p1");
    expect(host.seats.map((seat) => seat.id)).toEqual(["p1"]);
    stopServing();
    channel.port1.close();
  });
});
