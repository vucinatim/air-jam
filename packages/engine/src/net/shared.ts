import type { EntityId, PlayerId } from "../fields";
import type { World } from "../world";

/** Milliseconds in which an entity's moment comes most of the way to where it belongs. */
const SLIDE_MS = 120;
/** Milliseconds an entity stays worked out here after it last needed to be. */
const LINGER_MS = 500;
/** An entity this many times nearer a rival belongs wholly to the rival's moment. */
const RIVAL_NEARER = 3;

interface SharedEntity {
  /** From 0, shown when the others are shown, to 1, shown now. */
  moment: number;
  target: number;
  neededAt: number;
}

const between = (one: readonly number[], other: readonly number[]): number =>
  Math.hypot(...one.map((value, axis) => value - (other[axis] ?? 0)));

/**
 * The entities nobody owns, such as a ball, and the moment each is shown at.
 * The player's own are shown now and everyone else a little in the past, so
 * what stands between them has to be shown at some moment between the two:
 * now while it is nearest the player, so it answers them at once, and with
 * the others while it is nearest one of them, so they are not seen pushing
 * something that already left. In between its moment slides, so it never jumps.
 */
export class SharedEntities {
  private readonly entities = new Map<EntityId, SharedEntity>();

  has(id: EntityId): boolean {
    return this.entities.has(id);
  }

  ids(): Iterable<EntityId> {
    return this.entities.keys();
  }

  momentOf(id: EntityId): number {
    return this.entities.get(id)?.moment ?? 0;
  }

  /** The player changed it, so it is theirs to see now, wherever it is. */
  touch(id: EntityId, now: number): void {
    const entity = this.need(id, now);
    entity.target = 1;
  }

  /**
   * Sees who is nearest to what in the picture as it was last drawn. Returns
   * whether something has to be worked out here that was not before.
   */
  look(drawn: World, me: PlayerId, now: number, elapsedMs: number): boolean {
    const mine: (readonly number[])[] = [];
    const rivals: (readonly number[])[] = [];
    const free: { id: EntityId; place: readonly number[] }[] = [];
    for (const slot of drawn.living()) {
      const place = drawn.placeOf(slot);
      if (!place) continue;
      const owner = drawn.owners.array[slot];
      if (owner === 0) free.push({ id: drawn.ids.array[slot], place });
      else (owner === me ? mine : rivals).push(place);
    }
    let gained = false;
    if (mine.length > 0)
      for (const { id, place } of free) {
        const toMine = nearest(place, mine);
        const toRival = nearest(place, rivals);
        const target = Math.max(
          0,
          Math.min(1, (RIVAL_NEARER - toMine / toRival) / (RIVAL_NEARER - 1)),
        );
        if (target > 0) {
          gained ||= !this.entities.has(id);
          this.need(id, now).target = target;
        } else {
          const known = this.entities.get(id);
          if (known) known.target = 0;
        }
      }
    const reached = 1 - Math.exp(-elapsedMs / SLIDE_MS);
    for (const [id, entity] of this.entities) {
      entity.moment += (entity.target - entity.moment) * reached;
      if (now - entity.neededAt <= LINGER_MS) continue;
      entity.target = 0;
      if (entity.moment < 0.01) this.entities.delete(id);
    }
    return gained;
  }

  private need(id: EntityId, now: number): SharedEntity {
    const entity = this.entities.get(id) ?? {
      moment: 0,
      target: 0,
      neededAt: now,
    };
    entity.neededAt = now;
    this.entities.set(id, entity);
    return entity;
  }
}

const nearest = (
  place: readonly number[],
  others: readonly (readonly number[])[],
): number =>
  others.reduce(
    (least, other) => Math.min(least, between(place, other)),
    Number.POSITIVE_INFINITY,
  );
