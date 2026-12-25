import { useSyncExternalStore } from "react";

/** Told once per drawn frame, so menus read the world after it moved on. */
export class Beat {
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  tell(): void {
    for (const listener of this.listeners) listener();
  }
}

/** One plain value read from the world; the component draws again only when it changes. */
export const useWatched = <Value extends string | number | boolean | null>(
  beat: Beat,
  read: () => Value,
): Value => useSyncExternalStore(beat.subscribe, read);
