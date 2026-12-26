import { spawnSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { stopProcesses } from "../src/recorded-processes.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: vi.fn(() => ({ stdout: "" })),
}));

afterEach(() => vi.unstubAllGlobals());

it("leaves a recorded process alone, and says so, when Windows does not tell when it started", async () => {
  vi.stubGlobal(
    "process",
    Object.create(process, { platform: { value: "win32" } }),
  );
  const record = { processId: process.pid, started: "windows:1", boot: null };
  await expect(stopProcesses([], record)).rejects.toThrow("left it running");
  expect(vi.mocked(spawnSync).mock.calls.map(([command]) => command)).toEqual([
    "powershell.exe",
    "powershell.exe",
  ]);
});
