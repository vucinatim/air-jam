import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useAirJamContext } from "../context/air-jam-context";
import {
  describeRoomSituation,
  type RoomNotice,
  type RoomSituation,
} from "../core/room-situation";

const TICK_MS = 500;
const WAITING: RoomSituation = { kind: "waiting" };

/**
 * What this surface should tell its person about the room, in words, or null
 * when there is nothing worth interrupting them for. Reads the runtime the
 * surface mounted, so a screen gets a screen's words and a phone a phone's.
 *
 * `airjam.Host` and `airjam.Controller` already show it for a game on its own
 * page; a shell that embeds games reads it to say the same thing its own way.
 */
export const useRoomNotice = (): RoomNotice | null => {
  const { store } = useAirJamContext();
  const role = useStore(store, (state) => state.role);
  const standing = useStore(store, (state) => state.situation);
  const awaitsPeople = useStore(store, (state) => state.awaitsPeople);
  const situation =
    standing.kind === "settled" && awaitsPeople ? WAITING : standing;
  // A new place in line is the same wait; another kind of trouble is a new one.
  const key =
    situation.kind === "ended"
      ? `ended:${situation.reason}`
      : situation.kind === "unreachable"
        ? "joining"
        : situation.kind;
  const [lasted, setLasted] = useState({ key, ms: 0 });
  const quiet = situation.kind === "settled" || situation.kind === "left";
  useEffect(() => {
    if (quiet) return;
    const since = performance.now();
    const timer = setInterval(
      () => setLasted({ key, ms: performance.now() - since }),
      TICK_MS,
    );
    return () => {
      clearInterval(timer);
      // The same trouble later starts from the beginning.
      setLasted({ key, ms: 0 });
    };
  }, [key, quiet]);
  return role === null
    ? null
    : describeRoomSituation(
        situation,
        role === "host" ? "screen" : "phone",
        lasted.key === key ? lasted.ms : 0,
      );
};
