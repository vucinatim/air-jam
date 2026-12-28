import { describe, expect, it } from "vitest";
import {
  axis,
  button,
  component,
  defineAirJamInput,
  defineGame,
  event,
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
const Body = component("body", { position: position2(), taps: int() });
const Tapped = event("tapped", { nth: int() });
const Runner = prefab("runner", [Body]);
const SPEED = 9;

const field = (awaitsPlayers: boolean) =>
  defineGame({
    name: "field",
    players: 2,
    awaitsPlayers,
    input: controls,
    world: [Body],
    prefabs: [Runner],
    events: [Tapped],
    systems: [
      rule("seat", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Body).some(({ owner }) => owner === id))
            world.spawn(Runner, { owner: id });
      }),
      system("run", [Body], ({ self, input, emit, dt }) => {
        self.body.position.x += input(controls).run * SPEED * dt;
        if (input(controls).tap) emit(Tapped, { nth: (self.body.taps += 1) });
      }),
    ],
  });

describe.each([
  ["friends who are awaited", true],
  ["rivals", false],
])("%s", (_, awaited) => {
  const played = (network: NetworkProfile = networkProfiles.good, seed = 3) => {
    let isRunning = true;
    let isTapping = false;
    const match = pretendMatch(field(awaited), {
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
    return { match, page, at, watch, cut, tap, apartAtRest };
  };

  it("never see their own figure jump, however long nothing is heard, and come back to where it is", () => {
    const { page, watch, cut, apartAtRest } = played();
    cut(5);
    const { moved, steps } = watch(9);
    expect(moved).toBeLessThan(0.35);
    expect(steps).toBeLessThan(150);
    expect(page.report.poor).toBe(false);
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it("go on from where they stood after their page stood still on a silent line", () => {
    const { match, watch, cut, apartAtRest } = played();
    cut(4);
    match.freeze(1, 3);
    const { moved, steps } = watch(9);
    expect(moved).toBeLessThan(0.35);
    expect(steps).toBeLessThan(150);
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it.each([0.3, 0.7, 1.5, 3])(
    "go on from where they stood after their page froze for %s seconds",
    (seconds) => {
      const { match, watch, tap, apartAtRest } = played();
      const told = tap();
      match.freeze(1, seconds);
      const { moved, steps } = watch(seconds + 3);
      expect(moved).toBeLessThan(0.35);
      expect(steps).toBeLessThan(150);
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
    expect(steps).toBeLessThan(150);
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
    const { movedByCorrections, stepsRunAgain } = page.report;
    expect(watch(9).moved).toBeLessThan(0.35);
    // Worked out again with every bit of old news, it would be thousands.
    expect(page.report.stepsRunAgain - stepsRunAgain).toBeLessThan(400);
    if (awaited)
      expect(page.report.movedByCorrections - movedByCorrections).toBeLessThan(
        0.01,
      );
    expect(apartAtRest()).toBeLessThan(0.01);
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
