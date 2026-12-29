import type { Game } from "../game";
import type { Authority } from "../net/authority";
import { closeCodes } from "./hello";
import {
  Meeting,
  REMEMBER_ROOM_MS,
  type MeetingPage,
  type MeetingRole,
} from "./meeting";
import { roomAtPath, type RoomKind } from "./room-code";
import { MatchTable, type TableOptions } from "./table";

/**
 * From the start of one save to the next. The platform gives no warning
 * before it stops an object, so a match can lose this and the time a save takes.
 */
const SAVE_EVERY_MS = 1_000;
const SAVED = "match";
const CHOSEN = "chosen";
/** Objects tried at once for each match, so that one of them is likely to be near, and how often. */
const CANDIDATES = 8;
const ROUNDS = 2;
/** How often a room's book looks whether its match is still there. */
const LOOK_AFTER_ROOM_MS = 24 * 60 * 60 * 1000;
/** Where a request entered Cloudflare's network, or an object runs in it. */
const TRACE_URL = "https://www.cloudflare.com/cdn-cgi/trace";

const ask = async (
  object: DurableObjectStub,
  question: "place" | "choice" | "life",
  answer?: string,
): Promise<string> => {
  const response = await object.fetch(`https://object/${question}`, {
    method: answer === undefined ? "GET" : "PUT",
    ...(answer !== undefined && { body: answer }),
  });
  if (!response.ok) throw new Error(`An object did not tell its ${question}.`);
  return response.text();
};

/** The room a page asks for, or why it is turned away. */
const roomAskedFor = (kind: RoomKind, request: Request): string | Response => {
  const { origin, pathname } = new URL(request.url);
  const room = roomAtPath(kind, pathname);
  if (!room) return new Response("There is nothing here.", { status: 404 });
  if (request.headers.get("origin") !== origin)
    return new Response("Play it from its own page.", { status: 403 });
  if (request.headers.get("upgrade") !== "websocket")
    return new Response("A match is joined over WebSocket.", { status: 426 });
  return room;
};

/**
 * Answers a page that joins a room: sends it to the object that decides the
 * match there. Only a page of this very site may, or any other could open
 * matches here.
 *
 * Cloudflare puts an object in any of several cities around whoever asked
 * first, which can double the way there, and never moves it. So whoever opens
 * a room has several made, and the match goes to one in their own city.
 */
export const joinRoom = async (
  request: Request<unknown, IncomingRequestCfProperties>,
  objects: DurableObjectNamespace,
): Promise<Response> => {
  const room = roomAskedFor("match", request);
  if (room instanceof Response) return room;
  const named = (name: string) => objects.getByName(name);
  const book = named(`room/${room}`);
  let chosen = await ask(book, "choice");
  if (!chosen) {
    const here = request.cf?.colo ?? "";
    let near: string | undefined;
    for (let round = 0; round < ROUNDS && !near; round += 1) {
      const names = Array.from(
        { length: CANDIDATES },
        (_, index) => `match/${room}/${round * CANDIDATES + index}`,
      );
      const places = await Promise.all(
        names.map((name) => ask(named(name), "place").catch(() => "")),
      );
      near = names[places.indexOf(here)];
    }
    // Two may open a room at once; the first choice written is everyone's.
    chosen = await ask(book, "choice", near ?? `match/${room}/0`);
  }
  return named(chosen).fetch(request);
};

/**
 * A Durable Object class that decides one match of a game for whoever
 * connects to it. Several players' steps cost one running object, so it stays
 * in memory while anyone is there. A restart sets the match back to its last
 * finished save, and with nobody left it is forgotten.
 */
