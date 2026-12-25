import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  sharedDependenciesKey,
  unsharedReason,
} from "../src/shared-dependencies.js";
import { readSourceTree } from "../src/source-tree.js";

const lockfile = (...importers: string[]) =>
  `lockfileVersion: '9.0'\n\nimporters:\n\n${importers.map((name) => `  ${name}:\n    dependencies:\n      ms:\n        specifier: 2.1.3\n        version: 2.1.3\n\n`).join("")}packages:\n\n  ms@2.1.3:\n    resolution: {integrity: sha512-x}\n`;

test("packages are shared only when nothing but the install inputs decides them", async () => {
  const reason = async (files: Record<string, string>) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "airjam-shared-"));
    try {
      const all = {
        "package.json": "{}",
        "pnpm-lock.yaml": lockfile("."),
        ...files,
      };
      for (const [name, content] of Object.entries(all))
        await writeFile(path.join(directory, name), content);
      return await unsharedReason(directory, await readSourceTree(directory));
    } finally {
      await rm(directory, { recursive: true });
    }
  };
  expect(await reason({})).toBeNull();
  expect(
    await reason({ "pnpm-lock.yaml": lockfile(".", "packages/foo") }),
  ).toContain("members");
  expect(
    await reason({ "package.json": '{"scripts":{"prepare":"husky"}}' }),
  ).toContain("install scripts");
  expect(
    await reason({ "pnpm-workspace.yaml": "pnpmfile: hooks.cjs\n" }),
  ).toContain("pnpmfile");
  expect(await reason({ ".npmrc": "side-effects-cache=false\n" })).toContain(
    "script cache",
  );
});

test("a new session keeps the packages; a setting PNPM reads does not", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "airjam-shared-"));
  try {
    await writeFile(path.join(directory, ".npmrc"), "node-linker=${LINKER}\n");
    const source = await readSourceTree(directory);
    const key = (environment: NodeJS.ProcessEnv, environmentHash = "a") =>
      sharedDependenciesKey(
        directory,
        source,
        {
          node: "v22",
          pnpm: "9",
          devtools: "1",
          platform: "linux",
          architecture: "x64",
          nodeAbi: "127",
          projectRoot: directory,
          implementationHash: "b",
          environmentHash,
        },
        environment,
      );
    const kept = await key({ CLAUDE_CODE_SESSION_ID: "one", LINKER: "x" });
    expect(await key({ AGENT_RUN: "two", LINKER: "x" }, "c")).toBe(kept);
    for (const setting of [
      { LINKER: "hoisted" },
      { LINKER: "x", NODE_ENV: "production" },
      { LINKER: "x", npm_config_hoist: "false" },
    ])
      expect(await key(setting)).not.toBe(kept);
  } finally {
    await rm(directory, { recursive: true });
  }
});
