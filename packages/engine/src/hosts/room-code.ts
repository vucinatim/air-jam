const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const LENGTH = 10;
const ROOM_PATH = /^\/match\/([a-z0-9]{10})$/;

export const isRoomCode = (text: string): boolean =>
  ROOM_PATH.test(pathOfRoom(text));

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

/** Where on a game's own site the match of a room is joined. */
export const pathOfRoom = (code: string): string => `/match/${code}`;

export const roomAtPath = (path: string): string | null =>
  ROOM_PATH.exec(path)?.[1] ?? null;
