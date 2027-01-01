import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { renderGameRunReplayClip } from "../src/game-run-replay-clip.js";
import {
  closeScopedProcess,
  spawnScopedProcess,
} from "../src/managed-process-scope.js";

vi.mock("../src/managed-process-scope.js", () => ({
  spawnScopedProcess: vi.fn(),
  closeScopedProcess: vi.fn(),
}));

afterEach(() => vi.useRealTimers());

async function beginReplay() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const child = new EventEmitter();
  vi.mocked(spawnScopedProcess).mockResolvedValue(child as ChildProcess);
  const result = renderGameRunReplayClip({
    projectDir: "/project",
    manifestPath: "/project/build.json",
    directory: "/project/run",
    clipId: "clip",
    startedAt: "2027-01-01T00:00:00.000Z",
    firstTick: 0,
    lastTick: 120,
    inputLogHash: "a".repeat(64),
    observationHash: "b".repeat(64),
  });
  await Promise.resolve();
  return { child, result };
}

it("keeps rendering after a minute when a new picture arrives", async () => {
  const { child, result } = await beginReplay();
  const artifact = {
    version: 1,
    clipId: "clip",
    identity: {
      documentId: "document",
      roomId: "ROOM",
      contractId: "contract",
      runtimeId: "runtime",
      surfaceId: "surface",
      participantId: null,
    },
    startedAt: "2027-01-01T00:00:00.000Z",
    frameIntervalMs: 100,
    durationMs: 100,
    droppedFrames: 0,
    skippedFrames: 0,
    frames: [
      {
        index: 0,
        atMs: 100,
        width: 1,
        height: 1,
        mimeType: "image/jpeg",
        data: "YWJj",
      },
    ],
  };

  await vi.advanceTimersByTimeAsync(59_000);
  child.emit("message", { capturedTick: 6 });
  await vi.advanceTimersByTimeAsync(2_000);
  child.emit("message", { artifact });

  await expect(result).resolves.toEqual(artifact);
  expect(closeScopedProcess).toHaveBeenLastCalledWith(child);
});

it("stops a slow replay when it repeats its last picture tick", async () => {
  const { child, result } = await beginReplay();
  const failure = expect(result).rejects.toThrow("after simulation tick 6");
  await vi.advanceTimersByTimeAsync(59_000);
  child.emit("message", { capturedTick: 6 });
  await vi.advanceTimersByTimeAsync(9_000);
  child.emit("message", { capturedTick: 6 });
  await vi.advanceTimersByTimeAsync(1_000);
  await failure;
  expect(closeScopedProcess).toHaveBeenLastCalledWith(child);
});

it("stops at two minutes even while new pictures keep arriving", async () => {
  const { child, result } = await beginReplay();
  const failure = expect(result).rejects.toThrow("reached its time limit");
  for (let tick = 9; tick <= 117; tick += 9) {
    await vi.advanceTimersByTimeAsync(9_000);
    child.emit("message", { capturedTick: tick });
  }
  await vi.advanceTimersByTimeAsync(3_000);
  await failure;
});
