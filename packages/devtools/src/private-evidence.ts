import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const FOLDERS = [".airjam/artifacts", ".airjam/devtools"];

const TRACKED_TEST_COPY_NOTICE = `An earlier test copy of your game is in your Git, and it can hold your secret keys. Run "git ls-files ${FOLDERS.join(" ")}" to see it. If it was ever pushed, replace the keys that were in your .env files: deleting it doesn't take them out of the history.`;

async function tracksTestCopies(projectDir: string) {
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      [
        "ls-files",
        "-z",
        "--",
        ".airjam/artifacts/runs/*/source.zip",
        ".airjam/devtools/game-builds",
      ],
      { cwd: projectDir, maxBuffer: 32 * 1024 * 1024 },
    );
    return stdout.length > 0;
  } catch {
    // No Git, or no repository: nothing is tracked, and a test never depends on either.
    return false;
  }
}

/**
 * Makes Air Jam's own evidence folders ignore themselves, whatever the game's .gitignore says.
 * Returns the notice for a game whose Git already holds a test copy, only when it first does so.
 */
export async function keepEvidenceOutOfGit(projectDir: string) {
  let first = false;
  for (const folder of FOLDERS) {
    await mkdir(path.join(projectDir, folder), { recursive: true });
    try {
      await writeFile(path.join(projectDir, folder, ".gitignore"), "*\n", {
        flag: "wx",
      });
      first = true;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "EEXIST"
      )
        throw error;
    }
  }
  return first && (await tracksTestCopies(projectDir))
    ? TRACKED_TEST_COPY_NOTICE
    : null;
}
