import type { Vec2 } from "@air-jam/engine";

/** The raked field, a rectangle with round corners, centred on the origin. */
export const FIELD = { halfWidth: 9.6, halfDepth: 5.5, corner: 2.3 };

/** The garden's stones. Everything bounces off them. */
export const STONES = [
  { x: -4.3, y: -2.2, radius: 0.85 },
  { x: 4.3, y: 2.2, radius: 0.85 },
] as const;

/** Where a round finds each ringer, by their place. */
export const SEATS: readonly Vec2[] = [
  { x: -6.2, y: 0.8 },
  { x: 6.2, y: -0.8 },
  { x: 0, y: -4 },
  { x: 0, y: 4 },
];

/** How far a point lies outside the field (negative inside) and the way out. */
export const edgeAt = ({ x, y }: Vec2) => {
  const alongX = Math.abs(x) - (FIELD.halfWidth - FIELD.corner);
  const alongY = Math.abs(y) - (FIELD.halfDepth - FIELD.corner);
  const signX = x < 0 ? -1 : 1;
  const signY = y < 0 ? -1 : 1;
  if (alongX > 0 && alongY > 0) {
    const length = Math.hypot(alongX, alongY);
    return {
      outside: length - FIELD.corner,
      out: { x: (signX * alongX) / length, y: (signY * alongY) / length },
    };
  }
  return alongX - alongY > 0
    ? { outside: alongX - FIELD.corner, out: { x: signX, y: 0 } }
    : { outside: alongY - FIELD.corner, out: { x: 0, y: signY } };
};

/**
 * Keeps a round thing on the field and off the stones. Returns how hard it
 * met one of them, 0 when it did not, with the way it was turned.
 */
export const keepOnField = (
  position: Vec2,
  velocity: Vec2,
  radius: number,
  bounce: number,
): { speed: number; back: Vec2 } => {
  let hardest = { speed: 0, back: { x: 0, y: 0 } };
  const turn = (back: Vec2, depth: number) => {
    position.x += back.x * depth;
    position.y += back.y * depth;
    const into = -(velocity.x * back.x + velocity.y * back.y);
    if (into <= 0) return;
    velocity.x += back.x * into * (1 + bounce);
    velocity.y += back.y * into * (1 + bounce);
    if (into > hardest.speed) hardest = { speed: into, back };
  };
  for (const stone of STONES) {
    const x = position.x - stone.x;
    const y = position.y - stone.y;
    const distance = Math.hypot(x, y) || 1e-6;
    const depth = stone.radius + radius - distance;
    if (depth > 0) turn({ x: x / distance, y: y / distance }, depth);
  }
  const { outside, out } = edgeAt(position);
  if (outside + radius > 0) turn({ x: -out.x, y: -out.y }, outside + radius);
  return hardest;
};
