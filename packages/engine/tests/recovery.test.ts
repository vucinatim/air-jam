import { describe, expect, it } from "vitest";
import { z } from "zod";
import { newSeatKey } from "../src/hosts/join";
import { MatchTable } from "../src/hosts/table";
import {
  button,
  command,
  component,
  defineAirJamInput,
  defineGame,
  event,
  facts,
  int,
  Match,
  plain,
  player,
  position2,
  prefab,
  replay,
  rule,
  stick,
  system,
  type Game,
  type Vec2,
} from "../src/index";
import { ByteWriter } from "../src/net/bytes";
import { Client } from "../src/net/client";
import type { Link } from "../src/net/link";
import { languageOf, readAuthorityMessage } from "../src/net/messages";
import { networkProfiles, pretendMatch, type Bot } from "../src/testing";

const still: Bot = () => ({});
const options = { seed: 7, secret: "ab".repeat(32) };

const Score = facts("score", {
  points: int(),
  names: plain(z.array(z.string()), ["first"]),
});
const add = command("add", {
  accepts: z.undefined(),
  from: "anyone",
  run: ({ world }) => {
    world.facts(Score).points += 1;
  },
});
const counting = defineGame({
  name: "counting",
  input: {},
  world: [Score],
  systems: [],
  commands: [add],
});

describe("a command and its answer", () => {
  const start = () => {
    const match = pretendMatch(counting, {
      bots: [still, still],
      network: networkProfiles.far,
      seed: 3,
    });
    match.play(2);
    let answer: unknown = "none";
    void match.clients
      .get(1)!
      .send(add, undefined)
      .then((given) => (answer = given));
    const points = () => match.authority.match.world.facts(Score).points;
    const untilCounted = () => {
      for (let step = 0; step < 120 && points() === 0; step += 1)
        match.play(1 / 60);
      expect(points()).toBe(1);
    };
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    return {
      match,
      points,
      untilCounted,
      answered: async () => (await settle(), answer),
    };
  };

  it("survive a connection lost for longer than snapshots are kept", async () => {
    const { match, points, untilCounted, answered } = start();
    untilCounted();
    match.disconnect(1);
    match.play(3);
    expect(await answered()).toBe("none");
    match.reconnect(1);
    match.play(1);
    expect(await answered()).toEqual({ accepted: true });
    expect(points()).toBe(1);
  });

  it("count once when the server restarts between the two", async () => {
    const { match, points, untilCounted, answered } = start();
    untilCounted();
    match.restart(match.authority.save());
    match.play(2);
    expect(await answered()).toEqual({ accepted: true });
    expect(points()).toBe(1);
  });

  it("come from the page again when the server restarts from before it", async () => {
    const { match, points, untilCounted, answered } = start();
    const saved = match.authority.save();
    untilCounted();
    match.restart(saved);
    expect(points()).toBe(0);
    match.play(2);
    expect(await answered()).toEqual({ accepted: true });
    expect(points()).toBe(1);
  });
});

it("carries out every one of many commands sent at once", async () => {
  const match = pretendMatch(counting, {
    bots: [still],
    network: networkProfiles.far,
    seed: 3,
  });
  match.play(2);
  const answers = Promise.all(
    Array.from({ length: 100 }, () =>
      match.clients.get(1)!.send(add, undefined),
    ),
  );
  match.play(4);
  expect(match.authority.match.world.facts(Score).points).toBe(100);
  expect((await answers).every(({ accepted }) => accepted)).toBe(true);
});

