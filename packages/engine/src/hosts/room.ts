import { decideHere, throughMeeting } from "./direct";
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

const matchKeptByTab = (code: string) => {
  const place = `air-jam-match-${code}`;
  return {
    get match() {
      return sessionStorage.getItem(place);
    },
    set match(match) {
      if (match !== null) sessionStorage.setItem(place, match);
    },
  };
};

/** The room named in the page's own address, or a new one put there, so that the address is the invitation. */
const codeInAddress = (
  parameter: string,
): { code: string; isNew: boolean; invitation: string } => {
  const address = new URL(location.href);
  const given = address.searchParams.get(parameter);
  if (given && isRoomCode(given))
    return { code: given, isNew: false, invitation: address.href };
  const code = newRoomCode();
  address.searchParams.set(parameter, code);
  history.replaceState(history.state, "", address);
  return { code, isNew: true, invitation: address.href };
};

const urlOf = (kind: RoomKind, code: string): string => {
  const url = new URL(pathOfRoom(kind, code), location.origin);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
};

/**
 * The room named in the page's own address, or a new one put there. The site
 * the page came from decides its match.
 */
export const roomInAddress = (parameter = "room"): Room => {
  const { code, invitation } = codeInAddress(parameter);
  return {
    invitation,
    seat: keptByTab(`air-jam-seat-${code}`),
    reach: overWebSocket(urlOf("match", code)),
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
  const url = urlOf("meet", code);
  const place = `air-jam-decides-${code}`;
  const decides = isNew || sessionStorage.getItem(place) !== null;
  return {
    invitation,
    seat: keptByTab(`air-jam-seat-${code}`),
    reach: decides
      ? decideHere(startWorker(), {
          url,
          key: keptByTab(place),
          fair,
          kept: matchKeptByTab(code),
        })
      : throughMeeting(url),
  };
};
