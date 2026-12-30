import {
  AIRJAM_PROJECT_MCP_FILE,
  createProjectLocalMcpConfig,
  resolveAirJamBootstrapAssetsDir,
  resolveAirJamManagedAssetsDir,
  resolveScaffoldHostedEnvironment,
} from "@air-jam/cli/scaffold";
import fs from "fs-extra";
import kleur from "kleur";
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import prompts from "prompts";
import {
  findScaffoldTemplate,
  loadAvailableScaffoldTemplates,
  normalizeScaffoldPackageJson,
  normalizeStandaloneProjectFiles,
  resolveDefaultTemplateIndex,
  type ScaffoldPackageJson,
  type ScaffoldTemplateSource,
} from "./scaffold";
import { extractScaffoldTemplateArchive } from "./scaffold-archive";

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const manifestPath = path.join(packageRoot, "template-version-manifest.json");
const packageJsonPath = path.join(packageRoot, "package.json");

type TemplateVersionManifest = {
  packageManager: string;
  packages: Record<string, string>;
};

const loadTemplateVersionManifest = (): TemplateVersionManifest => {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      "Missing template version manifest. Rebuild create-airjam before scaffolding.",
    );
  }
  const manifest = fs.readJsonSync(
    manifestPath,
  ) as Partial<TemplateVersionManifest>;
  if (
    !/^pnpm@\d+\.\d+\.\d+$/u.test(manifest.packageManager ?? "") ||
    !manifest.packages ||
    typeof manifest.packages !== "object"
  ) {
    throw new Error("Invalid template version manifest");
  }
  return manifest as TemplateVersionManifest;
};

export const loadCreateAirJamPackageVersion = (): string => {
  const pkg = fs.readJsonSync(packageJsonPath) as { version?: string };
  if (!pkg.version || typeof pkg.version !== "string") {
    throw new Error("Invalid create-airjam package version");
  }
  return pkg.version;
};

const normalizeWorkspaceSpecs = (
  dependencies: Record<string, string> | undefined,
  manifest: TemplateVersionManifest,
): Record<string, string> | undefined => {
  if (!dependencies) return dependencies;

  return Object.fromEntries(
    Object.entries(dependencies).map(([name, range]) => {
      if (!range.startsWith("workspace:")) return [name, range];
      const normalizedRange = range.replace(/^workspace:/, "");
      return [
        name,
        manifest.packages[name]
          ? `^${manifest.packages[name]}`
          : normalizedRange,
      ];
    }),
  );
};

const parseNamedSpecs = (values: string[] | undefined): Map<string, string> => {
  const namedSpecs = new Map<string, string>();
  for (const entry of values ?? []) {
    const separatorIndex = entry.indexOf("=");
    const name = entry.slice(0, separatorIndex).trim();
    const spec = entry.slice(separatorIndex + 1).trim();
    if (separatorIndex <= 0 || !name || !spec) {
      throw new Error(
        `Invalid spec override "${entry}". Expected NAME=SPEC format.`,
      );
    }
    namedSpecs.set(name, spec);
  }
  return namedSpecs;
};

/** Keeps exact local package archives readable from a sealed copy of the game. */
const keepLocalPackageArchives = async (
  targetDir: string,
  ...specsByName: Map<string, string>[]
) => {
  const copies = new Map<string, string>();
  for (const specs of specsByName) {
    for (const [name, spec] of specs) {
      if (!spec.startsWith("file:")) continue;
      const source = spec.slice("file:".length);
      if (!path.isAbsolute(source) || path.extname(source) !== ".tgz")
        continue;
      let local = copies.get(source);
      if (!local) {
        const filename = `${copies.size}-${path.basename(source)}`;
        local = `airjam-package-tarballs/${filename}`;
        await fs.ensureDir(path.join(targetDir, "airjam-package-tarballs"));
        await fs.copyFile(source, path.join(targetDir, local));
        copies.set(source, local);
      }
      specs.set(name, `file:${local}`);
    }
  }
};

const applyNamedSpecs = (
  pkg: ScaffoldPackageJson,
  dependencySpecs: Map<string, string>,
  overrideSpecs: Map<string, string>,
): void => {
  const dependencies = { ...(pkg.dependencies ?? {}) };
  const devDependencies = { ...(pkg.devDependencies ?? {}) };

  for (const [name, spec] of dependencySpecs.entries()) {
    if (Object.prototype.hasOwnProperty.call(dependencies, name)) {
      dependencies[name] = spec;
    } else if (Object.prototype.hasOwnProperty.call(devDependencies, name)) {
      devDependencies[name] = spec;
    } else {
      dependencies[name] = spec;
    }
  }

  pkg.dependencies = dependencies;
  pkg.devDependencies = devDependencies;
  if (overrideSpecs.size > 0) {
    pkg.pnpm = pkg.pnpm ?? {};
    pkg.pnpm.overrides = {
      ...(pkg.pnpm.overrides ?? {}),
      ...Object.fromEntries(overrideSpecs),
    };
  }
};

