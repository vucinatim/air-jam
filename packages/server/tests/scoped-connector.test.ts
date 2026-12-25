import type { AirJamInput } from "@air-jam/sdk/core";
import {
  encodeFrame,
  encodeInputPayload,
  encodePhoneInputFrame,
  type RoomConnector,
} from "@air-jam/sdk/room-protocol";
import {
  createScopedHostConnector,
  createScopedPhoneConnector,
  HostRoomSession,
  PhoneRoomSession,
} from "@air-jam/sdk/room-session";
import { describe, expect, it } from "vitest";
import {
  createNetwork,
  createRooms,
  ManualClock,
} from "./helpers/room-session-harness.js";

const controls: AirJamInput = {
  move: { kind: "stick", name: "move", keepDirection: false },
  jump: { kind: "button", name: "jump", mode: "pressed" },
};
const gameScope = (channel: string) => !channel.startsWith("arcade.");

/** A frame's link driven by hand, so a test can send from a link its session would already have dropped. */
const rawLink = (connector: RoomConnector, role: "host" | "phone") => {
  const seen = { closed: null as number | null };
  const link = connector(
    role === "host" ? { role, code: null } : { role, code: "ABCD" },
    {
      open: () => {},
      message: () => {},
      close: (code) => {
        seen.closed = code;
      },
    },
  );
  return { link, seen };
};

/** A launcher's screen with its own channel, serving an embedded game. */
const openLauncher = async () => {
  const clock = new ManualClock();
  const rooms = createRooms(clock);
  const network = createNetwork(rooms);
  const common = {
    clock,
    random: () => 0.5,
    deviceWakeEvents: null,
  };
  const shell = new HostRoomSession({
    ...common,
    connector: network.connector,
    key: "shell-key-0000001",
    seats: 8,
  });
  shell.publish("arcade.surface", { kind: "game", epoch: 1 });
  const scoped = createScopedHostConnector(shell, gameScope);
  const launch = () =>
    new HostRoomSession({
      ...common,
      connector: scoped.connector,
      key: "game-frame-key-01",
      seats: 4,
      input: controls,
    });
  const game = launch();
  await clock.advance();
  const code = shell.code ?? "";
  const join = (key: string) =>
    new PhoneRoomSession({
      ...common,
      connector: network.connector,
      key,
      code,
      input: controls,
    });
  return { clock, rooms, network, shell, scoped, launch, game, join };
};