it.each(["the line is full", "the connection is lost"])(
  "does not save up what is pressed while %s",
  (trouble) => {
    let struck = 0;
    const input = defineAirJamInput({ strike: button("pressed") });
    const Hand = component("hand", { strikes: int() });
    const HandPrefab = prefab("hand", [Hand]);
    const drum = defineGame({
      name: "drum",
      input,
      world: [Hand],
      prefabs: [HandPrefab],
      systems: [
        rule("seat", ({ world }) => {
          for (const { id } of world.players)
            if (world.each(Hand).length === 0)
              world.spawn(HandPrefab, { owner: id });
        }),
        system("strike", [Hand], ({ self, input: read }) => {
          if (read(input).strike) self.hand.strikes += 1;
        }),
      ],
    });
    let tapping = false;
    const match = pretendMatch(drum, {
      bots: [
        ({ now }) => {
          const strike = tapping && Math.floor(now / 150) % 2 === 0;
          return { strike };
        },
      ],
      network: networkProfiles.good,
      seed: 3,
    });
    const strikes = () =>
      match.authority.match.world.each(Hand)[0].hand.strikes;
    match.play(2);
    tapping = true;
    match.play(1);
    tapping = false;
    match.play(0.5);
    struck = strikes();
    expect(struck).toBeGreaterThan(2);

    if (trouble === "the line is full") match.upload = networkProfiles.crowded;
    else match.disconnect(1);
    match.play(3);
    tapping = true;
    match.play(2);
    tapping = false;
    match.play(0.5);
    match.upload = null;
    if (trouble !== "the line is full") match.reconnect(1);
    match.play(4);
    expect(match.clients.get(1)!.report.poor).toBe(false);
    expect(strikes()).toBe(struck);

    tapping = true;
    match.play(1);
    expect(strikes()).toBeGreaterThan(struck);
  },
);

it("a saved match comes back as owned data, and only to a game that declares the same", () => {
  const match = new Match(counting, options);
  match.step();
  const saved = match.save();
  const { names } = Match.resume(counting, saved).world.facts(Score);
  expect(names).toEqual(["first"]);
  expect(Object.isFrozen(names)).toBe(true);
  const changed = defineGame({
    ...counting,
    world: [
      facts("score", {
        points: int(),
        names: plain(z.array(z.number()), [1]),
      }),
    ],
  });
  expect(() => Match.resume(changed, saved)).toThrow(/another version/);
});

it("somebody new never gets the number, nor the belongings, of somebody who left", () => {
  const Tower = component("tower", { height: int() });
  const TowerPrefab = prefab("tower", [Tower]);
  const towers = defineGame({
    name: "towers",
    players: 1,
    input: {},
    world: [Tower],
    prefabs: [TowerPrefab],
    systems: [
      rule("build", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Tower).some(({ owner }) => owner === id))
            world.spawn(TowerPrefab, { owner: id });
      }),
    ],
  });
  let now = 0;
  const table = new MatchTable(
    towers,
    { keepSeatMs: 1000 },
    (numbers) => numbers.map((_, index) => index + 1),
    now,
  );
  const visit = () => {
    const client = new Client(towers, 1);
    const link: Link = {
      ordered: true,
      send: () => {},
      congested: () => false,
    };
    const guest = table.accept(
      { ...link, close: () => {}, send: (bytes) => client.receive(bytes, now) },
      now,
    );
    guest.receive(JSON.stringify({ seat: newSeatKey(), name: "Someone" }), now);
    client.connect({ ...link, send: (bytes) => guest.receive(bytes, now) });
    for (let frame = 0; frame < 30; frame += 1) {
      now += 1000 / 60;
      client.frame(now);
      table.advance(now);
    }
    guest.closed(now);
    return client.me;
  };
  const first = visit();
  for (let second = 0; second < 3; second += 1) table.advance((now += 1000));
  const second = visit();
  expect(first).toBeGreaterThan(0);
  expect(second).toBeGreaterThan(0);
  expect(second).not.toBe(first);
});

