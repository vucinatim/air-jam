import fse from "fs-extra";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  loadScaffoldableRepoGameManifests,
  repoRoot,
} from "./scaffold-source-manifests.mjs";
import { writeTemplateArchive } from "./template-archive.mjs";

const DEFAULT_EXCLUDES = new Set([
  ".airjam",
  ".bundle-analyze",
  ".DS_Store",
  ".idea",
  ".vscode",
  "coverage",
  "dist",
  "dist-ssr",
  "airjam-template.json",
  "node_modules",
  "package-lock.json",
  "pnpm-lock.yaml",
  "tsconfig.tsbuildinfo",
  "yarn.lock",
]);

const normalizePath = (value) => value.replace(/\\/g, "/");

const shouldExclude = ({ relativePath, basename, manifestExcludes }) => {
  const normalizedRelativePath = normalizePath(relativePath);
  const firstSegment = normalizedRelativePath.split("/")[0];

  if (!normalizedRelativePath || normalizedRelativePath === ".") {
    return false;
  }

  if (basename.startsWith(".env") && basename !== ".env.example") {
    return true;
  }

  if (basename.endsWith(".local")) {
    return true;
  }

  if (DEFAULT_EXCLUDES.has(basename) || DEFAULT_EXCLUDES.has(firstSegment)) {
    return true;
  }

  return manifestExcludes.some(
    (entry) =>
      normalizedRelativePath === entry ||
      normalizedRelativePath.startsWith(`${entry}/`) ||
      basename === entry ||
      firstSegment === entry,
  );
};

// Case-folded like the archive extractor, since macOS and Windows volumes treat Agents.md as AGENTS.md.
const portableName = (name) => name.normalize("NFC").toLowerCase();

// The CLI owns these files in every scaffolded project; a template's copy would drift from them.
const BOOTSTRAP_FILES = new Set(
  [
    ...fs.readdirSync(
      path.join(repoRoot, "packages/cli/template-assets/bootstrap"),
    ),
    ".gitignore",
  ].map(portableName),
);

const assertNoBootstrapFiles = ({ gameDir, templateId, manifestExcludes }) => {
  const shadowing = fs.readdirSync(gameDir).filter(
    (entry) =>
      BOOTSTRAP_FILES.has(portableName(entry)) &&
      !shouldExclude({
        relativePath: entry,
        basename: entry,
        manifestExcludes,
      }),
  );
  if (shadowing.length > 0) {
    throw new Error(
      `Template "${templateId}" ships ${shadowing.join(", ")}, which every scaffolded project gets from packages/cli/template-assets/bootstrap: the guide its agents read first and the ignore file that keeps its keys out of Git. Put template-specific notes in the template's README.md, and ignore rules in the bootstrap's _gitignore.`,
    );
  }
};

export const generateScaffoldTemplates = async ({ outputRoot, templates }) => {
  await fse.remove(outputRoot);
  await fse.ensureDir(outputRoot);

  const templateIndex = {
    schemaVersion: 1,
    templates: [],
  };

  for (const { gameDir, manifest } of templates ??
    (await loadScaffoldableRepoGameManifests())) {
    const manifestExcludes = (manifest.export?.exclude ?? []).map(
      normalizePath,
    );
    assertNoBootstrapFiles({
      gameDir,
      templateId: manifest.id,
      manifestExcludes,
    });
    const tempRoot = await fse.mkdtemp(
      path.join(os.tmpdir(), `airjam-template-${manifest.id}-`),
    );

    try {
      await fse.copy(gameDir, tempRoot, {
        filter: (src) => {
          const relativePath = path.relative(gameDir, src);
          if (!relativePath) {
            return true;
          }

          return !shouldExclude({
            relativePath,
            basename: path.basename(src),
            manifestExcludes,
          });
        },
      });

      const archive = `${manifest.id}.zip`;
      await writeTemplateArchive({
        sourceDir: tempRoot,
        outputFile: path.join(outputRoot, archive),
      });
      templateIndex.templates.push({
        archive,
        manifest,
      });
    } finally {
      await fse.remove(tempRoot);
    }
  }

  await fse.writeJson(path.join(outputRoot, "manifest.json"), templateIndex, {
    spaces: 2,
  });

  return templateIndex.templates.length;
};
