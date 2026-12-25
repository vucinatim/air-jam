import type { EntityId } from "../fields";
import type { Game } from "../game";
import type { Column } from "../rows";
import { World } from "../world";

interface Offset {
  /** The jump count it belongs to; an entity that jumped starts clean. */
  readonly jumps: number;
  readonly parts: Float32Array;
  /** Change of each part a millisecond. */
  readonly speeds: Float32Array;
}

/** A picture of one moment and of a little before, so its motion is known too. */
export interface MovingPicture {
  readonly now: World;
  readonly earlier: World;
}

/** How quickly the picture lets go of what it showed wrongly: nearly all of it in four of these. */
const SETTLE_MS = 55;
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

  /** The picture of one moment changed; `apartMs` lies between its `earlier` and `now`. */
  add(before: MovingPicture, after: MovingPicture, apartMs: number): void {
    const [old, oldEarlier, fresh, freshEarlier] = [
      before.now,
      before.earlier,
      after.now,
      after.earlier,
    ].map(glides);
    for (const slot of after.now.living()) {
      const id = after.now.ids.array[slot];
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
      if (differs) this.offsets.set(id, offset);
    }
  }

  /** Adds the offsets to a drawn world and shrinks them by the time passed. */
  draw(shown: World, elapsedMs: number): void {
    const time = elapsedMs / SETTLE_MS;
    const keep = Math.exp(-time);
    const columns = glides(shown);
    for (const [id, { jumps, parts, speeds }] of this.offsets) {
      const slot = shown.slotOf(id);
      if (slot === undefined || shown.jumps.array[slot] !== jumps) {
        this.offsets.delete(id);
        continue;
      }
      let largest = 0;
      columns.forEach((column, index) => {
        // A critically damped spring, the quickest way back without swinging past.
        const pull = speeds[index] * SETTLE_MS + parts[index];
        parts[index] = (parts[index] + pull * time) * keep;
        speeds[index] = (speeds[index] - (pull * time) / SETTLE_MS) * keep;
        column.array[slot] += parts[index];
        largest = Math.max(
          largest,
          Math.abs(parts[index]),
          Math.abs(speeds[index]) * SETTLE_MS,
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
