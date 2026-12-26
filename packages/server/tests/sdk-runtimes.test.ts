import {
  ControllerRuntime,
  createAirJamConfig,
  createAirJamStore,
  createConnectionStore,
  defineAirJamInput,
  defineAirJamSettings,
  defineAirJamSimulation,
  HostRuntime,
  openAirJamReplay,
  setting,
  type AirJamActionContext,
  type AirJamControllerEnvironment,
  type AirJamHostEnvironment,
  type ControllerRoomBinding,
  type HostRuntimeFactory,
} from "@air-jam/sdk/core";
import { HostRoomSession, PhoneRoomSession } from "@air-jam/sdk/room-session";
import { resolveRuntimeTopology } from "@air-jam/sdk/runtime-topology";
import { describe, expect, it, vi } from "vitest";
import {
  createNetwork,
  createRooms,
  ManualClock,
} from "./helpers/room-session-harness.js";

const input = defineAirJamInput({
  jump: { kind: "button", name: "jump", mode: "pressed" },
});

const config = createAirJamConfig({
  topology: resolveRuntimeTopology({
    runtimeMode: "self-hosted-production",
    surfaceRole: "host",
    appOrigin: "https://play.test",
    backendOrigin: "https://play.test",
    publicHost: "https://play.test",
  }),
  maxPlayers: 4,
});

type Cards = {
  round: number;
  hands: Record<string, string>;
  actions: {
    deal: (ctx: AirJamActionContext, payload: { card: string }) => void;
  };
};
const createCards = () =>
  createAirJamStore<Cards>(
    (set) => ({
      round: 1,
      hands: {},
      actions: {
        deal: ({ actorId }, { card }) =>
          set((state) => ({ hands: { ...state.hands, [actorId]: card } })),
      },
    }),
    { privateField: "hands" },
  );

/** A real room in memory that host and phone runtimes reach over the loopback link. */
const openRooms = () => {
  const clock = new ManualClock();
  const network = createNetwork(createRooms(clock));
  const { connector, links } = network;
  const common = {
    connector,
    clock,
    random: () => 0.5,
    deviceWakeEvents: null,
  };
  let resume: Parameters<AirJamHostEnvironment["writeResume"]>[0] = null;
  const host = (): AirJamHostEnvironment => ({
    embedded: null,
    requestedRoomId: null,
    runMode: "standalone",
    defaultStoreDomain: "default",
    presentationChannel: "airjam.room",
    controlTarget: {},
    openRoom: (options) => new HostRoomSession({ ...options, ...common }),
    createKey: () => "host-key-00000001",
    readResume: () => resume,
    writeResume: (next) => {
      resume = next;
    },
    requestHostGrant: async () => "grant",
    controllerUrls: async (code) => ({
      joinUrl: `https://play.test/controller?room=${code}`,
      localControllerUrl: `https://play.test/controller?room=${code}`,
    }),
    reportError: () => {},
    emitDevEvent: () => {},
    setDevLogContext: () => {},
    seed: () => 1,
    now: () => clock.now(),
    date: () => clock.now(),
  });
  const bindings = new Map<string, ControllerRoomBinding>();
  const bindingOf = (code: string, name: string) =>
    name === "0000001" ? code : `${code} ${name}`;
  const vibrate = vi.fn();
  const phone = (
    code: string,
    name = "0000001",
  ): AirJamControllerEnvironment => ({
    embedded: null,
    requestedRoomId: code,
    seatKind: "phone",
    runMode: "standalone",
    defaultStoreDomain: "default",
    presentationChannel: "airjam.room",
    joinRoom: (options) => new PhoneRoomSession({ ...options, ...common }),
    createKey: () => `phone-key-${name.padStart(7, "0")}`,
    readBinding: (roomId) => bindings.get(bindingOf(roomId, name)) ?? null,
    writeBinding: (roomId, binding) =>
      bindings.set(bindingOf(roomId, name), binding),
    clearBinding: (roomId) => bindings.delete(bindingOf(roomId, name)),
    vibrate,
    requestFrame: (callback) => queueMicrotask(callback),
    reportError: () => {},
    emitDevEvent: () => {},
    setDevLogContext: () => {},
  });
  return { clock, network, links, host, phone, bindings, vibrate };
};