const recordScaffoldIdentity = async ({
  targetDir,
  templateName,
  createAirJamVersion,
}: {
  targetDir: string;
  templateName: string;
  createAirJamVersion: string;
}): Promise<void> => {
  const manifestFilePath = path.join(targetDir, ".airjam", "ai-pack.json");
  if (!fs.existsSync(manifestFilePath)) return;

  const manifest = await fs.readJson(manifestFilePath);
  manifest.scaffold = {
    ...(manifest.scaffold ?? {}),
    template: templateName,
    createAirjamVersion: createAirJamVersion,
  };
  await fs.writeJson(manifestFilePath, manifest, { spaces: 2 });
};

export type ScaffoldCommandOptions = {
  template?: string;
  skipInstall: boolean;
  depSpec: string[];
  overrideSpec: string[];
};

const selectTemplate = async ({
  requestedTemplate,
  templates,
}: {
  requestedTemplate?: string;
  templates: ScaffoldTemplateSource[];
}): Promise<ScaffoldTemplateSource | null> => {
  if (requestedTemplate) {
    const selected = findScaffoldTemplate(templates, requestedTemplate);
    if (!selected) {
      throw new Error(
        `Template "${requestedTemplate}" not found. Available templates: ${templates
          .map((entry) => entry.manifest.id)
          .join(", ")}`,
      );
    }
    return selected;
  }

  const response = await prompts({
    type: "select",
    name: "templateId",
    message: "Choose a template:",
    choices: templates.map((entry) => ({
      title: entry.manifest.name,
      description: entry.manifest.description,
      value: entry.manifest.id,
    })),
    initial: resolveDefaultTemplateIndex(templates),
  });
  return response.templateId
    ? (findScaffoldTemplate(templates, response.templateId) ?? null)
    : null;
};

/** Installs a new project's dependencies, or says what stood in the way. */
const installWithPnpm = (
  targetDir: string,
): "installed" | "no-pnpm" | "failed" => {
  try {
    execSync("pnpm --version", { stdio: "ignore" });
  } catch {
    return "no-pnpm";
  }
  console.log(kleur.cyan("Installing dependencies...\n"));
  try {
    execSync("pnpm install", { cwd: targetDir, stdio: "inherit" });
    return "installed";
  } catch {
    return "failed";
  }
};

