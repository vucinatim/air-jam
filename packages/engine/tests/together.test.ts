import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  axis,
  button,
  command,
  component,
  defineAirJamInput,
  defineGame,
  event,
  float,
  gaze,
  int,
  player,
  position2,
  prefab,
  replay,
  rule,
  stopwatch,
  system,
} from "../src/index";
import { playLocally } from "../src/play";
import { networkProfiles, pretendMatch, type Bot } from "../src/testing";

const controls = defineAirJamInput({
  run: axis(),
  look: gaze(),
  leap: button("pressed"),
});
const Body = component("body", { position: position2() });
const Walker = component("walker", {
  speed: float(),
  yaw: float(),
  named: float(),
  leaps: int(),
  leapt: stopwatch(),
});
const Beast = component("beast", {});
const WalkerBody = prefab("walker", [Body, Walker]);
const BeastBody = prefab("beast", [Body, Beast]);
const Ended = event("ended", { at: int() }, { atOnce: true });
const Leapt = event("leapt", { who: player(), nth: int() });

const rename = command("rename", {
  accepts: z.object({ yaw: z.number() }),
  from: "anyone",
  run({ world, from, payload }) {
    for (const { owner, walker } of world.each(Walker))
      if (owner === from) walker.named = payload.yaw;
  },
});

/** Two friends who are awaited, and beasts that only a rule moves. */
const together = defineGame({
  name: "together",
  players: 2,
  awaitsPlayers: true,
  pauses: true,
  commands: [rename],
  input: controls,
  world: [Body, Walker, Beast],
  prefabs: [WalkerBody, BeastBody],
  events: [Leapt, Ended],
  systems: [
    rule("seat", ({ world, tick }) => {
      if (tick === 1)
        for (let index = 0; index < 20; index += 1)
          world.spawn(BeastBody, { body: { position: { x: index, y: 1 } } });
      for (const { id } of world.players)
        if (!world.each(Walker).some(({ owner }) => owner === id))
          world.spawn(WalkerBody, { owner: id });
    }),
    system("walk", [Body, Walker], ({ self, seen, input, emit, dt }) => {
      const { run, look, leap } = input(controls);
      const { body, walker, owner } = self;
      walker.yaw = look.yaw;
      if (leap) {
        walker.leaps += 1;
        walker.leapt = 0;
        emit(Leapt, { who: owner, nth: walker.leaps });
      }
      const goal = walker.leapt < 0.15 ? 24 : run * 9;
      walker.speed += (goal - walker.speed) * 0.3;
      body.position.x += walker.speed * dt;
      // Leans on whichever beast is near, as it stood on that player's screen.
      for (const { body: beast } of seen.each(Body, Beast))
        if (Math.abs(beast.position.x - (body.position.x % 20)) < 1)
          body.position.y += beast.position.y * dt;
    }),
    rule("prowl", ({ world, time, tick, emit }) => {
      if (tick === 420) {
        world.remove(world.each(Beast)[0]);
        emit(Ended, { at: tick });
      }
      for (const { id, body } of world.each(Body, Beast))
        body.position.y = Math.sin(time * 3 + id) * 4;
    }),
  ],
});

const runner = (): Bot => {
  let nextAt = 0;
  let run = 1;
  return ({ now, random }) => {
    const leap = now > nextAt;
    if (leap) {
      nextAt = now + 300 + random() * 500;
      run = random() * 2 - 1;
    }
    return { run, leap, look: { yaw: now / 200, pitch: 0.3 } };
  };
};