describe("SDK runtimes in a real room", () => {
  it("seats a phone, mirrors its own hand, runs its actions as its seat and relays its input and the host's signals", async () => {
    const { clock, host, phone, vibrate } = openRooms();
    const hostCards = createCards();
    const presses: unknown[] = [];
    const hostRuntime = new HostRuntime({
      config,
      store: createConnectionStore(),
      environment: host(),
      stores: [hostCards],
      input,
      simulation: {
        stepMs: 10,
        create: () => ({}),
        step: (_sim, { input: read }) => {
          presses.push((read("p1") as { jump?: unknown }).jump);
        },
      },
    });
    const stopHost = hostRuntime.start();
    await clock.advance();
    const code = hostRuntime.roomId ?? "";

    const phoneCards = createCards();
    const controller = new ControllerRuntime(
      {
        store: createConnectionStore(),
        environment: phone(code),
        stores: [phoneCards],
        input,
      },
      {},
    );
    const stopPhone = controller.start();
    await clock.advance();
    expect(controller.store.getState()).toMatchObject({
      controllerId: "p1",
      connectionStatus: "connected",
      controllerOrientation: "portrait",
    });

    await expect(phoneCards.actions.deal({ card: "ace" })).resolves.toEqual(
      expect.objectContaining({ ok: true, status: "accepted" }),
    );
    await clock.advance(100);
    expect(hostCards.getState().hands).toEqual({ p1: "ace" });
    expect(phoneCards.getState().hands).toEqual({ p1: "ace" });

    controller.input?.press("jump");
    await clock.advance(20);
    hostRuntime.simulation?.advance(10);
    expect(presses.at(-1)).toBe(true);

    hostRuntime.sendSignal("HAPTIC", { pattern: "light" }, "p1");
    controller.sendSystemCommand("pause");
    await clock.advance(20);
    expect(vibrate).toHaveBeenCalledWith(10);
    expect(controller.store.getState().runtimeState).toBe("paused");

    stopPhone();
    stopHost();
  });

  it("plays each tap once when the phone's link, the phone's page, the host's link or the host's page comes back", async () => {
    const { clock, links, host, phone } = openRooms();
    let jumps = 0;
    const startHost = () => {
      const runtime = new HostRuntime({
        config,
        store: createConnectionStore(),
        environment: host(),
        stores: [],
        input,
        simulation: {
          stepMs: 10,
          create: () => ({}),
          step: (_sim, { input: read }) => {
            if ((read("p1") as { jump?: unknown }).jump) jumps += 1;
          },
        },
      });
      return { runtime, stop: runtime.start() };
    };
    let { runtime, stop } = startHost();
    await clock.advance();
    const code = runtime.roomId ?? "";
    const startPhone = () => {
      const controller = new ControllerRuntime(
        {
          store: createConnectionStore(),
          environment: phone(code),
          stores: [],
          input,
        },
        {},
      );
      return { controller, stop: controller.start() };
    };
    let player = startPhone();
    const play = async (milliseconds: number) => {
      await clock.advance(milliseconds);
      runtime.simulation?.advance(200);
    };
    const tap = async () => {
      player.controller.input?.press("jump")();
      await play(50);
    };
    await play(50);
    const [hostLink, phoneLink] = links;
    for (let count = 0; count < 5; count += 1) await tap();
    expect(jumps).toBe(5);

    // The phone's link drops, and a tap made meanwhile still arrives.
    phoneLink?.break();
    await tap();
    await play(5000);
    expect(jumps).toBe(6);

    // The screen's link drops.
    hostLink?.break();
    await play(5000);
    expect(jumps).toBe(6);
    await tap();
    expect(jumps).toBe(7);

    // The phone's page reloads and counts from zero.
    player.stop();
    player = startPhone();
    await play(50);
    await tap();
    await tap();
    expect(jumps).toBe(9);

    // The screen's page reloads.
    stop();
    ({ runtime, stop } = startHost());
    await play(50);
    expect(jumps).toBe(9);
    await tap();
    expect(jumps).toBe(10);

    player.stop();
    stop();
  });

  it("resumes a phone's seat after its page reloads", async () => {
    const { clock, host, phone, bindings } = openRooms();
    const hostRuntime = new HostRuntime({
      config,
      store: createConnectionStore(),
      environment: host(),
      stores: [],
    });
    const stopHost = hostRuntime.start();
    await clock.advance();
    const code = hostRuntime.roomId ?? "";
    const open = () =>
      new ControllerRuntime(
        {
          store: createConnectionStore(),
          environment: phone(code),
          stores: [],
        },
        {},
      );
    const first = open();
    const stopFirst = first.start();
    await clock.advance();
    expect(bindings.get(code)).toEqual({
      key: "phone-key-0000001",
      instance: expect.any(String),
    });
    stopFirst();

    const reloaded = open();
    const stopReloaded = reloaded.start();
    await clock.advance();
    expect(reloaded.store.getState().controllerId).toBe("p1");
    expect(hostRuntime.store.getState().players.map((seat) => seat.id)).toEqual(
      ["p1"],
    );
    stopReloaded();
    stopHost();
  });

  it("keeps a phone's key from before its first welcome, and keeps it when another tab takes the seat", async () => {
    const { clock, host, phone, bindings } = openRooms();
    const hostRuntime = new HostRuntime({
      config,
      store: createConnectionStore(),
      environment: host(),
      stores: [],
    });
    const stopHost = hostRuntime.start();
    await clock.advance();
    const code = hostRuntime.roomId ?? "";
    const open = () =>
      new ControllerRuntime(
        {
          store: createConnectionStore(),
          environment: phone(code),
          stores: [],
        },
        {},
      );
    const players = () =>
      hostRuntime.store.getState().players.map((seat) => seat.id);

    // A reload before the welcome joins with the stored key: one seat.
    const stopFirst = open().start();
    expect(bindings.get(code)).toEqual({ key: "phone-key-0000001" });
    stopFirst();
    const second = open();
    second.start();
    await clock.advance();
    expect(players()).toEqual(["p1"]);

    // Another tab with the binding takes the seat over; the replaced tab
    // leaves the binding the new one uses, whichever writes last.
    const cleared = vi.spyOn(bindings, "delete");
    const third = open();
    const stopThird = third.start();
    await clock.advance();
    expect(second.store.getState().connectionStatus).toBe("disconnected");
    expect(third.store.getState().controllerId).toBe("p1");
    expect(cleared).not.toHaveBeenCalled();
    expect(bindings.get(code)).toEqual({
      key: "phone-key-0000001",
      instance: expect.any(String),
    });
    expect(players()).toEqual(["p1"]);
    stopThird();
    stopHost();
  });

  it("settles a profile change, removing a player, leaving and a reset only once the room confirms each", async () => {
    const { clock, host, phone } = openRooms();
    const hostRuntime = new HostRuntime({
      config,
      store: createConnectionStore(),
      environment: host(),
      stores: [],
    });
    const stopHost = hostRuntime.start();
    await clock.advance();
    const code = hostRuntime.roomId ?? "";
    const join = () => {
      const runtime = new ControllerRuntime(
        {
          store: createConnectionStore(),
          environment: phone(code),
          stores: [],
        },
        {},
      );
      const stop = runtime.start();
      return Object.assign(runtime, { stop });
    };
    const settledOf = <T>(promise: Promise<T>) => {
      const state: { value?: T } = {};
      void promise.then((value) => {
        state.value = value;
      });
      return state;
    };
    const first = join();
    await clock.advance();

    const profile = settledOf(first.updatePlayerProfile({ label: "Ada" }));
    await Promise.resolve();
    expect(profile.value).toBeUndefined();
    await clock.advance();
    expect(profile.value).toEqual({
      ok: true,
      profile: { label: "Ada" },
    });

    const removal = settledOf(hostRuntime.removeController("p1"));
    await Promise.resolve();
    expect(removal.value).toBeUndefined();
    await clock.advance();
    expect(removal.value).toEqual({ ok: true });
    // A phone the room already let go of leaves at once, as when changing rooms.
    const gone = settledOf(first.leave());
    await Promise.resolve();
    expect(gone.value).toMatchObject({ ok: false });

    const second = join();
    await clock.advance();
    const leaving = settledOf(second.leave());
    await Promise.resolve();
    expect(leaving.value).toBeUndefined();
    await clock.advance();
    expect(leaving.value).toEqual({ ok: true });

    const reset = settledOf(hostRuntime.resetRoom());
    await Promise.resolve();
    expect(reset.value).toBeUndefined();
    await clock.advance();
    expect(reset.value).toEqual({ ok: true });
    expect(hostRuntime.roomId).not.toBe(code);

    // A change the link drops before the room shows it stays unconfirmed.
    const third = join();
    await clock.advance();
    const lost = settledOf(third.updatePlayerProfile({ label: "Grace" }));
    third.stop();
    await clock.advance();
    expect(lost.value).toMatchObject({ ok: false });
    stopHost();
  });

  it("gives a reloading host its store back only when the store's shape is the same", async () => {
    const { clock, host } = openRooms();
    const environment = host();
    const start = (store: ReturnType<typeof createCards>) => {
      const runtime = new HostRuntime({
        config,
        store: createConnectionStore(),
        environment,
        stores: [store],
      });
      return { runtime, stop: runtime.start() };
    };
    const before = createCards();
    const first = start(before);
    await clock.advance();
    before.api.setState({ round: 4 });
    await clock.advance(100);
    first.stop();

    const same = createCards();
    const second = start(same);
    await clock.advance();
    expect(same.getState().round).toBe(4);
    second.stop();

    const reshaped = createAirJamStore<{
      round: string;
      actions: {
        reset: (ctx: AirJamActionContext, payload: undefined) => void;
      };
    }>((set) => ({ round: "fresh", actions: { reset: () => set({}) } }));
    const third = new HostRuntime({
      config,
      store: createConnectionStore(),
      environment,
      stores: [reshaped],
    });
    const stopThird = third.start();
    await clock.advance();
    expect(reshaped.getState().round).toBe("fresh");
    stopThird();
  });

  it("tells a waiting phone its screen is away, and gives a late one its place back", async () => {
    const { clock, host, phone } = openRooms();
    const environment = host();
    const openHost = () => {
      const runtime = new HostRuntime({
        config,
        store: createConnectionStore(),
        environment,
        stores: [],
      });
      return { runtime, stop: runtime.start() };
    };
    const screen = openHost();
    await clock.advance();
    const code = screen.runtime.roomId ?? "";
    const join = (asked = code) => {
      const runtime = new ControllerRuntime(
        {
          store: createConnectionStore(),
          environment: phone(asked),
          stores: [],
        },
        {},
      );
      return {
        situation: () => runtime.store.getState().situation,
        stop: runtime.start(),
      };
    };
    const player = join();
    await clock.advance();
    expect(player.situation()).toEqual({ kind: "settled" });

    screen.stop();
    await clock.advance();
    expect(player.situation()).toEqual({ kind: "screen-away" });
    const back = openHost();
    await clock.advance();
    expect(player.situation()).toEqual({ kind: "settled" });

    // Its place went free meanwhile, and it is the phone the room knew.
    player.stop();
    await clock.advance(121_000);
    const late = join();
    await clock.advance();
    expect(late.situation()).toEqual({ kind: "settled" });
    await back.runtime.removeController("p1");
    late.stop();

    const again = join();
    await clock.advance();
    expect(again.situation()).toEqual({ kind: "settled" });
    again.stop();
    const mistyped = join("WRNG");
    await clock.advance();
    expect(mistyped.situation()).toEqual({
      kind: "ended",
      reason: "not-found",
    });
    mistyped.stop();
    back.stop();
  });

  it("knows its room is new when the last one ended with players in it, until someone is back", async () => {
    const { clock, host, phone } = openRooms();
    const screen = new HostRuntime({
      config,
      store: createConnectionStore(),
      environment: host(),
      stores: [],
    });
    const situation = () => screen.store.getState().situation;
    const stopScreen = screen.start();
    await clock.advance();
    const join = () => {
      const runtime = new ControllerRuntime(
        {
          store: createConnectionStore(),
          environment: phone(screen.roomId ?? ""),
          stores: [],
        },
        {},
      );
      return { store: runtime.store, stop: runtime.start() };
    };
    const player = join();
    await clock.advance();
    // The room ends under the screen, as after a long sleep.
    screen.room?.end();
    await clock.advance();
    expect(player.store.getState().situation).toEqual({
      kind: "ended",
      reason: "closed",
    });
    expect(situation()).toEqual({ kind: "renewed" });
    player.stop();
    const returned = join();
    await clock.advance();
    expect(situation()).toEqual({ kind: "settled" });
    returned.stop();
    stopScreen();
  });
});

