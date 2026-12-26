import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  ensureGameSessionBroker,
  readGameSessionBrokerState,
  resolveGameSessionBrokerStatePath,
  stopGameSessionBroker,
} from "../src/game-session-broker.js";
import { startGameRun } from "../src/game-session.js";
import { recordProcess } from "../src/recorded-processes.js";

/** Answers as the owner of a beta.38 project does: the same run protocol, and no owner revision. */
async function ownerFromBeforeTheUpdate(projectDir: string) {
  const statePath = resolveGameSessionBrokerStatePath(projectDir);
  const identity = {
    instanceId: randomUUID(),
    pid: process.pid,
    projectDir,
    startedAt: new Date().toISOString(),
  };
  const operations: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { operation } = JSON.parse(body) as { operation: string };
    operations.push(operation);
    const results: Record<string, unknown> = {
      health: { ...identity, activeSessionCount: 0, gameRunProtocolVersion: 5 },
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
  return operations;
}

it("an owner from before an update never admits a new test, and only an explicit stop ends it", async () => {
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
    const operations = await ownerFromBeforeTheUpdate(projectDir);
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
    expect(new Set(operations)).toEqual(new Set(["health"]));

    await expect(stopGameSessionBroker(projectDir)).resolves.toMatchObject({
      stopped: true,
    });
    expect(await readGameSessionBrokerState(projectDir)).toBeNull();
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
});

it("a record whose number now belongs to another process no longer blocks a stop", async () => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), "airjam-reused-"));
  try {
    const statePath = resolveGameSessionBrokerStatePath(projectDir);
    await mkdir(path.dirname(statePath), { recursive: true });
    await writeFile(
      statePath,
      JSON.stringify({
        schemaVersion: 1,
        instanceId: randomUUID(),
        pid: process.pid,
        process: { ...recordProcess(process.pid), started: "before" },
        projectDir,
        origin: "http://127.0.0.1:1",
        secret: "s".repeat(43),
        startedAt: new Date().toISOString(),
      }),
    );
    await expect(stopGameSessionBroker(projectDir)).resolves.toMatchObject({
      staleStateRemoved: true,
    });
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
});
