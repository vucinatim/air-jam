import type { EntityId } from "./fields";
import type { Game } from "./game";
import { World, type ReadWorld } from "./world";

/**
 * Players up to whom a match is told of every step. Each player costs the
 * authority a message each way every time, and it can take only so many.
 */
const SMALL_MATCH = 8;

/** Steps from one snapshot to the next, and from one message with controls to the next. */
export const paceOf = ({ players }: ReadWorld): number =>
  players.length <= SMALL_MATCH ? 1 : 2;

/** Snapshots kept: two seconds of them in a small match. */
export const KEPT_SNAPSHOTS = 128;

/** Which moments a player's screen showed when they acted. */
export interface Sight {
  /** The step everything but the player's own stood at, with its fraction. */
  readonly others: number;
  /**
   * The two snapshots the page worked its picture out from, where those are not
   * the ones right around `others` and it shall count just as it was seen.
   */
  readonly between?: readonly [earlier: number, later: number];
  /**
   * The newest snapshot the page had, where friends are awaited. What nobody
   * owns and was gone by then was no longer shown, even if the others' moment
   * had not come to its end.
   */
  readonly known?: number;
  /** What nobody owns and was shown at another step; the step taken itself means now. */
  readonly things: readonly (readonly [id: EntityId, step: number])[];
}

/** The world at past snapshots, newest last, and any moment between them. */
export class PastWorlds {
  private readonly worlds: World[] = [];
  private readonly spare: World[] = [];
  /** What `same` found for a world, held against the one before it. */
  private readonly found = new Map<
    World,
    { earlier: World; same: Uint8Array }
  >();

  constructor(private readonly game: Game) {}

  get newest(): World | null {
    return this.worlds.at(-1) ?? null;
  }

  get oldest(): World | null {
    return this.worlds[0] ?? null;
  }

  at(tick: number): World | null {
    return this.worlds.find((world) => world.tick === tick) ?? null;
  }

  /** The very snapshot a revision names, unless something was changed since at the same step. */
  atRevision(revision: number): World | null {
    return this.worlds.find((world) => world.revision === revision) ?? null;
  }

  /** The worlds kept from a step on, oldest first. */
  since(tick: number): readonly World[] {
    return this.worlds.filter((world) => world.tick >= tick);
  }

  /** A world to fill in and hand to `add`. */
  blank(): World {
    this.found.clear();
    return this.spare.pop() ?? new World(this.game);
  }

  keep(world: World): void {
    const copy = this.blank();
    copy.copy(world);
    this.add(copy);
  }

  /** Each step is there once: what was changed while the match stood takes its place. */
  add(world: World): void {
    if (this.newest?.tick === world.tick) this.spare.push(this.worlds.pop()!);
    this.worlds.push(world);
    if (this.worlds.length > KEPT_SNAPSHOTS)
      this.spare.push(this.worlds.shift()!);
  }

  /** `later.sameAs(earlier)` for two of the worlds kept here, worked out once. */
  same(earlier: World, later: World): Uint8Array {
    const known = this.found.get(later);
    if (known?.earlier === earlier) return known.same;
    const same = later.sameAs(earlier);
    this.found.set(later, { earlier, same });
    return same;
  }

  /** The two worlds around a step, and how far between them it is. */
  around(tick: number): { earlier: World; later: World; amount: number } {
    const { worlds } = this;
    let after = worlds.length - 1;
    while (after > 1 && worlds[after - 1].tick >= tick) after -= 1;
    const later = worlds[after];
    const earlier = worlds[Math.max(0, after - 1)];
    const span = later.tick - earlier.tick;
    return {
      earlier,
      later,
      amount: span === 0 ? 1 : Math.max(0, (tick - earlier.tick) / span),
    };
  }

  /** Takes out of a world shown at an earlier step what nobody owns and was gone by a later one. */
  dropGone(target: World, known: number): void {
    const later = this.at(known);
    if (!later) return;
    for (const slot of target.living()) {
      const id = target.ids.array[slot];
      if (
        target.owners.array[slot] === 0 &&
        later.ids.array[slot] !== id &&
        later.slotOf(id) === undefined
      )
        target.removeAt(slot);
    }
    target.sweep();
  }

  /** Takes into a world what nobody owned at a step, as it was then. */
  takeUnowned(target: World, id: EntityId, tick: number): void {
    const { earlier, later, amount } = this.around(tick);
    const slot = later.slotOf(id);
    if (slot === undefined || later.owners.array[slot] !== 0) return;
    target.takeBlend(earlier, later, id, amount);
  }

  /**
   * Shows the world at a step and its fraction. Past the newest it goes on the
   * way things were moving; before the oldest it stands at the oldest.
   */
  show(target: World, tick: number, between?: Sight["between"]): void {
    const earlier = between && this.at(between[0]);
    const later = between && this.at(between[1]);
    if (earlier && later && later.tick > earlier.tick) {
      const amount = (tick - earlier.tick) / (later.tick - earlier.tick);
      target.blend(earlier, later, amount, this.same(earlier, later));
      return;
    }
    const around = this.around(tick);
    target.blend(
      around.earlier,
      around.later,
      around.amount,
      this.same(around.earlier, around.later),
    );
  }
}
