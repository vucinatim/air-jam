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
  int,
  position2,
  prefab,
  rule,
  system,
} from "../src/index";
import {
  networkProfiles,
  pretendMatch,
  type NetworkProfile,
} from "../src/testing";

const controls = defineAirJamInput({ run: axis(), tap: button("pressed") });
const Body = component("body", {
  position: position2(),
  taps: int(),
  health: int(100),
});
const Tapped = event("tapped", { nth: int() });
const Runner = prefab("runner", [Body]);
const Ball = component("ball", { position: position2(), speed: float() });
const BallBody = prefab("ball", [Ball]);
const Struck = event("struck", {}, { atOnce: true });
const strike = command("strike", {
  accepts: z.undefined(),
  from: "anyone",
  run({ world }) {
    for (const { body, owner } of world.each(Body))
      if (owner === 1) body.health = 0;
  },
});
const SPEED = 9;
/** How long a page takes for one step, and how many that lets it do again in a picture, however far behind it is. */
const STEP_MS = 0.25;
const MOST_AGAIN = 32;

/** When the match itself strikes the first runner, and whether a ball rolls from there, which the page then works out as well. */
interface Strike {
  at: number;
  readonly rolls: boolean;
}

const field = (
  awaitsPlayers: boolean,
  { struck, stepped }: { struck?: Strike; stepped?: () => void } = {},
) =>
  defineGame({
    name: "field",
    players: 2,
    awaitsPlayers,
    pauses: true,
    input: controls,
    world: [Body, Ball],
    prefabs: [Runner, BallBody],
    events: [Tapped, Struck],
    commands: [strike],
    systems: [
      rule("seat", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Body).some(({ owner }) => owner === id))
            world.spawn(Runner, { owner: id });
      }),
      rule("strike", ({ world, tick, emit }) => {
        if (!struck || tick !== struck.at) return;
        for (const { body, owner } of world.each(Body)) {
          if (owner !== 1) continue;
          body.health = 0;
          emit(Struck, {});
          if (!struck.rolls) continue;
          const { x, y } = body.position;
          world.spawn(BallBody, { ball: { position: { x, y }, speed: 2 } });
        }
      }),
      system("roll", [Ball], ({ self, dt }) => {
        self.ball.position.x += self.ball.speed * dt;
      }),
      system("run", [Body], ({ self, input, emit, dt }) => {
        if (self.owner === 1) stepped?.();
        self.body.position.x += input(controls).run * SPEED * dt;
        if (input(controls).tap) emit(Tapped, { nth: (self.body.taps += 1) });
      }),
    ],
  });

