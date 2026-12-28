import type { EntityId, PlayerId } from "./fields";
import type { Game } from "./game";
import { World, type FoldedWorld, type ReadWorld } from "./world";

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

export type FriendSeen = readonly [
  player: PlayerId,
  earlier: number,
  later: number,
  share: number,
];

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
  /**
   * Friends who were shown in their own time: between which two snapshots, and
   * how far from the first to the second. See `FriendTimes`.
   */
  readonly friends?: readonly FriendSeen[];
  /** What nobody owns and was shown at another step; the step taken itself means now. */
  readonly things: readonly (readonly [id: EntityId, step: number])[];
}

/** So many of the newest stay whole, which is nearly always as far as anybody looks back. */
const KEPT_WHOLE = 24;

/** One past snapshot, whole or folded. */
interface Past {
  readonly tick: number;
  readonly revision: number;
  world: World | null;
  folded: FoldedWorld | null;
}

/** The world at past snapshots, newest last, and any moment between them. */
export class PastWorlds {
  private readonly kept: Past[] = [];
  private readonly spare: World[] = [];
  private readonly spareFolds: FoldedWorld[] = [];
  /** What `same` found, by the later world and then the earlier. */
  private readonly found = new Map<World, Map<World, Uint8Array>>();

  constructor(private readonly game: Game) {}

  /**
   * The world of a past snapshot. It is lent until the next one is added: an
   * older one is then folded away again.
   */
  private whole(past: Past): World {
    if (past.world) return past.world;
    const world = this.blank();
    world.unfold(past.folded!);
    return (past.world = world);
  }

  private where(is: (past: Past) => boolean): World | null {
    const past = this.kept.find(is);
    return past ? this.whole(past) : null;
  }

  get newest(): World | null {
    return this.kept.at(-1)?.world ?? null;
  }

  /** Every snapshot's step and revision, oldest first. */
  get moments(): readonly Pick<Past, "tick" | "revision">[] {
    return this.kept;
  }

  at(tick: number): World | null {
    return this.where((past) => past.tick === tick);
  }

  /** The very snapshot a revision names, unless something was changed since at the same step. */
  atRevision(revision: number): World | null {
    return this.where((past) => past.revision === revision);
  }

  /** The worlds kept from a step on, oldest first. */
  since(tick: number): readonly World[] {
    return this.kept
      .filter((past) => past.tick >= tick)
      .map((past) => this.whole(past));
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
    const { tick, revision } = world;
    if (this.newest?.tick === tick) this.forget(this.kept.pop()!);
    this.kept.push({ tick, revision, world, folded: null });
    if (this.kept.length > KEPT_SNAPSHOTS) this.forget(this.kept.shift()!);
    for (let index = 0; index < this.kept.length - KEPT_WHOLE; index += 1) {
      const past = this.kept[index];
      if (!past.world) continue;
      past.folded ??= past.world.fold(this.spareFolds.pop());
      this.spare.push(past.world);
      past.world = null;
    }
  }

  private forget({ world, folded }: Past): void {
    if (world) this.spare.push(world);
    if (folded) this.spareFolds.push(folded);
  }

  /** `later.sameAs(earlier)` for two of the worlds kept here, worked out once. */
  same(earlier: World, later: World): Uint8Array {
    const known = this.found.get(later) ?? new Map<World, Uint8Array>();
    this.found.set(later, known);
    const same = known.get(earlier) ?? later.sameAs(earlier);
    known.set(earlier, same);
    return same;
  }

  /** The two worlds around a step, and how far between them it is. */
  around(tick: number): { earlier: World; later: World; amount: number } {
    const { kept } = this;
    let after = kept.length - 1;
    while (after > 1 && kept[after - 1].tick >= tick) after -= 1;
    const later = this.whole(kept[after]);
    const earlier = this.whole(kept[Math.max(0, after - 1)]);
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

  /** Shows a friend, and all that is theirs, as they were between two other snapshots. What they threw comes and goes with them. */
  showFriend(target: World, [player, from, to, share]: FriendSeen): void {
    const earlier = this.at(from);
    const later = this.at(to);
    if (!earlier || !later) return;
    for (const slot of target.living())
      if (target.owners.array[slot] === player) target.removeAt(slot);
    for (const slot of later.living())
      if (later.owners.array[slot] === player)
        target.takeBlend(earlier, later, later.ids.array[slot], share);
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
