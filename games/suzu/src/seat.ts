import { joinMatch } from "@air-jam/engine/join";
import type { ClientReport } from "@air-jam/engine/net/client";
import { playLocally, type Session } from "@air-jam/engine/play";
import {
  directRoomInAddress,
  roomInAddress,
  type Room,
} from "@air-jam/engine/room";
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
  /** The link that brings a friend here, where one can come. */
  readonly invitation: string | null;
  /** How the line to the match is doing; none where the match is decided here. */
  readonly report: ClientReport | null;
}

/** `?patience=old` waits for a late line as Suzu did at first, to feel the difference. */
const waitAsBefore = (covers: Practice["covers"]) => {
  covers.others = 0.9;
  covers.own = 1;
};

/**
 * A tab open since before the engine kept the seats reloads into its own again,
 * or its old self would hold that seat for a minute. Goes out with `patience`.
 */
const bringSeat = (room: string | null) => {
  const before = `suzu-seat-${room}`;
  const kept = sessionStorage.getItem(before);
  if (!kept) return;
  sessionStorage.setItem(`air-jam-seat-${room}`, kept);
  sessionStorage.removeItem(before);
};

const startMatchWorker = () =>
  new Worker(new URL("./match-worker.ts", import.meta.url), { type: "module" });

/** The room the address asks for: `?friend` plays on the server, `?direct` on the machine of whoever invited. */
const askedRoom = (asked: URLSearchParams): Room | null => {
  if (asked.has("friend")) {
    bringSeat(asked.get("friend"));
    return roomInAddress("friend");
  }
  if (!asked.has("direct")) return null;
  return directRoomInAddress(startMatchWorker, {
    parameter: "direct",
    fair: asked.get("fair") !== "no",
  });
};

/** Sits down at the match the address asks for. */
export const takeSeat = (): Seat => {
  const asked = new URLSearchParams(location.search);
  const seed = Date.now() >>> 0;
  const asBefore = asked.get("patience") === "old";
  const room = askedRoom(asked);
  if (room) {
    const session = joinMatch(suzu, room, { name: "Ringer" });
    if (asBefore) waitAsBefore(session.covers);
    return {
      way: "friend",
      session,
      practice: null,
      invitation: room.invitation,
      report: session.report,
    };
  }
  if (asked.has("alone"))
    return {
      way: "alone",
      session: playLocally(suzu, { name: "You", seed }),
      practice: null,
      invitation: null,
      report: null,
    };
  const practice = practiceOnline(suzu, {
    bots: [createBot()],
    network: networkOf(FIRST_LINE),
    seed,
  });
  if (asBefore) waitAsBefore(practice.covers);
  const { session, report } = practice;
  return { way: "bot", session, practice, invitation: null, report };
};
