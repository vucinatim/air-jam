import { afterEach, expect, it, vi } from "vitest";
import { roomInAddress } from "../src/hosts/room";

/** One browser tab: its storage lives as long as it does, its page until the next one. */
const newTab = () => {
  const kept = new Map<string, string>();
  return (href: string) => {
    vi.stubGlobal("location", new URL(href));
    vi.stubGlobal("history", {
      state: null,
      replaceState: (_state: unknown, _title: string, to: URL) =>
        vi.stubGlobal("location", new URL(to)),
    });
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
    return roomInAddress("friend");
  };
};

afterEach(() => vi.unstubAllGlobals());

it("puts a new room in the address, which leads a friend there and a reloaded page to its seat", () => {
  const mine = newTab();
  const made = mine("https://arena.example/play?friend&watch=1#top");
  expect(made.invitation).toMatch(
    /^https:\/\/arena\.example\/play\?friend=[a-z0-9]{10}&watch=1#top$/,
  );
  expect(location.href).toBe(made.invitation);

  const reloaded = mine(made.invitation);
  expect(reloaded.invitation).toBe(made.invitation);
  expect(reloaded.seat).toBe(made.seat);

  const friend = newTab()(made.invitation);
  expect(friend.invitation).toBe(made.invitation);
  expect(friend.seat).not.toBe(made.seat);

  const another = mine("https://arena.example/play?friend=not-a-room");
  expect(another.invitation).not.toBe(made.invitation);
  expect(another.seat).not.toBe(made.seat);
});
