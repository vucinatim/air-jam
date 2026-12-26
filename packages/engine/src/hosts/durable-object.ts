import type { Game } from "../game";
import type { Authority } from "../net/authority";
import { MatchTable, type TableOptions } from "./table";

/**
 * From the start of one save to the next. The platform gives no warning
 * before it stops an object, so a match can lose this and the time a save takes.
 */
const SAVE_EVERY_MS = 2_000;
const SAVED = "match";
const CHOSEN = "chosen";
/** Objects tried at once for each match, so that one of them is likely to be near, and how often. */
const CANDIDATES = 8;
const ROUNDS = 2;
/** How long a room is remembered after somebody last came to it. */
const REMEMBER_ROOM_MS = 7 * 24 * 60 * 60 * 1000;
/** Where a request entered Cloudflare's network, or an object runs in it. */
const TRACE_URL = "https://www.cloudflare.com/cdn-cgi/trace";

const ask = async (
  object: DurableObjectStub,
  question: "place" | "choice",
  answer?: string,
): Promise<string> => {
  const response = await object.fetch(`https://object/${question}`, {
    method: answer === undefined ? "GET" : "PUT",
    ...(answer !== undefined && { body: answer }),
  });
  if (!response.ok) throw new Error(`An object did not tell its ${question}.`);
  return response.text();
};

/**
 * Sends a player to the object that decides a room's match. Cloudflare puts
 * an object in any of several cities around whoever asked first, which can
 * double the way there, and never moves it. So whoever opens a room has
 * several made, and the match goes to one in the city they came in through.
 */
export const joinRoom = async (
  request: Request<unknown, IncomingRequestCfProperties>,
  objects: DurableObjectNamespace,
  room: string,
): Promise<Response> => {
  if (request.headers.get("upgrade") !== "websocket")
    return new Response("A match is joined over WebSocket.", { status: 426 });
  const named = (name: string) => objects.get(objects.idFromName(name));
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
export const matchObject = (
  game: Game,
  options: Omit<TableOptions, "saved"> = {},
) =>
  class MatchObject {
    table: MatchTable | null = null;
    timer: ReturnType<typeof setTimeout> | null = null;
    /** When the last save began, and whether it is still on its way to the disk. */
    savingSince = 0;
    saving = false;
    /** The newest step known to be on the disk, and when it was the match's. */
    checkpoint: { tick: number; at: number } | null = null;

    constructor(readonly state: DurableObjectState) {}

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
      ours.addEventListener("close", () => guest.closed(Date.now()));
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
      if (pathname !== "/choice") return new Response(null, { status: 404 });
      let chosen = await storage.get<string>(CHOSEN);
      if (!chosen && request.method === "PUT") {
        const offered = await request.text();
        chosen = await storage.get<string>(CHOSEN);
        if (!chosen) await storage.put(CHOSEN, (chosen = offered));
      }
      if (chosen) await storage.setAlarm(Date.now() + REMEMBER_ROOM_MS);
      return new Response(chosen ?? "");
    }

    /** Everyone has been gone for as long as their seats waited. */
    async alarm(): Promise<void> {
      if (this.table && !this.table.empty) return;
      this.table = null;
      await this.state.storage.deleteAll();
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
        await storage.put(SAVED, table.save(), { allowUnconfirmed: true });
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
        table.advance(now);
        const left = table.empty;
        if (
          left ||
          (!this.saving &&
            (table.seatsChanged || now - this.savingSince >= SAVE_EVERY_MS))
        )
          void this.save(table, now);
        if (left) {
          this.timer = null;
          void this.state.storage.setAlarm(now + table.keepSeatMs);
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
