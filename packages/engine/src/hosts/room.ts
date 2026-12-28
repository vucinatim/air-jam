import { z } from "zod";
import { decideHere, throughMeeting, type DecidedHere } from "./direct";
import { newSeatKey, type Place } from "./join";
import { overWebSocket } from "./line";
import {
  isRoomCode,
  newRoomCode,
  pathOfRoom,
  type RoomKind,
} from "./room-code";

/** A place friends can be invited to. */
export interface Room extends Place {
  /** The link that brings a friend into this room. */
  readonly invitation: string;
}

/** A key kept by the tab, so a reloaded page has it again and a new tab gets another. */
const keptByTab = (place: string): string => {
  const kept = sessionStorage.getItem(place);
  if (kept) return kept;
  const made = newSeatKey();
  sessionStorage.setItem(place, made);
  return made;
};

/**
 * This tab's key to its seat, and the last one this browser had a seat with. A
 * tab that was closed is opened anew from the link, and its player should not
 * find a stranger's place, or none. A tab that was turned away leaves the
 * browser's key as it was, or the next one would have lost it.
 */
const seatOf = (code: string): Pick<Place, "seat" | "before" | "seated"> => {
  const place = `air-jam-seat-${code}`;
  const seat = keptByTab(place);
  const last = localStorage.getItem(place);
  return {
    seat,
    ...(last && last !== seat && { before: last }),
    seated: () => {
      if (localStorage.getItem(place) !== seat)
        localStorage.setItem(place, seat);
    },
  };
};

const turnsSchema = z.array(z.string());

const decidedByTab = (code: string): DecidedHere => {
  const matchPlace = `air-jam-match-${code}`;
  const turnsPlace = `air-jam-turns-${code}`;
  return {
    get match() {
      return sessionStorage.getItem(matchPlace);
    },
    set match(match) {
      if (match !== null) sessionStorage.setItem(matchPlace, match);
    },
    get turns() {
      return turnsSchema.parse(
        JSON.parse(sessionStorage.getItem(turnsPlace) ?? "[]"),
      );
    },
    set turns(turns) {
      sessionStorage.setItem(turnsPlace, JSON.stringify(turns));
    },
  };
};

const codeIn = (
  link: string,
  parameter: string,
): { code: string; isNew: boolean; invitation: string } => {
  const address = new URL(link);
  const given = address.searchParams.get(parameter);
  if (given && isRoomCode(given))
    return { code: given, isNew: false, invitation: address.href };
  const code = newRoomCode();
  address.searchParams.set(parameter, code);
  return { code, isNew: true, invitation: address.href };
};

/** The room named in the page's own address, or a new one put there, so that the address is the invitation. */
const codeInAddress = (
  parameter: string,
): { code: string; isNew: boolean; invitation: string } => {
  const found = codeIn(location.href, parameter);
  if (found.isNew) history.replaceState(history.state, "", found.invitation);
  return found;
};

const urlOf = (kind: RoomKind, code: string, page: string): string => {
  const url = new URL(pathOfRoom(kind, code), page);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
};

/** The room an invitation leads to, or a new one of its site, with a seat of its own: for whoever plays without a page, such as a bot. */
export const roomAt = (link: string, parameter = "room"): Room => {
  const { code, invitation } = codeIn(link, parameter);
  return {
    invitation,
    seat: newSeatKey(),
    reach: overWebSocket(urlOf("match", code, link)),
  };
};

/**
 * The room named in the page's own address, or a new one put there. The site
 * the page came from decides its match.
 */
export const roomInAddress = (parameter = "room"): Room => {
  const { code, invitation } = codeInAddress(parameter);
  return {
    invitation,
    ...seatOf(code),
    reach: overWebSocket(urlOf("match", code, location.href)),
  };
};

/**
 * The same, but the page that made the invitation decides the match, in a
 * worker of the game's that calls `decideInWorker`. The site only introduces
 * the others to it, and they play directly from machine to machine where
 * their networks allow it. Each learns the other's internet address by that.
 */
export const directRoomInAddress = (
  startWorker: () => Worker,
  {
    parameter = "room",
    fair = true,
  }: { parameter?: string; fair?: boolean } = {},
): Room => {
  const { code, isNew, invitation } = codeInAddress(parameter);
  const url = urlOf("meet", code, location.href);
  const kept = decidedByTab(code);
  return {
    invitation,
    ...seatOf(code),
    reach:
      isNew || kept.turns.length > 0
        ? decideHere(startWorker(), { url, fair, kept })
        : throughMeeting(url),
  };
};
