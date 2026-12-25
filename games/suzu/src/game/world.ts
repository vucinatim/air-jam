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
  /** The step this was last moved in: a picture holds bodies from several moments. */
  moment: float(),
});

export const Ringer = component("ringer", {
  facing: angle(),
  act: oneOf("free", "dash", "strike", "stagger", "out"),
  /** The step the act began at; a freeze moves it on. */
  since: int(),
  /** Which way the act goes: where a dash or a swing was sent. */
  heading: vec2(1, 0),
  /** Whether this swing has met something. */
  landed: flag(),
  /** Frozen by a blow until this step. */
  heldUntil: int(),
  staggeredFor: int(),
  safeUntil: int(),
  wants: oneOf("nothing", "strike", "dash", "seed"),
  wantedAt: int(),
  dashAt: int(),
  seedAt: int(),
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
  heldUntil: int(),
});

export const Seed = component("seed", { until: int() });

export const Round = facts("round", {
  phase: oneOf("practice", "ready", "fight", "over", "won"),
  since: int(),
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