describe("frames served as a view of the page's session", () => {
  it("gives an embedded game its seats, input and requests, keeping private entries private", async () => {
    const { clock, shell, game, join } = await openLauncher();
    expect(game.status).toEqual({ phase: "open" });
    expect(game.code).toBe(shell.code);
    const inputs: unknown[] = [];
    game.on("input", (input) => inputs.push(input));
    game.on("request", (request) =>
      game.respond(request.seat, request.id, request.payload),
    );
    game.publish(
      "game",
      { round: 1, hands: { p1: "ace", p2: "king" } },
      { fingerprint: "v1", private: "hands" },
    );
    const phone = join("phone-key-000001");
    await clock.advance(20);

    expect(phone.channel("game")).toEqual({ round: 1, hands: { p1: "ace" } });
    expect(game.seats.map((seat) => seat.id)).toEqual(["p1"]);
    phone.sendInput({
      move: { x: 1, y: 0 },
      jump: { down: false, presses: 1 },
    });
    const answer = phone.request("game", "ping", 7);
    await clock.advance(20);
    await expect(answer).resolves.toEqual({ status: "answered", result: 7 });
    expect(inputs).toContainEqual({
      seat: "p1",
      state: { move: { x: 1, y: 0 }, jump: { down: false, presses: 1 } },
    });

    game.setActivity("another-game");
    await clock.advance();
    expect(game.status).toEqual({ phase: "closed", reason: "unauthorised" });
    expect(shell.status).toEqual({ phase: "open" });
  });

  it("gives a seat the colour the embedded game sets for it", async () => {
    const { clock, shell, game, join } = await openLauncher();
    join("phone-key-000001");
    await clock.advance(20);
    game.setColor("p1", "#ef4444");
    await clock.advance(20);
    expect(shell.seats.find((seat) => seat.id === "p1")?.color).toBe("#ef4444");
  });

  it("restarts a reloaded phone's controls in the game frame, so its first press counts once", async () => {
    const { clock, game, join } = await openLauncher();
    const presses: number[] = [];
    game.on("input", ({ state }) =>
      presses.push((state.jump as { presses: number }).presses),
    );
    const before = join("phone-key-000001");
    await clock.advance(20);
    before.sendInput({
      move: { x: 0, y: 0 },
      jump: { down: false, presses: 50 },
    });
    await clock.advance(20);
    before.close();
    await clock.advance(20);
    // Another session with the same key is another page: a reload.
    const reloaded = join("phone-key-000001");
    await clock.advance(20);
    reloaded.sendInput({
      move: { x: 0, y: 0 },
      jump: { down: true, presses: 1 },
    });
    await clock.advance(20);
    expect(presses.at(-1)).toBe(51);
  });

  it("gives a relaunched game its documents and every seat's latest controls, and drops them when it ends", async () => {
    const { clock, rooms, scoped, launch, game, join } = await openLauncher();
    game.publish(
      "game",
      { round: 3, hands: { p1: "ace" } },
      { fingerprint: "v1", private: "hands" },
    );
    const phone = join("phone-key-000001");
    await clock.advance(20);
    phone.sendInput({ move: { x: 0, y: 1 }, jump: { down: true, presses: 2 } });
    await clock.advance(20);

    game.close();
    const relaunched = launch();
    const inputs: unknown[] = [];
    relaunched.on("input", (input) => inputs.push(input));
    await clock.advance();
    expect(relaunched.roomCopies).toEqual([
      {
        channel: "game",
        revision: 0,
        document: { round: 3, hands: { p1: "ace" } },
        fingerprint: "v1",
        private: "hands",
      },
    ]);
    expect(inputs).toEqual([
      {
        seat: "p1",
        // Held still, but pressed for the game before this one.
        state: { move: { x: 0, y: 1 }, jump: { down: true, presses: 0 } },
      },
    ]);

    scoped.end();
    await clock.advance(20);
    expect(relaunched.status).toEqual({ phase: "closed", reason: "closed" });
    expect(
      rooms.describe()[0]?.channels.map((channel) => channel.channel),
    ).toEqual(["arcade.surface"]);
  });

  it("re-welcomes an embedded game after the page's own link returns", async () => {
    const { clock, network, shell, game, join } = await openLauncher();
    const phone = join("phone-key-000001");
    await clock.advance();
    network.links[0]?.break();
    await clock.advance();
    expect(game.status.phase).toBe("reconnecting");

    await clock.advance(1_000);
    expect(shell.status).toEqual({ phase: "open" });
    expect(game.status).toEqual({ phase: "open" });
    game.publish("game", { round: 9 });
    await clock.advance(20);
    expect(phone.channel("game")).toEqual({ round: 9 });
  });

  it("gives an embedded controller the page's seat, its channels, requests and profile", async () => {
    const { clock, network, shell, game } = await openLauncher();
    game.on("request", (request) =>
      game.respond(request.seat, request.id, `answer ${request.payload}`),
    );
    const inputs: unknown[] = [];
    game.on("input", (input) => inputs.push(input));
    game.publish("game", { round: 1 });
    const page = new PhoneRoomSession({
      connector: network.connector,
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
      key: "phone-key-000001",
      code: shell.code ?? "",
    });
    await clock.advance(20);
    const profiles: unknown[] = [];
    const scoped = createScopedPhoneConnector(page, gameScope, {
      onProfile: (profile) => profiles.push(profile),
    });
    const controller = new PhoneRoomSession({
      connector: scoped.connector,
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
      key: "controller-frame-",
      code: page.code,
      input: controls,
    });
    await clock.advance();

    expect(controller.seat).toBe("p1");
    expect(controller.channel("game")).toEqual({ round: 1 });
    expect(controller.channel("arcade.surface")).toBeUndefined();
    game.publish("game", { round: 2 });
    controller.sendInput({
      move: { x: 0, y: 0 },
      jump: { down: true, presses: 1 },
    });
    const answer = controller.request("game", "ping", 1);
    await clock.advance(20);
    expect(controller.channel("game")).toEqual({ round: 2 });
    await expect(answer).resolves.toEqual({
      status: "answered",
      result: "answer 1",
    });
    expect(inputs).toContainEqual({
      seat: "p1",
      state: { move: { x: 0, y: 0 }, jump: { down: true, presses: 1 } },
    });

    controller.setProfile({ label: "Ana" });
    await clock.advance(20);
    expect(profiles).toEqual([{ label: "Ana" }]);
    expect(page.seats.find((seat) => seat.id === "p1")?.label).toBe("Ana");

    void controller.request("arcade.surface", "navigate");
    await clock.advance();
    expect(controller.status).toEqual({
      phase: "closed",
      reason: "unauthorised",
    });
    expect(page.status).toEqual({ phase: "open" });
  });

  it("serves one game frame at a time: a second link replaces the first, whose later frames do nothing", async () => {
    const { clock, scoped, join } = await openLauncher();
    const phone = join("phone-key-000001");
    const hello = encodeFrame({
      type: "hello",
      key: "frame-key-0000001",
      sdk: "test",
      seats: 4,
    });
    const first = rawLink(scoped.connector, "host");
    first.link.send(hello);
    await clock.advance();
    const second = rawLink(scoped.connector, "host");
    second.link.send(hello);
    await clock.advance();
    expect(first.seen.closed).toBe(4000);

    const state = (who: string) =>
      encodeFrame({
        type: "state",
        channel: "game",
        revision: 1,
        document: { who },
      });
    second.link.send(state("new"));
    first.link.send(state("old"));
    await clock.advance(20);
    expect(phone.channel("game")).toEqual({ who: "new" });
  });

  it("restarts a seat's controls when a new controller frame takes it, so its first press counts once", async () => {
    const { clock, network, shell, game } = await openLauncher();
    const presses: number[] = [];
    game.on("input", ({ state }) =>
      presses.push((state.jump as { presses: number }).presses),
    );
    const page = new PhoneRoomSession({
      connector: network.connector,
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
      key: "phone-key-000001",
      code: shell.code ?? "",
    });
    await clock.advance(20);
    const scoped = createScopedPhoneConnector(page, gameScope);
    const frame = () =>
      new PhoneRoomSession({
        connector: scoped.connector,
        clock,
        random: () => 0.5,
        deviceWakeEvents: null,
        key: "controller-frame-",
        code: page.code,
        input: controls,
      });
    const first = frame();
    await clock.advance(20);
    first.sendInput({
      move: { x: 0, y: 0 },
      jump: { down: false, presses: 50 },
    });
    await clock.advance(20);
    const second = frame();
    await clock.advance(20);
    second.sendInput({
      move: { x: 0, y: 0 },
      jump: { down: true, presses: 1 },
    });
    await clock.advance(20);
    expect(presses.at(-1)).toBe(51);
  });

  it("goes on counting a controller frame's presses when the page's link comes back, but plays none from a long absence", async () => {
    const { clock, network, game, shell } = await openLauncher();
    const presses: number[] = [];
    game.on("input", ({ state }) =>
      presses.push((state.jump as { presses: number }).presses),
    );
    const page = new PhoneRoomSession({
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
      connector: network.connector,
      key: "phone-key-000001",
      code: shell.code ?? "",
    });
    await clock.advance();
    const controller = new PhoneRoomSession({
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
      connector: createScopedPhoneConnector(page, gameScope).connector,
      key: "frame-key-0000001",
      code: shell.code ?? "",
      input: controls,
    });
    await clock.advance(20);
    const tap = (count: number) =>
      controller.sendInput({
        move: { x: 0, y: 0 },
        jump: { down: false, presses: count },
      });
    tap(40);
    await clock.advance(20);
    network.links[1]?.break();
    await clock.advance(5_000);
    expect(controller.status).toEqual({ phase: "open" });
    expect(presses.at(-1)).toBe(40);
    tap(41);
    await clock.advance(20);
    expect(presses.at(-1)).toBe(41);

    network.down = true;
    network.links.at(-1)?.break();
    tap(44);
    await clock.advance(8_000);
    network.down = false;
    await clock.advance(5_000);
    expect(controller.status).toEqual({ phase: "open" });
    expect(presses.at(-1)).toBe(41);
    tap(45);
    await clock.advance(20);
    expect(presses.at(-1)).toBe(42);
  });

  it("serves one controller frame at a time: a second link replaces the first, whose later input does nothing", async () => {
    const { clock, network, shell, game } = await openLauncher();
    const inputs: unknown[] = [];
    game.on("input", (input) => inputs.push(input));
    const page = new PhoneRoomSession({
      connector: network.connector,
      clock,
      random: () => 0.5,
      deviceWakeEvents: null,
      key: "phone-key-000001",
      code: shell.code ?? "",
    });
    await clock.advance(20);
    const scoped = createScopedPhoneConnector(page, gameScope);
    const hello = encodeFrame({
      type: "hello",
      key: "frame-key-0000002",
      sdk: "test",
      kind: "phone",
    });
    const first = rawLink(scoped.connector, "phone");
    first.link.send(hello);
    await clock.advance();
    const second = rawLink(scoped.connector, "phone");
    second.link.send(hello);
    await clock.advance();
    expect(first.seen.closed).toBe(4000);

    first.link.send(
      encodePhoneInputFrame(
        encodeInputPayload(controls, {
          move: { x: 1, y: 0 },
          jump: { down: true, presses: 5 },
        }),
      ),
    );
    await clock.advance(20);
    expect(inputs).toEqual([]);
  });
});
