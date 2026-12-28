import type { EntityId } from "../fields";
import type { Game } from "../game";
import type { Column } from "../rows";
import { World } from "../world";
import { distance } from "./speeds";

interface Offset {
  /** The jump count it belongs to; an entity that jumped starts clean. */
  readonly jumps: number;
  readonly parts: Float32Array;
  /** Change of each part a millisecond. */
  readonly speeds: Float32Array;
  settleMs: number;
}

export interface Bend {
  /** Milliseconds between a picture's `earlier` and `now`. */
  readonly apartMs: number;
  /** How quickly the picture lets go of a small mistake: nearly all of it in four of these. */
  readonly settleMs: number;
  /** The fastest an entity was lately seen to move, a millisecond; 0 when unknown. */
  readonly speedOf: (id: EntityId) => number;
}

/** A picture of one moment and of a little before, so its motion is known too. */
export interface MovingPicture {
  readonly now: World;
  readonly earlier: World;
}

/** The longest a mistake takes to bend right, as so many times a small one's time. */
const LONGEST_SETTLE = 5;
/** Bending may add this share of the fastest an entity was seen to move. */
const BEND_SPEED = 0.6;
const TURN = Math.PI * 2;

/**
 * The difference between what the screen last showed and what is now known to
 * be right, let go of smoothly: the world is corrected at once and the
 * picture softly. It keeps the motion on the screen too, so a corrected
 * entity bends towards where it belongs rather than kinking.
 */
export class Offsets {
  private readonly offsets = new Map<EntityId, Offset>();
  private readonly count: number;

  constructor(game: Game) {
    this.count = glides(new World(game)).length;
  }

  /** The picture of one moment changed. */
  add(
    before: MovingPicture,
    after: MovingPicture,
    { apartMs, settleMs, speedOf }: Bend,
  ): void {
    const [old, oldEarlier, fresh, freshEarlier] = [
      before.now,
      before.earlier,
      after.now,
      after.earlier,
    ].map(glides);
    const same = after.now.sameAs(before.now);
    const sameEarlier = after.earlier.sameAs(before.earlier);
    for (const slot of after.now.living()) {
      const id = after.now.ids.array[slot];
      if (
        same[slot] === 1 &&
        sameEarlier[slot] === 1 &&
        after.earlier.ids.array[slot] === id
      )
        continue;
      const jumps = after.now.jumps.array[slot];
      const oldSlot = before.now.slotOf(id);
      if (oldSlot === undefined || before.now.jumps.array[oldSlot] !== jumps)
        continue;
      const oldEarlierSlot = before.earlier.slotOf(id);
      const earlierSlot = after.earlier.slotOf(id);
      const offset = this.offsets.get(id) ?? {
        jumps,
        parts: new Float32Array(this.count),
        speeds: new Float32Array(this.count),
        settleMs,
      };
      let differs = false;
      fresh.forEach((column, index) => {
        const apart = (one: number, other: number) =>
          column.blend === "turn"
            ? one - other - TURN * Math.round((one - other) / TURN)
            : one - other;
        const was = old[index].array[oldSlot];
        const is = column.array[slot];
        const difference = apart(was, is);
        offset.parts[index] += difference;
        if (oldEarlierSlot !== undefined && earlierSlot !== undefined) {
          const moved = apart(was, oldEarlier[index].array[oldEarlierSlot]);
          const moves = apart(is, freshEarlier[index].array[earlierSlot]);
          offset.speeds[index] += (moved - moves) / apartMs;
          differs ||= moved !== moves;
        }
        differs ||= difference !== 0;
      });
      if (!differs) continue;
      this.offsets.set(id, offset);
      // A large mistake bends for longer, or it would race across the screen.
      const from = before.now.placeOf(oldSlot);
      const to = after.now.placeOf(slot);
      const speed = speedOf(id) * BEND_SPEED;
      const gap = from && to ? distance(from, to) : 0;
      // The spring is at its quickest a share 1 / e of the gap in one settling time.
      const unhurried = speed > 0 ? gap / (Math.E * speed) : 0;
      offset.settleMs = Math.max(
        offset.settleMs,
        Math.min(settleMs * LONGEST_SETTLE, unhurried),
      );
    }
  }

  /** Adds the offsets to a drawn world and shrinks them by the time passed. */
  draw(shown: World, elapsedMs: number): void {
    const columns = glides(shown);
    for (const [id, { jumps, parts, speeds, settleMs }] of this.offsets) {
      const time = elapsedMs / settleMs;
      const keep = Math.exp(-time);
      const slot = shown.slotOf(id);
      if (slot === undefined || shown.jumps.array[slot] !== jumps) {
        this.offsets.delete(id);
        continue;
      }
      let largest = 0;
      columns.forEach((column, index) => {
        // A critically damped spring, the quickest way back without swinging past.
        const pull = speeds[index] * settleMs + parts[index];
        parts[index] = (parts[index] + pull * time) * keep;
        speeds[index] = (speeds[index] - (pull * time) / settleMs) * keep;
        column.array[slot] += parts[index];
        largest = Math.max(
          largest,
          Math.abs(parts[index]),
          Math.abs(speeds[index]) * settleMs,
        );
      });
      if (largest < 1e-4) this.offsets.delete(id);
    }
  }
}

const cached = new WeakMap<World, readonly Column[]>();

const glides = (world: World): readonly Column[] => {
  const known = cached.get(world);
  if (known) return known;
  const found = world.stores
    .filter((store) => store.has)
    .flatMap((store) => store.fields)
    .flatMap((field) => field.columns)
    .filter(({ blend }) => blend === "glide" || blend === "turn");
  cached.set(world, found);
  return found;
};
