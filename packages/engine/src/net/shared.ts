import type { EntityId, PlayerId } from "../fields";
import type { World } from "../world";
import { MAX_THINGS_SEEN } from "./messages";
import { distance, type Speeds } from "./speeds";

/** How much faster or slower than real an entity's time may run while nobody needs it at once. */
const COMFORTABLE = 1 / 3;
/** How much faster it may run when the player is about to touch it. */
const URGENT = 3;
/** A rival has to be this many times sooner at an entity than the player to have it. */
const RIVAL_NEARER = 3;
/** Steps to spare for being there when the player reaches it. */
const EARLY_STEPS = 6;
/** Milliseconds an entity stays worked out here after it last needed to be. */
const LINGER_MS = 500;
/** Closer than this to the others' moment is with them. */
const WITH_OTHERS = 0.01;
/** What could not reach the player for this many steps does not concern them. */
const FAR_STEPS = 120;

interface SharedEntity {
  /** The step it is shown at, with its fraction. */
  at: number;
  /** Whether that is another step than the others'. */
  isApart: boolean;
  neededAt: number;
  touchedAt: number;
}

export interface Look {
  /** The picture as it was last drawn. */
  readonly drawn: World;
  readonly me: PlayerId;
  readonly speeds: Speeds;
  /** The steps the others and the player's own are shown at now. */
  readonly view: number;
  readonly own: number;
  readonly now: number;
  /** Steps of time passed since the last look. */
  readonly passed: number;
  /** Whether the game's systems move it, so that it can be worked out here at all. */
  readonly isMoved: (slot: number) => boolean;
}

/**
 * The entities nobody owns, such as a ball, and the moment each is shown at.
 * The player's own are shown now and everyone else a little in the past, so
 * what stands between them has to be shown at some moment between the two:
 * now when the player is about to reach it, so it answers them at once, and
 * with the others when one of them is, so they are not seen pushing something
 * that already left. On the way its time only runs a little faster or slower,
 * and it sets out no sooner than it has to.
 */
export class SharedEntities {
  private readonly entities = new Map<EntityId, SharedEntity>();
  /** The player's own step at the last look. */
  private own = 0;

  has(id: EntityId): boolean {
    return this.entities.has(id);
  }

  /** The step an entity is shown at, or null when that is the others'. */
  apartAt(id: EntityId): number | null {
    const entity = this.entities.get(id);
    return entity?.isApart ? entity.at : null;
  }

  /** What is shown at another moment than the others, at which, and whether that is the player's own. */
  apart(): { id: EntityId; at: number; isNow: boolean }[] {
    return [...this.entities]
      .filter(([, { isApart }]) => isApart)
      .map(([id, { at }]) => ({ id, at, isNow: at === this.own }));
  }

  /** The player changed it, so it is theirs to see now, wherever it is. */
  touch(id: EntityId, now: number, view: number): void {
    this.need(id, now, view).touchedAt = now;
  }

