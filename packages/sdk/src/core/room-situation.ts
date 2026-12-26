import type { RoomCloseReason } from "../room-protocol";

/**
 * How a screen or a phone stands with its room, as one fact its runtime keeps
 * for whoever draws the surface. It says what happened, never how to say it:
 * `describeRoomSituation` has the words.
 */
export type RoomSituation =
  /** In the room, with nothing to tell. */
  | { readonly kind: "settled" }
  /** In the room; the match stopped while nobody could play and waits for anyone to go on. */
  | { readonly kind: "waiting" }
  /** The first connection is under way. */
  | { readonly kind: "joining" }
  /** Never in the room yet; the connection keeps failing and trying. */
  | { readonly kind: "unreachable" }
  /** Was in the room; the link dropped and is coming back. */
  | { readonly kind: "reconnecting" }
  /** Screen: its room waits for a free place; `position` counts from 1. */
  | { readonly kind: "queued"; readonly position: number }
  /** Screen: the room service takes no more hosts now; it asks again by itself. */
  | { readonly kind: "busy" }
  /** Screen: its room ended while it was away and took its players with it; this is a new one. */
  | { readonly kind: "renewed" }
  /** Phone: seated, but the screen has left the room. */
  | { readonly kind: "screen-away" }
  /**
   * Phone: the room no longer knows the place it held. The place was given up
   * while it was away, or the room itself is gone; the answer is the same.
   */
  | { readonly kind: "place-freed" }
  /** Phone: gave its own place up. */
  | { readonly kind: "left" }
  /** The room said no, or ended, for good. */
  | { readonly kind: "ended"; readonly reason: RoomCloseReason };

/** A situation in a person's words. */
export interface RoomNotice {
  readonly situation: RoomSituation;
  readonly title: string;
  readonly detail: string;
  /** It mends by itself; the person only has to wait. */
  readonly waiting: boolean;
  /** The one thing to press, when pressing helps. */
  readonly action: string | null;
  /** Phone: another code may get it in, so this is the place to type one. */
  readonly asksForCode: boolean;
}

export type RoomSurface = "screen" | "phone";

type Words = Pick<RoomNotice, "title" | "detail"> &
  Partial<Pick<RoomNotice, "waiting" | "action" | "asksForCode">>;

/**
 * Short interruptions heal before anyone needs to read about them. Past this
 * people are told, and the game waits for them.
 */
export const SCREEN_LINK_QUIET_MS = 2_000;
const PHONE_LINK_QUIET_MS = 1_500;
const SCREEN_AWAY_QUIET_MS = 2_000;
/** By now a screen that was only reloaded is back; one opened anew has a new code. */
const SCREEN_BACK_ELSEWHERE_MS = 12_000;
const FIRST_CONNECTION_QUIET_MS = 5_000;
const LONG_WAIT_MS = 20_000;

const screenWords = (
  situation: RoomSituation,
  elapsedMs: number,
): Words | null => {
  switch (situation.kind) {
    case "joining":
    case "unreachable":
      return elapsedMs < FIRST_CONNECTION_QUIET_MS
        ? null
        : {
            title: "Can’t reach Air Jam yet",
            detail: "Still trying. Check that this screen is online.",
            waiting: true,
          };
    case "reconnecting":
      return elapsedMs < SCREEN_LINK_QUIET_MS
        ? null
        : {
            title: "This screen lost its connection",
            detail:
              elapsedMs < LONG_WAIT_MS
                ? "It’s trying again. Phones come back by themselves."
                : "Still trying. Check that this screen is online.",
            waiting: true,
          };
    case "queued":
      return {
        title: "Air Jam is full right now",
        detail:
          situation.position <= 1
            ? "You’re next. Your room opens by itself."
            : `You’re number ${situation.position} in line. Your room opens by itself.`,
        waiting: true,
      };
    case "busy":
      return {
        title: "Air Jam is busy right now",
        detail: "Still trying. Your room opens by itself.",
        waiting: true,
      };
    case "waiting":
      return {
        title: "The game waited for you",
        detail: "Tap Continue on a phone, or press any key here.",
      };
    case "renewed":
      return {
        title: "This screen was away, so the room is new",
        detail: "Scan the code to come back in.",
      };
    case "ended":
      switch (situation.reason) {
        case "replaced":
          return {
            title: "This game is open in another tab",
            detail: "Only one screen can run the room.",
            action: "Play here",
          };
        case "unsupported-version":
          return {
            title: "This page is out of date",
            detail: "Reload it to keep playing.",
            action: "Reload",
          };
        default:
          return {
            title: "This screen couldn’t open a room",
            detail: "Phones can’t join until it does.",
            action: "Try again",
          };
      }
    case "settled":
    case "screen-away":
    case "place-freed":
    case "left":
      return null;
  }
};

