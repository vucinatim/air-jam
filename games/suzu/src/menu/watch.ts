import { useSyncExternalStore } from "react";

/** Told once per drawn frame, so menus read the world after it moved on. */
export class Beat {
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  /** Pictures drawn in the last whole second. */
  perSecond = 0;
  private drawn = 0;
  private secondBegan = 0;

  tell(now: number): void {
    this.drawn += 1;
    if (now - this.secondBegan >= 1000) {
      this.perSecond = Math.round(
        (this.drawn * 1000) / (now - this.secondBegan),
      );
      this.drawn = 0;
      this.secondBegan = now;
    }
    for (const listener of this.listeners) listener();
  }
}

/** One plain value read from the world; the component draws again only when it changes. */
export const useWatched = <Value extends string | number | boolean | null>(
  beat: Beat,
  read: () => Value,
): Value => useSyncExternalStore(beat.subscribe, read);
