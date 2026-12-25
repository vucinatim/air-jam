import { z } from "zod";
import {
  button,
  command,
  component,
  defineAirJamInput,
  defineGame,
  event,
  facts,
  float,
  int,
  oneOf,
  plain,
  position2,
  prefab,
  refuse,
  rule,
  stick,
  system,
  vec2,
} from "../src/index";

const FIELD = 10;
const SPEED = 5;

export const controls = defineAirJamInput({
  move: stick(),
  hit: button("pressed"),
});

export const Body = component("body", {
  position: position2(),
  velocity: vec2(),
});
export const Fighter = component("fighter", {
  health: int(3),
  team: oneOf("none", "red", "blue"),
  rest: float(),
});
export const Hand = component(
  "hand",
  { cards: plain(z.array(z.string()), []) },
  { knownTo: "owner" },
);
export const Match = facts("match", {
  phase: oneOf("lobby", "playing", "ended"),
});
export const Deck = facts(
  "deck",
  { cards: plain(z.array(z.string()), ["ace", "king", "queen", "jack"]) },
  { knownTo: "authority" },
);

export const Hero = prefab("hero", [Body, Fighter, Hand]);
export const Hit = event("hit", { at: vec2(), left: int() });

const seat = rule("seat", ({ world, random }) => {
  for (const { id } of world.players) {
    if (world.each(Fighter).some(({ owner }) => owner === id)) continue;
    const deck = world.facts(Deck);
    const card = deck.cards[Math.floor(random() * deck.cards.length)];
    deck.cards = deck.cards.filter((other) => other !== card);
    world.spawn(Hero, {
      owner: id,
      body: { position: { x: id * 2, y: 0 } },
      hand: { cards: [card] },
    });
  }
  for (const fighter of world.each(Fighter))
    if (!world.player(fighter.owner)) world.remove(fighter);
});

const move = system("move", [Body], ({ self, input, dt }) => {
  const { move } = input(controls);
  const { position, velocity } = self.body;
  velocity.x = move.x * SPEED;
  velocity.y = move.y * SPEED;
  position.x = Math.max(-FIELD, Math.min(FIELD, position.x + velocity.x * dt));
  position.y += velocity.y * dt;
});

const hit = system(
  "hit",
  [Body, Fighter],
  ({ self, world, seen, input, emit, dt }) => {
    self.fighter.rest = Math.max(0, self.fighter.rest - dt);
    if (!input(controls).hit || self.fighter.rest > 0) return;
    self.fighter.rest = 0.5;
    for (const { id, body } of seen.each(Body, Fighter)) {
      if (id === self.id) continue;
      const { x, y } = self.body.position;
      if (Math.hypot(body.position.x - x, body.position.y - y) > 3) continue;
      const target = world.get(id, Fighter);
      if (!target) continue;
      target.fighter.health -= 1;
      emit(Hit, { at: body.position, left: target.fighter.health });
      if (target.fighter.health === 0) world.remove(target);
    }
  },
);

const finish = rule("finish", ({ world }) => {
  const match = world.facts(Match);
  if (match.phase === "playing" && world.each(Fighter).length < 2)
    match.phase = "ended";
});

export const joinTeam = command("join-team", {
  accepts: z.object({ team: z.enum(["red", "blue"]) }),
  from: "anyone",
  run: ({ world, from, payload }) => {
    const mine = world.each(Fighter).find(({ owner }) => owner === from);
    if (!mine) return refuse("You are not in the arena.");
    mine.fighter.team = payload.team;
    const size = world
      .each(Fighter)
      .filter(({ fighter }) => fighter.team === payload.team).length;
    if (size > 1) return refuse("That team is full.");
  },
});

export const start = command("start", {
  accepts: z.object({}),
  from: "leader",
  run: ({ world }) => {
    world.facts(Match).phase = "playing";
  },
});

export const arena = defineGame({
  name: "arena",
  input: controls,
  world: [Body, Fighter, Hand, Match, Deck],
  prefabs: [Hero],
  systems: [seat, move, hit, finish],
  commands: [joinTeam, start],
  events: [Hit],
});

// Secrets cannot be read where a player's own machine runs the code.
system("peek", [Fighter], ({ world }) => {
  // @ts-expect-error the deck is known only to the authority
  world.facts(Deck);
});