it("begins another match when the game has changed, and tells a page left open to reload", () => {
  const Opened = event("opened", { at: int() });
  const changed = defineGame({
    ...counting,
    players: 1,
    commands: [],
    events: [Opened],
    world: [
      facts("score", {
        points: int(),
        names: plain(z.array(z.string()), []),
        best: int(),
      }),
    ],
    systems: [
      // Happens before any page is there, and an old one cannot read it.
      rule("open", ({ tick, emit }) => emit(Opened, { at: tick })),
    ],
  });
  let now = 0;
  const lay = (game: Game, run: number, saved?: string) =>
    new MatchTable(
      game,
      { saved },
      (numbers) => numbers.map((_, index) => index + run),
      now,
    );
  const replies: Uint8Array[] = [];
  const sit = (table: MatchTable, client: Client, seat: string) => {
    const link: Link = {
      ordered: true,
      send: () => {},
      congested: () => false,
    };
    const closed: string[] = [];
    const guest = table.accept(
      {
        ...link,
        close: (_code, reason) => closed.push(reason),
        send: (bytes) => {
          replies.push(bytes);
          client.receive(bytes, now);
        },
      },
      now,
    );
    guest.receive(JSON.stringify({ seat, name: "Ana" }), now);
    client.connect({ ...link, send: (bytes) => guest.receive(bytes, now) });
    const play = () => {
      for (let frame = 0; frame < 60; frame += 1) {
        now += 1000 / 60;
        client.frame(now);
        table.advance(now);
      }
      expect(closed).toEqual([]);
    };
    return { play, leave: () => guest.closed(now) };
  };
  const seat = newSeatKey();
  const before = lay(counting, 1);
  const open = new Client(counting, 1);
  sit(before, open, seat).play();
  expect(open.status.phase).toBe("playing");

  const after = lay(changed, 2, before.save());
  // It says something the changed game does not know any more.
  void open.send(add, undefined);
  replies.length = 0;
  const old = sit(after, open, seat);
  old.play();
  expect(open.status.phase).toBe("outdated");
  // Pages from before this was so read all of the first reply, so nothing of
  // the changed game's own may be in it.
  const first = readAuthorityMessage(replies[0], changed, languageOf(changed));
  expect(first).toMatchObject({ header: { baseline: 0, happenings: [] } });

  // Of what comes after it the page could not read a thing.
  expect(replies).toHaveLength(1);

  // A server that stops in between knows no more seats than were left.
  const whileOpen = after.save();
  old.leave();
  expect(after.deserted).toBe(true);
  const onceLeft = after.save();
  for (const [run, saved] of [whileOpen, onceLeft].entries()) {
    const again = lay(changed, 3 + run, saved);
    const reloaded = new Client(changed, 2 + run);
    // The link opened anew, with another key, in a game for one.
    sit(again, reloaded, newSeatKey()).play();
    expect(reloaded.status.phase).toBe("playing");
    expect(reloaded.world.players).toMatchObject([{ connected: true }]);
  }
});

it("hears that a player is ready in whatever match their page finds itself", () => {
  const match = pretendMatch(counting, {
    bots: [still, null],
    network: networkProfiles.good,
    seed: 2,
  });
  const watching = match.clients.get(1)!;
  const readiness = () => watching.world.players.map(({ ready }) => ready);
  const page = match.clients.get(2)!;
  const play = () =>
    match.play(1, ({ player }) => {
      if (player === 1) page.frame(match.now);
    });
  play();
  expect(readiness()).toEqual([true, false]);
  page.ready();
  play();
  expect(readiness()).toEqual([true, true]);
  match.disconnect(2);
  play();
  expect(readiness()).toEqual([true, false]);
  match.reconnect(2);
  play();
  expect(readiness()).toEqual([true, true]);
  match.restart();
  play();
  expect(readiness()).toEqual([true, true]);
});