export const matchObject = <Env>(
  game: Game,
  /** The binding of this very class, which `joinRoom` is given too. */
  objects: (env: Env) => DurableObjectNamespace,
  options: Omit<TableOptions, "saved"> = {},
) => {
  return class MatchObject {
    table: MatchTable | null = null;
    timer: ReturnType<typeof setTimeout> | null = null;
    /** When the last save began, and whether it is still on its way to the disk. */
    savingSince = 0;
    saving = false;
    /** The newest step known to be on the disk, and when it was the match's. */
    checkpoint: { tick: number; at: number } | null = null;

    constructor(
      readonly state: DurableObjectState,
      readonly env: Env,
    ) {}

    async fetch(request: Request): Promise<Response> {
      if (request.headers.get("upgrade") !== "websocket")
        return this.answer(request);
      const table = await this.open();
      const { 0: theirs, 1: ours } = new WebSocketPair();
      ours.accept();
      ours.binaryType = "arraybuffer";
      const guest = table.accept(
        {
          send: (message) => ours.send(message),
          // The platform does not say what still waits to leave.
          congested: () => false,
          close: (code, reason) => ours.close(code, reason),
        },
        Date.now(),
      );
      ours.addEventListener("message", ({ data }) =>
        guest.receive(
          typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer),
          Date.now(),
        ),
      );
      ours.addEventListener("close", ({ code }) => {
        guest.closed(Date.now());
        answerClose(ours, code);
      });
      this.run();
      return new Response(null, { status: 101, webSocket: theirs });
    }

    /** What `joinRoom` asks; players' requests only get here to play. */
    private async answer(request: Request): Promise<Response> {
      const { storage } = this.state;
      const { pathname } = new URL(request.url);
      if (pathname === "/place") {
        const trace = await (await fetch(TRACE_URL)).text();
        return new Response(/^colo=(\w+)$/m.exec(trace)?.[1] ?? "");
      }
      if (pathname === "/life")
        return new Response(
          this.table || (await storage.get(SAVED)) ? "alive" : "",
        );
      if (pathname !== "/choice") return new Response(null, { status: 404 });
      let chosen = await storage.get<string>(CHOSEN);
      if (!chosen && request.method === "PUT") {
        const offered = await request.text();
        chosen = await storage.get<string>(CHOSEN);
        if (!chosen) await storage.put(CHOSEN, (chosen = offered));
      }
      if (chosen) await storage.setAlarm(Date.now() + LOOK_AFTER_ROOM_MS);
      return new Response(chosen ?? "");
    }

    /** Every save puts it off, so nobody has been here for as long as seats wait. */
    async alarm(): Promise<void> {
      const { storage } = this.state;
      const chosen = await storage.get<string>(CHOSEN);
      if (chosen) return this.lookAfterRoom(chosen);
      if (this.table && !this.table.empty)
        return storage.setAlarm(Date.now() + this.table.keepSeatMs);
      this.table = null;
      await storage.deleteAll();
    }

    /** A room leads to the same match for as long as that match lives. */
    private async lookAfterRoom(chosen: string): Promise<void> {
      const { storage } = this.state;
      const match = objects(this.env).getByName(chosen);
      if (await ask(match, "life"))
        return storage.setAlarm(Date.now() + LOOK_AFTER_ROOM_MS);
      // Whoever came while the match was asked has set the alarm anew.
      if ((await storage.getAlarm()) === null) await storage.deleteAll();
    }

    get authority(): Authority | null {
      return this.table?.authority ?? null;
    }

    private async open(): Promise<MatchTable> {
      const saved = await this.state.storage.get<string>(SAVED);
      return (this.table ??= new MatchTable(
        game,
        {
          onFault: (fault) => console.error(fault.message),
          onLate: (late) =>
            console.warn(`The match is late. ${JSON.stringify(late)}`),
          ...options,
          saved,
        },
        (numbers) => crypto.getRandomValues(numbers),
        Date.now(),
      ));
    }

    private async save(table: MatchTable, now: number): Promise<void> {
      this.saving = true;
      this.savingSince = now;
      const { tick } = table.authority.match.world;
      const { storage } = this.state;
      try {
        // Otherwise every message to the players would wait for the disk.
        const soon = { allowUnconfirmed: true };
        await Promise.all([
          storage.put(SAVED, table.save(), soon),
          storage.setAlarm(now + table.keepSeatMs, soon),
        ]);
        await storage.sync();
        this.checkpoint = { tick, at: now };
      } catch (error) {
        console.error(`The match could not be saved at step ${tick}.`, error);
      } finally {
        this.saving = false;
      }
    }

    private run(): void {
      if (this.timer !== null) return;
      const table = this.table!;
      const step = () => {
        const now = Date.now();
        try {
          table.advance(now);
        } catch (error) {
          // Another object goes on from the last save, and the pages come back by themselves.
          console.error("The match fell over.", error);
          return this.state.abort("The match fell over.");
        }
        const left = table.empty;
        if (
          left ||
          (!this.saving &&
            (table.seatsChanged || now - this.savingSince >= SAVE_EVERY_MS))
        )
          void this.save(table, now);
        if (left) {
          this.timer = null;
          return;
        }
        this.timer = setTimeout(
          step,
          table.attended ? table.authority.msToNextStep(now) : 100,
        );
      };
      step();
    }
  };
};

