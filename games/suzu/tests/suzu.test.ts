import { replay, type Vec2 } from "@air-jam/engine";
import { playLocally, type Session } from "@air-jam/engine/play";
import { describe, expect, it } from "vitest";
import { createBot } from "../src/game/bot";
import { suzu } from "../src/game/game";
import { BELL, DASH, RINGER, ROUND } from "../src/game/tuning";
import {
  Bell,
  Body,
  Hurt,
  Ringer,
  Round,
  Slipped,
  Smashed,
} from "../src/game/world";

type Button = "strike" | "dash" | "seed";

/** Steps a session by hand, one press at a time. */
const play = (players: readonly string[]) => {
  const session = playLocally(suzu, { players, seed: 7 });
  const presses = new Map<string, number>();
  let now = 0;
  const step = (count = 1, before?: () => void) => {
    for (let index = 0; index < count; index += 1) {
      before?.();
      now += 1000 / 60 + 1e-6;
      session.frame(now);
    }
  };
  const hold = (
    player: number,
    {
      move = { x: 0, y: 0 },
      aim = { x: 1, y: 0 },
    }: Partial<Record<"move" | "aim", Vec2>>,
    press?: Button,
  ) => {
    const count = (button: Button) => {
      const key = `${player} ${button}`;
      if (press === button) presses.set(key, (presses.get(key) ?? 0) + 1);
      return { down: false, presses: presses.get(key) ?? 0 };
    };
    session.controlFor(player, {
      move,
      aim,
      strike: count("strike"),
      dash: count("dash"),
      seed: count("seed"),
    });
  };
  const ringer = (player: number) =>
    session.world.each(Body, Ringer).find(({ owner }) => owner === player)!;
  return { session, step, hold, ringer };
};

const east = { x: 1, y: 0 };
const west = { x: -1, y: 0 };

/** Brings both ringers face to face in the middle of a fight. */
const faceOff = () => {
  const game = play(["One", "Two"]);
  game.step(ROUND.ready + 2);
  const line = (y: number): Vec2 => ({ x: 0, y });
  game.hold(1, { move: line(1) });
  game.hold(2, { move: line(1), aim: west });
  game.step(60);
  while (
    game.ringer(2).body.position.x - game.ringer(1).body.position.x >
    1.9
  ) {
    game.hold(1, { move: east });
    game.hold(2, { move: west, aim: west });
    game.step();
  }
  game.hold(1, {});
  game.hold(2, { aim: west });
  game.step(8);
  return game;
};

describe("Suzu", () => {
  it("answers a key at once and stops crisply", () => {
    const { step, hold, ringer } = play(["One"]);
    step(2);
    hold(1, { move: east });
    step(6);
    expect(ringer(1).body.velocity.x).toBeCloseTo(RINGER.speed, 1);
    hold(1, {});
    step(6);
    expect(ringer(1).body.velocity.x).toBe(0);
  });

  it("lands a blow with weight, and a dash slips it", () => {
    const { session, step, hold, ringer } = faceOff();
    const hurt: number[] = [];
    let slipped = 0;
    session.on(Hurt, ({ left }) => hurt.push(left));
    session.on(Slipped, () => (slipped += 1));
    hold(1, {}, "strike");
    step(12);
    expect(hurt).toEqual([RINGER.health - 1]);
    expect(ringer(2).body.velocity.x).toBeGreaterThan(5);

    const again = faceOff();
    again.session.on(Hurt, () => hurt.push(-1));
    again.session.on(Slipped, () => (slipped += 1));
    again.hold(1, {}, "strike");
    again.step(2);
    again.hold(2, { move: { x: 0, y: -1 }, aim: west }, "dash");
    again.step(DASH.steps);
    expect(hurt).toHaveLength(1);
    expect(slipped).toBe(1);
  });

  it("smashes the bell where the mallet points and lights it", () => {
    const { session, step, hold, ringer } = play(["One"]);
    step(70);
    const smashes: number[] = [];
    session.on(Smashed, ({ speed }) => smashes.push(speed));
    const bell = () => session.world.each(Body, Bell)[0];
    while (bell().body.position.x - ringer(1).body.position.x > 1.6) {
      const y = bell().body.position.y - ringer(1).body.position.y;
      hold(1, { move: { x: Math.abs(y) > 0.1 ? 0 : 1, y: Math.sign(y) } });
      step();
    }
    hold(1, {}, "strike");
    step(20);
    expect(smashes).toHaveLength(1);
    expect(bell().bell.litBy).toBe(1);
    expect(bell().body.velocity.x).toBeGreaterThan(BELL.smash * 0.9);
  });

  it("plays whole matches between two bots, exactly the same again", () => {
    const { session, step } = play(["One", "Two"]);
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const seats = [1, 2].map((me) => ({
      me,
      bot: createBot(),
      session: Object.create(session, { me: { value: me } }) as Session,
    }));
    const phases = new Set<string>();
    step(60 * 70, () => {
      for (const { me, bot, session: seat } of seats)
        session.controlFor(me, bot({ session: seat, now: 0, random }));
      phases.add(session.world.facts(Round).phase);
    });
    expect([...phases]).toEqual(
      expect.arrayContaining(["ready", "fight", "over", "won"]),
    );
    expect(session.status.phase).toBe("playing");
    replay(suzu, session.recording());
  });
});
