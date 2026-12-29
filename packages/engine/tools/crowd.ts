import { WebSocket } from "ws";
import type { Game } from "../src/game";
import { newRoomCode, pathOfRoom } from "../src/hosts/room-code";
import { completeInputState, ControlSampler } from "../src/input";
import { ByteWriter } from "../src/net/bytes";
import {
  languageOf,
  readAuthorityMessage,
  writeClientMessage,
  type NumberedCommand,
  type StampedControls,
} from "../src/net/messages";

/**
 * Many people at a real host over real sockets. They speak the true messages
 * and move their controls, but work nothing out, so one small process holds a
 * whole crowd and the host does all the work it would do for real players.
 */

/** What somebody does who doesn't behave. */
export type Mischief =
  | "reads nothing"
  | "sends too much"
  | "asks for everything again"
  | "sends commands without end"
  | "sends nonsense"
  | "greets with a book"
  | "knocks without end";

const at = (values: readonly number[], share: number): number =>
  [...values].sort((one, other) => one - other)[
    Math.min(values.length - 1, Math.floor(values.length * share))
  ] ?? 0;

const CONNECT_AGAIN_MS = 500;
const seatKey = () => crypto.randomUUID();

export class Person {
  private socket: WebSocket | null = null;
  private readonly writer = new ByteWriter();
  private readonly sampler: ControlSampler;
  private readonly seat = seatKey();
  private readonly language: number;
  private page = Math.floor(Math.random() * 2 ** 32);
  private run = 0;
  private confirmed = 0;
  /** The newest step heard of, and when. */
  private tick = 0;
  private heardAt: number | null = null;
  private said = 0;
  private steps: StampedControls[] = [];
  private commands = 0;
  private lostAt: number | null = null;
  private isGone = false;
  private readonly began = performance.now();
  readonly trips: number[] = [];
  readonly gaps: number[] = [];
  readonly closes: Record<string, number> = {};
  /** How long it took each time to be back in the match. */
  readonly away: number[] = [];
  /** Steps the match was set back, each time another machine went on with it. */
  readonly setBack: number[] = [];
  /** What came in each second: how much news, its longest way there and back, the match's step. */
  readonly seconds: { news: number; worstMs: number; tick: number }[] = [];
  bytes = 0;
  messages = 0;
  firstTick: number | null = null;
  firstAt = 0;

  constructor(
    private readonly game: Game,
    private readonly site: string | null,
    private readonly room: string,
    readonly name: string,
    private readonly mischief: Mischief | null = null,
  ) {
    this.language = languageOf(game);
    this.sampler = new ControlSampler(game.input);
    if (site) this.come();
  }

  /** Somebody without a socket: whoever makes them hands on what they say and hear, in a time of their own. */
  static offline(game: Game, name: string): Person {
    return new Person(game, null, "", name);
  }
  speaks: ((bytes: Uint8Array) => void) | null = null;

