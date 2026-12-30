import path from "node:path";
import {
  findUp,
  firstExistingPath,
  pathExists,
  readPackageJson,
  resolveCanonicalPath,
} from "./fs-utils.js";
import { AIRJAM_CONFIG_PATH } from "./games.js";
import type {
  AirJamCapabilityGroup,
  AirJamPackageManager,
  AirJamProjectContext,
  AirJamProjectInspection,
  PackageJson,
} from "./types.js";
import { readWorkspaceContract } from "./workspace-contract.js";

export type {
  AirJamCapabilityGroup,
  AirJamPackageManager,
  AirJamProjectContext,
  AirJamProjectInspection,
} from "./types.js";

const hasDependency = (
  packageJson: PackageJson,
  packageName: string,
): boolean =>
  Boolean(
    packageJson.dependencies?.[packageName] ??
    packageJson.devDependencies?.[packageName] ??
    packageJson.peerDependencies?.[packageName],
  );

const detectPackageManager = async (
  rootDir: string,
): Promise<AirJamPackageManager> => {
  if (await pathExists(path.join(rootDir, "pnpm-lock.yaml"))) {
    return "pnpm";
  }
  if (await pathExists(path.join(rootDir, "package-lock.json"))) {
    return "npm";
  }
  if (await pathExists(path.join(rootDir, "yarn.lock"))) {
    return "yarn";
  }
  if (
    (await pathExists(path.join(rootDir, "bun.lock"))) ||
    (await pathExists(path.join(rootDir, "bun.lockb")))
  ) {
    return "bun";
  }
  return "unknown";
};

const findPackageRoot = async (cwd: string): Promise<string> => {
  const packageJsonPath = await findUp(cwd, "package.json");
  return packageJsonPath ? path.dirname(packageJsonPath) : path.resolve(cwd);
};

const findMonorepoRoot = async (cwd: string): Promise<string | null> => {
  let currentDir = path.resolve(cwd);

  while (true) {
    const packageJsonResult = await readPackageJson(currentDir);
    const packageJson = packageJsonResult?.value ?? null;

    if (await isMonorepoRoot(currentDir, packageJson)) {
      return currentDir;
    }

    const parent = path.dirname(currentDir);
    if (parent === currentDir) {
      return null;
    }
    currentDir = parent;
  }
};

const isMonorepoRoot = async (
  rootDir: string,
  packageJson: PackageJson | null,
): Promise<boolean> => {
  if (!packageJson) {
    return false;
  }

  const workspace = readWorkspaceContract(packageJson);
  if (!workspace) return false;
  if (!(await pathExists(path.resolve(rootDir, workspace.cli)))) {
    throw new Error(
      `Declared Air Jam workspace CLI does not exist: ${workspace.cli}`,
    );
  }
  return true;
};

const isStandaloneGameRoot = async (
  rootDir: string,
  packageJson: PackageJson | null,
): Promise<boolean> => {
  if (!packageJson) {
    return false;
  }

  if (hasDependency(packageJson, "@air-jam/sdk")) {
    return true;
  }

  return Boolean(await pathExists(path.join(rootDir, AIRJAM_CONFIG_PATH)));
};

export const detectProjectContext = async ({
  cwd = process.cwd(),
}: {
  cwd?: string;
} = {}): Promise<AirJamProjectContext> => {
  const discoveredMonorepoRoot = await findMonorepoRoot(cwd);
  const discoveredRootDir =
    discoveredMonorepoRoot ?? (await findPackageRoot(cwd));
  const rootDir = await resolveCanonicalPath(discoveredRootDir);
  const monorepoRoot = discoveredMonorepoRoot ? rootDir : null;
  const packageJsonResult = await readPackageJson(rootDir);
  const packageJson = packageJsonResult?.value ?? null;
  const reasons: string[] = [];

  let workspaceRoot: string | null = null;
  let mode: AirJamProjectContext["mode"] = "unknown";

  if (monorepoRoot && rootDir === monorepoRoot) {
    mode = "monorepo";
    workspaceRoot = rootDir;
    reasons.push("Detected a declared Air Jam workspace CLI.");
  } else if (await isStandaloneGameRoot(rootDir, packageJson)) {
    mode = "standalone-game";
    reasons.push("Detected Air Jam game package or airjam config.");
  } else {
    reasons.push("No Air Jam monorepo or standalone game markers found.");
  }

  return {
    rootDir,
    mode,
    packageManager: await detectPackageManager(rootDir),
    packageJsonPath: packageJsonResult?.path ?? null,
    packageJson,
    workspaceRoot,
    reasons,
  };
};

/** Requires a project whose own lockfile can be installed from a sealed copy. */
export async function assertSealableGameProject(projectDir: string) {
  const context = await detectProjectContext({ cwd: projectDir });
  if (
    context.mode !== "standalone-game" ||
    context.packageManager !== "pnpm" ||
    context.rootDir !== projectDir
  )
    throw new Error(
      "pinned_build_unsupported: An owned browser test needs a standalone game with its own pnpm-lock.yaml. Create a standalone copy from the game's template outside the workspace, install it with pnpm, and run the test from that directory.",
    );
}

const collectAirJamPackages = (
  packageJson: PackageJson | null,
): Record<string, string> => {
  if (!packageJson) {
    return {};
  }

  return Object.fromEntries(
    Object.entries({
      ...(packageJson.dependencies ?? {}),
      ...(packageJson.devDependencies ?? {}),
      ...(packageJson.peerDependencies ?? {}),
    }).filter(
      ([name]) => name === "create-airjam" || name.startsWith("@air-jam/"),
    ),
  );
};

const collectCapabilities = (
  context: AirJamProjectContext,
): AirJamCapabilityGroup[] => {
  if (context.mode === "monorepo") {
    return [
      "project",
      "games",
      "logs",
      "runtime",
      "quality",
      "repo-workspace",
      "ai-pack",
    ];
  }

  if (context.mode === "standalone-game") {
    return ["project", "games", "logs", "runtime", "quality", "ai-pack"];
  }

  return ["project"];
};

export const inspectProject = async ({
  cwd = process.cwd(),
}: {
  cwd?: string;
} = {}): Promise<AirJamProjectInspection> => {
  const context = await detectProjectContext({ cwd });
  const rootDir = context.rootDir;

  return {
    context,
    capabilities: collectCapabilities(context),
    scripts: context.packageJson?.scripts ?? {},
    airJamPackages: collectAirJamPackages(context.packageJson),
    files: {
      agents: await firstExistingPath([path.join(rootDir, "AGENTS.md")]),
      plan: await firstExistingPath([path.join(rootDir, "plan.md")]),
      suggestions: await firstExistingPath([
        path.join(rootDir, "suggestions.md"),
        path.join(rootDir, "docs", "suggestions.md"),
      ]),
      docsIndex: await firstExistingPath([
        path.join(rootDir, "docs", "docs-index.md"),
      ]),
    },
  };
};
