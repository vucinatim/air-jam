import {
  button,
  component,
  defineAirJamInput,
  defineGame,
  event,
  flag,
  float,
  int,
  player,
  position2,
  prefab,
  rule,
  stick,
  system,
  vec2,
} from "../src/index";
import type { Bot } from "../src/testing";

/** A small arena made to show every hiccup: quick fighters, a dash and one heavy ball. */
export const FIELD = 14;
const FIGHTER_RADIUS = 0.5;
const BALL_RADIUS = 1;
const RUN = 8;
const DASH = 24;

export const controls = defineAirJamInput({
  move: stick(),
  aim: stick(),
  dash: button("pressed"),
  hit: button("pressed"),
});

export const Body = component("body", {
  position: position2(),
  velocity: vec2(),
});
export const Fighter = component("fighter", {
  health: int(100),
  dashing: float(),
  dashRest: float(),
  hitRest: float(),
});
const Ball = component("ball", { heavy: flag(true) });

const FighterPrefab = prefab("fighter", [Body, Fighter]);
const BallPrefab = prefab("ball", [Body, Ball]);
export const Hit = event("hit", { by: player(), at: vec2() });

const seat = rule("seat", ({ world, tick }) => {
  if (tick === 1) world.spawn(BallPrefab);
  for (const { id } of world.players)
    if (!world.each(Fighter).some(({ owner }) => owner === id))
      world.spawn(FighterPrefab, {
        owner: id,
        body: {
          position: { x: Math.cos(id * 2.4) * 8, y: Math.sin(id * 2.4) * 8 },
        },
      });
});

const run = system("run", [Body, Fighter], ({ self, input, dt }) => {
  const { move, aim, dash } = input(controls);
  const { velocity } = self.body;
  const { fighter } = self;
  fighter.dashRest = Math.max(0, fighter.dashRest - dt);
  fighter.dashing = Math.max(0, fighter.dashing - dt);
  if (dash && fighter.dashRest === 0) {
    fighter.dashing = 0.12;
    fighter.dashRest = 0.8;
    velocity.x = aim.x * DASH;
    velocity.y = aim.y * DASH;
  }
  if (fighter.dashing > 0) return;
  const grip = Math.min(1, dt * 14);
  velocity.x += (move.x * RUN - velocity.x) * grip;
  velocity.y += (move.y * RUN - velocity.y) * grip;
});

const travel = system("travel", [Body], ({ self, world, dt }) => {
  const { position, velocity } = self.body;
  position.x += velocity.x * dt;
  position.y += velocity.y * dt;
  const rolls = world.get(self.id, Ball) !== undefined;
  const radius = rolls ? BALL_RADIUS : FIGHTER_RADIUS;
  for (const axis of ["x", "y"] as const) {
    if (Math.abs(position[axis]) <= FIELD - radius) continue;
    position[axis] = Math.sign(position[axis]) * (FIELD - radius);
    velocity[axis] *= rolls ? -0.8 : 0;
  }
  if (rolls) {
    velocity.x *= 1 - 0.6 * dt;
    velocity.y *= 1 - 0.6 * dt;
  }
});

const knock = system("knock", [Body, Fighter], ({ self, world }) => {
  for (const ball of world.each(Body, Ball)) {
    const x = ball.body.position.x - self.body.position.x;
    const y = ball.body.position.y - self.body.position.y;
    const distance = Math.hypot(x, y) || 1;
    const overlap = FIGHTER_RADIUS + BALL_RADIUS - distance;
    if (overlap <= 0) continue;
    const nx = x / distance;
    const ny = y / distance;
    const closing =
      (self.body.velocity.x - ball.body.velocity.x) * nx +
      (self.body.velocity.y - ball.body.velocity.y) * ny;
    for (const [axis, normal] of [
      ["x", nx],
      ["y", ny],
    ] as const) {
      const pushed = ball.body.position[axis] + normal * overlap;
      const wall = FIELD - BALL_RADIUS;
      ball.body.position[axis] = Math.max(-wall, Math.min(wall, pushed));
      self.body.position[axis] -= pushed - ball.body.position[axis];
    }
    if (closing <= 0) continue;
    ball.body.velocity.x += nx * closing * 0.9;
    ball.body.velocity.y += ny * closing * 0.9;
    self.body.velocity.x -= nx * closing * 0.5;
    self.body.velocity.y -= ny * closing * 0.5;
  }
});

const hit = system(
  "hit",
  [Body, Fighter],
  ({ self, seen, world, input, emit, dt }) => {
    const { hit, aim } = input(controls);
    self.fighter.hitRest = Math.max(0, self.fighter.hitRest - dt);
    if (!hit || self.fighter.hitRest > 0) return;
    self.fighter.hitRest = 0.4;
    const { x, y } = self.body.position;
    for (const target of seen.each(Body, Fighter)) {
      if (target.id === self.id) continue;
      const { position } = target.body;
      const away = Math.hypot(position.x - x - aim.x, position.y - y - aim.y);
      if (away > 1.2) continue;
      const now = world.get(target.id, Fighter);
      if (!now || now.fighter.dashing > 0) continue;
      now.fighter.health = Math.max(1, now.fighter.health - 5);
      emit(Hit, { by: self.owner, at: position });
    }
  },
);

export const ballArena = defineGame({
  name: "ball-arena",
  input: controls,
  world: [Body, Fighter, Ball],
  prefabs: [FighterPrefab, BallPrefab],
  systems: [seat, run, travel, knock, hit],
  events: [Hit],
});

export const BallMark = Ball;

/** Chases the ball, and strikes and dashes now and then, changing its mind as people do. */
export const ballChaser = (): Bot => {
  let until = 0;
  let wander = { x: 0, y: 0 };
  let chasing = true;
  let dashes = 0;
  let hits = 0;
  return ({ session, now, random }) => {
    const mine = session.world
      .each(Body, Fighter)
      .find(({ owner }) => owner === session.me);
    const ball = session.world.each(Body, Ball)[0];
    if (!mine || !ball) return {};
    if (now > until) {
      until = now + 250 + random() * 700;
      chasing = random() < 0.7;
      const angle = random() * Math.PI * 2;
      wander = { x: Math.cos(angle), y: Math.sin(angle) };
      if (random() < 0.4) dashes += 1;
      if (random() < 0.5) hits += 1;
    }
    const x = ball.body.position.x - mine.body.position.x;
    const y = ball.body.position.y - mine.body.position.y;
    const distance = Math.hypot(x, y) || 1;
    const direction = chasing ? { x: x / distance, y: y / distance } : wander;
    return {
      move: direction,
      aim: direction,
      dash: { down: false, presses: dashes },
      hit: { down: false, presses: hits },
    };
  };
};
