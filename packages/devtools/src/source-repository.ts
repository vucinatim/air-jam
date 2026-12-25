import { execFile } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

/** Variables that point Git at a repository other than the one it would discover. */
export const GIT_REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
];

const gitEnvironment = () => {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const name of GIT_REPOSITORY_VARIABLES) delete environment[name];
  return environment;
};

async function git(cwd: string, args: string[]) {
  // Ownership checks guard against running another user's hooks and config; these commands only read.
  const { stdout } = await promisify(execFile)(
    "git",
    ["-c", "safe.directory=*", ...args],
    {
      cwd,
      env: gitEnvironment(),
      timeout: 15_000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return stdout.trim();
}

/** Only reads: none of these commands writes to the creator's repository. */
async function readCreatorRepository(projectDir: string) {
  const [commonDir, objectFormat, commit, branch, tags] =
    await Promise.allSettled([
      git(projectDir, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]),
      git(projectDir, ["rev-parse", "--show-object-format"]),
      git(projectDir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]),
      git(projectDir, ["symbolic-ref", "--quiet", "HEAD"]),
      git(projectDir, [
        "for-each-ref",
        "--format=%(objectname) %(refname)",
        "refs/tags",
      ]),
    ]);
  const value = (result: PromiseSettledResult<string>) =>
    result.status === "fulfilled" && result.value ? result.value : null;
  return {
    commonDir: value(commonDir),
    objectFormat:
      value(objectFormat) === "sha256"
        ? ("sha256" as const)
        : ("sha1" as const),
    commit: value(commit),
    branch: value(branch),
    tags: value(tags),
  };
}

/**
 * Gives a sealed copy a repository of its own at `.git`. Without one, Git run
 * in the copy (an install script setting a hook path, a build asking for a
 * version) discovers the creator's repository, which lives above the copy, and
 * can write to it. The copy's repository borrows the creator's objects
 * read-only and is pinned to the commit checked out when the copy was made, so
 * `rev-parse`, `describe` and `log` answer as they would in the game. Git never
 * writes into borrowed objects. Nothing here may fail a test: without Git or
 * without a commit, the copy still gets an empty repository of its own.
 */
export async function pinSourceRepository(projectDir: string, copyDir: string) {
  const creator = await readCreatorRepository(projectDir).catch(() => null);
  const pinned =
    creator?.commonDir && creator.commit
      ? { ...creator, commonDir: creator.commonDir, commit: creator.commit }
      : null;
  const directory = path.join(copyDir, ".git");
  await writeEmptyRepository(directory, {
    objectFormat: creator?.objectFormat ?? "sha1",
    head: pinned
      ? pinned.branch
        ? `ref: ${pinned.branch}`
        : pinned.commit
      : undefined,
  });
  if (!pinned) return { commit: null };
  await writeFile(
    path.join(directory, "objects/info/alternates"),
    `${path.join(pinned.commonDir, "objects")}\n`,
  );
  const refs = [
    ...(pinned.branch ? [`${pinned.commit} ${pinned.branch}`] : []),
    ...(pinned.tags ? pinned.tags.split("\n") : []),
  ];
  await writeFile(path.join(directory, "packed-refs"), `${refs.join("\n")}\n`);
  await copyFile(
    path.join(pinned.commonDir, "shallow"),
    path.join(directory, "shallow"),
  ).catch(() => undefined);
  // An index lets `git status` and `describe --dirty` compare the copy with its commit.
  await git(copyDir, [`--git-dir=${directory}`, "read-tree", "HEAD"]).catch(
    () => undefined,
  );
  return { commit: pinned.commit };
}

/** A valid repository with nothing in it, written without Git so it exists even where Git does not. */
export async function writeEmptyRepository(
  directory: string,
  options: { objectFormat?: "sha1" | "sha256"; head?: string } = {},
) {
  for (const name of ["objects/info", "refs/heads", "refs/tags"])
    await mkdir(path.join(directory, name), { recursive: true });
  await writeFile(
    path.join(directory, "HEAD"),
    `${options.head ?? "ref: refs/heads/main"}\n`,
  );
  const sha256 = options.objectFormat === "sha256";
  await writeFile(
    path.join(directory, "config"),
    [
      "[core]",
      `\trepositoryformatversion = ${sha256 ? 1 : 0}`,
      `\tfilemode = ${process.platform !== "win32"}`,
      "\tbare = false",
      ...(sha256 ? ["[extensions]", "\tobjectformat = sha256"] : []),
      "",
    ].join("\n"),
  );
}