describe.each([
  ["friends who are awaited", true],
  ["rivals", false],
])("%s", (_, awaited) => {
  const played = (
    network: NetworkProfile = networkProfiles.good,
    seed = 3,
    { struck, stepMs = STEP_MS }: { struck?: Strike; stepMs?: number } = {},
  ) => {
    let worked = 0;
    const stepped = () => (worked += stepMs);
    let isRunning = true;
    let isTapping = false;
    const match = pretendMatch(field(awaited, { struck, stepped }), {
      clock: () => worked,
      bots: [() => ({ run: isRunning ? 1 : 0, tap: isTapping }), () => ({})],
      network,
      seed,
    });
    match.play(3);
    const page = match.clients.get(1)!;
    const at = (world: Pick<typeof page.world, "each">) =>
      world.each(Body).find(({ owner }) => owner === 1)!.body.position.x;
    /** Plays on and says how far the figure went at most from one picture to the next, and how many steps one cost. */
    const watch = (seconds: number) => {
      let last = at(page.world);
      let steps = page.report.stepsRunAgain;
      const most = { moved: 0, steps: 0 };
      match.play(seconds, ({ player }) => {
        if (player !== 1) return;
        const now = at(page.world);
        most.moved = Math.max(most.moved, Math.abs(now - last));
        most.steps = Math.max(most.steps, page.report.stepsRunAgain - steps);
        last = now;
        steps = page.report.stepsRunAgain;
      });
      return most;
    };
    const cut = (seconds: number) => {
      match.network = {
        ...networkProfiles.good,
        pauses: { everyMs: 1e9, lastMs: match.now + seconds * 1000 },
      };
    };
    /** Who runs is ahead of the match by what the line needs, so it is asked once they stand. */
    const apartAtRest = () => {
      isRunning = false;
      match.play(1.5);
      return Math.abs(at(page.world) - at(match.authority.match.world));
    };
    /** Taps once and says which taps the screen told of from then on. */
    const tap = () => {
      const told: number[] = [];
      page.on(Tapped, ({ nth }) => told.push(nth));
      isTapping = true;
      match.play(1 / 60);
      isTapping = false;
      return told;
    };
    return {
      match,
      page,
      at,
      watch,
      cut,
      tap,
      apartAtRest,
      worked: () => worked,
    };
  };

  it("never see their own figure jump, however long nothing is heard, and come back to where it is", () => {
    const { page, watch, cut, apartAtRest } = played();
    cut(5);
    const { moved, steps } = watch(9);
    expect(moved).toBeLessThan(0.35);
    expect(steps).toBeLessThanOrEqual(MOST_AGAIN);
    expect(page.report.poor).toBe(false);
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it("go on from where they stood after their page stood still on a silent line", () => {
    const { match, watch, cut, apartAtRest } = played();
    cut(4);
    match.freeze(1, 3);
    const { moved, steps } = watch(9);
    expect(moved).toBeLessThan(0.35);
    expect(steps).toBeLessThanOrEqual(MOST_AGAIN);
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it.each([0.3, 1.5])(
    "go on from where they stood after their page froze for %s seconds",
    (seconds) => {
      const { match, watch, tap, apartAtRest } = played();
      const told = tap();
      match.freeze(1, seconds);
      const { moved, steps } = watch(seconds + 3);
      expect(moved).toBeLessThan(0.35);
      expect(steps).toBeLessThanOrEqual(MOST_AGAIN);
      expect(told).toEqual([1]);
      expect(apartAtRest()).toBeLessThan(0.01);
    },
  );

  it("go on from where they stood when their line was gone for a while", () => {
    const { match, watch, tap, apartAtRest } = played();
    const told = tap();
    match.play(0.2);
    match.disconnect(1);
    expect(watch(2).moved).toBeLessThan(0.35);
    match.reconnect(1);
    const { moved, steps } = watch(3);
    expect(moved).toBeLessThan(0.35);
    expect(steps).toBeLessThanOrEqual(MOST_AGAIN);
    expect(told).toEqual([1]);
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it("are not thrown back either when the new line is judged too badly at first", () => {
    const { match, watch, apartAtRest } = played(networkProfiles.bad, 24);
    match.disconnect(1);
    match.play(2.4);
    match.reconnect(1);
    expect(watch(5).moved).toBeLessThan(0.35);
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it("do not jump either while news outruns a slow page's putting right", () => {
    const { match, watch } = played(networkProfiles.macWifi, 4, { stepMs: 1 });
    // It wakes as the line pauses, so the newest news comes a moment later.
    match.play(0.23);
    match.freeze(1, 5);
    expect(watch(7).moved).toBeLessThan(0.35);
  });

  it("run at full speed on a page that always draws seldom", () => {
    const match = pretendMatch(field(awaited), {
      bots: [() => ({ run: 1 }), () => ({})],
      network: networkProfiles.good,
      seed: 3,
      framesPerSecond: 4,
    });
    const at = () => {
      const { world } = match.authority.match;
      return world.each(Body).find(({ owner }) => owner === 1)!.body.position.x;
    };
    match.play(4);
    const from = at();
    match.play(2);
    expect((at() - from) / 2).toBeCloseTo(SPEED, 0);
  });

  it("are never put right on a line that is only slow", () => {
    const { page, watch } = played({
      ...networkProfiles.good,
      delayMs: 1_250,
      loss: 0,
    });
    watch(6);
    const { movedByCorrections } = page.report;
    watch(3);
    expect(page.report.movedByCorrections - movedByCorrections).toBeLessThan(
      0.01,
    );
  });

  it("are not pushed about by old news, which a busy page reads late", () => {
    const { match, page, watch, apartAtRest } = played();
    const unread: (() => void)[] = [];
    const receive = page.receive.bind(page);
    page.receive = (bytes, now) => unread.push(() => receive(bytes, now));
    // It reads hardly more than comes, and is behind for some seconds.
    let drawn = 0;
    const { frame } = page;
    page.frame = (now) => {
      drawn += 1;
      if (drawn % 5 !== 0) unread.shift()?.();
      frame.call(page, now);
    };
    match.freeze(1, 3);
    match.play(3);
    const { movedByCorrections } = page.report;
    const { moved, steps } = watch(9);
    expect(moved).toBeLessThan(0.35);
    expect(steps).toBeLessThanOrEqual(MOST_AGAIN);
    if (awaited)
      expect(page.report.movedByCorrections - movedByCorrections).toBeLessThan(
        0.01,
      );
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it.each([
    ["got slower", false],
    ["got slower", true],
    ["is read late", false],
    ["is read late", true],
  ])(
    "see at once what the match does to them, also when their news %s (with a ball: %s)",
    (how, rolls) => {
      const struck: Strike = { at: Number.POSITIVE_INFINITY, rolls };
      const { match, page, watch } = played(networkProfiles.good, 3, {
        struck,
      });
      const unread: (() => void)[] = [];
      const { frame } = page;
      let heardAt: number | null = null;
      let seenAt: number | null = null;
      page.on(Struck, () => (heardAt ??= match.now));
      let drawn = 0;
      page.frame = (now) => {
        drawn += 1;
        if (drawn % 5 !== 0) unread.shift()?.();
        frame.call(page, now);
        const mine = page.world.each(Body).find(({ owner }) => owner === 1);
        if (mine?.body.health === 0) seenAt ??= match.now;
      };
      if (how === "got slower")
        match.network = { ...networkProfiles.good, delayMs: 900, loss: 0 };
      else {
        const receive = page.receive.bind(page);
        page.receive = (bytes, now) => unread.push(() => receive(bytes, now));
        match.freeze(1, 3);
      }
      if (how === "is read late") match.play(3);
      struck.at = match.authority.match.world.tick + 180;
      const { steps } = watch(9);
      expect(heardAt).not.toBeNull();
      expect(seenAt).not.toBeNull();
      expect(seenAt! - heardAt!).toBeLessThan(150);
      expect(steps).toBeLessThanOrEqual(MOST_AGAIN);
    },
  );

  it.each([4, 8])(
    "see what the match does to them also on a page that takes %s ms for a step",
    (stepMs) => {
      const struck: Strike = { at: Number.POSITIVE_INFINITY, rolls: false };
      const { match, page, worked } = played(networkProfiles.good, 3, {
        struck,
        stepMs,
      });
      // Its work takes the time of its pictures, and of reading what comes.
      const unread: (() => void)[] = [];
      const receive = page.receive.bind(page);
      page.receive = (bytes, now) => unread.push(() => receive(bytes, now));
      const { frame } = page;
      let seenAt: number | null = null;
      page.frame = (now) => {
        unread.shift()?.();
        const before = worked();
        frame.call(page, now);
        match.freeze(1, (worked() - before + 6) / 1000);
        const mine = page.world.each(Body).find(({ owner }) => owner === 1);
        if (mine?.body.health === 0) seenAt ??= match.now;
      };
      match.freeze(1, 2);
      match.play(6);
      struck.at = match.authority.match.world.tick + 2;
      const struckAt = match.now;
      match.play(5);
      expect(seenAt).not.toBeNull();
      expect(seenAt! - struckAt).toBeLessThan(3_000);
    },
  );

  it("see what is done to them while both pause, also on a slow page", () => {
    const { match, page } = played(networkProfiles.far, 3, { stepMs: 8 });
    for (const client of match.clients.values()) client.pause(true);
    match.play(1);
    void match.clients.get(2)!.send(strike, undefined);
    match.play(1);
    expect(page.standing).not.toBeNull();
    const mine = page.world.each(Body).find(({ owner }) => owner === 1);
    expect(mine?.body.health).toBe(0);
  });

  it("play on in a match that came back from an earlier save", () => {
    const { match, page, at, watch, cut, apartAtRest } = played();
    const saved = match.authority.save();
    match.play(2);
    cut(3);
    match.play(3.5);
    match.restart(saved);
    match.play(1.5);
    const from = at(page.world);
    expect(watch(2).moved).toBeLessThan(0.35);
    expect(at(page.world) - from).toBeGreaterThan(SPEED * 1.5);
    expect(apartAtRest()).toBeLessThan(0.01);
  });
});
