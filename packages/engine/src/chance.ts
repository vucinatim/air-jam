const scramble = (value: number): number => {
  let mixed = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return (mixed ^ (mixed >>> 16)) >>> 0;
};

/**
 * Chance named by where it is drawn, not by what was drawn before: the same
 * seed and place give the same numbers, whatever else ran in between. That is
 * how a player's machine, which runs only part of a step, draws the same.
 */
export const chanceAt = (
  seed: number,
  ...place: readonly number[]
): (() => number) => {
  let state = seed >>> 0;
  for (const part of place)
    state = scramble((Math.imul(state, 0x9e3779b1) + part) >>> 0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};
