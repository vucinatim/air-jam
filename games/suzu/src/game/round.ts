import { rule } from "@air-jam/engine";
import { SEATS } from "./garden";
import { BELL, RINGER, ROUND } from "./tuning";
import { Bell, BellBody, Body, Ringer, RingerBody, Round, Seed } from "./world";

/** Everybody seated has a ringer, and nobody else does. */
export const seat = rule("seat", ({ world }) => {
  for (const { id } of world.players) {
    if (world.each(Ringer).some(({ owner }) => owner === id)) continue;
    const at = SEATS[(id - 1) % SEATS.length];
    world.spawn(RingerBody, {
      owner: id,
      body: { position: at },
      ringer: { facing: Math.atan2(-at.y, -at.x) },
    });
  }
  for (const ringer of world.each(Ringer))
    if (!world.player(ringer.owner)) world.remove(ringer);
});

/** Opens a round, sees who is left standing, and opens the next. */
export const referee = rule("referee", ({ world, tick }) => {
  const round = world.facts(Round);
  const ringers = world.each(Body, Ringer);
  const age = tick - round.since;
  const enter = (phase: typeof round.phase) => {
    round.phase = phase;
    round.since = tick;
  };
  const dropBell = () =>
    world.spawn(BellBody, { bell: { height: BELL.dropHeight } });
  const open = () => {
    for (const thing of [...world.each(Bell), ...world.each(Seed)])
      world.remove(thing);
    for (const { id, body, ringer, owner } of ringers) {
      const at = SEATS[((owner ?? 1) - 1) % SEATS.length];
      body.position = at;
      body.velocity = { x: 0, y: 0 };
      ringer.act = "free";
      ringer.health = RINGER.health;
      ringer.facing = Math.atan2(-at.y, -at.x);
      ringer.wants = "nothing";
      ringer.dashAt = 0;
      ringer.seedAt = 0;
      ringer.heldUntil = 0;
      ringer.safeUntil = 0;
      world.teleported(id);
    }
    round.number += 1;
    round.winner = null;
    enter("ready");
  };

  if (ringers.length < 2) {
    if (round.phase !== "practice") enter("practice");
    if (world.each(Bell).length === 0) dropBell();
    return;
  }
  switch (round.phase) {
    case "practice":
      for (const { ringer } of ringers) ringer.wins = 0;
      round.number = 0;
      return open();
    case "ready":
      if (age === ROUND.drop) dropBell();
      if (age >= ROUND.ready) enter("fight");
      return;
    case "fight": {
      const standing = ringers.filter(({ ringer }) => ringer.act !== "out");
      if (standing.length > 1) return;
      const [last] = standing;
      if (last) {
        last.ringer.wins += 1;
        round.winner = last.owner;
      }
      return enter(
        last && last.ringer.wins >= ROUND.wins ? "won" : "over",
      );
    }
    case "over":
      if (age >= ROUND.over) open();
      return;
    case "won":
      if (age < ROUND.won) return;
      for (const { ringer } of ringers) ringer.wins = 0;
      round.number = 0;
      return open();
  }
});
