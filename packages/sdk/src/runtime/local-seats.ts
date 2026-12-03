import { z } from "zod";
import type { AirJamInput } from "../core/input";
import type {
  AirJamInputBindings,
  AirJamKeyboardLayout,
  AirJamKeyCode,
} from "../core/input-bindings";
import {
  GamepadSource,
  KeyboardSource,
  localInputOperationSchema,
  LocalInputReceiver,
  RemoteInputTarget,
  type LocalInputOperation,
  type LocalInputTarget,
} from "../core/local-input";
import { readPreviewControllerParent } from "../preview/identity";
import { embeddedRuntimeParent } from "./embedded-parent";
import { readEmbeddedControllerChildSession } from "./embedded-runtime-adapters";

/**
 * A preview phone launched for a local player carries its seat's label in
 * this query parameter, as its player name, and only such a phone takes
 * local input.
 */
export const AIR_JAM_LOCAL_SEAT_QUERY_PARAM = "airjamLocalSeat";

/** A local player's seat: a stable key per layout or gamepad and the name it plays under. */
export interface LocalSeat {
  key: string;
  label: string;
}

/** A seat whose phone takes input: how to reach it, and when it goes away. */
export interface OpenedLocalSeat {
  send: (operation: LocalInputOperation) => void;
  /** Settles when the seat's phone is removed; the next input asks again. */
  closed: Promise<void>;
}

/** Whoever owns preview phones: opens a phone for a seat, or refuses with null. */
export interface LocalSeatProvider {
  open(seat: LocalSeat): Promise<OpenedLocalSeat | null>;
  /** Keys from this provider's focused seat phones, for the host's existing capture. */
  subscribeKeyboard?: (
    receive: (message: LocalSeatKeyboardMessage) => void,
  ) => () => void;
}

const seatSchema = z
  .object({
    key: z.string().min(1).max(32),
    label: z.string().min(1).max(32),
  })
  .strict();
const seatMessage = <TType extends string>(type: TType) =>
  z.object({ type: z.literal(type), seat: z.string() }).strict();
const phoneReadySchema = z
  .object({ type: z.literal("airjam.local-seat.ready") })
  .strict();
const phoneInputSchema = z
  .object({
    type: z.literal("airjam.local-seat.input"),
    operation: localInputOperationSchema,
  })
  .strict();
/** Key transitions sent back through a seat phone's declared parents. */
export const localSeatKeyboardSchema = z
  .object({
    type: z.literal("airjam.local-seat.keyboard"),
    event: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("keydown"),
          code: z.string(),
          repeat: z.boolean(),
        })
        .strict(),
      z.object({ kind: z.literal("keyup"), code: z.string() }).strict(),
      z.object({ kind: z.literal("blur") }).strict(),
    ]),
  })
  .strict();
export type LocalSeatKeyboardMessage = z.infer<typeof localSeatKeyboardSchema>;

const availableSchema = z
  .object({ type: z.literal("airjam.local-seat.available") })
  .strict();
const unavailableSchema = z
  .object({ type: z.literal("airjam.local-seat.unavailable") })
  .strict();
const openedSchema = seatMessage("airjam.local-seat.opened");
const refusedSchema = seatMessage("airjam.local-seat.refused");
const closedSchema = seatMessage("airjam.local-seat.closed");

/*
 * The seat protocol between an embedded game host and the product that
 * frames it, with every message posted to a declared origin:
 *
 * - host → parent `airjam.local-seat.query`; a parent that provides seats
 *   answers `airjam.local-seat.available`, and only then does the host take
 *   keys and gamepads. Withdrawing the provider releases each seat before
 *   `closed`, then sends `unavailable`; the host stops taking input until
 *   the next `available`. This cycle may repeat.
 * - host → parent `airjam.local-seat.request` with a seat; the parent answers
 *   `opened` once that seat's phone takes input, or `refused`, and later
 *   `closed` when the phone is removed, after releasing its controls.
 * - host → parent `airjam.local-seat.input` with the seat's key and one
 *   operation, which the parent hands to the seat's phone.
 * - host → parent `airjam.local-seat.bindings` beside its query: the keys
 *   and gamepad controls of each of its controls, for the product to draw.
 *
 * A seat's phone takes operations only from its direct parent frame, at the
 * parent origin its preview launch declares (`parentOrigin`, else the phone's
 * own origin), and says `airjam.local-seat.ready` to it. A product showing a phone in its own
 * window frames the phone in a page of its own and relays to that page; it
 * never messages a phone in another window directly. A phone page that
 * frames its game's own controller relays the same way: it says ready once
 * that controller says ready to it, its declared embed parent. Controllers
 * built before that relay ignore such a page, so a host whose controller
 * takes it also says `airjam.local-seat.relayed` beside its query; a
 * product whose phones are such pages offers seats only to those games.
 */

