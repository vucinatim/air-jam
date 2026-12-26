/** Every number that decides how Suzu feels. Metres and seconds; `steps` count sixtieths of a second. */
export const STEPS_PER_SECOND = 60;
export const steps = (seconds: number) =>
  Math.round(seconds * STEPS_PER_SECOND);
export const seconds = (count: number) => count / STEPS_PER_SECOND;

export const RINGER = {
  radius: 0.5,
  health: 5,
  speed: 8.4,
  /** Reaches full speed in about five steps and stops in four. */
  quicken: 105,
  brake: 130,
  /** How fast a push fades while a ringer is thrown. */
  drag: 7.5,
  /** How long an early press waits for its moment. */
  patience: steps(0.13),
};

export const DASH = {
  steps: steps(0.15),
  speed: 27,
  /** Speed left at its end, which running then takes over. */
  after: 10,
  /** From one dash to the next. */
  rest: steps(0.77),
  shove: 7.5,
};

export const STRIKE = {
  steps: steps(0.27),
  /** Between these steps the mallet can meet something. */
  from: 3,
  to: 8,
  /** After this a dash may cut the swing short. */
  loose: 9,
  reach: 1.75,
  /** Half the width of the swing, in radians. */
  arc: 1.3,
  lunge: 5.5,
  walk: 0.4,
  damage: 1,
  push: 15,
  hold: 5,
  stagger: steps(0.26),
};

export const SEED = {
  radius: 0.26,
  speed: 10.5,
  life: steps(2.2),
  rest: steps(1.1),
  damage: 1,
  push: 8,
  hold: 3,
  recoil: 3.5,
  nudge: 3.2,
  stagger: steps(0.16),
};

export const BELL = {
  radius: 0.8,
  /** Speed a smash gives a resting bell, and what the bell brings to it. */
  smash: 17,
  returned: 0.42,
  rally: 1.6,
  fastest: 38,
  /** Below this speed a lit bell goes dark and hurts nobody. */
  lit: 7.5,
  bounce: 0.88,
  drag: 0.42,
  friction: 1.7,
  damage: 2,
  push: 21,
  stagger: steps(0.4),
  /** How hard a body can lean on it. */
  shove: 15,
  leanSpeed: 0.62,
  /** How fast it moves somebody aside whom it came to lie on. */
  makesRoom: 8,
  gravity: 60,
  dropHeight: 15,
};

export const ROUND = {
  ready: steps(1.5),
  /** The bell starts falling so that it lands as the round opens. */
  drop: steps(1.5 - Math.sqrt((2 * 15) / 60)),
  over: steps(2.6),
  won: steps(5),
  wins: 3,
  mercy: steps(0.45),
};

/** Where a served match listens, beside the page. */
export const MATCH_PORT = 4874;
