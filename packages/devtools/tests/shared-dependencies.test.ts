import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { installSettingsHash } from "../src/install-settings.js";
import {
  sharedDependenciesKey,
  unsharedReason,
} from "../src/shared-dependencies.js";
import { readSourceTree } from "../src/source-tree.js";

const pnpm = vi.hoisted(() => ({
  run: vi.fn<(args: string[]) => Promise<string>>(),
}));
vi.mock("../src/package-manager.js", () => ({ runPnpm: pnpm.run }));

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

const answer = (version: string, settings: object) =>
  JSON.stringify({
    "user-agent": `pnpm/${version} npm/? node/v22`,
    ...settings,
  });
const keyIn = async (environment: NodeJS.ProcessEnv) =>
  sharedDependenciesKey(
    { hash: "", entries: [] },
    {
      node: "v22",
      pnpm: "9.9.0",
      devtools: "1",
      platform: "linux",
      architecture: "x64",
      nodeAbi: "127",
      projectRoot: "/game",
      implementationHash: "a",
      environmentHash: JSON.stringify(environment),
    },
    await installSettingsHash("/game", "9.9.0", environment),
  );

test("a new session or a new token keeps the packages; a changed setting does not", async () => {
  const token = "//registry.example/:_authToken";
  pnpm.run.mockResolvedValueOnce(
    answer("9.9.0", { hoist: true, [token]: "one" }),
  );
  const kept = await keyIn({ SESSION: "one" });
  pnpm.run.mockResolvedValue(answer("9.9.0", { hoist: true, [token]: "two" }));
  expect(await keyIn({ SESSION: "two" })).toBe(kept);
  expect(await keyIn({ NODE_ENV: "production" })).not.toBe(kept);
  pnpm.run.mockResolvedValue(answer("9.9.0", { hoist: false }));
  expect(await keyIn({ SESSION: "two" })).not.toBe(kept);
});

test("only the installing version's answer counts, and without one nothing matches", async () => {
  const installing = answer("9.9.0", { hoist: false });
  pnpm.run.mockResolvedValue(installing);
  const direct = await keyIn({});
  // A newer PNPM in front answers `config` itself.
  pnpm.run.mockImplementation(async (args) =>
    args[0] === "with" ? installing : answer("12.6.0", {}),
  );
  expect(await keyIn({})).toBe(direct);
  for (const reply of [
    async () => answer("12.6.0", {}),
    async () => "not settings",
    () => Promise.reject(new Error("no such version")),
  ]) {
    pnpm.run.mockImplementation(reply);
    expect(await keyIn({})).not.toBe(await keyIn({}));
  }
});