/** What a game frame asks of the product that embeds it. */
export const localSeatRequestSchema = z
  .object({ type: z.literal("airjam.local-seat.request"), seat: seatSchema })
  .strict();
export const localSeatQuerySchema = z
  .object({ type: z.literal("airjam.local-seat.query") })
  .strict();
const relayedSchema = z
  .object({ type: z.literal("airjam.local-seat.relayed") })
  .strict();
const keyList = z.array(z.string().max(32)).max(8);
const keyboardBindingSchema = z.union([
  z.string().max(32),
  keyList,
  z
    .object({
      kind: z.literal("keys-axis"),
      negative: keyList,
      positive: keyList,
    })
    .strict(),
  z
    .object({
      kind: z.literal("keys-stick"),
      up: keyList,
      left: keyList,
      down: keyList,
      right: keyList,
    })
    .strict(),
]);
/**
 * Which keys and gamepad controls drive each of the game's controls, sent
 * beside its query so a product can draw them (seat `keyboard-n` plays the
 * n-th layout; every gamepad seat plays the one mapping).
 */
export const localSeatBindingsSchema = z
  .object({
    type: z.literal("airjam.local-seat.bindings"),
    keyboard: z
      .array(z.record(z.string().max(64), keyboardBindingSchema))
      .max(16),
    gamepad: z.record(
      z.string().max(64),
      z.union([z.string().max(32), z.array(z.string().max(32)).max(8)]),
    ),
  })
  .strict();
export type LocalSeatBindings = z.infer<typeof localSeatBindingsSchema>;

/** Whether a game frame says its controllers take seats through a phone page that frames them. */
export const isLocalSeatRelayedMessage = (data: unknown): boolean =>
  relayedSchema.safeParse(data).success;
export const localSeatRelaySchema = z
  .object({
    type: z.literal("airjam.local-seat.input"),
    seat: z.string(),
    operation: localInputOperationSchema,
  })
  .strict();

/** Sends one operation to a local-seat phone's frame. */
export const sendLocalSeatOperation = (
  frame: Window,
  origin: string,
  operation: LocalInputOperation,
): void =>
  frame.postMessage({ type: "airjam.local-seat.input", operation }, origin);
/** Whether a message is a local-seat phone announcing it takes input. */
export const isLocalSeatReadyMessage = (data: unknown): boolean =>
  phoneReadySchema.safeParse(data).success;
/** What a product tells an embedded game frame about its seats. */
export const localSeatMessages = {
  available: () => ({ type: "airjam.local-seat.available" }) as const,
  unavailable: () => ({ type: "airjam.local-seat.unavailable" }) as const,
  opened: (seat: string) =>
    ({ type: "airjam.local-seat.opened", seat }) as const,
  refused: (seat: string) =>
    ({ type: "airjam.local-seat.refused", seat }) as const,
  closed: (seat: string) =>
    ({ type: "airjam.local-seat.closed", seat }) as const,
};

/** A frame's parent and the origin it may talk to. */
export interface LocalSeatParent {
  window: Window;
  origin: string;
}

/**
 * An embedded host asks its declared parent whether it provides seats and
 * calls `onAvailable` each time seats become available and `onUnavailable`
 * when withdrawn or disconnected. A parent that never answers leaves the
 * host's keys and gamepads alone.
 */
