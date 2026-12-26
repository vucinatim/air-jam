import { goodbyeSchema, type Goodbye } from "./line";

/** What goes from end to end through a room that carries a match, told apart by its first byte. */
const TEXT = 0;
const BYTES = 1;
const GOODBYE = 2;

export type Carried = string | Uint8Array | Goodbye;

const marked = (mark: number, bytes: Uint8Array): Uint8Array => {
  const whole = new Uint8Array(1 + bytes.byteLength);
  whole[0] = mark;
  whole.set(bytes, 1);
  return whole;
};

export const writeCarried = (message: Carried): Uint8Array => {
  if (message instanceof Uint8Array) return marked(BYTES, message);
  const [mark, text] =
    typeof message === "string"
      ? [TEXT, message]
      : [GOODBYE, JSON.stringify(message)];
  return marked(mark, new TextEncoder().encode(text));
};

export const readCarried = (whole: Uint8Array): Carried => {
  const rest = whole.subarray(1);
  if (whole[0] === BYTES) return rest;
  const text = new TextDecoder().decode(rest);
  return whole[0] === TEXT ? text : goodbyeSchema.parse(JSON.parse(text));
};