it("keeps the seat of a player whose page is hidden, and does not tell them everything they missed at once", () => {
  const Beat = event("beat", { count: int() });
  const beating = defineGame({
    name: "beating",
    input: {},
    world: [Score],
    events: [Beat],
    systems: [
      rule("beat", ({ world, emit }) => {
        world.facts(Score).points += 1;
        emit(Beat, { count: world.facts(Score).points });
      }),
    ],
  });
  let now = 0;
  const table = new MatchTable(
    beating,
    {},
    (numbers) => numbers.map((_, index) => index + 1),
    now,
  );
  const closed: string[] = [];
  const join = (name: string) => {
    const client = new Client(beating, name.length);
    const link: Link = {
      ordered: true,
      send: () => {},
      congested: () => false,
    };
    const guest = table.accept(
      {
        ...link,
        close: (_code, reason) => closed.push(reason),
        send: (bytes) => client.receive(bytes, now),
      },
      now,
    );
    guest.receive(JSON.stringify({ seat: newSeatKey(), name }), now);
    client.connect({ ...link, send: (bytes) => guest.receive(bytes, now) });
    return client;
  };
  const ana = join("Ana");
  const eva = join("Evelyn");
  const play = (seconds: number, screens: Client[], watch = () => {}) => {
    for (const end = now + seconds * 1000; now < end; now += 1000 / 60) {
      for (const screen of screens) screen.frame(now);
      table.advance(now);
      watch();
    }
  };
  let heard = 0;
  ana.on(Beat, () => (heard += 1));
  play(2, [ana, eva]);
  expect(heard).toBeGreaterThan(60);

  ana.turnAway(true, now);
  // Longer than the table waits for anybody silent.
  let blamed = 0;
  play(12, [eva], () => {
    if (eva.world.players.some(({ connected, slow }) => !connected || slow))
      blamed += 1;
  });
  expect(blamed).toBe(0);
  expect(closed).toEqual([]);
  ana.turnAway(false, now);
  heard = 0;
  play(0.1, [ana, eva]);
  expect(heard).toBeLessThan(20);
  play(1, [ana, eva]);
  expect(heard).toBeGreaterThan(40);
  expect(ana.world.tick).toBeGreaterThan(14 * 60);
});

it("judges each strike by where the rival stood on the striker's screen just then", () => {
  const input = defineAirJamInput({ strike: button("pressed") });
  const Runner = component("runner", { position: position2() });
  const RunnerPrefab = prefab("runner", [Runner]);
  const Struck = event("struck", { by: int(), at: position2() });
  const field = defineGame({
    name: "field",
    input,
    world: [Runner],
    prefabs: [RunnerPrefab],
    events: [Struck],
    systems: [
      rule("arrive", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Runner).some(({ owner }) => owner === id))
            world.spawn(RunnerPrefab, { owner: id });
      }),
      system("run", [Runner], ({ self, tick }) => {
        self.runner.position = {
          x: Math.sin(tick / 23) * 10,
          y: Math.cos(tick / 17) * 10,
        };
      }),
      system("strike", [Runner], ({ self, seen, input: read, emit }) => {
        if (!read(input).strike) return;
        for (const { owner, runner } of seen.each(Runner))
          if (owner !== self.owner)
            emit(Struck, { by: self.owner!, at: runner.position });
      }),
    ],
  });
  const agreement = (network: (typeof networkProfiles)["far" | "bad"]) => {
    let strikes = 0;
    const match = pretendMatch(field, {
      bots: [
        ({ now }) => {
          const strike = now > 3000 && Math.floor(now / 200) > strikes;
          if (strike) strikes = Math.floor(now / 200);
          return { strike };
        },
        still,
      ],
      network,
      seed: 5,
    });
    const shown: Vec2[] = [];
    const judged: Vec2[] = [];
    match.clients.get(1)!.on(Struck, ({ at }) => shown.push({ ...at }));
    const { match: decided } = match.authority;
    const step = decided.step.bind(decided);
    decided.step = (arrivals) => {
      const result = step(arrivals);
      for (const { values } of result.happenings)
        judged.push((values as { at: Vec2 }).at);
      return result;
    };
    match.play(15);
    expect(judged.length).toBeGreaterThan(50);
    expect(Math.abs(judged.length - shown.length)).toBeLessThanOrEqual(3);
    return judged
      .slice(0, shown.length)
      .map((at, index) =>
        Math.hypot(at.x - shown[index].x, at.y - shown[index].y),
      )
      .sort((one, other) => one - other);
  };
  const far = agreement(networkProfiles.far);
  // The rival runs up to 0.7 a step, so this is a twentieth of a step.
  expect(far.at(-1)).toBeLessThan(0.05);
  const bad = agreement(networkProfiles.bad);
  expect(bad[Math.floor(bad.length * 0.8)]).toBeLessThan(0.05);
});

