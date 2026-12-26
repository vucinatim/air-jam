import { Match, replay, type Vec2 } from "@air-jam/engine";
import type { HeldControls } from "@air-jam/engine/input";
import { Authority } from "@air-jam/engine/net/authority";
import { Client } from "@air-jam/engine/net/client";
import { playLocally } from "@air-jam/engine/play";
import { MatchTable } from "@air-jam/engine/table";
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

type Held = { move?: Vec2; aim?: Vec2 };

/** Steps a match by hand, holding the controls of every seat. */
const play = (seats: 1 | 2) => {
  const hands: Record<number, HeldControls> = { 1: {}, 2: {} };
  const session = playLocally(suzu, {
    seed: 7,
    bots: seats === 2 ? [() => hands[2]] : [],
  });
  session.ready();
  let now = 0;
  const step = (count = 1) => {
    for (let index = 0; index < count; index += 1) {
      session.control(hands[1]);
      session.frame(now);
      now += 1000 / 60 + 1e-6;
      for (const player of [1, 2])
        hands[player] = {
          ...hands[player],
          strike: false,
          dash: false,
          seed: false,
        };
    }
  };
  const hold = (
    player: number,
    { move = { x: 0, y: 0 }, aim = { x: 1, y: 0 } }: Held,
    press?: Button,
  ) => {
    hands[player] = { move, aim, ...(press && { [press]: true }) };
  };
  const ringer = (player: number) =>
    session.world.each(Body, Ringer).find(({ owner }) => owner === player)!;
  return { session, step, hold, ringer };
};

const east = { x: 1, y: 0 };
const west = { x: -1, y: 0 };

/** Brings both ringers face to face in the middle of a fight. */
const faceOff = () => {
  const game = play(2);
  game.step(ROUND.ready + 8);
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
    const { step, hold, ringer } = play(1);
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
    const { session, step, hold, ringer } = play(1);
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

  it("never flings a ringer aside, not even where the bell lands on one", () => {
    const { session, step, hold, ringer } = play(1);
    const bell = () => session.world.each(Body, Bell)[0];
    step(2);
    let under = false;
    for (let count = 0; count < 120; count += 1) {
      const { x, y } = ringer(1).body.position;
      const far = Math.hypot(x, y);
      const move = far > 0.1 ? { x: -x / far, y: -y / far } : { x: 0, y: 0 };
      hold(1, { move }, count === 0 ? "dash" : undefined);
      under ||= far < 0.5 && bell().bell.height > 0;
      step();
      const now = ringer(1).body.position;
      expect(Math.hypot(now.x - x, now.y - y)).toBeLessThan(
        DASH.speed / 60 + 1e-3,
      );
    }
    expect(under).toBe(true);
  });

  it("ends a round with the last one standing, and opens the next", () => {
    const { session, step, hold, ringer } = faceOff();
    const round = () => session.world.facts(Round);
    while (round().phase === "fight") {
      const way = ringer(2).body.position.x - ringer(1).body.position.x;
      const across = ringer(2).body.position.y - ringer(1).body.position.y;
      const far = Math.hypot(way, across);
      const at = { x: way / far, y: across / far };
      hold(1, { move: at, aim: at }, far < 1.8 ? "strike" : undefined);
      step(2);
    }
    expect(round()).toMatchObject({ phase: "over", winner: 1, number: 1 });
    step(ROUND.over + 2);
    expect(round()).toMatchObject({ phase: "ready", number: 2 });
    expect(ringer(2).ringer.health).toBe(RINGER.health);
  });

  it("replays a fight between bots exactly", () => {
    const session = playLocally(suzu, { bots: [createBot()], seed: 3 });
    const stand = createBot();
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let step = 0; step < 60 * 3; step += 1) {
      const now = step * (1000 / 60 + 1e-6);
      session.control(stand({ session, now, random }));
      session.frame(now);
    }
    replay(suzu, session.recording());
  });

  it("opens a round once both see the garden, and again in a match that had to begin anew", () => {
    const pages = [new Client(suzu, 1), new Client(suzu, 2)];
    let now = 0;
    const seatAt = (run: number) => {
      const secret = "0".repeat(64);
      const match = new Match(suzu, { seed: run, secret });
      const authority = new Authority(match, run);
      const quiet = { ordered: true, congested: () => false };
      for (const page of pages) {
        const id = pages.indexOf(page) + 1;
        const connection = authority.connect(
          { id, name: `${id}` },
          { ...quiet, send: (bytes) => page.receive(bytes, now) },
        );
        page.connect({
          ...quiet,
          send: (bytes) => connection.receive(bytes, now),
        });
      }
      return (seconds: number) => {
        for (const end = now + seconds * 1000; now < end; now += 1000 / 60) {
          for (const page of pages) page.frame(now);
          authority.advance(now);
        }
        return pages.map(({ world }) => world.facts(Round).phase);
      };
    };
    const play = seatAt(1);
    pages[0].ready();
    expect(play(3)).toEqual(["practice", "practice"]);
    pages[1].ready();
    expect(play(3)).toEqual(["fight", "fight"]);
    expect(seatAt(2)(3)).toEqual(["fight", "fight"]);
  });

  it("is a duel, so a third is turned away", () => {
    const table = new MatchTable(suzu, {}, (numbers) => numbers.fill(7), 0);
    const turnedAway = ["a", "b", "c"].map((key) => {
      let reason = "";
      const socket = {
        send: () => {},
        congested: () => false,
        close: (_code: number, why: string) => (reason = why),
      };
      const greeting = { seat: key.repeat(32), name: key };
      table.accept(socket, 0).receive(JSON.stringify(greeting), 0);
      return reason;
    });
    expect(turnedAway).toEqual(["", "", "Every seat is taken."]);
  });

  it("gives whoever comes after somebody left the free side", () => {
    const match = new Match(suzu, { seed: 1, secret: "0".repeat(64) });
    const seated = (...ids: number[]) => {
      match.step({
        players: ids.map((id) => ({
          id,
          name: `${id}`,
          connected: true,
          ready: true,
          slow: false,
          leader: false,
        })),
      });
      return match.world
        .each(Ringer)
        .map(({ owner, ringer }) => [owner, ringer.place]);
    };
    expect(seated(1, 2)).toEqual([
      [1, 0],
      [2, 1],
    ]);
    expect(seated(2, 3)).toEqual([
      [2, 1],
      [3, 0],
    ]);
  });
});