describe("friends who are awaited", () => {
  it("are never moved by a bad line, and leap as often as they pressed", () => {
    const match = pretendMatch(together, {
      bots: [runner(), runner()],
      network: networkProfiles.awful,
      seed: 4,
    });
    const page = match.clients.get(1)!;
    const seen: number[] = [];
    match.play(2);
    page.on(Leapt, ({ who, nth }) => who === 1 && seen.push(nth));
    const { corrections, movedByCorrections } = page.report;
    match.play(8);
    expect(page.report.corrections).toBe(corrections);
    expect(page.report.movedByCorrections).toBe(movedByCorrections);
    expect(seen.length).toBeGreaterThan(8);
    expect(seen).toEqual(seen.map((_, index) => seen[0] + index));
    replay(together, match.authority.match.recording());
  });

  it("sees what is gone vanish the moment it is heard of, with its event", () => {
    const match = pretendMatch(together, {
      bots: [runner(), runner()],
      network: networkProfiles.bad,
      seed: 4,
    });
    const page = match.clients.get(1)!;
    match.play(5);
    let ended = 0;
    const shown = () => page.world.each(Beast).length;
    page.on(Ended, () => {
      ended += 1;
      expect(page.report.behindMs).toBeGreaterThan(50);
    });
    while (ended === 0) match.play(1 / 60);
    // It went at the match's step 420, and one way takes at most a tenth of a second here.
    expect(match.authority.match.world.tick - 420).toBeLessThan(12);
    match.play(1 / 60);
    expect(shown()).toBe(19);
  });

  it("stands still once both pause, takes commands meanwhile, and goes on where it stood", async () => {
    const match = pretendMatch(together, {
      bots: [runner(), runner()],
      network: networkProfiles.bad,
      seed: 4,
    });
    const [one, two] = [match.clients.get(1)!, match.clients.get(2)!];
    const tick = () => match.authority.match.world.tick;
    const mine = () =>
      one.world.each(Body, Walker).find(({ owner }) => owner === 1)!;
    match.play(4);

    one.pause(true);
    match.play(1);
    expect(one.standing).toBeNull();
    expect(two.world.player(1)?.paused).toBe(true);

    two.pause(true);
    match.play(1);
    expect(one.standing).toEqual({ goesOnInMs: null });
    const stood = tick();
    const { x } = mine().body.position;
    const since = mine().walker.leapt;
    const answer = two.send(rename, { yaw: 7 });
    // Whoever closes the page no longer counts; the other still pauses.
    match.disconnect(2);
    match.play(1);
    match.reconnect(2);
    match.play(30);
    expect((await answer).accepted).toBe(true);
    expect(tick() - stood).toBeLessThan(8);
    expect(mine().body.position.x).toBeCloseTo(x, 3);
    expect(mine().walker.leapt).toBeCloseTo(since, 1);

    const { movedByCorrections } = one.report;
    two.pause(false);
    match.play(1);
    expect(one.standing?.goesOnInMs).toBeGreaterThan(0);
    let last = mine().body.position.x;
    match.play(4, ({ player }) => {
      if (player !== 1) return;
      const now = mine().body.position.x;
      expect(Math.abs(now - last)).toBeLessThan(0.45);
      last = now;
    });
    expect(one.standing).toBeNull();
    expect(tick() - stood).toBeGreaterThan(90);
    expect(one.report.movedByCorrections).toBe(movedByCorrections);
    replay(together, match.authority.match.recording());
  });

  it("shows what is counted only as it was, and what moves on its way", () => {
    const Purse = component("purse", {
      gold: float(0, { glides: false }),
      weight: float(),
    });
    const PurseBody = prefab("purse", [Purse]);
    const session = playLocally(
      defineGame({
        name: "purse",
        input: controls,
        world: [Purse],
        prefabs: [PurseBody],
        systems: [
          rule("fill", ({ world, tick }) => {
            if (tick === 1) world.spawn(PurseBody);
            for (const { purse } of world.each(Purse))
              purse.gold = purse.weight = tick;
          }),
        ],
      }),
      { seed: 1 },
    );
    const gold: number[] = [];
    const weights: number[] = [];
    // Pictures come at another beat than steps.
    for (let picture = 0; picture < 60; picture += 1) {
      session.frame(picture * 7);
      for (const { purse } of session.world.each(Purse)) {
        gold.push(purse.gold);
        weights.push(purse.weight);
      }
    }
    expect(gold.every(Number.isInteger)).toBe(true);
    expect(weights.every(Number.isInteger)).toBe(false);
  });

  it("shows alone, too, what a command did while the match stands", () => {
    const session = playLocally(together, { seed: 1 });
    session.ready();
    let now = 0;
    const frames = (count: number) => {
      for (let index = 0; index < count; index += 1) session.frame((now += 7));
    };
    frames(10);
    session.pause(true);
    frames(2);
    void session.send(rename, { yaw: 7 });
    frames(1);
    expect(session.standing).toEqual({ goesOnInMs: null });
    expect(session.world.each(Walker)[0].walker.named).toBe(7);
  });
});
