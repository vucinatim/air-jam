import type { Game } from "../game";
import type { Authority } from "../net/authority";
import { MatchTable, type TableOptions } from "./table";

/**
 * From the start of one save to the next. The platform gives no warning
 * before it stops an object, so a match can lose this and the time a save takes.
 */
const SAVE_EVERY_MS = 2_000;
const SAVED = "match";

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
        return new Response("A match is joined over WebSocket.", {
          status: 426,
        });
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
