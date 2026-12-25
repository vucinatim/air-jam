import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { resolvedSettings } from "../src/install-settings.js";

test("the PNPM version that installs reports a creator's own setting", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "airjam-settings-"));
  try {
    const { packageManager } = JSON.parse(
      await readFile(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { packageManager: string };
    await writeFile(
      path.join(directory, "package.json"),
      JSON.stringify({ private: true, packageManager }),
    );
    const userSettings = path.join(directory, "user-settings");
    await writeFile(userSettings, "hoist=false\n");
    expect(
      await resolvedSettings(
        directory,
        /^pnpm@([^+]+)/.exec(packageManager)![1]!,
        { ...process.env, npm_config_userconfig: userSettings },
      ),
    ).toMatchObject({ hoist: false });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
