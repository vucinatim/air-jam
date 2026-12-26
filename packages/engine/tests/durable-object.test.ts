import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { joinRoom, matchObject } from "../src/hosts/durable-object";
import { MatchTable } from "../src/hosts/table";
import { ballArena } from "./ball-arena";

const CODE = "gardenroom";
const ROOM = `room/${CODE}`;
const MATCH = `match/${CODE}/0`;
const ANA = JSON.stringify({ seat: "ana".padEnd(22, "-"), name: "Ana" });
const BOR = JSON.stringify({ seat: "bor".padEnd(22, "-"), name: "Bor" });

type Hear = (event: { data?: string }) => void;

class Socket {
  static newest: Socket;
  private readonly hearers = new Map<string, Hear>();
  constructor() {
    Socket.newest = this;
  }
  accept(): void {}
  send(): void {}
  close(): void {}
  addEventListener(type: string, hear: Hear): void {
    this.hearers.set(type, hear);
  }
  tell(type: string, data?: string): void {
    this.hearers.get(type)!({ data });
  }
}

/** What Cloudflare keeps of an object, whether or not it is running. */
class Disk {
  readonly kept = new Map<string, unknown>();
  alarmAt: number | null = null;
  get = async (key: string) => this.kept.get(key);
  put = async (key: string, value: unknown) => void this.kept.set(key, value);
  sync = async () => {};
  deleteAll = async () => this.kept.clear();
  getAlarm = async () => this.alarmAt;
  setAlarm = async (at: number) => void (this.alarmAt = at);
}

const newCloud = () => {
  const objects = {
    idFromName: (name: string) => name,
    get: (name: string) => objects.getByName(name),
    getByName: (name: string) => ({
      fetch: (asked: string | Request, init?: RequestInit) =>
        wake(name).fetch(new Request(asked, init)),
    }),
  };
  const namespace = objects as unknown as DurableObjectNamespace;
  const Arena = matchObject(ballArena, () => namespace);
  const disks = new Map<string, Disk>();
  const running = new Map<string, InstanceType<typeof Arena>>();
  const diskOf = (name: string) => {
    const disk = disks.get(name) ?? new Disk();
    disks.set(name, disk);
    return disk;
  };
  const wake = (name: string) => {
    const state = { storage: diskOf(name) } as unknown as DurableObjectState;
    const object = running.get(name) ?? new Arena(state, {});
    running.set(name, object);
    return object;
  };
  return {
    diskOf,
    tickOf: (name: string) => running.get(name)?.authority?.match.world.tick,
    ask(path: string, origin: string): Promise<Response> {
      const request = new Request(`https://arena.example${path}`, {
        headers: { upgrade: "websocket", origin },
      });
      return joinRoom(request as Parameters<typeof joinRoom>[0], namespace);
    },
    async join(hello: string): Promise<Socket> {
      await this.ask(`/match/${CODE}`, "https://arena.example");
      const socket = Socket.newest;
      socket.tell("message", hello);
      return socket;
    },
    /** The platform stops an object without a word; only its disk remains. */
    stop(name: string): void {
      clearTimeout(running.get(name)?.timer ?? undefined);
      running.delete(name);
    },
    async ring(name: string): Promise<void> {
      diskOf(name).alarmAt = null;
      await wake(name).alarm();
    },
    async pass(seconds: number): Promise<void> {
      for (let second = 0; second < seconds; second += 1) {
        await vi.advanceTimersByTimeAsync(1000);
        const { alarmAt } = diskOf(MATCH);
        if (alarmAt !== null && alarmAt <= Date.now()) await this.ring(MATCH);
      }
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "WebSocketPair",
    class {
      0 = null;
      1 = new Socket();
    },
  );
  const { Response } = globalThis;
  vi.stubGlobal(
    "Response",
    // Node's own refuses to say that a connection became a WebSocket.
    class extends Response {
      constructor(body: BodyInit | null, init?: ResponseInit) {
        super(body, init?.status === 101 ? undefined : init);
      }
    },
  );
  vi.stubGlobal("fetch", async () => new Response("colo=VIE\n"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("leads a room to its match while that lives, through a stop as well, and then forgets both", async () => {
  const cloud = newCloud();
  await cloud.join(ANA);
  await cloud.pass(5);
  cloud.stop(MATCH);
  await cloud.ring(ROOM);
  const ana = await cloud.join(ANA);
  expect(cloud.tickOf(MATCH)).toBeGreaterThan(2 * ballArena.stepsPerSecond);
  await cloud.ring(ROOM);
  const bor = await cloud.join(BOR);
  expect(cloud.diskOf(ROOM).kept.size).toBe(1);

  ana.tell("close");
  bor.tell("close");
  await cloud.pass(55);
  expect(cloud.diskOf(MATCH).kept.size).toBe(1);
  await cloud.pass(10);
  expect(cloud.diskOf(MATCH).kept.size).toBe(0);
  await cloud.ring(ROOM);
  expect(cloud.diskOf(ROOM).kept.size).toBe(0);
});

it("goes on with a match that lies on the disk as its table saved it", async () => {
  const table = new MatchTable(ballArena, {}, (numbers) => numbers.fill(7), 0);
  const socket = { send() {}, close() {}, congested: () => false };
  const seat = table.accept(socket, 0);
  seat.receive(ANA, 0);
  for (let now = 0; now <= 1000; now += 10) table.advance(now);
  const { tick } = table.authority.match.world;
  expect(tick).toBeGreaterThan(30);

  const cloud = newCloud();
  cloud.diskOf(MATCH).kept.set("match", table.save());
  await cloud.join(ANA);
  expect(cloud.tickOf(MATCH)).toBeGreaterThanOrEqual(tick);
});

it("opens a match only for a page of its own site, and only at a room", async () => {
  const cloud = newCloud();
  const statusOf = async (path: string, origin: string) =>
    (await cloud.ask(path, origin)).status;
  expect(await statusOf(`/match/${CODE}`, "https://other.example")).toBe(403);
  expect(await statusOf("/match/short", "https://arena.example")).toBe(404);
  expect(cloud.tickOf(MATCH)).toBeUndefined();
});