  private come(): void {
    if (this.isGone || !this.site) return;
    const url = new URL(pathOfRoom("match", this.room), this.site);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url, { origin: new URL(this.site).origin });
    this.socket = socket;
    this.confirmed = 0;
    socket.on("open", () => {
      const name =
        this.mischief === "greets with a book"
          ? "x".repeat(900_000)
          : this.name;
      if (this.mischief !== "knocks without end")
        socket.send(JSON.stringify({ seat: this.seat, name }));
      if (this.mischief === "reads nothing") socket.pause();
    });
    socket.on("message", (data: Buffer) =>
      this.hear(new Uint8Array(data), performance.now()),
    );
    socket.on("error", () => {});
    socket.on("close", (code) => {
      if (this.socket !== socket || this.isGone) return;
      this.closes[code] = (this.closes[code] ?? 0) + 1;
      this.lostAt ??= performance.now();
      this.socket = null;
      setTimeout(() => this.come(), CONNECT_AGAIN_MS);
    });
  }

  hear(bytes: Uint8Array, now: number): void {
    this.bytes += bytes.byteLength;
    this.messages += 1;
    const message = readAuthorityMessage(bytes, this.game, this.language);
    if (message.type !== "snapshot") {
      this.closes[message.type] = (this.closes[message.type] ?? 0) + 1;
      return;
    }
    const { header } = message;
    if (header.run !== this.run) {
      if (this.run !== 0) this.setBack.push(this.tick - header.tick);
      this.run = header.run;
      this.said = 0;
      this.steps = [];
    }
    if (this.lostAt !== null) this.away.push(now - this.lostAt);
    else if (this.heardAt !== null) this.gaps.push(now - this.heardAt);
    this.lostAt = null;
    this.heardAt = now;
    this.tick = header.tick;
    this.confirmed = header.revision;
    if (this.firstTick === null) {
      this.firstTick = header.tick;
      this.firstAt = now;
    }
    if (header.echo > 0) {
      const trip = ((now >>> 0) - header.echo - header.heldMs) | 0;
      this.trips.push(trip);
      const second = Math.floor((now - this.began) / 1000);
      const known = (this.seconds[second] ??= { news: 0, worstMs: 0, tick: 0 });
      known.news += 1;
      known.worstMs = Math.max(known.worstMs, trip);
      known.tick = header.tick;
    }
  }

  /** One sixtieth of a second of somebody who runs about and fires. */
  frame(now: number): void {
    const { socket, mischief } = this;
    if (mischief === "knocks without end") {
      for (let index = 0; index < 3; index += 1) this.come();
      return;
    }
    if (!this.speaks && socket?.readyState !== WebSocket.OPEN) return;
    if (mischief === "sends nonsense") {
      const bytes = crypto.getRandomValues(new Uint8Array(200));
      bytes[0] = 1;
      this.tell(bytes);
      return;
    }
    if (this.run !== 0) this.step(now);
    if (mischief === "asks for everything again") {
      this.page = (this.page + 1) >>> 0;
      this.confirmed = 0;
    }
    const again = mischief === "sends too much" ? 40 : 1;
    for (let index = 0; index < again; index += 1) this.say(now);
  }

  private step(now: number): void {
    const { input, stepsPerSecond } = this.game;
    const ahead = Math.ceil(
      ((at(this.trips.slice(-40), 0.9) + 20) * 60) / 1000,
    );
    const due =
      this.tick +
      Math.round(((now - this.heardAt!) * stepsPerSecond) / 1000) +
      ahead;
    const turn = (now - this.began) / 1000;
    const held = Object.fromEntries(
      Object.entries(input).map(([key, { kind }]) => [
        key,
        kind === "button"
          ? Math.sin(turn * 3 + key.length) > 0.6
          : kind === "axis"
            ? Math.sin(turn)
            : kind === "gaze"
              ? { yaw: turn, pitch: 0 }
              : { x: Math.sin(turn), y: Math.cos(turn) },
      ]),
    );
    for (let tick = Math.max(this.said + 1, due - 5); tick <= due; tick += 1) {
      this.steps.push({
        tick,
        controls: this.sampler.sample(completeInputState(input, held as never)),
        seen: {
          others: this.tick - 0.5,
          ...(this.game.awaitsPlayers && {
            known: this.tick,
            between: [this.tick - 1, this.tick] as const,
          }),
          things: [],
        },
      });
      this.said = tick;
    }
  }

  private say(now: number): void {
    const commands: NumberedCommand[] =
      this.mischief === "sends commands without end" && this.game.commands[0]
        ? Array.from({ length: 16 }, (_, index) => ({
            number: this.commands + index + 1,
            name: this.game.commands[index % this.game.commands.length].name,
            payload: "x".repeat(900),
          }))
        : [];
    this.commands += commands.length;
    const writer = this.writer.start();
    writeClientMessage(writer, this.game, {
      page: this.page,
      run: this.run,
      sentAt: now >>> 0,
      lateMs: 0,
      slow: false,
      ready: true,
      paused: false,
      confirmed: this.confirmed,
      steps: this.steps.splice(0).slice(-60),
      commands,
      answered: Math.max(0, this.commands - 16),
    });
    this.tell(writer.finish());
  }

  private tell(bytes: Uint8Array): void {
    if (this.speaks) this.speaks(bytes);
    else this.socket!.send(bytes);
  }

  /** Loses the line, and comes back like any page. */
  drop(): void {
    this.socket?.terminate();
  }

  leave(): void {
    this.isGone = true;
    this.socket?.close();
  }

  get told() {
    const now = performance.now();
    const seconds = (now - this.firstAt) / 1000;
    const { stepsPerSecond } = this.game;
    return {
      name: this.name,
      tripMs: Math.round(at(this.trips, 0.5)),
      tripLateMs: Math.round(at(this.trips, 0.99)),
      longestSilenceMs: Math.round(Math.max(0, ...this.gaps)),
      silence1In100Ms: Math.round(at(this.gaps, 0.99)),
      /** 1 is a match that keeps up with the clock. */
      pace:
        this.firstTick === null
          ? 0
          : (this.tick - this.firstTick) / stepsPerSecond / seconds,
      downKb: this.bytes / 1000 / seconds,
      closes: this.closes,
      awayMs: this.away.map(Math.round),
      setBack: this.setBack,
    };
  }
}

/** Every second another one loses the line. */
export const comeAndGo = (second: number, all: Person[]): void =>
  all[second % all.length].drop();

/** Fills rooms and keeps everybody moving. `during` is told every second which second it is. */
export const gather = async (
  game: Game,
  {
    site,
    rooms,
    people,
    seconds,
    mischief,
    during,
  }: {
    site: string;
    rooms: number;
    people: number;
    seconds: number;
    /** What the last person of every room does. */
    mischief?: Mischief;
    during?: (second: number, all: Person[]) => void;
  },
) => {
  const all: Person[] = [];
  for (let room = 0; room < rooms; room += 1) {
    const code = newRoomCode();
    for (let index = 0; index < people; index += 1)
      all.push(
        new Person(
          game,
          site,
          code,
          `${room + 1}.${index + 1}`,
          index === people - 1 ? mischief : null,
        ),
      );
  }
  const began = performance.now();
  let second = -1;
  let last = began;
  /** This very process stood still, so its numbers say little. */
  let ownPauseMs = 0;
  await new Promise<void>((done) => {
    const timer = setInterval(() => {
      const now = performance.now();
      ownPauseMs = Math.max(ownPauseMs, now - last);
      last = now;
      for (const person of all) person.frame(now);
      const at = Math.floor((now - began) / 1000);
      if (at > second) during?.((second = at), all);
      if (now - began < seconds * 1000) return;
      clearInterval(timer);
      done();
    }, 1000 / 60);
  });
  const told = all.map((person) => person.told);
  for (const person of all) person.leave();
  return { ownPauseMs: Math.round(ownPauseMs), told };
};