const phoneWords = (
  situation: RoomSituation,
  elapsedMs: number,
): Words | null => {
  switch (situation.kind) {
    case "joining":
    case "unreachable":
      return elapsedMs < FIRST_CONNECTION_QUIET_MS
        ? null
        : {
            title: "Still trying to join",
            detail:
              "Check that this phone is online. The Wi‑Fi the big screen uses is a good choice.",
            waiting: true,
          };
    case "reconnecting":
      return elapsedMs < PHONE_LINK_QUIET_MS
        ? null
        : elapsedMs < LONG_WAIT_MS
          ? {
              title: "Reconnecting…",
              detail:
                "Your phone lost the connection for a moment. You’ll be back in the game as soon as it returns.",
              waiting: true,
            }
          : {
              title: "Still reconnecting…",
              detail: "Check that this phone is online.",
              waiting: true,
            };
    case "screen-away":
      return elapsedMs < SCREEN_AWAY_QUIET_MS
        ? null
        : elapsedMs < SCREEN_BACK_ELSEWHERE_MS
          ? {
              title: "The big screen went away",
              detail:
                "It’s not your phone. Your place is kept while we wait for the screen.",
              waiting: true,
            }
          : {
              title: "The big screen went away",
              detail:
                "Still waiting for it. If it’s back with a new code, type that one here.",
              waiting: true,
              asksForCode: true,
            };
    case "waiting":
      return {
        title: "The game waited for you",
        detail: "It goes on for everyone when you’re ready.",
        action: "Continue",
      };
    case "place-freed":
      return {
        title: "You were away a while",
        detail:
          "Same code on the big screen? Join again. If it’s a new one, type it here.",
        action: "Join again",
        asksForCode: true,
      };
    case "ended":
      switch (situation.reason) {
        case "not-found":
          return {
            title: "No game has this code",
            detail: "Check the code on the big screen and type it again.",
            action: "Try again",
            asksForCode: true,
          };
        case "closed":
          return {
            title: "The big screen closed this room",
            detail: "If it’s on again, join with the new code it shows.",
            asksForCode: true,
          };
        case "full":
          return {
            title: "This game is full",
            detail: "Every place is taken. Try again when someone leaves.",
            action: "Try again",
          };
        case "locked":
          return {
            title: "This room is closed to new players",
            detail: "Ask someone who’s playing to let new players in.",
            action: "Try again",
          };
        case "removed":
          return {
            title: "You were taken out of the room",
            detail: "Someone at the big screen freed your place.",
            action: "Join again",
          };
        case "replaced":
          return {
            title: "You’re playing in another tab",
            detail: "This phone’s controller moved there.",
            action: "Play here",
          };
        case "unsupported-version":
          return {
            title: "This page is out of date",
            detail: "Reload it to keep playing.",
            action: "Reload",
          };
        default:
          return {
            title: "This phone couldn’t join",
            detail:
              "Check your connection and that the big screen is still on.",
            action: "Try again",
          };
      }
    case "settled":
    case "queued":
    case "busy":
    case "renewed":
    case "left":
      return null;
  }
};

/**
 * What to tell the person at this surface about its room, or null when there
 * is nothing worth interrupting them for. `elapsedMs` is how long the
 * situation has lasted: a blink stays quiet, and a long wait says what to check.
 */
export const describeRoomSituation = (
  situation: RoomSituation,
  surface: RoomSurface,
  elapsedMs: number,
): RoomNotice | null => {
  const words = (surface === "screen" ? screenWords : phoneWords)(
    situation,
    elapsedMs,
  );
  return (
    words && {
      waiting: false,
      action: null,
      asksForCode: false,
      ...words,
      situation,
    }
  );
};
