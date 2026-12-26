import { expect, it } from "vitest";
import { PLAYERS } from "../../../src/game/content/players";
import {
  createInitialSpaceGameState,
  reduceStartMatch,
  reduceSyncPlayers,
} from "../../../src/game/stores/space-store-state";

const lobby = () => ({
  ...createInitialSpaceGameState(),
  playerAssignments: { ana: PLAYERS[0].id, bor: PLAYERS[1].id },
});
const ana = { id: "ana", connected: true };

it("keeps the coworker of somebody whose phone is locked as the shift starts, or who drops out of it", () => {
  const shift = reduceStartMatch(
    lobby(),
    [ana, { id: "bor", connected: false }],
    7_000,
  );
  expect(shift).toMatchObject({
    matchPhase: "playing",
    shiftStartedAtMs: 7_000,
  });
  expect(Object.keys(shift.playerStats)).toEqual(["ana", "bor"]);
  expect(reduceSyncPlayers(shift, ["ana"])).toBe(shift);
});

it("waits for everybody awake to pick, never for a sleeping phone", () => {
  const sleeping = { id: "cene", connected: false };
  expect(reduceStartMatch(lobby(), [ana, sleeping], 0).matchPhase).toBe(
    "playing",
  );
  expect(
    reduceStartMatch(lobby(), [ana, { ...sleeping, connected: true }], 0)
      .matchPhase,
  ).toBe("lobby");
});
