import { expect, it } from "vitest";
import { readCarried, writeCarried } from "../src/hosts/carried";
import { closeCodes } from "../src/hosts/hello";
import {
  addressed,
  Meeting,
  readAddressed,
  readFromRoom,
  type FromRoom,
  type MeetingPage,
  type ToRoom,
} from "../src/hosts/meeting";

const KEY = "k".repeat(32);

const newRoom = () => {
  const pages = new Set<MeetingPage>();
  let numbers = 0;
  const meeting = new Meeting(
    () => pages,
    { key: null },
    () => (numbers += 1),
  );
  return () => {
    const heard: (FromRoom | Uint8Array | number)[] = [];
    const page: MeetingPage = {
      role: null,
      send: (message) =>
        heard.push(
          typeof message === "string" ? readFromRoom(message) : message,
        ),
      close: (code) => {
        heard.push(code);
        leave();
      },
    };
    const leave = () => {
      if (pages.delete(page)) meeting.closed(page);
    };
    pages.add(page);
    return {
      /** What it heard since last asked. */
      heard: () => heard.splice(0),
      leave,
      say: (message: ToRoom | Uint8Array) =>
        meeting.receive(
          page,
          message instanceof Uint8Array ? message : JSON.stringify(message),
          0,
        ),
    };
  };
};

it("introduces guests to the page that decides, whoever comes first, and passes on what they say", () => {
  const come = newRoom();
  const early = come();
  early.say({ type: "seek" });
  expect(early.heard()).toEqual([{ type: "waiting" }]);
  const decider = come();
  decider.say({ type: "decide", key: KEY });
  expect(early.heard()).toEqual([{ type: "met" }]);
  const late = come();
  late.say({ type: "seek" });
  expect(late.heard()).toEqual([{ type: "met" }]);
  expect(decider.heard()).toEqual([
    { type: "came", guest: 1 },
    { type: "came", guest: 2 },
  ]);

  late.say({ type: "tell", words: "here I am" });
  expect(decider.heard()).toEqual([
    { type: "told", guest: 2, words: "here I am" },
  ]);
  decider.say({ type: "tell", guest: 2, words: "come in" });
  expect(late.heard()).toEqual([{ type: "told", words: "come in" }]);
  expect(early.heard()).toEqual([]);

  late.leave();
  expect(decider.heard()).toEqual([{ type: "left", guest: 2 }]);
  decider.leave();
  expect(early.heard()).toEqual([{ type: "waiting" }]);
});

it("lets only the page with the first key decide, which may come back to it", () => {
  const come = newRoom();
  const decider = come();
  decider.say({ type: "decide", key: KEY });
  const guest = come();
  guest.say({ type: "seek" });
  guest.heard();

  const other = come();
  other.say({ type: "decide", key: "o".repeat(32) });
  expect(other.heard()).toEqual([closeCodes.taken]);
  const again = come();
  again.say({ type: "decide", key: KEY });
  expect(decider.heard()).toEqual([
    { type: "came", guest: 1 },
    closeCodes.moved,
  ]);
  // It changed hands, so nobody was told to wait.
  expect(guest.heard()).toEqual([{ type: "met" }]);
  guest.say({ type: "tell", words: "still here" });
  expect(again.heard()).toEqual([
    { type: "came", guest: 1 },
    { type: "told", guest: 1, words: "still here" },
  ]);
});

it("carries a match between a guest and the page that decides, and to nobody else", () => {
  const come = newRoom();
  const [decider, guest, other] = [come(), come(), come()];
  expect(() => guest.say(new Uint8Array(8))).toThrow(/first who it is/);
  decider.say({ type: "decide", key: KEY });
  guest.say({ type: "seek" });
  other.say({ type: "seek" });
  for (const page of [decider, guest, other]) page.heard();

  const messages = [
    "a greeting",
    new Uint8Array([7, 8]),
    { code: 4001, reason: "Full." },
  ];
  for (const message of messages) {
    guest.say(writeCarried(message));
    const [up] = decider.heard() as Uint8Array[];
    const { guest: number, message: carried } = readAddressed(up);
    expect(number).toBe(1);
    expect(readCarried(carried)).toEqual(message);
    decider.say(addressed(number, writeCarried(message)));
    expect(readCarried(guest.heard()[0] as Uint8Array)).toEqual(message);
  }
  expect(other.heard()).toEqual([]);

  expect(() => {
    for (let sent = 0; sent < 10; sent += 1) guest.say(new Uint8Array(100_000));
  }).toThrow(/Too much/);
});