export const runScaffoldCommand = async (
  projectName: string | undefined,
  options: ScaffoldCommandOptions,
): Promise<void> => {
  const manifest = loadTemplateVersionManifest();
  const createAirJamVersion = loadCreateAirJamPackageVersion();
  const dependencySpecs = parseNamedSpecs(options.depSpec);
  const overrideSpecs = parseNamedSpecs(options.overrideSpec);
  const templates = loadAvailableScaffoldTemplates();

  let projectInput = projectName;
  if (!projectInput) {
    const response = await prompts({
      type: "text",
      name: "projectName",
      message: "Project name:",
      initial: "my-airjam-game",
    });
    projectInput = response.projectName;
  }
  if (!projectInput) throw new Error("Project name is required");

  const targetDir = path.resolve(process.cwd(), projectInput);
  const selectedTemplate = await selectTemplate({
    requestedTemplate: options.template,
    templates,
  });
  if (!selectedTemplate) {
    console.log(kleur.yellow("Aborted"));
    return;
  }

  if (fs.existsSync(targetDir)) {
    const history = fs.existsSync(path.join(targetDir, ".git"))
      ? ", its git history included,"
      : "";
    const response = await prompts({
      type: "confirm",
      name: "overwrite",
      message: `"${projectInput}" already exists. Delete everything in it${history} and start over?`,
      initial: false,
    });
    if (!response.overwrite) {
      console.log(kleur.yellow("Aborted"));
      return;
    }
    await fs.remove(targetDir);
  }

  console.log(kleur.cyan(`\nCreating project in ${targetDir}...\n`));
  await extractScaffoldTemplateArchive({
    archivePath: selectedTemplate.archivePath,
    targetDir,
  });

  const managedAssetsDir = resolveAirJamManagedAssetsDir();
  if (!fs.existsSync(managedAssetsDir)) {
    throw new Error("Missing @air-jam/cli managed project assets");
  }
  await fs.copy(managedAssetsDir, targetDir, { overwrite: true });
  const bootstrapAssetsDir = resolveAirJamBootstrapAssetsDir();
  if (!fs.existsSync(bootstrapAssetsDir)) {
    throw new Error("Missing @air-jam/cli bootstrap project assets");
  }
  await fs.copy(bootstrapAssetsDir, targetDir, {
    overwrite: false,
    errorOnExist: false,
  });
  await normalizeStandaloneProjectFiles(targetDir);

  const gitignorePlaceholderPath = path.join(targetDir, "_gitignore");
  if (fs.existsSync(gitignorePlaceholderPath)) {
    await fs.move(
      gitignorePlaceholderPath,
      path.join(targetDir, ".gitignore"),
      { overwrite: true },
    );
  }

  const pkgPath = path.join(targetDir, "package.json");
  if (fs.existsSync(pkgPath)) {
    const normalizedPkg = normalizeScaffoldPackageJson({
      pkg: await fs.readJson(pkgPath),
      packageManager: manifest.packageManager,
      cliVersion: manifest.packages["@air-jam/cli"],
      serverVersion: manifest.packages["@air-jam/server"],
      mcpServerVersion: manifest.packages["@air-jam/mcp-server"],
    });
    normalizedPkg.name = path.basename(targetDir);
    normalizedPkg.dependencies = normalizeWorkspaceSpecs(
      normalizedPkg.dependencies,
      manifest,
    );
    normalizedPkg.devDependencies = normalizeWorkspaceSpecs(
      normalizedPkg.devDependencies,
      manifest,
    );
    await keepLocalPackageArchives(targetDir, dependencySpecs, overrideSpecs);
    applyNamedSpecs(normalizedPkg, dependencySpecs, overrideSpecs);
    await fs.writeJson(pkgPath, normalizedPkg, { spaces: 2 });
  }

  await fs.writeJson(
    path.join(targetDir, AIRJAM_PROJECT_MCP_FILE),
    createProjectLocalMcpConfig(),
    { spaces: 2 },
  );
  await recordScaffoldIdentity({
    targetDir,
    templateName: selectedTemplate.manifest.id,
    createAirJamVersion,
  });

  const hosted = resolveScaffoldHostedEnvironment(createAirJamVersion);
  if (hosted.name === "beta") {
    await fs.appendFile(
      path.join(targetDir, ".env.example"),
      [
        "",
        `# Air Jam beta: create-airjam ${createAirJamVersion} is a prerelease, so this game`,
        `# builds against ${hosted.platformOrigin}, the next release, which may change.`,
        `# For hosted rooms on your own site: VITE_AIR_JAM_SERVER_URL=${hosted.roomsOrigin}`,
        "",
      ].join("\n"),
    );
  }

  console.log(kleur.green("✓ Project files created.\n"));
  const install = options.skipInstall ? "skipped" : installWithPnpm(targetDir);
  if (install === "installed") {
    console.log(kleur.green("\n✓ Dependencies installed.\n"));
  } else if (install === "skipped") {
    console.log(kleur.yellow("Skipped dependency installation.\n"));
  } else {
    process.exitCode = 1;
    console.log(
      kleur.yellow(
        install === "no-pnpm"
          ? "Your game is here, but its dependencies aren't yet: they need pnpm, which isn't on this computer.\n"
          : "\nYour game is here, but its dependencies didn't install. pnpm's reason is above.\n",
      ),
    );
  }

  console.log("Next steps:\n");
  if (install === "no-pnpm")
    console.log(kleur.cyan("  npm install --global pnpm"));
  console.log(kleur.cyan(`  cd ${projectInput}`));
  if (install !== "installed") console.log(kleur.cyan("  pnpm install"));
  console.log(kleur.cyan("  cp .env.example .env.local"));
  console.log(kleur.cyan("  pnpm run dev"));
  console.log(
    kleur.dim(
      'Then open http://localhost:5173 and scan the QR code with a phone on the same Wi-Fi. If none shows, press "QR code".',
    ),
  );
  console.log(
    `\nTo publish, sign in to ${hosted.platformOrigin}${hosted.name === "beta" ? " (Air Jam beta, a prerelease)" : ""}:`,
  );
  console.log(
    kleur.cyan(
      `  pnpm exec airjam auth login --platform-url ${hosted.platformOrigin}`,
    ),
  );
};