/** A card game with a clock, on one screen that can sleep, reload or lose its room. */
const openEvening = () => {
  const { clock, network, links, host, phone, bindings } = openRooms();
  const table = createAirJamStore<{
    score: Record<string, number>;
    hands: Record<string, string>;
    actions: {
      play: (ctx: AirJamActionContext, payload: { card: string }) => void;
    };
  }>(
    (set) => ({
      score: {},
      hands: {},
      actions: {
        play: ({ actorId }, { card }) =>
          set((state) => ({
            score: { ...state.score, [actorId]: 7 },
            hands: { ...state.hands, [actorId]: card },
          })),
      },
    }),
    { privateField: "hands" },
  );
  const game = defineAirJamSimulation({
    stepMs: 10,
    create: ({ random }) => ({ dice: random() }),
    step: (sim, { random }) => {
      sim.dice = random();
    },
  });
  const settings = defineAirJamSettings({
    rounds: setting.number({ default: 3, min: 1, max: 9, live: true }),
  });
  const joined: string[] = [];
  const left: string[] = [];
  const createScreen = (
    dependencies: Parameters<HostRuntimeFactory>[0],
    options?: Parameters<HostRuntimeFactory>[1],
  ) =>
    new HostRuntime(
      {
        ...dependencies,
        stores: [table],
        simulation: game as never,
        settings,
      },
      options,
    );
  const screen = () => {
    const runtime = createScreen(
      { config, store: createConnectionStore(), environment: host() },
      {
        onPlayerJoin: (player) => joined.push(player.id),
        onPlayerLeave: (id) => left.push(id),
      },
    );
    const stop = runtime.start();
    return { runtime, stop };
  };
  /** A page's stores begin as declared; only one screen runs at a time here. */
  const reloaded = () => {
    table.reset();
    return screen();
  };
  const person = (name: string, code: string) => {
    const hand = createAirJamStore<{
      hands: Record<string, string>;
      actions: {
        play: (ctx: AirJamActionContext, payload: { card: string }) => void;
      };
    }>(() => ({ hands: {}, actions: { play: () => {} } }), {
      privateField: "hands",
    });
    const runtime = new ControllerRuntime(
      {
        store: createConnectionStore(),
        environment: phone(code, name),
        stores: [hand],
      },
      {},
    );
    return { runtime, hand, stop: runtime.start() };
  };
  return {
    clock,
    network,
    links,
    bindings,
    table,
    joined,
    left,
    screen,
    reloaded,
    person,
    createScreen,
  };
};