  /**
   * Moves every entity's moment on. Returns whether something has to be
   * worked out here that was not before.
   */
  look({ drawn, me, speeds, view, own, now, passed, isMoved }: Look): boolean {
    this.own = own;
    const mine: Mover[] = [];
    const rivals: Mover[] = [];
    let gained = false;
    for (const slot of drawn.living()) {
      const owner = drawn.owners.array[slot];
      const place = owner === 0 ? null : drawn.placeOf(slot);
      if (place)
        (owner === me ? mine : rivals).push({
          place,
          speed: speeds.of(drawn.ids.array[slot]),
        });
    }
    const wanted = new Map<EntityId, number>();
    for (const slot of drawn.living()) {
      if (drawn.owners.array[slot] !== 0) continue;
      const id = drawn.ids.array[slot];
      const moves = isMoved(slot);
      if (!moves && !this.entities.has(id)) continue;
      const place = drawn.placeOf(slot);
      if (!place) continue;
      const thing = { place, speed: speeds.of(id) };
      const toMe = soonest(thing, mine);
      const toRival = soonest(thing, rivals);
      // What moves is worked out here even far away, so that it goes on by the
      // game's own rules, along its walls, when nothing new comes.
      if (moves && (thing.speed > 0 || toMe < FAR_STEPS)) {
        gained ||= !this.entities.has(id);
        this.need(id, now, view);
      }
      const known = this.entities.get(id);
      if (!known) continue;
      const { at } = known;
      const toNow = (own - at) / COMFORTABLE + EARLY_STEPS;
      const toThen = (at - view) / COMFORTABLE + EARLY_STEPS;
      // Fought over, it answers the player: only one much nearer a rival is theirs.
      if (toMe <= toNow && toMe <= toRival * RIVAL_NEARER) wanted.set(id, toMe);
      else if (toRival < toMe && toRival <= toThen) wanted.set(id, -1);
    }
    const reachOf = (id: EntityId, { touchedAt }: SharedEntity) =>
      now - touchedAt < LINGER_MS ? 0 : wanted.get(id);
    const served = this.served(reachOf);
    for (const [id, entity] of this.entities) {
      const isServed = served.has(id);
      const reach = isServed ? reachOf(id, entity) : -1;
      let rate = 0;
      if (reach !== undefined && reach >= 0) {
        const gap = own - entity.at;
        rate = Math.min(
          URGENT,
          Math.max(COMFORTABLE, gap / Math.max(1, reach)),
        );
      } else if (reach !== undefined) rate = -COMFORTABLE;
      const target = rate >= 0 ? own : view;
      const stepsOn = passed * (1 + rate);
      entity.at =
        rate >= 0
          ? Math.min(target, entity.at + stepsOn)
          : Math.max(target, entity.at + stepsOn);
      entity.at =
        isServed || entity.isApart
          ? Math.max(view, Math.min(own, entity.at))
          : view;
      entity.isApart = entity.at - view > WITH_OTHERS;
      if (now - entity.neededAt > LINGER_MS) {
        // Nobody needs it here any more: it goes back to the others' moment.
        entity.at = Math.max(view, entity.at - passed * COMFORTABLE);
        if (entity.at - view < WITH_OTHERS) this.entities.delete(id);
      }
    }
    return gained;
  }

  /**
   * The entities that may be apart from the others: those already on their
   * way first, so there are never more than can be told, and when something
   * nearer waits for a place, the furthest of them turns back.
   */
  private served(
    reachOf: (id: EntityId, entity: SharedEntity) => number | undefined,
  ): Set<EntityId> {
    const nearest = [...this.entities]
      .map(([id, entity]) => {
        const reach = reachOf(id, entity) ?? -1;
        return {
          id,
          isApart: entity.isApart,
          reach: reach < 0 ? Number.POSITIVE_INFINITY : reach,
        };
      })
      .filter(({ isApart, reach }) => isApart || Number.isFinite(reach))
      .sort((one, other) => one.reach - other.reach);
    let free =
      MAX_THINGS_SEEN - nearest.filter(({ isApart }) => isApart).length;
    const served = nearest
      .slice(0, MAX_THINGS_SEEN)
      .filter(({ isApart }) => isApart || (free -= 1) >= 0);
    return new Set(served.map(({ id }) => id));
  }

  private need(id: EntityId, now: number, view: number): SharedEntity {
    const entity = this.entities.get(id) ?? {
      at: view,
      isApart: false,
      neededAt: now,
      touchedAt: Number.NEGATIVE_INFINITY,
    };
    entity.neededAt = now;
    this.entities.set(id, entity);
    return entity;
  }
}

interface Mover {
  readonly place: readonly number[];
  readonly speed: number;
}

/** Steps until the first of the movers could be at a thing, both at their fastest. */
const soonest = (thing: Mover, movers: readonly Mover[]): number =>
  movers.reduce((least, { place, speed }) => {
    const together = speed + thing.speed;
    return together === 0
      ? least
      : Math.min(least, distance(thing.place, place) / together);
  }, Number.POSITIVE_INFINITY);
