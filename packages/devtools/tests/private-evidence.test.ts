import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { keepEvidenceOutOfGit } from "../src/private-evidence.js";

test("an existing game's Git stops seeing test copies, and hears once of one it already holds", async () => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), "airjam-evidence-"));
  const git = (...command: string[]) =>
    execFileSync("git", command, { cwd: projectDir, encoding: "utf8" });
  const run = async (id: string) => {
    const directory = path.join(projectDir, ".airjam/artifacts/runs", id);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "source.zip"), "copy");
  };
  try {
    expect(await keepEvidenceOutOfGit(projectDir)).toBeNull();
    await rm(path.join(projectDir, ".airjam"), { recursive: true });
    git("init", "--quiet");
    await run("before");
    git("add", "--all");

    expect(await keepEvidenceOutOfGit(projectDir)).toMatch(
      /in your Git.*replace the keys/,
    );
    await run("after");
    git("add", "--all");
    expect(git("ls-files")).toBe(".airjam/artifacts/runs/before/source.zip\n");
    expect(await keepEvidenceOutOfGit(projectDir)).toBeNull();
  } finally {
    await rm(projectDir, { recursive: true, force: true });
  }
});
