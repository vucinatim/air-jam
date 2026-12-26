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
export const sharedChance = (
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

const SECRET_FORMAT = /^[0-9a-f]{64}$/;

const keyOf = (secret: string): readonly number[] => {
  if (!SECRET_FORMAT.test(secret))
    throw new Error(
      "A match's secret is 32 random bytes in hexadecimal, drawn fresh for the match.",
    );
  return Array.from({ length: 8 }, (_, index) =>
    Number.parseInt(secret.slice(index * 8, index * 8 + 8), 16),
  );
};

const rotate = (value: number, by: number): number =>
  (value << by) | (value >>> (32 - by));

const chachaBlock = (input: Int32Array): Int32Array => {
  const state = input.slice();
  const quarter = (a: number, b: number, c: number, d: number) => {
    state[a] += state[b];
    state[d] = rotate(state[d] ^ state[a], 16);
    state[c] += state[d];
    state[b] = rotate(state[b] ^ state[c], 12);
    state[a] += state[b];
    state[d] = rotate(state[d] ^ state[a], 8);
    state[c] += state[d];
    state[b] = rotate(state[b] ^ state[c], 7);
  };
  for (let round = 0; round < 10; round += 1) {
    quarter(0, 4, 8, 12);
    quarter(1, 5, 9, 13);
    quarter(2, 6, 10, 14);
    quarter(3, 7, 11, 15);
    quarter(0, 5, 10, 15);
    quarter(1, 6, 11, 12);
    quarter(2, 7, 8, 13);
    quarter(3, 4, 9, 14);
  }
  for (let index = 0; index < 16; index += 1) state[index] += input[index];
  return state;
};

/**
 * Chance no player can work out from what they saw of it: the ChaCha20 stream
 * of the match's secret at one place. A short seed would fall to trying them all.
 */
export const secretChance = (
  secret: string,
  tick: number,
  place: number,
): (() => number) => {
  const input = Int32Array.of(
    0x61707865,
    0x3320646e,
    0x79622d32,
    0x6b206574,
    ...keyOf(secret),
    0,
    tick,
    place,
    0,
  );
  let block: Int32Array | null = null;
  let next = 16;
  return () => {
    if (!block || next === 16) {
      block = chachaBlock(input);
      input[12] += 1;
      next = 0;
    }
    const value = block[next] >>> 0;
    next += 1;
    return value / 4294967296;
  };
};
