import {
  angle,
  button,
  command,
  component,
  defineAirJamInput,
  event,
  facts,
  flag,
  float,
  int,
  oneOf,
  player,
  position2,
  prefab,
  refuse,
  stick,
  stopwatch,
  vec2,
} from "@air-jam/engine";
import { z } from "zod";
import { RINGER } from "./tuning";

export const controls = defineAirJamInput({
  move: stick(),
  aim: stick(),
  strike: button("pressed"),
  dash: button("pressed"),
  seed: button("pressed"),
});

export const Body = component("body", {
  position: position2(),
  velocity: vec2(),
});

export const Ringer = component("ringer", {
  /** Which side of the garden is theirs, and with it their colour. */
  place: int(),
  facing: angle(),
  act: oneOf("free", "dash", "strike", "stagger", "out"),
  /** Runs from the start of the act. */
  acting: stopwatch(),
  /** Which way the act goes: where a dash or a swing was sent. */
  heading: vec2(1, 0),
  /** Whether this swing has met something. */
  landed: flag(),
  /** Runs from the last blow given or taken, which freezes both for some steps. */
  struck: stopwatch(),
  frozenFor: int(),
  /** How many steps old the act was when it froze. */
  frozenAt: int(),
  staggeredFor: int(),
  /** Runs from the end of the last freeze that hurt. */
  hurt: stopwatch(),
  wants: oneOf("nothing", "strike", "dash", "seed"),
  wanted: stopwatch(),
  dashed: stopwatch(),
  sown: stopwatch(),
  health: int(RINGER.health),
  wins: int(),
  /** Whether their garden is drawn and they can see what happens. */
  ready: flag(),
  /** Whether their connection is too slow just now to play well. */
  slowLine: flag(),
});

export const Bell = component("bell", {
  height: float(),
  falling: float(),
  /** Whose bell it is: it hurts everybody else. */
  litBy: player(),
  /** Smashes in a row without going dark. */
  rally: int(),
  struck: stopwatch(),
  frozenFor: int(),
});

export const Seed = component("seed", { flying: stopwatch() });

export const Round = facts("round", {
  phase: oneOf("practice", "ready", "fight", "over", "won"),
  entered: stopwatch(),
  number: int(),
  winner: player(),
});

/** Said once by each player when they can see the garden; no round opens before that. */
export const ready = command("ready", {
  accepts: z.object({}),
  from: "anyone",
  run: ({ world, from }) => {
    const mine = world.each(Ringer).find(({ owner }) => owner === from);
    if (!mine) return refuse("The garden is still being laid out.");
    mine.ringer.ready = true;
  },
});

/** Each player says how their own line is, so both can see whose it is. */
export const line = command("line", {
  accepts: z.object({ slow: z.boolean() }),
  from: "anyone",
  run: ({ world, from, payload }) => {
    const mine = world.each(Ringer).find(({ owner }) => owner === from);
    if (!mine) return refuse("The garden is still being laid out.");
    mine.ringer.slowLine = payload.slow;
  },
});

export const RingerBody = prefab("ringer", [Body, Ringer]);
export const BellBody = prefab("bell", [Body, Bell]);
export const SeedBody = prefab("seed", [Body, Seed]);

export const Dashed = event("dashed", {
  at: vec2(),
  toward: vec2(),
  by: player(),
});
export const Swung = event("swung", {
  at: vec2(),
  toward: vec2(),
  by: player(),
});
export const Sown = event("sown", {
  at: vec2(),
  toward: vec2(),
  by: player(),
});
/** A seed ended against something. */
export const Burst = event("burst", { at: vec2(), by: player() });
export const Hurt = event("hurt", {
  at: vec2(),
  toward: vec2(),
  who: player(),
  by: player(),
  with: oneOf("mallet", "seed", "bell"),
  left: int(),
});
/** A blow that would have landed, had the dash not been there first. */
export const Slipped = event("slipped", { at: vec2(), who: player() });
export const Smashed = event("smashed", {
  at: vec2(),
  toward: vec2(),
  speed: float(),
  rally: int(),
  by: player(),
});
/** The bell met a wall, a stone or a body. */
export const Rang = event("rang", {
  at: vec2(),
  toward: vec2(),
  speed: float(),
  against: oneOf("edge", "body", "ground"),
});
