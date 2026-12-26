import type { EntityId } from "../fields";
import type { World } from "../world";

/** Of the fastest seen, how much is still believed one snapshot later. */
const FADES = 0.985;
/** Slower than this a step, in the game's own unit, is standing still. */
const STILL = 1e-4;

export const distance = (
  one: readonly number[],
  other: readonly number[],
): number =>
  Math.hypot(...one.map((value, axis) => value - (other[axis] ?? 0)));

/** How fast each entity has lately been able to move, a step, from snapshots. */
export class Speeds {
  private readonly fastest = new Map<EntityId, number>();

  /** Compares two snapshots, one after the other. */
  watch(before: World, after: World): void {
    const steps = after.tick - before.tick;
    if (steps <= 0) return;
    for (const id of this.fastest.keys())
      if (after.slotOf(id) === undefined) this.fastest.delete(id);
    for (const slot of after.living()) {
      const id = after.ids.array[slot];
      const old = before.slotOf(id);
      const from = old === undefined ? null : before.placeOf(old);
      const to = after.placeOf(slot);
      if (!from || !to) continue;
      const jumped = before.jumps.array[old!] !== after.jumps.array[slot];
      const speed = jumped ? 0 : distance(from, to) / steps;
      const known = (this.fastest.get(id) ?? 0) * FADES ** (steps / 2);
      this.fastest.set(id, Math.max(speed, known));
    }
  }

  of(id: EntityId): number {
    const speed = this.fastest.get(id) ?? 0;
    return speed > STILL ? speed : 0;
  }
}
