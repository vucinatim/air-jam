import { describe, expect, it } from "vitest";
import { describeRoomSituation } from "../src/core/room-situation";

describe("what a person is told about the room", () => {
  it("stays quiet through a blink, then says whether to wait", () => {
    const away = { kind: "screen-away" } as const;
    expect(describeRoomSituation(away, "phone", 500)).toBeNull();
    expect(describeRoomSituation(away, "phone", 2_500)).toMatchObject({
      waiting: true,
      action: null,
    });
    expect(
      describeRoomSituation({ kind: "settled" }, "phone", 60_000),
    ).toBeNull();
  });

  it("asks for a code only where another code helps", () => {
    const asksForCode = (reason: "not-found" | "closed" | "full" | "locked") =>
      describeRoomSituation({ kind: "ended", reason }, "phone", 0)?.asksForCode;
    expect(asksForCode("not-found")).toBe(true);
    expect(asksForCode("closed")).toBe(true);
    expect(asksForCode("full")).toBe(false);
    expect(asksForCode("locked")).toBe(false);
    expect(
      describeRoomSituation({ kind: "place-freed" }, "phone", 0),
    ).toMatchObject({ action: "Join again", asksForCode: true });
    const away = (elapsedMs: number) =>
      describeRoomSituation({ kind: "screen-away" }, "phone", elapsedMs);
    expect(away(5_000)?.asksForCode).toBe(false);
    expect(away(15_000)?.asksForCode).toBe(true);
  });

  it("gives a queued screen its place in line at once", () => {
    expect(
      describeRoomSituation({ kind: "queued", position: 7 }, "screen", 0)
        ?.detail,
    ).toContain("number 7");
  });
});