const reaching = defineAirJamInput({
  strike: button("pressed"),
  /** Which strike it is, in hundredths. */
  count: stick(),
});
const Body = component("body", { position: position2() });
const Fly = component("fly", { nth: int() });
const RunnerPrefab = prefab("runner", [Body]);
const FlyPrefab = prefab("fly", [Body, Fly]);
const Struck = event("struck", {
  at: position2(),
  owner: player(),
  nth: int(),
  strike: int(),
});
const FLIES = 40;
const orbit = (tick: number, radius: number, x: number, turned = 0) => ({
  x: x + Math.sin(tick / 20 + turned) * radius,
  y: Math.cos(tick / 20 + turned) * radius,
});
/** The second player circles far from the first, and half of the flies about each. */
const pond = defineGame({
  name: "pond",
  input: reaching,
  world: [Body, Fly],
  prefabs: [RunnerPrefab, FlyPrefab],
  events: [Struck],
  systems: [
    rule("arrive", ({ world, tick }) => {
      if (tick === 1)
        for (let nth = 0; nth < FLIES; nth += 1)
          world.spawn(FlyPrefab, { fly: { nth } });
      for (const { id } of world.players)
        if (!world.each(Body).some(({ owner }) => owner === id))
          world.spawn(RunnerPrefab, { owner: id });
    }),
    system("move", [Body], ({ self, tick }) => {
      if (self.owner === 1) self.body.position = { x: tick % 2, y: 0 };
      if (self.owner === 2) self.body.position = orbit(tick, 8, 30);
    }),
    system("fly", [Body, Fly], ({ self, tick }) => {
      const { nth } = self.fly;
      self.body.position = orbit(tick, 9, nth % 2 ? 0 : 30, nth);
    }),
    system("strike", [Body], ({ self, seen, input: read, emit }) => {
      const { strike, count } = read(reaching);
      if (self.owner === null || !strike) return;
      for (const { id, owner, body } of seen.each(Body)) {
        const nth = seen.get(id, Fly)?.fly.nth ?? 0;
        if (owner !== self.owner)
          emit(Struck, {
            at: body.position,
            owner,
            nth,
            strike: Math.round(count.x * 100),
          });
      }
    }),
  ],
});

it.each([
  ["on a line that keeps up", { network: networkProfiles.far, everyMs: 200 }],
  [
    // The one before is long bent right when the next strike falls into a stall.
    "while no news comes",
    {
      network: {
        ...networkProfiles.far,
        pauses: { everyMs: 1500, lastMs: 400 },
      },
      everyMs: 1500,
    },
  ],
])(
  "shows a strike everything nobody owns where the striker's screen drew it, %s",
  (_line, { network, everyMs }) => {
    const drawn: Vec2[][] = [];
    let last = 0;
    const match = pretendMatch(pond, {
      bots: [
        ({ session, now }) => {
          if (now < 3400 + drawn.length * everyMs) return {};
          const flies: Vec2[] = [];
          for (const { body, fly } of session.world.each(Body, Fly))
            flies[fly.nth] = { x: body.position.x, y: body.position.y };
          last = drawn.push(flies) - 1;
          return { strike: true, count: { x: last / 100, y: 0 } };
        },
        still,
      ],
      network,
      seed: 5,
    });
    match.upload = networkProfiles.far;
    const apart: number[] = [];
    const { match: decided } = match.authority;
    const step = decided.step.bind(decided);
    decided.step = (arrivals) => {
      const result = step(arrivals);
      for (const { values } of result.happenings) {
        const { at, owner, nth, strike } = values as {
          at: Vec2;
          owner: number | null;
          nth: number;
          strike: number;
        };
        const { x, y } = owner === null ? drawn[strike][nth] : at;
        if (owner === null) apart.push(Math.hypot(at.x - x, at.y - y));
      }
      return result;
    };
    match.play(8);
    expect(apart.length).toBeGreaterThanOrEqual(3 * FLIES);
    // A fly moves 0.45 a step and was drawn a frame before the strike, which
    // is up to three steps for one on its way to the player.
    expect(Math.max(...apart)).toBeLessThan(1.35);
    const recording = JSON.parse(JSON.stringify(decided.recording()));
    expect(replay(pond, recording).world.hash()).toBe(decided.world.hash());
    expect(() => replay(pond, { ...recording, version: 1 })).toThrow(
      /version 1/,
    );
  },
);