const TURN = "turn";

/**
 * Answers a page that closes its socket. The platform does so by itself only
 * from the compatibility date 2026-04-07 on, and then this changes nothing.
 */
const answerClose = (socket: WebSocket, code: number): void => {
  // These two only say that the page gave no code, and may not be sent.
  socket.close(code === 1005 || code === 1006 ? 1000 : code);
};

/** Answers a page that looks for others in a room where one of them decides the match. */
export const meetInRoom = async (
  request: Request,
  objects: DurableObjectNamespace,
): Promise<Response> => {
  const room = roomAskedFor("meet", request);
  if (room instanceof Response) return room;
  return objects.getByName(room).fetch(request);
};

/**
 * The Durable Object behind `meetInRoom`. It can lose all it has in memory, so the
 * platform may put it to sleep with the sockets open, and a room in which
 * nobody speaks costs nothing.
 */
export class MeetingObject {
  private readonly pages = new WeakMap<WebSocket, MeetingPage>();
  private readonly meeting: Meeting;

  constructor(private readonly state: DurableObjectState) {
    const { kv } = state.storage;
    this.meeting = new Meeting(
      () => state.getWebSockets().map((socket) => this.pageOf(socket)),
      {
        get turn() {
          return kv.get<string>(TURN) ?? null;
        },
        set turn(turn) {
          kv.put(TURN, turn);
        },
      },
      () => crypto.getRandomValues(new Uint32Array(1))[0],
    );
  }

  async fetch(): Promise<Response> {
    const { 0: theirs, 1: ours } = new WebSocketPair();
    this.state.acceptWebSocket(ours);
    await this.state.storage.setAlarm(Date.now() + REMEMBER_ROOM_MS);
    return new Response(null, { status: 101, webSocket: theirs });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    try {
      this.meeting.receive(
        this.pageOf(socket),
        typeof message === "string" ? message : new Uint8Array(message),
        Date.now(),
      );
    } catch {
      socket.close(
        closeCodes.misbehaved,
        "That was not a message of this room.",
      );
    }
  }

  webSocketClose(socket: WebSocket, code: number): void {
    this.meeting.closed(this.pageOf(socket));
    answerClose(socket, code);
  }

  webSocketError(socket: WebSocket): void {
    this.meeting.closed(this.pageOf(socket));
  }

  async alarm(): Promise<void> {
    const { state } = this;
    if (state.getWebSockets().length > 0)
      return state.storage.setAlarm(Date.now() + REMEMBER_ROOM_MS);
    await state.storage.deleteAll();
  }

  private pageOf(socket: WebSocket): MeetingPage {
    const page = this.pages.get(socket) ?? asPage(socket);
    this.pages.set(socket, page);
    return page;
  }
}

/** A socket as the room sees it. Its role is kept with the socket, through the object's sleep. */
const asPage = (socket: WebSocket): MeetingPage => ({
  get role() {
    return (socket.deserializeAttachment() as MeetingRole | null) ?? null;
  },
  set role(role) {
    socket.serializeAttachment(role);
  },
  send: (message) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(message);
  },
  close: (code, reason) => socket.close(code, reason),
});
