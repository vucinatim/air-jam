import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeCarried } from "../src/hosts/carried";
import {
  decideHere,
  throughMeeting,
  type DecidedHere,
} from "../src/hosts/direct";
import { joinMatch, newSeatKey } from "../src/hosts/join";
import type { FromRoom } from "../src/hosts/meeting";
import type { FromWorker, ToWorker } from "../src/hosts/worker-messages";
import { ballArena } from "./ball-arena";

/** The page's end of its connection to the room, which the test speaks for. */
class RoomSocket {
  static readonly OPEN = 1;
  static all: RoomSocket[] = [];
  readyState = RoomSocket.OPEN;
  readonly bufferedAmount = 0;
  onopen = () => {};
  onmessage: (event: { data: unknown }) => void = () => {};
  onclose: (event: { code: number; reason: string }) => void = () => {};
  constructor() {
    RoomSocket.all.push(this);
  }
  send(): void {}
  close(): void {
    this.readyState = 3;
  }
  says(message: FromRoom): void {
    this.onmessage({ data: JSON.stringify(message) });
  }
  carries(bytes: Uint8Array): void {
    this.onmessage({ data: writeCarried(bytes).slice().buffer });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  RoomSocket.all = [];
  vi.stubGlobal("WebSocket", RoomSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const join = () => {
  const place = { reach: throughMeeting("ws://room"), seat: newSeatKey() };
  const session = joinMatch(ballArena, place, { name: "Ana" });
  const [room] = RoomSocket.all;
  room.onopen();
  return { session, room };
};

it("looks for the match again when a room that carries it brings nothing more", async () => {
  const lost = vi.fn();
  const reach = throughMeeting("ws://room")(
    { received: () => {}, waiting: () => {}, closed: lost },
    new AbortController().signal,
  );
  const [room] = RoomSocket.all;
  room.onopen();
  // Without WebRTC, as in Node, the room carries the match from the start.
  room.says({ type: "met" });
  await reach;
  for (let second = 0; second < 10; second += 1) {
    room.carries(new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(lost).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(7000);
  expect(lost).toHaveBeenCalledOnce();
  expect(room.readyState).not.toBe(RoomSocket.OPEN);
});

it("waits for whoever decides as long as it takes, and lets the room go when the player leaves", async () => {
  const { session, room } = join();
  room.says({ type: "waiting" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(session.status.phase).toBe("waiting");
  expect(room.readyState).toBe(RoomSocket.OPEN);
  session.leave();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(room.readyState).not.toBe(RoomSocket.OPEN);
  expect(RoomSocket.all).toHaveLength(1);
});

it("keeps every turn it took until the room knows one, so a page loaded again can follow it", () => {
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("window", { addEventListener: () => {} });
  const kept: DecidedHere = { match: "saved", turns: ["known"] };
  const load = () => {
    const said: ToWorker[] = [];
    const worker = {
      onmessage: (_event: { data: FromWorker }) => {},
      postMessage: (message: ToWorker) => said.push(message),
    };
    decideHere(worker as unknown as Worker, { url: "", fair: true, kept });
    const [decide] = said;
    if (decide.type !== "decide") throw new Error("It has to decide first.");
    return { worker, decide };
  };
  const unheard = load().decide;
  expect(unheard).toMatchObject({ follows: ["known"], saved: "saved" });
  const { worker, decide } = load();
  expect(decide.follows).toEqual(["known", unheard.turn]);
  worker.onmessage({ data: { type: "decides" } });
  expect(kept.turns).toEqual([decide.turn]);
});
