import { rule } from "@air-jam/engine";
import { SEATS } from "./garden";
import { BELL, RINGER, ROUND, STEPS_PER_SECOND } from "./tuning";
import { Bell, BellBody, Body, Ringer, RingerBody, Round, Seed } from "./world";

/** Everybody seated has a ringer, and nobody else does. */
export const seat = rule("seat", ({ world }) => {
  for (const ringer of world.each(Ringer))
    if (!world.player(ringer.owner)) world.remove(ringer);
  for (const { id } of world.players) {
    const ringers = world.each(Ringer);
    if (ringers.some(({ owner }) => owner === id)) continue;
    // Not from the player's number: whoever comes after somebody left gets a new one.
    const place = SEATS.findIndex(
      (_, free) => !ringers.some(({ ringer }) => ringer.place === free),
    );
    if (place < 0) continue;
    const at = SEATS[place];
    world.spawn(RingerBody, {
      owner: id,
      body: { position: at },
      ringer: { place, facing: Math.atan2(-at.y, -at.x) },
    });
  }
});

/** Opens a round, sees who is left standing, and opens the next. */
export const referee = rule("referee", ({ world }) => {
  const round = world.facts(Round);
  const ringers = world.each(Body, Ringer);
  const age = Math.round(round.entered * STEPS_PER_SECOND);
  const enter = (phase: typeof round.phase) => {
    round.phase = phase;
    round.entered = 0;
  };
  const dropBell = () =>
    world.spawn(BellBody, { bell: { height: BELL.dropHeight } });
  const open = () => {
    for (const thing of [...world.each(Bell), ...world.each(Seed)])
      world.remove(thing);
    for (const { id, body, ringer } of ringers) {
      const at = SEATS[ringer.place];
      body.position = at;
      body.velocity = { x: 0, y: 0 };
      ringer.act = "free";
      ringer.health = RINGER.health;
      ringer.facing = Math.atan2(-at.y, -at.x);
      ringer.wants = "nothing";
      ringer.dashed = Infinity;
      ringer.sown = Infinity;
      ringer.struck = Infinity;
      ringer.hurt = Infinity;
      world.teleported(id);
    }
    round.number += 1;
    round.winner = null;
    enter("ready");
  };

  if (
    ringers.length < 2 ||
    (round.phase === "practice" &&
      ringers.some(({ owner }) => !world.player(owner)?.ready))
  ) {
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
      return enter(last && last.ringer.wins >= ROUND.wins ? "won" : "over");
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