export const connectParentSeats = (
  parent: LocalSeatParent,
  bindings: AirJamInputBindings,
  onAvailable: (provider: LocalSeatProvider) => void,
  onUnavailable: () => void = () => {},
): (() => void) => {
  const stop = new AbortController();
  const fromParent = (event: MessageEvent) =>
    event.source === parent.window && event.origin === parent.origin;
  const listen = (onMessage: (event: MessageEvent) => void) =>
    window.addEventListener(
      "message",
      (event) => {
        if (fromParent(event)) onMessage(event);
      },
      { signal: stop.signal },
    );
  const post = (message: object) =>
    parent.window.postMessage(message, parent.origin);

  const closings = new Map<string, () => void>();
  const pending = new Map<string, (opened: OpenedLocalSeat | null) => void>();
  let announced = false;
  let receiveKeyboard:
    | ((message: LocalSeatKeyboardMessage) => void)
    | undefined;
  const withdraw = () => {
    if (announced) onUnavailable();
    announced = false;
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
    for (const close of closings.values()) close();
    closings.clear();
  };
  listen((event) => {
    if (unavailableSchema.safeParse(event.data).success) {
      withdraw();
      return;
    }
    if (availableSchema.safeParse(event.data).success) {
      if (announced) return;
      announced = true;
      onAvailable({
        subscribeKeyboard: (receive) => {
          receiveKeyboard = receive;
          return () => {
            receiveKeyboard = undefined;
          };
        },
        open: (seat) =>
          new Promise((resolve) => {
            pending.set(seat.key, resolve);
            post({ type: "airjam.local-seat.request", seat });
          }),
      });
      return;
    }
    const keyboard = localSeatKeyboardSchema.safeParse(event.data);
    if (keyboard.success && announced) {
      receiveKeyboard?.(keyboard.data);
      return;
    }
    const opened = openedSchema.safeParse(event.data);
    if (opened.success) {
      const key = opened.data.seat;
      const resolve = pending.get(key);
      if (!resolve) return;
      pending.delete(key);
      resolve({
        send: (operation) =>
          post({ type: "airjam.local-seat.input", seat: key, operation }),
        closed: new Promise((close) => closings.set(key, close)),
      });
      return;
    }
    const refused = refusedSchema.safeParse(event.data);
    if (refused.success) {
      pending.get(refused.data.seat)?.(null);
      pending.delete(refused.data.seat);
      return;
    }
    const closed = closedSchema.safeParse(event.data);
    if (closed.success) {
      closings.get(closed.data.seat)?.();
      closings.delete(closed.data.seat);
    }
  });
  post({ type: "airjam.local-seat.query" });
  post({ type: "airjam.local-seat.relayed" });
  post({
    type: "airjam.local-seat.bindings",
    keyboard: bindings.keyboard ?? [],
    gamepad: bindings.gamepad ?? {},
  });
  return () => {
    withdraw();
    stop.abort();
  };
};

/** An embedded game frame, as the product that frames it reaches it. */
export interface LocalSeatGame {
  /** The game document's window, while its frame is mounted. */
  window: () => Window | null;
  origin: string;
}

/**
 * The product side of the seat protocol for one embedded game frame. While
 * it is given a provider, it tells the game it provides seats, opens each
 * seat the game asks for from that provider and relays the seat's input.
 * Without one it refuses seats and closes those it opened, so the game asks
 * again once seats return. A reloaded game gets its open seats back at once.
 */
export const serveLocalSeats = (game: LocalSeatGame) => {
  let provider: LocalSeatProvider | null = null;
  let stopKeyboard: (() => void) | undefined;
  const opened = new Map<string, OpenedLocalSeat>();
  /** Seats being opened, each by its own request. */
  const opening = new Map<string, object>();
  const post = (message: object) =>
    game.window()?.postMessage(message, game.origin);
  const close = (key: string, seat: OpenedLocalSeat) => {
    if (opened.get(key) !== seat) return;
    // The host's eventual stop cannot release through a deleted route.
    seat.send({ op: "release-all" });
    opened.delete(key);
    post(localSeatMessages.closed(key));
  };
  const open = (seat: LocalSeat) => {
    if (opened.has(seat.key)) return post(localSeatMessages.opened(seat.key));
    if (opening.has(seat.key)) return;
    if (!provider) return post(localSeatMessages.refused(seat.key));
    const request = {};
    opening.set(seat.key, request);
    void provider.open(seat).then((result) => {
      if (opening.get(seat.key) !== request) return;
      opening.delete(seat.key);
      if (!result) return post(localSeatMessages.refused(seat.key));
      opened.set(seat.key, result);
      post(localSeatMessages.opened(seat.key));
      void result.closed.then(() => close(seat.key, result));
    });
  };
  const receive = (event: MessageEvent) => {
    if (event.origin !== game.origin || event.source !== game.window()) return;
    if (localSeatQuerySchema.safeParse(event.data).success) {
      if (provider) post(localSeatMessages.available());
      return;
    }
    const request = localSeatRequestSchema.safeParse(event.data);
    if (request.success) return open(request.data.seat);
    const relay = localSeatRelaySchema.safeParse(event.data);
    if (relay.success) opened.get(relay.data.seat)?.send(relay.data.operation);
  };
  window.addEventListener("message", receive);
  /** Offers this provider's seats from now on, or none. */
  const provide = (next: LocalSeatProvider | null) => {
    if (next === provider) return;
    const wasAvailable = provider !== null;
    stopKeyboard?.();
    provider = next;
    stopKeyboard = next?.subscribeKeyboard?.(post);
    for (const key of opening.keys()) post(localSeatMessages.refused(key));
    opening.clear();
    for (const [key, seat] of opened) close(key, seat);
    if (wasAvailable) post(localSeatMessages.unavailable());
    if (next) post(localSeatMessages.available());
  };
  return {
    provide,
    stop() {
      provide(null);
      window.removeEventListener("message", receive);
    },
  };
};

