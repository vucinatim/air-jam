import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { resolvePnpmExecutable } from "../src/package-manager.js";

it("pins the caller's pnpm shim before a child changes working directory", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "package manager "));
  const executable = path.join(
    directory,
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  );
  await writeFile(executable, "");
  await chmod(executable, 0o755);
  vi.stubEnv("PATH", path.relative(process.cwd(), directory));
  try {
    expect(resolvePnpmExecutable()).toBe(executable);
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