describe("a run of a game", () => {
  it("ends with its room: a stranger who scans first finds a new game", async () => {
    const evening = openEvening();
    const { clock, table } = evening;
    const { runtime, stop } = evening.screen();
    await clock.advance();
    const code = runtime.roomId ?? "";
    const ana = evening.person("ana", code);
    await clock.advance();
    await table.asPlayer("p1").play({ card: "queen" });
    runtime.simulation?.advance(5_000);
    const before = runtime.store.getState().run;

    evening.network.down = true;
    evening.links[0]?.break();
    await clock.advance(11 * 60_000);
    evening.network.down = false;
    await clock.advance(6_000);
    expect(runtime.roomId).not.toBe(code);
    expect(evening.left).toEqual(["p1"]);
    expect(runtime.store.getState().run).toBe(before + 1);
    expect(runtime.now()).toBe(0);
    expect(runtime.inputLog().entries).toEqual([]);

    const stranger = evening.person("stranger", runtime.roomId ?? "");
    await clock.advance(100);
    expect(stranger.runtime.store.getState().controllerId).toBe("p1");
    expect(table.getState()).toMatchObject({ score: {}, hands: {} });
    expect(stranger.hand.getState().hands).toEqual({});
    ana.stop();
    stranger.stop();
    stop();
  });

  it("comes back whole when its screen reloads: the clock, the pause, the settings and who is here", async () => {
    const evening = openEvening();
    const { clock, table } = evening;
    const first = evening.screen();
    await clock.advance();
    const code = first.runtime.roomId ?? "";
    const ana = evening.person("ana", code);
    await clock.advance();
    const bor = evening.person("bor", code);
    await clock.advance();
    await table.asPlayer("p1").play({ card: "queen" });
    first.runtime.updateSettings({ rounds: 5 }, 0);
    first.runtime.simulation?.advance(12_000);
    first.runtime.pauseRuntime();
    await clock.advance(100);
    await vi.waitFor(() => expect(evening.joined).toEqual(["p1", "p2"]));
    first.stop();

    void bor.runtime.leave();
    await clock.advance(1_000);
    const { runtime, stop } = evening.reloaded();
    // Nothing plays until the room has said what it holds.
    expect(runtime.simulation).toBeNull();
    await clock.advance(100);
    expect(runtime.roomId).toBe(code);
    expect(runtime.now()).toBe(12_000);
    expect(runtime.simulation?.ticks).toBe(1_200);
    expect(runtime.store.getState().runtimeState).toBe("paused");
    expect(runtime.settings.read().values).toEqual({ rounds: 5 });
    expect(table.getState().score).toEqual({ p1: 7 });
    expect(evening.left).toEqual(["p2"]);

    // What is recorded from here replays from here.
    runtime.resumeRuntime();
    await table.asPlayer("p1").play({ card: "ace" });
    runtime.simulation?.advance(500);
    const log = runtime.inputLog();
    const dice = runtime.simulation?.sim;
    expect(log).toMatchObject({ ticks: 1_250, start: { tick: 1_200 } });
    stop();
    table.reset();
    const replay = await openAirJamReplay(evening.createScreen, log);
    expect(replay.tick).toBe(1_200);
    expect(table.getState().hands).toEqual({ p1: "queen" });
    replay.advance({ steps: 50 });
    expect(replay.done).toBe(true);
    expect(replay.runtime.simulation?.sim).toEqual(dice);
    expect(table.getState().hands).toEqual({ p1: "ace" });
    replay.stop();
    ana.stop();
    expect(evening.joined).toEqual(["p1", "p2"]);
  });

  it("keeps the clock of a game without a simulation through a pause, an outage, a nap and a reload", async () => {
    const { clock, network, links, host, phone } = openRooms();
    const round = createAirJamStore<{
      endsAt: number;
      actions: {
        start: (ctx: AirJamActionContext, _payload: undefined) => void;
      };
    }>((set) => ({
      endsAt: 0,
      actions: { start: ({ now }) => set({ endsAt: now + 60_000 }) },
    }));
    let asleep = false;
    const frames: AirJamHostEnvironment["frames"] = (onFrame) => {
      let stop = () => {};
      const next = () => {
        stop = clock.at(clock.now() + 50, () => {
          next();
          if (!asleep) onFrame(clock.now());
        });
      };
      next();
      return () => stop();
    };
    const open = () => {
      const runtime = new HostRuntime({
        config,
        store: createConnectionStore(),
        environment: { ...host(), frames },
        stores: [round],
      });
      return { runtime, stop: runtime.start() };
    };
    const { runtime, stop } = open();
    await clock.advance();
    const link = links.at(-1);
    const code = runtime.roomId ?? "";
    const ana = new ControllerRuntime(
      { store: createConnectionStore(), environment: phone(code), stores: [] },
      {},
    );
    const stopAna = ana.start();
    await clock.advance();
    // A lobby writes nothing by itself, so a hosted room can sleep.
    runtime.store.getState().setMatchPhase("lobby");
    await clock.advance(1_000);
    const states = () =>
      link?.sent.filter((data) => String(data).includes('"type":"state"'))
        .length;
    const quiet = states();
    expect(quiet).toBeGreaterThan(0);
    await clock.advance(30_000);
    expect(states()).toBe(quiet);

    await round.actions.start();
    runtime.store.getState().setMatchPhase("playing");
    const left = (screen = runtime) =>
      Math.round((round.getState().endsAt - screen.now()) / 1_000);
    await clock.advance(10_000);
    expect(left()).toBe(50);

    runtime.pauseRuntime();
    await clock.advance(30_000);
    runtime.resumeRuntime();
    expect(left()).toBe(50);

    // People are told after two seconds, and the match then waits for them.
    network.down = true;
    link?.break();
    await clock.advance(20_000);
    expect(left()).toBe(48);
    network.down = false;
    await clock.advance(6_000);
    expect(runtime.store.getState().runtimeState).toBe("paused");
    runtime.resumeRuntime();

    // The link outlives this nap, and reading the time must not move it.
    asleep = true;
    await clock.advance(4_000);
    runtime.now();
    await clock.advance(4_000);
    expect(left()).toBe(48);
    asleep = false;
    await clock.advance(100);
    expect(runtime.store.getState().runtimeState).toBe("paused");
    runtime.resumeRuntime();

    // Nothing but time changes before the screen reloads.
    await clock.advance(18_000);
    expect(left()).toBe(30);
    stop();
    round.reset();
    const again = open();
    await clock.advance(100);
    expect(again.runtime.roomId).toBe(code);
    expect(left(again.runtime)).toBeLessThanOrEqual(31);
    expect(left(again.runtime)).toBeGreaterThanOrEqual(29);
    again.stop();
    stopAna();
  });

  it("stands still once people are told the screen is away, and a match then waits for somebody", async () => {
    const evening = openEvening();
    const { clock } = evening;
    const { runtime, stop } = evening.screen();
    await clock.advance();
    let link = evening.links.at(-1);
    const ana = evening.person("ana", runtime.roomId ?? "");
    await clock.advance();
    const store = runtime.store.getState();
    const away = async (milliseconds: number) => {
      evening.network.down = true;
      link?.break();
      await clock.advance(milliseconds);
      const before = runtime.now();
      runtime.simulation?.advance(1_000);
      const played = runtime.now() - before;
      evening.network.down = false;
      await clock.advance(6_000);
      link = evening.links.at(-1);
      return { played, state: runtime.store.getState().runtimeState };
    };
    store.setMatchPhase("lobby");
    expect(await away(60_000)).toEqual({ played: 0, state: "playing" });
    store.setMatchPhase("playing");
    expect(await away(1_000)).toMatchObject({ played: 1_000 });
    runtime.resumeRuntime();
    expect(await away(60_000)).toEqual({ played: 0, state: "paused" });
    // Whatever somebody does ends the wait, so no game needs a pause button.
    expect(runtime.store.getState().runtimeState).toBe("paused");
    void ana.hand.actions.play({ card: "ace" });
    await clock.advance(100);
    expect(runtime.store.getState().runtimeState).toBe("playing");
    // A pause somebody asked for ends only when they say so.
    runtime.pauseRuntime();
    void ana.hand.actions.play({ card: "ace" });
    await clock.advance(100);
    expect(runtime.store.getState().runtimeState).toBe("paused");
    ana.stop();

    // The same when it was the page that went away.
    runtime.resumeRuntime();
    runtime.simulation?.advance(1_000);
    await clock.advance(100);
    stop();
    await clock.advance(3_000);
    let again = evening.reloaded();
    await clock.advance();
    const waiting = { runtimeState: "paused", awaitsPeople: true };
    expect(again.runtime.store.getState()).toMatchObject(waiting);
    // Another reload still waits, and says so to the phones, which can go on.
    again.stop();
    await clock.advance(100);
    again = evening.reloaded();
    const ben = evening.person("ben", again.runtime.roomId ?? "");
    await clock.advance(1_500);
    expect(again.runtime.store.getState()).toMatchObject(waiting);
    expect(ben.runtime.store.getState()).toMatchObject(waiting);
    ben.runtime.sendSystemCommand("resume");
    await clock.advance(100);
    expect(ben.runtime.store.getState()).toMatchObject({
      runtimeState: "playing",
      awaitsPeople: false,
    });
    ben.stop();
    again.stop();
  });
});
