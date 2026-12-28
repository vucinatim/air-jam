import { describe, expect, it } from "vitest";
import {
  axis,
  component,
  defineAirJamInput,
  defineGame,
  position2,
  prefab,
  rule,
  system,
} from "../src/index";
import { networkProfiles, pretendMatch } from "../src/testing";

const controls = defineAirJamInput({ run: axis() });
const Body = component("body", { position: position2() });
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
    systems: [
      rule("seat", ({ world }) => {
        for (const { id } of world.players)
          if (!world.each(Body).some(({ owner }) => owner === id))
            world.spawn(Runner, { owner: id });
      }),
      system("run", [Body], ({ self, input, dt }) => {
        self.body.position.x += input(controls).run * SPEED * dt;
      }),
    ],
  });

describe.each([
  ["friends who are awaited", true],
  ["rivals", false],
])("%s", (_, awaited) => {
  const played = () => {
    let isRunning = true;
    const match = pretendMatch(field(awaited), {
      bots: [() => ({ run: isRunning ? 1 : 0 }), () => ({ run: 0 })],
      network: networkProfiles.good,
      seed: 3,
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
    return { match, page, at, watch, cut, apartAtRest };
  };

  it("never see their own figure jump, however long nothing is heard, and come back to where it is", () => {
    const { page, watch, cut, apartAtRest } = played();
    cut(5);
    const { moved, steps } = watch(9);
    expect(moved).toBeLessThan(0.3);
    expect(steps).toBeLessThan(150);
    expect(page.report.poor).toBe(false);
    expect(apartAtRest()).toBeLessThan(0.01);
  });

  it("go on from where they stood after their page stood still on a silent line", () => {
    const { match, watch, cut, apartAtRest } = played();
    cut(4);
    match.freeze(1, 3);
    const { moved, steps } = watch(9);
    expect(moved).toBeLessThan(0.5);
    expect(steps).toBeLessThan(150);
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
    expect(watch(2).moved).toBeLessThan(0.5);
    expect(at(page.world) - from).toBeGreaterThan(SPEED * 1.5);
    expect(apartAtRest()).toBeLessThan(0.01);
  });
});
