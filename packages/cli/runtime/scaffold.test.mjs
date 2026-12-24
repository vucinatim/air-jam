import {
  resolveAirJamBootstrapAssetsDir,
  resolveScaffoldHostedEnvironment,
} from "@air-jam/cli/scaffold";
import { isPrivateSourceName } from "@air-jam/devtools/source-tree";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("a new game's Git ignores the key files that a test copy leaves out", async () => {
  const game = await mkdtemp(join(tmpdir(), "airjam-ignore-"));
  const keys = [
    ".env",
    ".env.local",
    ".env.production.local",
    ".envrc",
    ".netrc",
    "id_ed25519",
    "id_rsa",
    "support.jks",
    "support.key",
    "support.keystore",
    "support.p12",
    "support.pem",
    "support.PEM",
    "support.pfx",
  ];
  try {
    await copyFile(
      join(resolveAirJamBootstrapAssetsDir(), "_gitignore"),
      join(game, ".gitignore"),
    );
    execFileSync("git", ["init", "--quiet"], { cwd: game });
    const ignored = execFileSync(
      "git",
      ["-c", "core.ignoreCase=false", "check-ignore", "--stdin"],
      { cwd: game, input: [...keys, ".env.example"].join("\n") },
    );
    assert.deepEqual(ignored.toString().trim().split("\n"), keys);
    assert.deepEqual(keys.filter(isPrivateSourceName), keys);
    assert.equal(isPrivateSourceName(".env.example"), false);
  } finally {
    await rm(game, { recursive: true, force: true });
  }
});

test("a prerelease scaffolder builds games against beta, a release against production", () => {
  assert.equal(
    resolveScaffoldHostedEnvironment("1.0.0-beta.4").platformOrigin,
    "https://beta.airjam.io",
  );
  assert.equal(
    resolveScaffoldHostedEnvironment("1.0.0").platformOrigin,
    "https://airjam.io",
  );
});