it("takes a coin off the collector's screen at once, and off the other's when it is gone", () => {
  const Coin = component("coin", {});
  const CoinPrefab = prefab("coin", [Body, Coin]);
  const purse = defineGame({
    name: "purse",
    input: reaching,
    world: [Body, Coin],
    prefabs: [RunnerPrefab, CoinPrefab],
    systems: [
      rule("arrive", ({ world, tick }) => {
        if (tick === 1) world.spawn(CoinPrefab);
        for (const { id } of world.players)
          if (!world.each(Body).some(({ owner }) => owner === id))
            world.spawn(RunnerPrefab, { owner: id });
      }),
      system("collect", [Body], ({ self, world, input: read }) => {
        if (self.owner === null || !read(reaching).strike) return;
        for (const { id } of world.each(Coin)) world.remove(id);
      }),
    ],
  });
  let pressed = 0;
  const match = pretendMatch(purse, {
    bots: [
      ({ now }) => {
        if (now < 3000 || pressed) return {};
        pressed = now;
        return { strike: true };
      },
      still,
    ],
    network: networkProfiles.far,
    seed: 5,
  });
  const lastSeen = new Map<number, number>();
  match.play(5, ({ player: whose, client, now }) => {
    if (client.world.each(Coin).length > 0) lastSeen.set(whose, now);
  });
  expect(lastSeen.get(1)! - pressed).toBeLessThan(35);
  expect(lastSeen.get(2)! - pressed).toBeGreaterThan(100);
});

it("does not let a page choose the moment one rival is judged at", () => {
  const strikes = (stepsAgo: number) => {
    const match = new Match(pond, options);
    const players = [1, 2].map((id) => ({
      id,
      name: "",
      connected: true,
      ready: true,
      slow: false,
      leader: id === 1,
    }));
    for (let step = 0; step < 40; step += 1) match.step({ players });
    const { tick } = match.world;
    const things = match.world
      .each(Body)
      .map(({ id }) => [id, tick - stepsAgo] as const);
    const sight = { others: tick, things };
    const { happenings } = match.step({
      controls: new Map([[1, { strike: true, count: { x: 0, y: 0 } }]]),
      seen: new Map([[1, sight]]),
    });
    // The recording holds what was seen, whatever its giver does with it next.
    sight.others = 0;
    replay(pond, match.recording());
    const at = (owner: number | null) =>
      happenings.find(({ values }) => values.owner === owner)!.values.at;
    return { fly: at(null), rival: at(2) };
  };
  expect(strikes(20).fly).not.toEqual(strikes(0).fly);
  expect(strikes(20).rival).toEqual(strikes(0).rival);
});

it("a recording of commands that carry nothing, or what no command can, replays", () => {
  const match = new Match(counting, options);
  match.step({
    players: [
      {
        id: 1,
        name: "Ana",
        connected: true,
        ready: true,
        slow: false,
        leader: true,
      },
    ],
  });
  const { answers } = match.step({
    commands: [
      { from: 1, name: "add", payload: undefined },
      { from: 1, name: "add", payload: new Date(0) },
    ],
  });
  expect(answers.map(({ accepted }) => accepted)).toEqual([true, false]);
  const recording = JSON.parse(JSON.stringify(match.recording()));
  expect(replay(counting, recording).world.facts(Score).points).toBe(1);
});

it("a page tells a match of any other version from its own, whatever comes after", () => {
  const page = new Client(counting, 1);
  const writer = new ByteWriter();
  writer.u8(2);
  for (const told of [9, 0]) writer.u32(told);
  writer.u8(1);
  for (const told of [77, 5, languageOf(counting) ^ 1]) writer.u32(told);
  page.receive(writer.finish(), 0);
  expect(page.status.phase).toBe("outdated");
});

it("a message grows its buffer without losing what comes next", () => {
  const writer = new ByteWriter();
  writer.json("x".repeat(5000));
  writer.u32(7);
  expect(writer.finish().at(-1)).toBe(7);
});
