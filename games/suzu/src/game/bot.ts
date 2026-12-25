import type { Vec2 } from "@air-jam/engine";
import type { Bot } from "@air-jam/engine/testing";
import { BELL, STRIKE } from "./tuning";
import { Bell, Body, ready, Ringer, Round, Seed } from "./world";

const sub = (a: Readonly<Vec2>, b: Readonly<Vec2>): Vec2 => ({
  x: a.x - b.x,
  y: a.y - b.y,
});
const size = ({ x, y }: Vec2) => Math.hypot(x, y);
const unit = (v: Vec2): Vec2 => {
  const length = size(v) || 1;
  return { x: v.x / length, y: v.y / length };
};

/** Plays a seat through its controls alone, seeing what a player would. */
export const createBot = (): Bot => {
  const pressed = new Set<"strike" | "dash" | "seed">();
  let asked = false;
  let thinkAt = 0;
  let restUntil = 0;
  let circling = 1;
  let answered = -1;
  let aim: Vec2 = { x: 1, y: 0 };
  let move: Vec2 = { x: 0, y: 0 };

  return ({ session, random: chance }) => {
    const { world, me: player } = session;
    const { tick } = world;
    const me = world.each(Body, Ringer).find(({ owner }) => owner === player);
    const foe = world
      .each(Body, Ringer)
      .find(({ owner, ringer }) => owner !== player && ringer.act !== "out");
    if (!me) return {};
    if (!me.ringer.ready && !asked) {
      asked = true;
      void session.send(ready, {});
    }
    if (tick >= thinkAt) {
      // Decides ten times a second, about as often as a person changes their mind.
      thinkAt = tick + 6;
      pressed.clear();
      move = { x: 0, y: 0 };
      const { phase } = world.facts(Round);
      if (foe && phase === "fight") {
        const here = me.body.position;
        const toFoe = sub(foe.body.position, here);
        const away = size(toFoe);
        const way = unit(toFoe);
        aim = {
          x: way.x + (chance() - 0.5) * 0.22,
          y: way.y + (chance() - 0.5) * 0.22,
        };
        if (chance() < 0.12) circling = -circling;
        const around = { x: -way.y * circling, y: way.x * circling };
        const closeIn = away > 3.6 ? 1 : away < 2 ? -0.7 : 0.15;
        move = {
          x: way.x * closeIn + around.x * 0.75,
          y: way.y * closeIn + around.y * 0.75,
        };

        const [bell] = world.each(Body, Bell);
        if (bell && bell.bell.height < 1) {
          const toBell = sub(bell.body.position, here);
          const near = size(toBell);
          const danger = bell.bell.litBy !== null && bell.bell.litBy !== player;
          const { velocity } = bell.body;
          const speed = Math.hypot(velocity.x, velocity.y) || 1;
          const coming =
            -(velocity.x * toBell.x + velocity.y * toBell.y) /
              (speed * (near || 1)) >
            0.85;
          if (
            danger &&
            coming &&
            near / speed < 0.3 &&
            answered !== bell.bell.rally
          ) {
            answered = bell.bell.rally;
            if (chance() < 0.55)
              pressed.add(chance() < 0.55 ? "strike" : "dash");
            move = { x: -velocity.y / speed, y: velocity.x / speed };
          } else if (!danger) {
            answered = -1;
            if (near < STRIKE.reach + BELL.radius * 0.7) {
              if (tick > restUntil) {
                pressed.add("strike");
                restUntil = tick + 40 + chance() * 50;
              }
            } else if (near < 7) {
              // Goes round to the far side, so the smash points at the other one.
              const behind = {
                x: bell.body.position.x - way.x * 1.7,
                y: bell.body.position.y - way.y * 1.7,
              };
              move = unit(sub(behind, here));
            }
          }
        }
        if (away < STRIKE.reach + 0.4 && tick > restUntil && chance() < 0.4) {
          pressed.add("strike");
          restUntil = tick + 34 + chance() * 45;
        } else if (away > 4 && chance() < 0.05) pressed.add("seed");
        else if (chance() < 0.025) pressed.add("dash");
        for (const seed of world.each(Body, Seed))
          if (
            seed.owner !== player &&
            size(sub(seed.body.position, here)) < 1.9 &&
            chance() < 0.35
          )
            pressed.add("dash");
      }
    }
    const length = Math.max(1, size(move));
    return {
      move: { x: move.x / length, y: move.y / length },
      aim: unit(aim),
      strike: pressed.has("strike"),
      dash: pressed.has("dash"),
      seed: pressed.has("seed"),
    };
  };
};
