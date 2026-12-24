import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  ensureGameSessionBroker,
  resolveGameSessionBrokerStatePath,
  runGameSessionBroker,
  stopGameSessionBroker,
} from "../src/game-session-broker.js";
import { startGameRun } from "../src/game-session.js";

let running: Promise<void> | undefined;
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: (_node: string, args: string[]) => {
    running = runGameSessionBroker({ projectDir: args.at(-1)! });
    return { unref() {} };
  },
}));

/** Answers as the owner of a beta.38 project does: the same run protocol, and no owner revision. */
async function ownerFromBeforeTheUpdate(projectDir: string) {
  const statePath = resolveGameSessionBrokerStatePath(projectDir);
  const identity = {
    instanceId: randomUUID(),
    pid: process.pid,
    projectDir,
    startedAt: new Date().toISOString(),
  };
  const owner = { runState: "running", operations: [] as string[] };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { operation } = JSON.parse(body) as { operation: string };
    owner.operations.push(operation);
    const results: Record<string, unknown> = {
      health: { ...identity, activeSessionCount: 0, gameRunProtocolVersion: 5 },
      "run.list": [{ state: owner.runState }],
      shutdown: { stopped: true, instanceId: identity.instanceId },
    };
    response.end(JSON.stringify({ ok: true, result: results[operation] }));
    if (operation === "shutdown") {
      server.close();
      await unlink(statePath);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(
    statePath,
    JSON.stringify({
      ...identity,
      schemaVersion: 1,
      origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      secret: "s".repeat(43),
    }),
  );
  return owner;
}

it("an owner from before an update never admits a new test: it is left to finish, then replaced", async () => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), "airjam-update-"));
  try {
    await writeFile(path.join(projectDir, "package.json"), "{}");
    await mkdir(path.join(projectDir, ".airjam/artifacts/runs/old"), {
      recursive: true,
    });
    await writeFile(
      path.join(projectDir, ".airjam/artifacts/runs/old/source.zip"),
      "copy",
    );
    execFileSync("git", ["init", "--quiet"], { cwd: projectDir });
    execFileSync("git", ["add", "--all"], { cwd: projectDir });
    const old = await ownerFromBeforeTheUpdate(projectDir);
    const start = () =>
      startGameRun({
        cwd: projectDir,
        runId: randomUUID(),
        kind: "test",
        target: { kind: "owned" },
        profileId: "match",
        policyId: "code",
        seed: 0,
        budget: { durationMs: 1000, steps: 1 },
      });

    // The refusal also carries the notice that is said only once.
    await expect(start()).rejects.toThrow(
      /owner_outdated.*session broker stop\n\nTell the creator: .*in your Git/s,
    );
    await expect(
      ensureGameSessionBroker(projectDir, { newWork: false }),
    ).resolves.toMatchObject({ projectDir });
    expect(old.operations).not.toContain("run.start");
    expect(old.operations).not.toContain("shutdown");

    old.runState = "ended";
    const current = await ensureGameSessionBroker(projectDir);
    expect(old.operations).toContain("shutdown");
    expect(old.operations).not.toContain("run.start");
    expect(await ensureGameSessionBroker(projectDir)).toEqual(current);
  } finally {
    if (running) await stopGameSessionBroker(projectDir);
    await running;
    await rm(projectDir, { recursive: true, force: true });
  }
});
