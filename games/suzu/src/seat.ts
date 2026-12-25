import { joinMatch, newSeatKey } from "@air-jam/engine/join";
import { playLocally, type Session } from "@air-jam/engine/play";
import { practiceOnline, type Practice } from "@air-jam/engine/testing";
import { createBot } from "./game/bot";
import { suzu } from "./game/game";
import { FIRST_LINE, networkOf } from "./menu/line";

export type Way = "bot" | "alone" | "friend";

export interface Seat {
  readonly way: Way;
  readonly session: Session;
  /** The line in between, when it is a pretend one that can be spoiled. */
  readonly practice: Practice | null;
}

/** Kept by the tab, so a reloaded page finds its ringer again and a second tab gets another. */
const seatKey = () => {
  const kept = sessionStorage.getItem("suzu-seat");
  if (kept) return kept;
  const made = newSeatKey();
  sessionStorage.setItem("suzu-seat", made);
  return made;
};

/** Sits down at the match the address asks for. */
export const takeSeat = (): Seat => {
  const asked = new URLSearchParams(location.search);
  const seed = Date.now() >>> 0;
  if (asked.has("friend"))
    return {
      way: "friend",
      session: joinMatch(
        suzu,
        `${location.origin.replace(/^http/, "ws")}/match`,
        { name: "Ringer", seat: seatKey() },
      ),
      practice: null,
    };
  if (asked.has("alone"))
    return {
      way: "alone",
      session: playLocally(suzu, { name: "You", seed }),
      practice: null,
    };
  const practice = practiceOnline(suzu, {
    bots: [createBot()],
    network: networkOf(FIRST_LINE),
    seed,
  });
  return { way: "bot", session: practice.session, practice };
};
