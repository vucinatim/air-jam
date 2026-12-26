const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const LENGTH = 10;
const ROOM_PATH = /^\/(match|meet)\/([a-z0-9]{10})$/;

/** Whether the site decides a room's match, or introduces pages to the one of them that does. */
export type RoomKind = "match" | "meet";

export const isRoomCode = (text: string): boolean =>
  roomAtPath("match", pathOfRoom("match", text)) !== null;

/** Nobody finds a room by trying: there are three thousand million million. */
export const newRoomCode = (): string => {
  let code = "";
  while (code.length < LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // The bytes left over would make the first letters likelier.
    if (byte < 256 - (256 % LETTERS.length))
      code += LETTERS[byte % LETTERS.length];
  }
  return code;
};

/** Where on a game's own site a room is. */
export const pathOfRoom = (kind: RoomKind, code: string): string =>
  `/${kind}/${code}`;

export const roomAtPath = (kind: RoomKind, path: string): string | null => {
  const [, at, code] = ROOM_PATH.exec(path) ?? [];
  return at === kind ? code : null;
};
