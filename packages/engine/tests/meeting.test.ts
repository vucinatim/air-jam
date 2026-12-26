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

/** A page that decides says its own turn and those it follows, here by their numbers. */
const decide = (turn: number, ...follows: number[]): ToRoom => {
  const named = (nth: number) => `turn ${nth}`.padEnd(32, "-");
  return { type: "decide", turn: named(turn), follows: follows.map(named) };
};

const newRoom = () => {
  const pages = new Set<MeetingPage>();
  let numbers = 0;
  const meeting = new Meeting(
    () => pages,
    { turn: null },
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
  decider.say(decide(1));
  expect(early.heard()).toEqual([{ type: "met" }]);
  const late = come();
  late.say({ type: "seek" });
  expect(late.heard()).toEqual([{ type: "met" }]);
  expect(decider.heard()).toEqual([
    { type: "decides" },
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

it("lets a page decide that follows the last one, and none that handed the match on", () => {
  const come = newRoom();
  const first = come();
  first.say(decide(1));
  const guest = come();
  guest.say({ type: "seek" });
  first.heard();
  guest.heard();

  const stranger = come();
  stranger.say(decide(9));
  expect(stranger.heard()).toEqual([closeCodes.taken]);

  const second = come();
  second.say(decide(2, 1));
  expect(first.heard()).toEqual([closeCodes.moved]);
  expect(second.heard()).toEqual([
    { type: "decides" },
    { type: "came", guest: 1 },
  ]);
  // It changed hands, so nobody was told to wait.
  expect(guest.heard()).toEqual([{ type: "met" }]);

  // The first tab is loaded again, and knows nothing of the second's turn.
  const reloaded = come();
  reloaded.say(decide(3, 1));
  expect(reloaded.heard()).toEqual([closeCodes.taken]);
  expect(second.heard()).toEqual([]);
  // A page may be gone before it hears that the room knows its turn.
  second.leave();
  const fourth = come();
  fourth.say(decide(4, 2));
  fourth.leave();
  const fifth = come();
  fifth.say(decide(5, 2, 4));
  expect(fifth.heard()).toContainEqual({ type: "decides" });
});

it("carries a match between a guest and the page that decides, and to nobody else", () => {
  const come = newRoom();
  const [decider, guest, other] = [come(), come(), come()];
  expect(() => guest.say(new Uint8Array(8))).toThrow(/first who it is/);
  decider.say(decide(1));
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
