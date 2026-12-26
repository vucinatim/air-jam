import { newSeatKey, type Place } from "./join";
import { overWebSocket } from "./line";
import { isRoomCode, newRoomCode, pathOfRoom } from "./room-code";

/** A place friends can be invited to. */
export interface Room extends Place {
  /** The link that brings a friend into this room. */
  readonly invitation: string;
}

/** Kept by the tab, so a reloaded page finds its seat again and a new tab gets another. */
const seatIn = (code: string): string => {
  const place = `air-jam-seat-${code}`;
  const kept = sessionStorage.getItem(place);
  if (kept) return kept;
  const made = newSeatKey();
  sessionStorage.setItem(place, made);
  return made;
};

/**
 * The room named in the page's own address, or a new one put there, so that
 * the address is the invitation. The site the page came from decides its match.
 */
export const roomInAddress = (parameter = "room"): Room => {
  const address = new URL(location.href);
  const given = address.searchParams.get(parameter);
  const code = given && isRoomCode(given) ? given : newRoomCode();
  if (code !== given) {
    address.searchParams.set(parameter, code);
    history.replaceState(history.state, "", address);
  }
  const match = new URL(pathOfRoom(code), location.origin);
  match.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return {
    invitation: address.href,
    seat: seatIn(code),
    reach: overWebSocket(match.href),
  };
};
