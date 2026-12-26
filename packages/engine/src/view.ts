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
  /** What nobody owns and was shown at another step; the step taken itself means now. */
  readonly things: readonly (readonly [id: EntityId, step: number])[];
}

/** The world at past snapshots, newest last, and any moment between them. */
export class PastWorlds {
  private readonly worlds: World[] = [];
  private readonly spare: World[] = [];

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

  /** The worlds kept from a step on, oldest first. */
  since(tick: number): readonly World[] {
    return this.worlds.filter((world) => world.tick >= tick);
  }

  /** A world to fill in and hand to `add`. */
  blank(): World {
    return this.spare.pop() ?? new World(this.game);
  }

  keep(world: World): void {
    const copy = this.blank();
    copy.copy(world);
    this.add(copy);
  }

  add(world: World): void {
    this.worlds.push(world);
    if (this.worlds.length > KEPT_SNAPSHOTS)
      this.spare.push(this.worlds.shift()!);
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
  show(target: World, tick: number): void {
    const { earlier, later, amount } = this.around(tick);
    target.blend(earlier, later, amount);
  }
}
