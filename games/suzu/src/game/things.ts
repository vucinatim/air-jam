import { system } from "@air-jam/engine";
import { keepOnField } from "./garden";
import { mayHurt, strikeRinger } from "./ringer";
import { BELL, RINGER, SEED } from "./tuning";
import { Bell, Body, Burst, Rang, Ringer, Seed } from "./world";

/** The bell falls, rolls, rings and knocks down whoever did not light it. */
export const roll = system(
  "roll",
  [Body, Bell],
  ({ self, world, emit, tick, dt }) => {
    const { body, bell } = self;
    const { position, velocity } = body;
    body.moment = tick;
    if (bell.height > 0) {
      bell.falling += BELL.gravity * dt;
      bell.height = Math.max(0, bell.height - bell.falling * dt);
      if (bell.height > 0) return;
      emit(Rang, { at: position, speed: 24, against: "ground" });
      bell.falling = 0;
    }
    if (tick < bell.heldUntil) return;

    const speed = Math.hypot(velocity.x, velocity.y);
    const kept =
      Math.max(0, speed - (speed * BELL.drag + BELL.friction) * dt) /
      (speed || 1);
    velocity.x *= kept;
    velocity.y *= kept;
    position.x += velocity.x * dt;
    position.y += velocity.y * dt;
    const met = keepOnField(position, velocity, BELL.radius, BELL.bounce);
    if (met.speed > 0.8)
      emit(Rang, {
        at: {
          x: position.x - met.back.x * BELL.radius,
          y: position.y - met.back.y * BELL.radius,
        },
        toward: met.back,
        speed: met.speed,
        against: "edge",
      });
    if (speed * kept < BELL.lit) {
      bell.litBy = null;
      bell.rally = 0;
      return;
    }

    for (const target of world.each(Body, Ringer)) {
      if (!mayHurt(bell.litBy, target)) continue;
      const x = target.body.position.x - position.x;
      const y = target.body.position.y - position.y;
      const distance = Math.hypot(x, y) || 1e-6;
      if (distance > BELL.radius + RINGER.radius) continue;
      const now = Math.hypot(velocity.x, velocity.y);
      const way = { x: velocity.x / now, y: velocity.y / now };
      const hold = 4 + Math.round(now / 6);
      const landed = strikeRinger({ emit, tick }, target, {
        by: bell.litBy,
        with: "bell",
        toward: way,
        damage: BELL.damage,
        push: BELL.push,
        hold,
        stagger: BELL.stagger,
      });
      if (!landed) continue;
      // It glances off the body it met and goes on, spent.
      const off = velocity.x * (x / distance) + velocity.y * (y / distance);
      velocity.x = (velocity.x - 1.6 * off * (x / distance)) * 0.4;
      velocity.y = (velocity.y - 1.6 * off * (y / distance)) * 0.4;
      bell.heldUntil = tick + hold;
    }
  },
);

/** A seed drifts on until it meets something. */
export const drift = system(
  "drift",
  [Body, Seed],
  ({ self, world, seen, emit, tick, dt }) => {
    const { position, velocity } = self.body;
    position.x += velocity.x * dt;
    position.y += velocity.y * dt;
    const end = () => {
      emit(Burst, { at: position, by: self.owner });
      world.remove(self);
    };
    const before = { x: velocity.x, y: velocity.y };
    if (
      tick >= self.seed.until ||
      keepOnField(position, velocity, SEED.radius, 0).speed > 0
    )
      return end();
    const way = { x: before.x / SEED.speed, y: before.y / SEED.speed };
    const near = (
      at: { readonly x: number; readonly y: number },
      radius: number,
    ) =>
      Math.hypot(at.x - position.x, at.y - position.y) < radius + SEED.radius;

    for (const { id, body, ringer, owner } of seen.each(Body, Ringer)) {
      if (owner === self.owner || ringer.act === "out") continue;
      if (!near(body.position, RINGER.radius)) continue;
      const target = world.get(id, Body, Ringer);
      if (
        target &&
        strikeRinger({ emit, tick }, target, {
          by: self.owner,
          with: "seed",
          toward: way,
          damage: SEED.damage,
          push: SEED.push,
          hold: SEED.hold,
          stagger: SEED.stagger,
        })
      )
        return end();
    }
    for (const { body, bell } of world.each(Body, Bell)) {
      if (bell.height > 1 || !near(body.position, BELL.radius)) continue;
      body.velocity.x += way.x * SEED.nudge;
      body.velocity.y += way.y * SEED.nudge;
      emit(Rang, { at: position, toward: way, speed: 2.5, against: "body" });
      return end();
    }
  },
);
