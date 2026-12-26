import {
  system,
  type Entity,
  type PlayerId,
  type SystemContext,
  type Vec2,
  type With,
} from "@air-jam/engine";
import { keepOnField } from "./garden";
import {
  BELL,
  DASH,
  RINGER,
  ROUND,
  seconds,
  SEED,
  STEPS_PER_SECOND,
  STRIKE,
} from "./tuning";
import {
  Bell,
  Body,
  Burst,
  controls,
  Dashed,
  Hurt,
  Rang,
  Ringer,
  Round,
  Seed,
  SeedBody,
  Slipped,
  Smashed,
  Sown,
  Swung,
} from "./world";

type RingerEntity = With<typeof Body | typeof Ringer>;
type Act = RingerEntity["ringer"]["act"];

/** Whether a blow still holds something still. */
export const isFrozen = ({
  struck,
  frozenFor,
}: {
  readonly struck: number;
  readonly frozenFor: number;
}) => struck < seconds(frozenFor) - 1e-6;

/** Steps the act has run, without those a blow landed in it has frozen. */
export const actAge = ({
  acting,
  struck,
  frozenFor,
}: Readonly<Pick<RingerEntity["ringer"], "acting" | "struck" | "frozenFor">>) =>
  acting * STEPS_PER_SECOND -
  (struck < acting ? Math.min(struck * STEPS_PER_SECOND, frozenFor) : 0);

/** Starts an act, now or once the freeze of a blow is over. */
const begin = (ringer: RingerEntity["ringer"], act: Act, after = 0) => {
  ringer.act = act;
  ringer.acting = -seconds(after);
  ringer.landed = false;
  ringer.wants = "nothing";
};

const freeze = (ringer: RingerEntity["ringer"], hold: number) => {
  ringer.frozenFor = hold;
  ringer.struck = 0;
};

const slowed = (velocity: Vec2, by: number) => {
  const speed = Math.hypot(velocity.x, velocity.y);
  const kept = speed > by ? (speed - by) / speed : 0;
  velocity.x *= kept;
  velocity.y *= kept;
};

const toward = (velocity: Vec2, x: number, y: number, most: number) => {
  const changeX = x - velocity.x;
  const changeY = y - velocity.y;
  const change = Math.hypot(changeX, changeY);
  const part = change > most ? most / change : 1;
  velocity.x += changeX * part;
  velocity.y += changeY * part;
};

/** Lands a blow, unless the dash of the one it meets was there first. */
export const strikeRinger = (
  emit: SystemContext["emit"],
  target: RingerEntity,
  blow: {
    by: PlayerId | null;
    with: "mallet" | "seed" | "bell";
    toward: Vec2;
    damage: number;
    push: number;
    hold: number;
    stagger: number;
  },
): boolean => {
  const { ringer, body } = target;
  if (ringer.act === "out") return false;
  if (ringer.act === "dash") {
    if (!ringer.landed) emit(Slipped, { at: body.position, who: target.owner });
    ringer.landed = true;
    return false;
  }
  if (ringer.hurt < seconds(ROUND.mercy)) return false;
  ringer.health = Math.max(0, ringer.health - blow.damage);
  begin(ringer, ringer.health === 0 ? "out" : "stagger", blow.hold);
  freeze(ringer, blow.hold);
  ringer.hurt = -seconds(blow.hold);
  const push = ringer.health === 0 ? blow.push * 1.35 : blow.push;
  body.velocity.x = blow.toward.x * push;
  body.velocity.y = blow.toward.y * push;
  ringer.staggeredFor = blow.stagger;
  emit(Hurt, {
    at: body.position,
    toward: blow.toward,
    who: target.owner,
    by: blow.by,
    with: blow.with,
    left: ringer.health,
  });
  return true;
};

