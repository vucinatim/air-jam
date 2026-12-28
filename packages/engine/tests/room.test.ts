import { afterEach, expect, it, vi } from "vitest";
import { roomInAddress } from "../src/hosts/room";

/** One browser tab: its storage lives as long as it does, its page until the next one. */
const storage = (kept = new Map<string, string>()) => ({
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
});
const newTab = (browser = storage()) => {
  const tab = storage();
  return (href: string) => {
    vi.stubGlobal("location", new URL(href));
    vi.stubGlobal("history", {
      state: null,
      replaceState: (_state: unknown, _title: string, to: URL) =>
        vi.stubGlobal("location", new URL(to)),
    });
    vi.stubGlobal("sessionStorage", tab);
    vi.stubGlobal("localStorage", browser);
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

it("remembers in a new tab whose seat this browser had, until that tab has one itself", () => {
  const browser = storage();
  const made = newTab(browser)("https://arena.example/play?friend");
  made.seated!();

  // One that was turned away is not the last one that sat there, also not when it is loaded again.
  const refused = newTab(browser);
  expect(refused(made.invitation).before).toBe(made.seat);
  expect(refused(made.invitation).before).toBe(made.seat);

  const again = newTab(browser)(made.invitation);
  expect(again.before).toBe(made.seat);
  again.seated!();
  expect(newTab(browser)(made.invitation).before).toBe(again.seat);

  expect(newTab()(made.invitation).before).toBeUndefined();
  const elsewhere = newTab(browser)("https://arena.example/play?friend");
  expect(elsewhere.before).toBeUndefined();
});