const MAX_QUEUED_OPERATIONS = 256;

/**
 * A seat's controls, asked for on the first operation that does something:
 * operations queue until its phone is ready, a release before then is moot,
 * and a refused or closed seat is asked for again on the next one.
 */
const seatOnFirstInput = (
  provider: LocalSeatProvider,
  seat: LocalSeat,
): LocalInputTarget => {
  type State =
    | { kind: "closed" }
    | { kind: "opening"; queue: LocalInputOperation[] }
    | { kind: "open"; send: OpenedLocalSeat["send"] };
  const closed: State = { kind: "closed" };
  let state: State = closed;
  return new RemoteInputTarget((operation) => {
    if (state.kind === "open") return state.send(operation);
    if (state.kind === "closed") {
      if (operation.op === "release" || operation.op === "release-all") return;
      const opening = {
        kind: "opening" as const,
        queue: [] as LocalInputOperation[],
      };
      state = opening;
      void provider.open(seat).then((opened) => {
        if (state !== opening) return;
        if (!opened) {
          state = closed;
          return;
        }
        const open = { kind: "open" as const, send: opened.send };
        state = open;
        for (const queued of opening.queue) opened.send(queued);
        void opened.closed.then(() => {
          if (state === open) state = closed;
        });
      });
    }
    state.queue.push(operation);
    if (state.queue.length > MAX_QUEUED_OPERATIONS) state.queue.shift();
  });
};

const isEditable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      "input, select, textarea, [contenteditable]:not([contenteditable=false])",
    ) !== null);

/** Keys aimed at the page's own controls, such as typing or activating a button. */
const isInteractive = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      "input, select, textarea, button, a[href], summary, [role=button], [role=link], [role=menuitem], [role=tab]",
    ) !== null);

/** Single-character keys in reading order, so movement keys read as players say them. */
const KEY_READING_ORDER = "1234567890QWERTYUIOPASDFGHJKLZXCVBNM";
const keyName = (code: AirJamKeyCode) =>
  /^(?:Key|Digit)(.)$/.exec(code)?.[1] ?? code;

/**
 * What a keyboard player is called: the keys they move with, or else press,
 * such as "WASD keys", "Arrow keys", "W/S keys" or "Space key". It carries
 * no number: the seat's number on screen is the player's one number.
 */
export const keyboardSeatLabel = (layout: AirJamKeyboardLayout): string => {
  const bindings = Object.values(layout);
  const moving = bindings.flatMap((binding) =>
    binding === undefined || typeof binding === "string" || !("kind" in binding)
      ? []
      : binding.kind === "keys-stick"
        ? [...binding.up, ...binding.left, ...binding.down, ...binding.right]
        : [...binding.negative, ...binding.positive],
  );
  const pressed = bindings.find(
    (binding): binding is AirJamKeyCode | readonly AirJamKeyCode[] =>
      typeof binding === "string" || Array.isArray(binding),
  );
  const keys = [
    ...new Set(
      moving.length > 0
        ? moving
        : typeof pressed === "string"
          ? [pressed]
          : (pressed ?? []),
    ),
  ];
  if (keys.length === 0) return "Keyboard";
  if (keys.every((key) => key.startsWith("Arrow"))) return "Arrow keys";
  if (keys.every((key) => key.startsWith("Numpad"))) return "Numpad keys";
  const names = keys.map(keyName);
  if (names.length === 1) return `${names[0]} key`;
  if (!names.every((name) => KEY_READING_ORDER.includes(name)))
    return "Keyboard";
  names.sort(
    (left, right) =>
      KEY_READING_ORDER.indexOf(left) - KEY_READING_ORDER.indexOf(right),
  );
  return `${names.join(names.length === 2 ? "/" : "")} keys`;
};

