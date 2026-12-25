import type { Game } from "./game";
import { World } from "./world";

/** Steps from one snapshot to the next: 30 a second at 60 steps. */
export const SNAPSHOT_STEPS = 2;
/** Snapshots kept, a little over two seconds of them. */
export const KEPT_SNAPSHOTS = 64;

/** The world at past snapshots, newest last, and any moment between them. */
export class PastWorlds {
  private readonly worlds: World[] = [];
  private readonly spare: World[] = [];

  constructor(private readonly game: Game) {}

  get newest(): World | null {
    return this.worlds.at(-1) ?? null;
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

  /**
   * Shows the world at a step and its fraction. Past the newest it goes on the
   * way things were moving; before the oldest it stands at the oldest.
   */
  show(target: World, tick: number): void {
    const { earlier, later, amount } = this.around(tick);
    target.blend(earlier, later, amount);
  }
}
