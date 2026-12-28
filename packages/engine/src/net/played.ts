import type { Happening } from "../step";

/** The step an event belongs to: the player's own one where it was taken late. */
export const stepOf = ({ step, tick }: Happening): number => step ?? tick;

/** An event by what tells a guess and the authority's own to be the same one. */
export interface Known {
  readonly happening: Happening;
  readonly key: string;
}

/** Steps a guessed event and the authority's own may lie apart. */
const APART = 30;

/** Events already played as guesses, to be claimed by the authority's own. */
export class Played {
  /** Those with one key, in the order of their steps. */
  private readonly steps = new Map<string, number[]>();

  /** Notes an event unless it was played: at this very step, or near it when a step is worked out again. */
  add({ happening, key }: Known, isFirst: boolean): boolean {
    const step = stepOf(happening);
    const steps = this.steps.get(key) ?? [];
    this.steps.set(key, steps);
    const apart = isFirst ? 0 : APART;
    // Nearly always it comes last, so whatever is older is not looked at.
    let after = steps.length;
    while (after > 0 && steps[after - 1] > step + apart) after -= 1;
    if (after > 0 && steps[after - 1] >= step - apart) return false;
    while (after > 0 && steps[after - 1] > step) after -= 1;
    steps.splice(after, 0, step);
    return true;
  }

  /** Whether the authority's event was played here already. Each guess is claimed once. */
  claim({ happening, key }: Known): boolean {
    const step = stepOf(happening);
    const steps = this.steps.get(key);
    if (!steps) return false;
    // News comes in order too, so what it claims stands at the front.
    let index = 0;
    while (index < steps.length && steps[index] < step - APART) index += 1;
    if (index === steps.length || steps[index] > step + APART) return false;
    steps.splice(index, 1);
    return true;
  }

  /** Forgets what nothing will claim any more. */
  forget(before: number): void {
    for (const [key, steps] of this.steps) {
      let old = 0;
      while (old < steps.length && steps[old] < before) old += 1;
      if (old === steps.length) this.steps.delete(key);
      else if (old > 0) steps.splice(0, old);
    }
  }
}
