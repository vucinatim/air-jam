import { playLocally } from "@air-jam/engine/play";
import { expect, it } from "vitest";
import { createBot } from "../src/game/bot";
import { suzu } from "../src/game/game";
import { actAge } from "../src/game/ringer";
import { DASH, STRIKE } from "../src/game/tuning";
import { ready, Ringer } from "../src/game/world";
import { ActClock } from "../src/view/act-clock";

it("shows every dash and strike from its beginning on a screen quicker than the steps", () => {
  const session = playLocally(suzu, { bots: [createBot()], seed: 4 });
  const clocks = new Map<number, ActClock>();
  const last = new Map<number, { act: string; age: number }>();
  let begun = 0;
  for (let picture = 0; picture < 120 * 8; picture += 1) {
    session.control({ dash: picture % 240 === 0, move: { x: 1, y: 0 } });
    session.frame((picture * 1000) / 120);
    if (picture === 4) void session.send(ready, {});
    for (const { id, ringer } of session.world.each(Ringer)) {
      const { act } = ringer;
      const clock = clocks.get(id) ?? new ActClock(act, actAge(ringer));
      clocks.set(id, clock);
      const age = clock.read(act, actAge(ringer));
      const before = last.get(id);
      last.set(id, { act, age });
      if (act !== "dash" && act !== "strike") continue;
      expect(age).toBeLessThanOrEqual(
        act === "dash" ? DASH.steps : STRIKE.steps,
      );
      if (before?.act === act)
        expect(age).toBeGreaterThanOrEqual(before.age - 1e-3);
      else {
        begun += 1;
        expect(age).toBeLessThan(1);
      }
    }
  }
  expect(begun).toBeGreaterThan(3);
});
