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
  /** All of them in the order of their steps, so that what is over stands at the front. */
  private readonly inOrder: { step: number; key: string }[] = [];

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
    const { inOrder } = this;
    let last = inOrder.length;
    while (last > 0 && inOrder[last - 1].step > step) last -= 1;
    inOrder.splice(last, 0, { step, key });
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
    const { inOrder } = this;
    let over = 0;
    for (; over < inOrder.length && inOrder[over].step < before; over += 1) {
      const { key } = inOrder[over];
      const left = this.steps.get(key)?.filter((step) => step >= before);
      if (left?.length) this.steps.set(key, left);
      else this.steps.delete(key);
    }
    if (over > 0) inOrder.splice(0, over);
  }
}