/** Makers by what browsers report in a gamepad's id: its name, or its USB vendor. */
const GAMEPAD_MAKERS = [
  ["Xbox", /xbox|xinput|vendor: 045e|^0*45e-/i],
  ["PlayStation", /playstation|dualsense|dualshock|vendor: 054c|^0*54c-/i],
  ["Switch", /nintendo|pro controller|joy-con|vendor: 057e|^0*57e-/i],
] as const;

/**
 * What a gamepad player is called: its maker when the browser says it, so
 * an Xbox and a PlayStation pad read apart. Like a keyboard's, it carries no
 * number; two pads of one kind are told apart by their seats.
 */
export const gamepadSeatLabel = (id: string): string => {
  const maker = GAMEPAD_MAKERS.find(([, pattern]) => pattern.test(id));
  return maker ? `${maker[0]} gamepad` : "Gamepad";
};

/**
 * The host page's local players: each declared keyboard layout and each
 * connected gamepad gets a seat on its first input and drives it while the
 * page has focus.
 */
export const startLocalPlayers = (
  input: AirJamInput,
  bindings: AirJamInputBindings,
  provider: LocalSeatProvider,
): (() => void) => {
  const layouts = bindings.keyboard ?? [];
  const keyboards = layouts.map(
    (layout, index) =>
      new KeyboardSource(
        layout,
        seatOnFirstInput(provider, {
          key: `keyboard-${index + 1}`,
          label: keyboardSeatLabel(layout),
        }),
      ),
  );
  const gamepads = new Map<number, GamepadSource>();

  const pressKey = (code: string, repeat: boolean) => {
    for (const keyboard of keyboards) keyboard.keyDown(code, repeat);
  };
  const keydown = (event: KeyboardEvent) => {
    if (isInteractive(event.target)) return;
    if (keyboards.some((keyboard) => keyboard.handles(event.code))) {
      event.preventDefault();
      pressKey(event.code, event.repeat);
    }
  };
  const keyup = (event: KeyboardEvent) => {
    for (const keyboard of keyboards) keyboard.keyUp(event.code);
  };
  const releaseAll = () => {
    for (const keyboard of keyboards) keyboard.release();
    for (const gamepad of gamepads.values()) gamepad.release();
  };
  const releaseWhenHidden = () => {
    if (document.hidden) releaseAll();
  };

  const stopKeyboard = provider.subscribeKeyboard?.(({ event }) => {
    if (event.kind === "keydown") pressKey(event.code, event.repeat);
    else if (event.kind === "keyup")
      for (const keyboard of keyboards) keyboard.keyUp(event.code);
    else releaseAll();
  });

  let frame = 0;
  const poll = () => {
    frame = requestAnimationFrame(poll);
    if (!bindings.gamepad || !document.hasFocus()) return;
    const connected = new Set<number>();
    for (const pad of navigator.getGamepads?.() ?? []) {
      if (!pad || pad.mapping !== "standard") continue;
      connected.add(pad.index);
      let source = gamepads.get(pad.index);
      if (!source) {
        source = new GamepadSource(
          bindings.gamepad,
          input,
          seatOnFirstInput(provider, {
            key: `gamepad-${pad.index + 1}`,
            label: gamepadSeatLabel(pad.id),
          }),
        );
        gamepads.set(pad.index, source);
      }
      source.update(pad);
    }
    // An unplugged pad lets go of everything; plugged in again, it starts clean.
    for (const [index, source] of gamepads)
      if (!connected.has(index)) {
        source.release();
        gamepads.delete(index);
      }
  };

  window.addEventListener("keydown", keydown);
  window.addEventListener("keyup", keyup);
  window.addEventListener("blur", releaseAll);
  document.addEventListener("visibilitychange", releaseWhenHidden);
  if (bindings.gamepad) frame = requestAnimationFrame(poll);
  return () => {
    stopKeyboard?.();
    cancelAnimationFrame(frame);
    window.removeEventListener("keydown", keydown);
    window.removeEventListener("keyup", keyup);
    window.removeEventListener("blur", releaseAll);
    document.removeEventListener("visibilitychange", releaseWhenHidden);
    releaseAll();
  };
};