/** What a ringer does with the controls: turn, run, dash, swing, sow. */
export const act = system(
  "act",
  [Body, Ringer],
  ({ self, world, input, emit, dt }) => {
    const { body, ringer, owner } = self;
    const { move, aim, strike, dash, seed } = input(controls);
    const { phase } = world.facts(Round);
    const wanted = dash ? "dash" : strike ? "strike" : seed ? "seed" : null;
    if (wanted) {
      ringer.wants = wanted;
      ringer.wanted = 0;
    } else if (ringer.wanted > seconds(RINGER.patience))
      ringer.wants = "nothing";

    const awake = phase !== "ready" && ringer.act !== "out";
    if (awake && ringer.act !== "strike" && Math.hypot(aim.x, aim.y) > 0.1)
      ringer.facing = Math.atan2(aim.y, aim.x);
    if (isFrozen(ringer)) return;

    const age = Math.round(actAge(ringer));
    if (ringer.act === "dash" && age >= DASH.steps) {
      body.velocity.x = ringer.heading.x * DASH.after;
      body.velocity.y = ringer.heading.y * DASH.after;
      ringer.act = "free";
    } else if (
      (ringer.act === "strike" && age >= STRIKE.steps) ||
      (ringer.act === "stagger" && age >= ringer.staggeredFor)
    )
      ringer.act = "free";

    const pushing = Math.hypot(move.x, move.y);
    const strength = Math.min(1, pushing);
    const ahead = {
      x: Math.cos(ringer.facing),
      y: Math.sin(ringer.facing),
    };
    const free = awake && ringer.act === "free";
    const loose = awake && ringer.act === "strike" && age >= STRIKE.loose;
    if (
      ringer.wants === "dash" &&
      (free || loose) &&
      ringer.dashed >= seconds(DASH.rest)
    ) {
      begin(ringer, "dash");
      ringer.heading =
        pushing > 0.1
          ? { x: move.x / pushing, y: move.y / pushing }
          : { x: ahead.x, y: ahead.y };
      ringer.dashed = 0;
      emit(Dashed, {
        at: body.position,
        toward: ringer.heading,
        by: owner,
      });
    } else if (ringer.wants === "strike" && free) {
      begin(ringer, "strike");
      ringer.heading = ahead;
      body.velocity.x = body.velocity.x * 0.5 + ahead.x * STRIKE.lunge;
      body.velocity.y = body.velocity.y * 0.5 + ahead.y * STRIKE.lunge;
      emit(Swung, { at: body.position, toward: ahead, by: owner });
    } else if (
      ringer.wants === "seed" &&
      free &&
      ringer.sown >= seconds(SEED.rest)
    ) {
      ringer.wants = "nothing";
      ringer.sown = 0;
      const reach = RINGER.radius + SEED.radius;
      const at = {
        x: body.position.x + ahead.x * reach,
        y: body.position.y + ahead.y * reach,
      };
      world.spawn(SeedBody, {
        owner,
        body: {
          position: at,
          velocity: { x: ahead.x * SEED.speed, y: ahead.y * SEED.speed },
        },
        seed: { flying: 0 },
      });
      body.velocity.x -= ahead.x * SEED.recoil;
      body.velocity.y -= ahead.y * SEED.recoil;
      emit(Sown, { at, toward: ahead, by: owner });
    }

    if (ringer.act === "dash") {
      body.velocity.x = ringer.heading.x * DASH.speed;
      body.velocity.y = ringer.heading.y * DASH.speed;
    } else if (ringer.act === "stagger" || ringer.act === "out")
      slowed(
        body.velocity,
        Math.hypot(body.velocity.x, body.velocity.y) * RINGER.drag * dt + dt,
      );
    else {
      const pace =
        RINGER.speed *
        (awake ? strength : 0) *
        (ringer.act === "strike" ? STRIKE.walk : 1);
      const x = pushing > 0 ? (move.x / pushing) * pace : 0;
      const y = pushing > 0 ? (move.y / pushing) * pace : 0;
      const gaining =
        x * body.velocity.x + y * body.velocity.y >= 0 && pace > 0;
      toward(
        body.velocity,
        x,
        y,
        (gaining ? RINGER.quicken : RINGER.brake) *
          (ringer.act === "strike" ? 0.35 : 1) *
          dt,
      );
    }

    body.position.x += body.velocity.x * dt;
    body.position.y += body.velocity.y * dt;
    keepOnField(body.position, body.velocity, RINGER.radius, 0);
  },
);

