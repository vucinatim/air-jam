import type { Goodbye } from "./line";

/** What a page says to the worker that decides its match. */
export type ToWorker =
  | {
      readonly type: "decide";
      /** Where the room is that introduces guests, and the key that says who decides there. */
      readonly url: string;
      readonly key: string;
      readonly fair: boolean;
      /** What it last said was saved, to go on with that match. */
      readonly saved: string | null;
    }
  /** The page's own player, over a port of theirs. */
  | { readonly type: "own"; readonly port: MessagePort }
  /** A guest's direct line. */
  | {
      readonly type: "channel";
      readonly guest: number;
      readonly channel: RTCDataChannel;
    }
  | { readonly type: "tell"; readonly guest: number; readonly words: string };

/** What it answers. Only a page can make a direct line, so it hears of the guests. */
export type FromWorker =
  | { readonly type: "saved"; readonly match: string }
  | { readonly type: "came"; readonly guest: number }
  | { readonly type: "left"; readonly guest: number }
  | { readonly type: "told"; readonly guest: number; readonly words: string };

/** What the page's own player says over the port: a greeting, controls, or null when they leave. */
export type FromOwn = string | Uint8Array | null;
export type ToOwn = Uint8Array | Goodbye;