/** The seat label a local-seat phone was launched with, or null for an ordinary phone. */
export const readLocalSeatLabel = (): string | null =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get(
        AIR_JAM_LOCAL_SEAT_QUERY_PARAM,
      );

/** A local-seat phone's declared parent, or null for any other page. */
const localSeatPhoneParent = () =>
  readLocalSeatLabel() === null ? null : readPreviewControllerParent();

/** Reports keys without changing the phone's focus or its own menu behaviour. */
const relayPhoneKeyboard = (parent: LocalSeatParent): (() => void) => {
  const page = window;
  const held = new Set<string>();
  const send = (event: LocalSeatKeyboardMessage["event"]) =>
    parent.window.postMessage(
      { type: "airjam.local-seat.keyboard", event },
      parent.origin,
    );
  const keydown = (event: KeyboardEvent) => {
    if (isEditable(event.target)) return;
    held.add(event.code);
    send({ kind: "keydown", code: event.code, repeat: event.repeat });
  };
  const keyup = (event: KeyboardEvent) => {
    if (held.delete(event.code)) send({ kind: "keyup", code: event.code });
  };
  const release = () => {
    if (held.size === 0) return;
    held.clear();
    send({ kind: "blur" });
  };
  page.addEventListener("keydown", keydown);
  page.addEventListener("keyup", keyup);
  page.addEventListener("blur", release);
  return () => {
    page.removeEventListener("keydown", keydown);
    page.removeEventListener("keyup", keyup);
    page.removeEventListener("blur", release);
    release();
  };
};

/**
 * The phone side: a local-seat phone, or the game controller a phone page
 * embeds, applies operations from its declared parent to its own controls.
 */
export const listenForLocalSeatInput = (
  target: LocalInputTarget | null,
): (() => void) => {
  const embedded = readEmbeddedControllerChildSession();
  const parent = embedded
    ? embeddedRuntimeParent(embedded.topology)
    : localSeatPhoneParent();
  if (!target || !parent) return () => {};
  const receiver = new LocalInputReceiver(target);
  let stopKeyboard = embedded ? undefined : relayPhoneKeyboard(parent);
  const onMessage = (event: MessageEvent) => {
    if (event.source !== parent.window || event.origin !== parent.origin)
      return;
    const message = phoneInputSchema.safeParse(event.data);
    if (message.success) {
      stopKeyboard ??= relayPhoneKeyboard(parent);
      receiver.apply(message.data.operation);
    }
  };
  window.addEventListener("message", onMessage);
  parent.window.postMessage({ type: "airjam.local-seat.ready" }, parent.origin);
  return () => {
    window.removeEventListener("message", onMessage);
    stopKeyboard?.();
    receiver.apply({ op: "release-all" });
  };
};

/**
 * A local-seat phone page that shows its game's own controller in a frame
 * hands its seat to that frame: it says it takes input once the frame does
 * and passes each operation from its declared parent on to the frame.
 */
export const relayLocalSeatInput = (frame: LocalSeatGame): (() => void) => {
  const parent = localSeatPhoneParent();
  if (!parent) return () => {};
  const stopKeyboard = relayPhoneKeyboard(parent);
  const onMessage = (event: MessageEvent) => {
    const game = frame.window();
    if (!game) return;
    if (event.source === parent.window && event.origin === parent.origin) {
      const message = phoneInputSchema.safeParse(event.data);
      if (message.success) game.postMessage(message.data, frame.origin);
      return;
    }
    if (event.source !== game || event.origin !== frame.origin) return;
    if (isLocalSeatReadyMessage(event.data))
      parent.window.postMessage(
        { type: "airjam.local-seat.ready" },
        parent.origin,
      );
    const keyboard = localSeatKeyboardSchema.safeParse(event.data);
    if (keyboard.success)
      parent.window.postMessage(keyboard.data, parent.origin);
  };
  window.addEventListener("message", onMessage);
  return () => {
    window.removeEventListener("message", onMessage);
    stopKeyboard();
  };
};
