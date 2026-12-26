import type { Goodbye } from "./line";

/** What a page says to the worker that decides its match. */
export type ToWorker =
  | {
      readonly type: "decide";
      /** Where the room is that introduces guests. */
      readonly url: string;
      /** This page's turn to decide there, and those it follows. */
      readonly turn: string;
      readonly follows: readonly string[];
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
  | { readonly type: "tell"; readonly guest: number; readonly words: string }
  /** The page's own player leaves for good, and the match with them. */
  | { readonly type: "leave" };

/** What it answers. Only a page can make a direct line, so it hears of the guests. */
export type FromWorker =
  | { readonly type: "saved"; readonly match: string }
  /** The room knows this page's turn. */
  | { readonly type: "decides" }
  /** It decides no more, and needs nothing of this page. */
  | { readonly type: "stopped" }
  | { readonly type: "came"; readonly guest: number }
  | { readonly type: "left"; readonly guest: number }
  /** A direct line to them is no longer needed. */
  | { readonly type: "done"; readonly guest: number }
  | { readonly type: "told"; readonly guest: number; readonly words: string };

/** What the page's own player says over the port: a greeting, then controls. */
export type FromOwn = string | Uint8Array;
export type ToOwn = Uint8Array | Goodbye;