/** Bodies lean on the bell and on each other. */
export const lean = system(
  "lean",
  [Body, Ringer],
  ({ self, world, emit, dt }) => {
    const { body, ringer } = self;
    if (ringer.act === "out" || isFrozen(ringer)) return;
    for (const other of world.each(Body, Ringer)) {
      if (other.id === self.id || other.ringer.act === "out") continue;
      if (ringer.act === "dash" || other.ringer.act === "dash") continue;
      const x = body.position.x - other.body.position.x;
      const y = body.position.y - other.body.position.y;
      const distance = Math.hypot(x, y) || 1e-6;
      const depth = RINGER.radius * 2 - distance;
      if (depth <= 0) continue;
      body.position.x += (x / distance) * depth * 0.5;
      body.position.y += (y / distance) * depth * 0.5;
    }
    for (const bell of world.each(Body, Bell)) {
      if (bell.bell.litBy !== null || bell.bell.height > 1) continue;
      const x = bell.body.position.x - body.position.x;
      const y = bell.body.position.y - body.position.y;
      const distance = Math.hypot(x, y) || 1e-6;
      const depth = RINGER.radius + BELL.radius - distance;
      if (depth <= 0) continue;
      const way = { x: x / distance, y: y / distance };
      const own = body.velocity.x * way.x + body.velocity.y * way.y;
      const its = bell.body.velocity.x * way.x + bell.body.velocity.y * way.y;
      // Whoever walks into it is stopped at once. Where it lands on somebody,
      // or goes dark around its owner, it makes them room without a jump.
      const moved = Math.min(depth, Math.max(BELL.makesRoom, own) * dt);
      body.position.x -= way.x * moved;
      body.position.y -= way.y * moved;
      if (own <= its) continue;
      if (ringer.act === "dash") {
        const given = Math.max(0, DASH.shove - its);
        bell.body.velocity.x += way.x * given;
        bell.body.velocity.y += way.y * given;
        ringer.act = "free";
        body.velocity.x -= way.x * own * 1.15;
        body.velocity.y -= way.y * own * 1.15;
        emit(Rang, {
          at: { x: x / 2 + body.position.x, y: y / 2 + body.position.y },
          toward: way,
          speed: given,
          against: "body",
        });
        continue;
      }
      const given = Math.max(
        0,
        Math.min(BELL.shove * dt, own * BELL.leanSpeed - its),
      );
      bell.body.velocity.x += way.x * given;
      bell.body.velocity.y += way.y * given;
      body.velocity.x -= way.x * (own - Math.max(0, its));
      body.velocity.y -= way.y * (own - Math.max(0, its));
    }
  },
);

const inSwing = (
  { body, ringer }: RingerEntity,
  at: { readonly x: number; readonly y: number },
  radius: number,
) => {
  const x = at.x - body.position.x;
  const y = at.y - body.position.y;
  const distance = Math.hypot(x, y);
  if (distance > STRIKE.reach + radius) return false;
  // Whatever stands against the ringer is met whichever way it lies.
  if (distance < RINGER.radius + radius * 0.5) return true;
  const { heading } = ringer;
  const off = Math.abs(
    Math.atan2(heading.x * y - heading.y * x, heading.x * x + heading.y * y),
  );
  return off - Math.asin(Math.min(1, radius / distance)) < STRIKE.arc;
};

/** The mallet meets ringers, seeds and the bell. */
export const strike = system(
  "strike",
  [Body, Ringer],
  ({ self, world, seen, emit }) => {
    const { ringer, owner } = self;
    if (ringer.act !== "strike" || ringer.landed || isFrozen(ringer)) return;
    const age = Math.round(actAge(ringer));
    if (age < STRIKE.from || age > STRIKE.to) return;
    const { heading } = ringer;
    let hold = 0;

    for (const { id, body } of seen.each(Body, Ringer)) {
      if (id === self.id || !inSwing(self, body.position, RINGER.radius))
        continue;
      const target = world.get(id, Body, Ringer);
      if (
        target &&
        strikeRinger(emit, target, {
          by: owner,
          with: "mallet",
          toward: heading,
          damage: STRIKE.damage,
          push: STRIKE.push,
          hold: STRIKE.hold,
          stagger: STRIKE.stagger,
        })
      )
        hold = Math.max(hold, STRIKE.hold);
    }

    for (const { id, body, owner: sower } of seen.each(Body, Seed)) {
      if (sower === owner || !inSwing(self, body.position, SEED.radius))
        continue;
      world.remove(id);
      emit(Burst, { at: body.position, by: sower });
    }

    for (const { id, body } of seen.each(Body, Bell)) {
      const target = world.get(id, Body, Bell);
      if (!target) continue;
      if (
        target.bell.height > 1.5 ||
        !inSwing(self, body.position, BELL.radius)
      )
        continue;
      const { velocity } = target.body;
      const incoming = Math.hypot(velocity.x, velocity.y);
      target.bell.rally += 1;
      const speed = Math.min(
        BELL.fastest,
        BELL.smash +
          incoming * BELL.returned +
          (target.bell.rally - 1) * BELL.rally,
      );
      velocity.x = heading.x * speed;
      velocity.y = heading.y * speed;
      target.bell.litBy = owner;
      const held = 3 + Math.round(speed / 5);
      target.bell.frozenFor = held;
      target.bell.struck = 0;
      hold = Math.max(hold, held);
      emit(Smashed, {
        at: target.body.position,
        toward: heading,
        speed,
        rally: target.bell.rally,
        by: owner,
      });
    }

    if (hold === 0) return;
    ringer.landed = true;
    freeze(ringer, hold);
  },
);

export const mayHurt = (by: PlayerId | null, target: Entity) =>
  by !== null && target.owner !== by;
