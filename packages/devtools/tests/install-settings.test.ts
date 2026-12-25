import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { installSettingsHash } from "../src/install-settings.js";
import { sharedDependenciesKey } from "../src/shared-dependencies.js";
import { readSourceTree } from "../src/source-tree.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "airjam-settings-"));
  directories.push(directory);
  const { packageManager } = JSON.parse(
    await readFile(new URL("../../../package.json", import.meta.url), "utf8"),
  ) as { packageManager: string };
  const version = /^pnpm@([^+]+)/.exec(packageManager)![1]!;
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ private: true, packageManager }),
  );
  const userSettings = path.join(directory, "user-settings");
  const key = async (session: NodeJS.ProcessEnv = {}, pnpm = version) =>
    sharedDependenciesKey(
      await readSourceTree(directory),
      {
        node: "v22",
        pnpm,
        devtools: "1",
        platform: "linux",
        architecture: "x64",
        nodeAbi: "127",
        projectRoot: directory,
        implementationHash: "a",
        environmentHash: JSON.stringify(session),
      },
      await installSettingsHash(directory, pnpm, {
        ...process.env,
        npm_config_userconfig: userSettings,
        ...session,
      }),
    );
  return { key, userSettings };
}

test("a new session or a new token keeps the packages; a changed setting at the same path does not", async () => {
  const { key, userSettings } = await fixture();
  const settings = (hoist: boolean, token: string) =>
    writeFile(
      userSettings,
      `hoist=${hoist}\n//registry.example/:_authToken=${token}\n`,
    );
  await settings(true, "one");
  const kept = await key({ CLAUDE_CODE_SESSION_ID: "one" });
  await settings(true, "two");
  expect(
    await key({ AGENT_RUN: "two", npm_config_user_agent: "npm/11 node/v22" }),
  ).toBe(kept);
  expect(await key({ NODE_ENV: "production" })).not.toBe(kept);
  await settings(false, "two");
  expect(await key()).not.toBe(kept);
});

test("settings that cannot be read for the installing version never match", async () => {
  const { key } = await fixture();
  expect(await key({}, "0.0.0-none")).not.toBe(await key({}, "0.0.0-none"));
});
