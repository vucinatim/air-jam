import {
  angle,
  button,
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
  stick,
  stopwatch,
  vec2,
} from "@air-jam/engine";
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
  staggeredFor: int(),
  /** Runs from the end of the last freeze that hurt. */
  hurt: stopwatch(),
  wants: oneOf("nothing", "strike", "dash", "seed"),
  wanted: stopwatch(),
  dashed: stopwatch(),
  sown: stopwatch(),
  health: int(RINGER.health),
  wins: int(),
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
