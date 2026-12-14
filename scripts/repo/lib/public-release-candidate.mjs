import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  loadWorkspacePackageIndex,
  preparePublicPackageManifest,
} from "../../release/public-package-manifest.mjs";
import {
  resolvePublicPackages,
  resolveUnifiedPublicVersion,
} from "../../release/public-packages.mjs";
import { integrationBranch } from "./check-plan.mjs";
import { repoRoot } from "./paths.mjs";

export const publicReleaseCandidateContract =
  "air-jam-public-release-candidate/v1";

const manifestFile = "manifest.json";
const evidenceFiles = Object.freeze({
  dependencies: "evidence/dependencies.json",
  licenses: "evidence/licenses.json",
  audit: "evidence/audit.json",
});
const commandMaxBuffer = 64 * 1024 * 1024;
const npmRegistry = "https://registry.npmjs.org";
export const publicReleaseRepository = "vucinatim/air-jam";

// The branch each npm channel may publish from: stable channels only from
// main; beta, the release line's prereleases, from the integration branch.
const publicationBranches = Object.freeze({
  latest: "main",
  next: "main",
  beta: integrationBranch,
});

export const assertPublicationRef = ({ channel, ref }) => {
  if (!Object.hasOwn(publicationBranches, channel))
    throw new Error(`Unsupported npm channel "${channel}".`);
  const branch = publicationBranches[channel];
  if (ref !== `refs/heads/${branch}`)
    throw new Error(
      `npm channel ${channel} publishes only from ${branch}, not ${ref}.`,
    );
  return branch;
};

export const publicationBranch = (channel) =>
  assertPublicationRef({
    channel,
    ref: `refs/heads/${publicationBranches[channel]}`,
  });

const compareStrings = (left, right) => left.localeCompare(right);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const sha512Integrity = (value) =>
  `sha512-${createHash("sha512").update(value).digest("base64")}`;

const canonicalize = (value) => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
};

export const stableJson = (value) => JSON.stringify(canonicalize(value));

export const assertPublicVersionAvailability = (observations) => {
  const occupied = observations.filter((entry) => entry.published);
  if (occupied.length === 0) return;

  const versions = occupied
    .map((entry) => `${entry.name}@${entry.version}`)
    .join(", ");
  throw new Error(
    `Public package version is already present on npm: ${versions}. Bump the coordinated public version before creating a new candidate. To recover a partially completed publication, use release trigger --candidate-run-id with its original failed run so the current verifier reuses its retained candidate.`,
  );
};

export const assertRegisteredPublicPackages = (observations) => {
  const missing = observations
    .filter((entry) => !entry.registered)
    .map((entry) => entry.name);
  if (missing.length > 0) {
    throw new Error(
      `Trusted publication requires existing npm packages: ${missing.join(", ")}. Complete first-publication setup and configure their trusted publishers before releasing any part of the candidate.`,
    );
  }
};

const writeJson = (filePath, value) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, {
    flag: "wx",
  });
};

const run = (
  command,
  args,
  { cwd = repoRoot, allowFailure = false, timeout = 10 * 60 * 1_000 } = {},
) => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      CI: process.env.CI ?? "1",
      NO_UPDATE_NOTIFIER: "1",
    },
    maxBuffer: commandMaxBuffer,
    timeout,
    killSignal: "SIGTERM",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0) {
    const detail = [result.stdout, result.stderr]
      .filter(Boolean)
      .join("\n")
      .trim();
    throw new Error(
      `${[command, ...args].join(" ")} failed with exit code ${String(result.status)}${detail ? `:\n${detail}` : ""}`,
    );
  }
  return {
    status: result.status,
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
  };
};

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, "utf8"));

export const enforcePublicPackageBudgets = ({ packages, budgets }) => {
  if (
    stableJson(packages.map((entry) => entry.name).sort(compareStrings)) !==
    stableJson(Object.keys(budgets.tarballBytes).sort(compareStrings))
  ) {
    throw new Error(
      "Packed packages do not cover the exact public package graph.",
    );
  }
  const packageResults = packages.map((entry) => {
    const maximumBytes = budgets.tarballBytes[entry.name];
    if (entry.bytes > maximumBytes) {
      throw new Error(
        `${entry.name} tarball is ${entry.bytes} bytes; budget is ${maximumBytes} bytes.`,
      );
    }
    return {
      name: entry.name,
      observedBytes: entry.bytes,
      maximumBytes,
      remainingBytes: maximumBytes - entry.bytes,
    };
  });
  const totalTarballBytes = packages.reduce(
    (total, entry) => total + entry.bytes,
    0,
  );
  if (totalTarballBytes > budgets.totalTarballBytes) {
    throw new Error(
      `Public package graph is ${totalTarballBytes} bytes; budget is ${budgets.totalTarballBytes} bytes.`,
    );
  }
  return {
    packages: packageResults,
    totalTarballBytes: {
      observed: totalTarballBytes,
      maximum: budgets.totalTarballBytes,
    },
  };
};

export const parsePublicReleaseRunId = (value) => {
  const runId = Number(value);
  if (!/^[1-9]\d*$/u.test(String(value)) || !Number.isSafeInteger(runId)) {
    throw new Error("Candidate run ID must be a positive safe integer.");
  }
  return runId;
};

export const assertRecoverablePublicReleaseRun = (runId, run) => {
  parsePublicReleaseRunId(runId);
  if (
    run.id !== runId ||
    run.repository?.full_name !== publicReleaseRepository ||
    run.head_repository?.full_name !== publicReleaseRepository ||
    run.path !== ".github/workflows/publish-packages.yml" ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== "main" ||
    run.status !== "completed" ||
    run.conclusion !== "failure" ||
    !/^[a-f0-9]{40}$/u.test(run.head_sha ?? "")
  ) {
    throw new Error(
      "Recovery requires a completed failed first-party main release run.",
    );
  }
};

export const recoverPublicReleaseCandidate = ({ runId, outputDirectory }) => {
  const parsedRunId = parsePublicReleaseRunId(runId);
  const releaseRun = JSON.parse(
    run("gh", [
      "api",
      `repos/${publicReleaseRepository}/actions/runs/${parsedRunId}`,
    ]).stdout,
  );
  assertRecoverablePublicReleaseRun(parsedRunId, releaseRun);
  run("git", ["merge-base", "--is-ancestor", releaseRun.head_sha, "HEAD"]);
  run("gh", [
    "run",
    "download",
    String(parsedRunId),
    "--repo",
    publicReleaseRepository,
    "--name",
    "public-release-candidate",
    "--dir",
    outputDirectory,
  ]);
  const candidate = validatePublicReleaseCandidate(outputDirectory, {
    expectedCommit: releaseRun.head_sha,
  });
  return {
    ok: true,
    recoveredRunId: parsedRunId,
    commit: releaseRun.head_sha,
    candidateDigest: candidate.candidateDigest,
  };
};

export const readNpmViewValue = (source) => {
  const documents = JSON.parse(source);
  if (!Array.isArray(documents) || documents.length !== 1) {
    throw new Error(
      "npm 12 view must return exactly one JSON result. Run release commands with npm 12.2.0.",
    );
  }
  return documents[0];
};

const readPublishedPackage = (name, version) => {
  const result = run(
    "npm",
    [
      "view",
      `${name}@${version}`,
      "dist.integrity",
      "dist.attestations",
      "--json",
      "--prefer-online",
      "--registry",
      npmRegistry,
    ],
    { allowFailure: true, timeout: 60_000 },
  );
  if (result.status !== 0) {
    if (/E404|is not in this registry|No match found/iu.test(result.stderr)) {
      return null;
    }
    throw new Error(
      `Unable to inspect ${name}@${version} on npm:\n${result.stderr.trim()}`,
    );
  }
  const value = readNpmViewValue(result.stdout);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid npm version metadata for ${name}@${version}.`);
  }
  return {
    integrity: value["dist.integrity"] ?? value.integrity ?? null,
    attestations: value["dist.attestations"] ?? value.attestations ?? null,
  };
};

const isPublicPackageRegistered = (name) => {
  const result = run(
    "npm",
    ["access", "get", "status", name, "--json", "--registry", npmRegistry],
    { allowFailure: true, timeout: 60_000 },
  );
  if (result.status !== 0) {
    if (/E404|is not in this registry/iu.test(result.stderr)) return false;
    throw new Error(
      `Unable to inspect npm package registration for ${name}:\n${result.stderr.trim()}`,
    );
  }
  const visibility = JSON.parse(result.stdout)[name];
  if (visibility !== "public" && visibility !== "private") {
    throw new Error(`Invalid npm package registration metadata for ${name}.`);
  }
  return visibility === "public";
};

export const checkPublicReleaseVersionAvailability = () => {
  const observations = resolvePublicPackages().map((pkg) => ({
    name: pkg.packageName,
    version: pkg.version,
    published: readPublishedPackage(pkg.packageName, pkg.version),
  }));
  assertPublicVersionAvailability(observations);
  return {
    ok: true,
    packages: observations.map(({ name, version }) => ({ name, version })),
  };
};

/**
 * A prerelease of the release line's version: `<version>-<tag>.<n>`, one past
 * the highest such prerelease of any public package already on npm.
 */
export const resolvePrereleaseVersion = ({
  version,
  tag,
  publishedVersions,
}) => {
  if (!/^[a-z]+$/u.test(tag))
    throw new Error(`Prerelease tag "${tag}" must be lowercase letters.`);
  const prefix = `${version}-${tag}.`;
  const highest = publishedVersions
    .filter((published) => published.startsWith(prefix))
    .map((published) => Number(published.slice(prefix.length)))
    .filter(Number.isSafeInteger)
    .reduce((left, right) => Math.max(left, right), 0);
  return `${prefix}${highest + 1}`;
};

/** Whether a candidate's version is the release line's version or one of its prereleases. */
export const isCandidateVersionOf = (candidateVersion, version) =>
  candidateVersion === version ||
  (candidateVersion.startsWith(`${version}-`) &&
    /^[a-z]+\.\d+$/u.test(candidateVersion.slice(version.length + 1)));

const readPublishedVersions = (name) => {
  const result = run(
    "npm",
    [
      "view",
      name,
      "versions",
      "--json",
      "--prefer-online",
      "--registry",
      npmRegistry,
    ],
    { allowFailure: true, timeout: 60_000 },
  );
  if (result.status !== 0) {
    if (/E404|is not in this registry/iu.test(result.stderr)) return [];
    throw new Error(
      `Unable to list ${name} versions on npm:\n${result.stderr.trim()}`,
    );
  }
  // One field prints its value alone: an array, or a string for one version.
  const versions = JSON.parse(result.stdout);
  return Array.isArray(versions) ? versions : [versions];
};

const prereleaseNotice = (version, tag) =>
  `> **Prerelease \`${version}\`** from Air Jam's \`${tag}\` channel. It is not stable and may change or break between ` +
  `prereleases; install \`@latest\` for the stable release.\n\n`;

const rewriteJson = (filePath, value) =>
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);

/** The checkout files a prerelease stamp rewrites. */
const prereleaseFiles = (publicPackages) => [
  "packages/create-airjam/template-version-manifest.json",
  ...publicPackages.flatMap((pkg) =>
    ["package.json", "README.md"]
      .map((file) => path.posix.join(pkg.workingDirectory, file))
      .filter((file) => fs.existsSync(path.join(repoRoot, file))),
  ),
];

/**
 * Writes a prerelease version into every public package and the starter's
 * version manifest, and a prerelease notice atop each package README.
 */
const stampPrerelease = ({ files, version, tag }) => {
  for (const file of files) {
    const filePath = path.join(repoRoot, file);
    if (path.basename(file) === "README.md") {
      fs.writeFileSync(
        filePath,
        prereleaseNotice(version, tag) + fs.readFileSync(filePath, "utf8"),
      );
    } else if (path.basename(file) === "package.json") {
      rewriteJson(filePath, { ...readJson(filePath), version });
    } else {
      const templateVersions = readJson(filePath);
      rewriteJson(filePath, {
        ...templateVersions,
        packages: Object.fromEntries(
          Object.keys(templateVersions.packages).map((name) => [name, version]),
        ),
      });
    }
  }
};

const resolveCleanCommit = () => {
  const status = run("git", [
    "status",
    "--porcelain",
    "--untracked-files=all",
  ]).stdout.trim();
  if (status) {
    throw new Error(
      `Public release candidate creation requires a clean checkout:\n${status}`,
    );
  }
  const head = run("git", ["rev-parse", "HEAD"]).stdout.trim();
  const requested = process.env.GITHUB_SHA?.trim() || head;
  if (!/^[a-f0-9]{40}$/u.test(requested) || requested !== head) {
    throw new Error(
      `Candidate source ${requested} does not match checked-out HEAD ${head}.`,
    );
  }
  return head;
};

const readCommandVersion = (command, args) => run(command, args).stdout.trim();

const visitInstalledPackages = (nodeModulesDirectory, packages) => {
  if (!fs.existsSync(nodeModulesDirectory)) return;
  for (const entry of fs.readdirSync(nodeModulesDirectory, {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const entryPath = path.join(nodeModulesDirectory, entry.name);
    if (entry.name.startsWith("@")) {
      visitInstalledPackages(entryPath, packages);
      continue;
    }
    const manifestPath = path.join(entryPath, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    if (
      typeof manifest.name !== "string" ||
      typeof manifest.version !== "string"
    ) {
      throw new Error(`Installed package manifest is invalid: ${manifestPath}`);
    }
    packages.set(`${manifest.name}@${manifest.version}`, {
      name: manifest.name,
      version: manifest.version,
      manifest,
    });
    visitInstalledPackages(path.join(entryPath, "node_modules"), packages);
  }
};

const materializeCandidateConsumer = ({ staging, artifacts }) => {
  const consumerDirectory = path.join(staging, ".consumer-inventory");
  fs.mkdirSync(consumerDirectory);
  writeJson(path.join(consumerDirectory, "package.json"), {
    name: "air-jam-public-release-candidate-inventory",
    private: true,
    version: "0.0.0",
    dependencies: Object.fromEntries(
      artifacts.map((artifact) => [
        artifact.name,
        `file:${path.join(staging, artifact.file)}`,
      ]),
    ),
  });
  run(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      "--registry",
      npmRegistry,
    ],
    { cwd: consumerDirectory },
  );
  const packages = new Map();
  visitInstalledPackages(
    path.join(consumerDirectory, "node_modules"),
    packages,
  );
  return { consumerDirectory, packages };
};

const collectDependencyInventory = ({ publicPackages, installedPackages }) => {
  return {
    contract: "air-jam-production-dependency-inventory/v1",
    roots: publicPackages.map((entry) => entry.packageName),
    packages: [...installedPackages.values()]
      .map(({ name, version }) => ({ name, version }))
      .sort((left, right) =>
        compareStrings(
          `${left.name}@${left.version}`,
          `${right.name}@${right.version}`,
        ),
      ),
  };
};

const normalizeLicense = (manifest) => {
  if (typeof manifest.license === "string" && manifest.license.trim()) {
    return manifest.license.trim();
  }
  if (
    manifest.license &&
    typeof manifest.license.type === "string" &&
    manifest.license.type.trim()
  ) {
    return manifest.license.type.trim();
  }
  if (Array.isArray(manifest.licenses)) {
    const licenses = manifest.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry?.type))
      .filter((entry) => typeof entry === "string" && entry.trim())
      .map((entry) => entry.trim());
    if (licenses.length > 0) return licenses.join(" OR ");
  }
  return null;
};

const collectLicenseInventory = (dependencyInventory, installedPackages) => {
  const selected = new Set(
    dependencyInventory.packages.map(
      (entry) => `${entry.name}@${entry.version}`,
    ),
  );
  const packages = new Map();
  for (const entry of dependencyInventory.packages) {
    const key = `${entry.name}@${entry.version}`;
    const installed = installedPackages.get(key);
    const license = installed ? normalizeLicense(installed.manifest) : null;
    if (license) {
      packages.set(key, {
        name: entry.name,
        version: entry.version,
        license,
        source: "installed-package",
      });
    }
  }
  for (const entry of dependencyInventory.packages) {
    const key = `${entry.name}@${entry.version}`;
    if (packages.has(key)) continue;
    const output = run(
      "npm",
      ["view", key, "license", "--json", "--registry", npmRegistry],
      { timeout: 30_000 },
    ).stdout;
    const license = readNpmViewValue(output);
    if (typeof license !== "string" || !license.trim()) continue;
    packages.set(key, {
      name: entry.name,
      version: entry.version,
      license: license.trim(),
      source: "npm-registry-metadata",
    });
  }
  const missing = [...selected]
    .filter((key) => !packages.has(key))
    .sort(compareStrings);
  return {
    contract: "air-jam-production-license-inventory/v1",
    packages: [...packages.values()].sort((left, right) =>
      compareStrings(
        `${left.name}@${left.version}`,
        `${right.name}@${right.version}`,
      ),
    ),
    missing,
  };
};

const collectDependencyAudit = (dependencyInventoryPath) => {
  const result = run(
    process.execPath,
    [
      path.join(repoRoot, "scripts/release/audit-production-inventory.mjs"),
      "--inventory",
      dependencyInventoryPath,
    ],
    { timeout: 45_000 },
  );
  const audit = JSON.parse(result.stdout);
  if (audit.vulnerabilityCount > 0) {
    const findings = audit.findings
      .map((entry) => `${entry.id} (${entry.package}@${entry.version})`)
      .join(", ");
    throw new Error(
      `Production dependency audit found ${audit.vulnerabilityCount} known vulnerabilities: ${findings}.`,
    );
  }
  return audit;
};

const candidateIdentity = (manifest) => ({
  contract: manifest.contract,
  source: manifest.source,
  version: manifest.version,
  toolchain: manifest.toolchain,
  inputs: manifest.inputs,
  packages: manifest.packages,
  evidence: manifest.evidence,
});

export const computeCandidateDigest = (manifest) =>
  sha256(stableJson(candidateIdentity(manifest)));

export const resolveCandidatePublicationTag = (candidateDigest) => {
  if (!/^[a-f0-9]{64}$/u.test(candidateDigest)) {
    throw new Error("Candidate digest must be a SHA-256 value.");
  }
  return `airjam-candidate-${candidateDigest.slice(0, 16)}`;
};

const assertPlainRelativeFile = (value, label) => {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    path.isAbsolute(value) ||
    value.split(/[\\/]/u).includes("..")
  ) {
    throw new Error(`${label} must be a safe relative file path.`);
  }
};

const assertExactEntries = (directory, expected, label) => {
  const observed = fs.readdirSync(directory).sort(compareStrings);
  const canonicalExpected = [...expected].sort(compareStrings);
  if (JSON.stringify(observed) !== JSON.stringify(canonicalExpected)) {
    throw new Error(
      `${label} entries differ. Expected ${canonicalExpected.join(", ")}; observed ${observed.join(", ")}.`,
    );
  }
};

const assertRegularFile = (filePath, label) => {
  if (!fs.lstatSync(filePath).isFile()) {
    throw new Error(`${label} must be a regular file.`);
  }
};

const assertDirectory = (directoryPath, label) => {
  if (!fs.lstatSync(directoryPath).isDirectory()) {
    throw new Error(`${label} must be a directory.`);
  }
};

const assertRecord = (value, label) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
};

const assertSafeDependencySpecifiers = (value, label) => {
  assertRecord(value, label);
  for (const [name, specifier] of Object.entries(value)) {
    if (
      typeof specifier !== "string" ||
      /^(?:workspace|link|file):/u.test(specifier)
    ) {
      throw new Error(`${label}.${name} is not a public dependency specifier.`);
    }
  }
};

const validateCandidateEvidence = ({ root, manifest, expectedPackages }) => {
  const dependencies = readJson(path.join(root, evidenceFiles.dependencies));
  if (
    dependencies.contract !== "air-jam-production-dependency-inventory/v1" ||
    stableJson(dependencies.roots) !==
      stableJson(expectedPackages.map((entry) => entry.packageName)) ||
    !Array.isArray(dependencies.packages)
  ) {
    throw new Error("Candidate dependency inventory is invalid.");
  }
  const dependencyKeys = dependencies.packages.map((entry, index) => {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      !entry.name ||
      typeof entry.version !== "string" ||
      !entry.version
    ) {
      throw new Error(
        `Candidate dependency inventory entry ${index} is invalid.`,
      );
    }
    return `${entry.name}@${entry.version}`;
  });
  if (new Set(dependencyKeys).size !== dependencyKeys.length) {
    throw new Error("Candidate dependency inventory contains duplicates.");
  }
  for (const expected of expectedPackages) {
    if (
      !dependencyKeys.includes(`${expected.packageName}@${expected.version}`)
    ) {
      throw new Error(
        `Candidate dependency inventory omits ${expected.packageName}@${expected.version}.`,
      );
    }
  }

  const licenses = readJson(path.join(root, evidenceFiles.licenses));
  if (
    licenses.contract !== "air-jam-production-license-inventory/v1" ||
    !Array.isArray(licenses.packages) ||
    !Array.isArray(licenses.missing) ||
    licenses.missing.length > 0
  ) {
    throw new Error("Candidate license inventory is invalid or incomplete.");
  }
  const licenseKeys = licenses.packages.map((entry, index) => {
    if (
      !entry ||
      typeof entry.name !== "string" ||
      !entry.name ||
      typeof entry.version !== "string" ||
      !entry.version ||
      typeof entry.license !== "string" ||
      !entry.license ||
      !["installed-package", "npm-registry-metadata"].includes(entry.source)
    ) {
      throw new Error(`Candidate license inventory entry ${index} is invalid.`);
    }
    return `${entry.name}@${entry.version}`;
  });
  if (
    new Set(licenseKeys).size !== licenseKeys.length ||
    stableJson([...licenseKeys].sort(compareStrings)) !==
      stableJson([...dependencyKeys].sort(compareStrings))
  ) {
    throw new Error(
      "Candidate license inventory must cover the exact dependency inventory.",
    );
  }

  const audit = readJson(path.join(root, evidenceFiles.audit));
  if (
    audit.contract !== "air-jam-production-dependency-audit/v1" ||
    audit.method !== "osv-querybatch" ||
    audit.provider !== "OSV.dev" ||
    audit.endpoint !== "https://api.osv.dev/v1/querybatch" ||
    audit.inventorySha256 !== manifest.evidence.dependencies.sha256 ||
    !Number.isSafeInteger(audit.queriedPackages) ||
    !Number.isSafeInteger(audit.queriedVersions) ||
    !Number.isSafeInteger(audit.vulnerabilityCount) ||
    audit.vulnerabilityCount !== 0 ||
    !Array.isArray(audit.findings) ||
    audit.findings.length !== 0
  ) {
    throw new Error("Candidate production dependency audit is not releasable.");
  }

  // A prerelease candidate's packages depend on each other at its version.
  const candidatePackages = new Set(
    expectedPackages.map((pkg) => pkg.packageName),
  );
  const workspacePackages = new Map(
    [...loadWorkspacePackageIndex(repoRoot)].map(([name, entry]) => [
      name,
      candidatePackages.has(name)
        ? { ...entry, version: manifest.version }
        : entry,
    ]),
  );
  const expectedMetadata = buildPackageMetadata({
    publicPackages: expectedPackages,
    workspacePackages,
  });
  for (const [index, artifact] of manifest.packages.entries()) {
    const expected = expectedMetadata[index];
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      assertSafeDependencySpecifiers(
        artifact[field],
        `packages[${index}].${field}`,
      );
      if (stableJson(artifact[field]) !== stableJson(expected[field])) {
        throw new Error(
          `Candidate ${artifact.name} ${field} do not match its prepared manifest.`,
        );
      }
    }
  }
};

export const validatePublicReleaseCandidate = (
  candidateDirectory,
  { expectedCommit } = {},
) => {
  const root = path.resolve(candidateDirectory);
  assertDirectory(root, "Candidate root");
  assertExactEntries(root, [manifestFile, "evidence", "packages"], "Candidate");
  assertRegularFile(path.join(root, manifestFile), "Candidate manifest");
  assertDirectory(path.join(root, "evidence"), "Candidate evidence");
  assertDirectory(path.join(root, "packages"), "Candidate packages");
  const manifest = readJson(path.join(root, manifestFile));
  if (manifest.contract !== publicReleaseCandidateContract) {
    throw new Error(
      `Candidate contract must be ${publicReleaseCandidateContract}.`,
    );
  }
  if (
    manifest.source?.repository !==
      `https://github.com/${publicReleaseRepository}` ||
    typeof manifest.createdAt !== "string" ||
    !Number.isFinite(Date.parse(manifest.createdAt))
  ) {
    throw new Error("Candidate source metadata is invalid.");
  }
  if (!/^[a-f0-9]{40}$/u.test(manifest.source?.commit ?? "")) {
    throw new Error("Candidate source commit must be a full Git SHA.");
  }
  if (expectedCommit && manifest.source.commit !== expectedCommit) {
    throw new Error(
      `Candidate commit ${manifest.source.commit} does not match ${expectedCommit}.`,
    );
  }
  if (
    typeof manifest.version !== "string" ||
    !isCandidateVersionOf(manifest.version, resolveUnifiedPublicVersion())
  ) {
    throw new Error(
      "Candidate version does not match the public package graph.",
    );
  }
  for (const [name, value] of Object.entries(manifest.toolchain ?? {})) {
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`Candidate toolchain.${name} is invalid.`);
    }
  }
  if (
    stableJson(Object.keys(manifest.toolchain ?? {}).sort(compareStrings)) !==
      stableJson(["node", "npm", "packageManager", "pnpm"]) ||
    !/^[a-f0-9]{64}$/u.test(manifest.inputs?.packageManifestSha256 ?? "") ||
    !/^[a-f0-9]{64}$/u.test(manifest.inputs?.lockfileSha256 ?? "")
  ) {
    throw new Error("Candidate toolchain or input identity is invalid.");
  }
  const expectedPackages = resolvePublicPackages().map((pkg) => ({
    ...pkg,
    version: manifest.version,
  }));
  if (
    !Array.isArray(manifest.packages) ||
    manifest.packages.length !== expectedPackages.length
  ) {
    throw new Error(
      "Candidate must contain the complete public package graph.",
    );
  }

  assertExactEntries(
    path.join(root, "evidence"),
    ["audit.json", "dependencies.json", "licenses.json"],
    "Candidate evidence",
  );
  if (
    stableJson(Object.keys(manifest.evidence ?? {}).sort(compareStrings)) !==
    stableJson(Object.keys(evidenceFiles).sort(compareStrings))
  ) {
    throw new Error("Candidate evidence metadata contains unexpected entries.");
  }
  const expectedTarballs = [];
  for (const [index, artifact] of manifest.packages.entries()) {
    const expected = expectedPackages[index];
    if (
      artifact.id !== expected.id ||
      artifact.name !== expected.packageName ||
      artifact.version !== expected.version
    ) {
      throw new Error(
        `Candidate package ${index} does not match the canonical graph.`,
      );
    }
    assertPlainRelativeFile(artifact.file, `packages[${index}].file`);
    if (path.dirname(artifact.file) !== "packages") {
      throw new Error(`packages[${index}].file must be inside packages/.`);
    }
    expectedTarballs.push(path.basename(artifact.file));
    const artifactPath = path.join(root, artifact.file);
    assertRegularFile(artifactPath, `${artifact.name} candidate artifact`);
    const content = fs.readFileSync(artifactPath);
    if (
      content.length !== artifact.bytes ||
      sha256(content) !== artifact.sha256 ||
      sha512Integrity(content) !== artifact.integrity
    ) {
      throw new Error(
        `${artifact.name} candidate bytes do not match the manifest.`,
      );
    }
  }
  assertExactEntries(
    path.join(root, "packages"),
    expectedTarballs,
    "Candidate packages",
  );

  for (const [name, relativeFile] of Object.entries(evidenceFiles)) {
    const evidence = manifest.evidence?.[name];
    if (
      evidence?.file !== relativeFile ||
      !/^[a-f0-9]{64}$/u.test(evidence.sha256 ?? "")
    ) {
      throw new Error(`Candidate ${name} evidence metadata is invalid.`);
    }
    const evidencePath = path.join(root, relativeFile);
    assertRegularFile(evidencePath, `Candidate ${name} evidence`);
    const content = fs.readFileSync(evidencePath);
    if (sha256(content) !== evidence.sha256) {
      throw new Error(`Candidate ${name} evidence digest does not match.`);
    }
  }
  if (manifest.candidateDigest !== computeCandidateDigest(manifest)) {
    throw new Error("Candidate identity digest does not match its manifest.");
  }
  validateCandidateEvidence({ root, manifest, expectedPackages });
  return {
    root,
    manifest,
    candidateDigest: manifest.candidateDigest,
    packageArtifacts: manifest.packages.map((artifact) => ({
      name: artifact.name,
      version: artifact.version,
      tarballBytes: artifact.bytes,
      integrity: artifact.integrity,
      sha256: artifact.sha256,
      tarballPath: path.join(root, artifact.file),
    })),
  };
};

const buildPackageMetadata = ({ publicPackages, workspacePackages }) =>
  publicPackages.map((pkg) => {
    const source = readJson(
      path.join(repoRoot, pkg.workingDirectory, "package.json"),
    );
    const prepared = preparePublicPackageManifest({
      manifest: source,
      workspacePackages,
    });
    return {
      id: pkg.id,
      name: pkg.packageName,
      version: pkg.version,
      dependencies: prepared.dependencies ?? {},
      optionalDependencies: prepared.optionalDependencies ?? {},
      peerDependencies: prepared.peerDependencies ?? {},
    };
  });

export const createPublicReleaseCandidate = ({
  outputDirectory,
  prerelease = null,
  onProgress = () => {},
}) => {
  if (!outputDirectory)
    throw new Error("Candidate output directory is required.");
  const output = path.resolve(outputDirectory);
  if (fs.existsSync(output))
    throw new Error(`Candidate output already exists: ${output}`);

  const commit = resolveCleanCommit();
  const prereleaseVersion = prerelease
    ? resolvePrereleaseVersion({
        version: resolveUnifiedPublicVersion(),
        tag: prerelease,
        publishedVersions: resolvePublicPackages().flatMap((pkg) =>
          readPublishedVersions(pkg.packageName),
        ),
      })
    : null;
  const parent = path.dirname(output);
  fs.mkdirSync(parent, { recursive: true });
  const staging = path.join(
    parent,
    `.${path.basename(output)}.staging-${process.pid}`,
  );
  if (fs.existsSync(staging))
    fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(path.join(staging, "packages"), { recursive: true });

  let restoreCheckout = () => {};
  try {
    if (prereleaseVersion) {
      onProgress(`stamp:${prereleaseVersion}`);
      const files = prereleaseFiles(resolvePublicPackages());
      restoreCheckout = () => run("git", ["checkout", "--", ...files]);
      stampPrerelease({ files, version: prereleaseVersion, tag: prerelease });
    }
    const publicPackages = resolvePublicPackages();
    const candidateVersion = publicPackages[0].version;
    for (const pkg of publicPackages) {
      const packageManifest = JSON.parse(
        fs.readFileSync(
          path.join(repoRoot, pkg.workingDirectory, "package.json"),
          "utf8",
        ),
      );
      if (!packageManifest.scripts?.build) continue;
      onProgress(`build:${pkg.packageName}`);
      run("pnpm", ["--filter", pkg.packageFilter, "build"]);
    }

    const workspacePackages = loadWorkspacePackageIndex(repoRoot);
    const packageMetadata = buildPackageMetadata({
      publicPackages,
      workspacePackages,
    });
    const artifacts = [];
    for (const [index, pkg] of publicPackages.entries()) {
      onProgress(`pack:${pkg.packageName}`);
      const packageDirectory = path.join(repoRoot, pkg.workingDirectory);
      const result = run(
        "pnpm",
        ["pack", "--pack-destination", path.join(staging, "packages")],
        {
          cwd: packageDirectory,
        },
      );
      const filename = result.stdout
        .trim()
        .split(/\r?\n/u)
        .map((entry) => path.basename(entry.trim()))
        .find((entry) => entry.endsWith(".tgz"));
      if (!filename)
        throw new Error(`Unable to resolve tarball for ${pkg.packageName}.`);
      const relativeFile = path.posix.join("packages", filename);
      // pnpm copies the root licence only into packages that ship no licence-named file of their own.
      const packedLicense = run(
        "tar",
        ["-xzOf", path.join(staging, relativeFile), "package/LICENSE.md"],
        { allowFailure: true },
      );
      if (
        packedLicense.status !== 0 ||
        packedLicense.stdout !==
          fs.readFileSync(path.join(repoRoot, "LICENSE.md"), "utf8")
      ) {
        throw new Error(
          `${pkg.packageName} tarball must carry the repository's LICENSE.md.`,
        );
      }
      const content = fs.readFileSync(path.join(staging, relativeFile));
      artifacts.push({
        ...packageMetadata[index],
        file: relativeFile,
        bytes: content.length,
        sha256: sha256(content),
        integrity: sha512Integrity(content),
      });
    }

    onProgress("budgets:tarballs");
    enforcePublicPackageBudgets({
      packages: artifacts,
      budgets: readJson(
        path.join(repoRoot, "scripts/repo/programs/public-install-matrix.json"),
      ).budgets,
    });

    onProgress("inventory:install-candidate");
    const { consumerDirectory, packages: installedPackages } =
      materializeCandidateConsumer({ staging, artifacts });
    let dependencies;
    let licenses;
    try {
      onProgress("inventory:dependencies");
      dependencies = collectDependencyInventory({
        publicPackages,
        installedPackages,
      });
      onProgress("inventory:licenses");
      licenses = collectLicenseInventory(dependencies, installedPackages);
    } finally {
      fs.rmSync(consumerDirectory, { recursive: true, force: true });
    }
    if (licenses.missing.length > 0) {
      throw new Error(
        `License inventory is incomplete for: ${licenses.missing.join(", ")}.`,
      );
    }
    const dependencyInventoryPath = path.join(
      staging,
      evidenceFiles.dependencies,
    );
    writeJson(dependencyInventoryPath, dependencies);
    onProgress("audit:production-dependencies");
    const audit = collectDependencyAudit(dependencyInventoryPath);

    const evidence = { licenses, audit };
    const evidenceMetadata = {};
    evidenceMetadata.dependencies = {
      file: evidenceFiles.dependencies,
      sha256: sha256(fs.readFileSync(dependencyInventoryPath)),
    };
    for (const [name, value] of Object.entries(evidence)) {
      const relativeFile = evidenceFiles[name];
      const filePath = path.join(staging, relativeFile);
      writeJson(filePath, value);
      evidenceMetadata[name] = {
        file: relativeFile,
        sha256: sha256(fs.readFileSync(filePath)),
      };
    }

    const rootManifest = fs.readFileSync(path.join(repoRoot, "package.json"));
    const lockfile = fs.readFileSync(path.join(repoRoot, "pnpm-lock.yaml"));
    restoreCheckout();
    const finalCommit = resolveCleanCommit();
    if (finalCommit !== commit) {
      throw new Error(
        `Candidate source changed during creation: expected ${commit}, observed ${finalCommit}.`,
      );
    }
    const manifest = {
      contract: publicReleaseCandidateContract,
      createdAt: new Date().toISOString(),
      source: {
        repository: `https://github.com/${publicReleaseRepository}`,
        commit,
      },
      version: candidateVersion,
      toolchain: {
        node: process.versions.node,
        npm: readCommandVersion("npm", ["--version"]),
        pnpm: readCommandVersion("pnpm", ["--version"]),
        packageManager: readJson(path.join(repoRoot, "package.json"))
          .packageManager,
      },
      inputs: {
        packageManifestSha256: sha256(rootManifest),
        lockfileSha256: sha256(lockfile),
      },
      packages: artifacts,
      evidence: evidenceMetadata,
    };
    manifest.candidateDigest = computeCandidateDigest(manifest);
    writeJson(path.join(staging, manifestFile), manifest);
    validatePublicReleaseCandidate(staging, { expectedCommit: commit });
    fs.renameSync(staging, output);
    return validatePublicReleaseCandidate(output, { expectedCommit: commit });
  } catch (error) {
    restoreCheckout();
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
};

const assertPublishedPackage = ({ artifact, published }) => {
  if (!published) {
    throw new Error(
      `${artifact.name}@${artifact.version} is not visible on npm.`,
    );
  }
  if (published.integrity !== artifact.integrity) {
    throw new Error(
      `${artifact.name}@${artifact.version} exists with different bytes. Expected ${artifact.integrity}; observed ${String(published.integrity)}.`,
    );
  }
  if (
    published.attestations?.provenance?.predicateType !==
      "https://slsa.dev/provenance/v1" ||
    typeof published.attestations?.url !== "string"
  ) {
    throw new Error(
      `${artifact.name}@${artifact.version} has no npm provenance attestation.`,
    );
  }
};

const waitForVerifiedPublishedPackage = (artifact, deadline) => {
  let delay = 1_000;
  while (true) {
    const published = readPublishedPackage(artifact.name, artifact.version);
    if (published?.integrity && published.integrity !== artifact.integrity) {
      assertPublishedPackage({ artifact, published });
    }
    if (
      published?.attestations?.provenance?.predicateType ===
        "https://slsa.dev/provenance/v1" &&
      typeof published.attestations?.url === "string"
    ) {
      assertPublishedPackage({ artifact, published });
      return published;
    }
    if (Date.now() >= deadline) return null;
    Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      Math.min(delay, Math.max(0, deadline - Date.now())),
    );
    delay = Math.min(delay * 2, 15_000);
  }
};

export const parseNpmDistTags = (source) => {
  const tags = {};
  for (const line of source.trim().split(/\r?\n/u)) {
    const match = /^([^\s:]+): (\S+)$/u.exec(line);
    if (!match || Object.hasOwn(tags, match[1])) {
      throw new Error("Invalid npm dist-tag list output.");
    }
    tags[match[1]] = match[2];
  }
  return tags;
};

const readDistTags = (name) => {
  const result = run(
    "npm",
    ["dist-tag", "ls", name, "--registry", npmRegistry],
    { timeout: 60_000 },
  );
  return parseNpmDistTags(result.stdout);
};

export const publishPublicReleaseCandidate = ({
  candidateDirectory,
  channel,
  expectedCommit,
  emergencyReason = null,
  apply = false,
  outputPath,
  onProgress = () => {},
}) => {
  publicationBranch(channel);
  if (emergencyReason !== null && emergencyReason.trim().length < 12) {
    throw new Error("Emergency reason must contain at least 12 characters.");
  }
  const validated = validatePublicReleaseCandidate(candidateDirectory, {
    expectedCommit,
  });
  const publicationTag = resolveCandidatePublicationTag(
    validated.candidateDigest,
  );
  if (apply) {
    onProgress("registry:package-bootstrap");
    assertRegisteredPublicPackages(
      validated.manifest.packages.map((artifact) => ({
        name: artifact.name,
        registered: isPublicPackageRegistered(artifact.name),
      })),
    );
  }
  const observations = [];
  for (const artifact of validated.manifest.packages) {
    onProgress(`inspect:${artifact.name}`);
    const published = readPublishedPackage(artifact.name, artifact.version);
    if (published) {
      assertPublishedPackage({ artifact, published });
    }
    observations.push({
      artifact,
      published,
      status: published ? "already-published" : "planned",
    });
  }

  if (apply) {
    for (const observation of observations) {
      if (observation.published) continue;
      const { artifact } = observation;
      onProgress(`publish:${artifact.name}`);
      const publication = run(
        "npm",
        [
          "publish",
          path.join(validated.root, artifact.file),
          "--registry",
          npmRegistry,
          "--access",
          "public",
          "--tag",
          publicationTag,
          "--provenance",
          "--ignore-scripts",
        ],
        { timeout: 5 * 60 * 1_000 },
      );
      onProgress(
        [publication.stdout, publication.stderr]
          .filter(Boolean)
          .join("\n")
          .trim(),
      );
      observation.status = "published";
    }
    const deadline = Date.now() + 10 * 60 * 1_000;
    for (const observation of observations) {
      if (observation.published) continue;
      const { artifact } = observation;
      onProgress(`verify:${artifact.name}`);
      const published = waitForVerifiedPublishedPackage(artifact, deadline);
      assertPublishedPackage({ artifact, published });
      observation.published = published;
    }
  }

  // Begin channel reconciliation only after the complete graph exists with
  // exact candidate integrity and provenance. npm moves package dist-tags one
  // at a time, so a retry may need to finish a partially reconciled channel.
  const packages = [];
  for (const observation of observations) {
    const { artifact, published, status } = observation;
    let channelStatus = "planned";
    if (published) {
      const tags = readDistTags(artifact.name);
      if (tags[channel] === artifact.version) {
        channelStatus = "verified";
      } else if (apply) {
        onProgress(`dist-tag:${artifact.name}`);
        run("npm", [
          "dist-tag",
          "add",
          `${artifact.name}@${artifact.version}`,
          channel,
          "--registry",
          npmRegistry,
        ]);
        const reconciledTags = readDistTags(artifact.name);
        if (reconciledTags[channel] !== artifact.version) {
          throw new Error(
            `npm dist-tag ${channel} did not converge for ${artifact.name}.`,
          );
        }
        channelStatus = "reconciled";
      }
    }
    packages.push({
      name: artifact.name,
      version: artifact.version,
      integrity: artifact.integrity,
      status,
      channelStatus,
      provenanceUrl: published?.attestations?.url ?? null,
    });
  }

  if (apply) {
    for (const observation of observations) {
      const tags = readDistTags(observation.artifact.name);
      if (tags[publicationTag] === observation.artifact.version) {
        onProgress(`dist-tag-cleanup:${observation.artifact.name}`);
        run("npm", [
          "dist-tag",
          "rm",
          observation.artifact.name,
          publicationTag,
          "--registry",
          npmRegistry,
        ]);
        const cleanedTags = readDistTags(observation.artifact.name);
        if (cleanedTags[publicationTag] !== undefined) {
          throw new Error(
            `Temporary npm dist-tag ${publicationTag} was not removed for ${observation.artifact.name}.`,
          );
        }
      }
    }
  }

  const result = {
    ok: true,
    contract: "air-jam-public-release-publication/v1",
    mode: apply ? "apply" : "preview",
    candidateDigest: validated.candidateDigest,
    commit: validated.manifest.source.commit,
    version: validated.manifest.version,
    channel,
    publicationTag,
    emergency: emergencyReason
      ? { active: true, reason: emergencyReason.trim() }
      : { active: false, reason: null },
    packages,
  };
  if (outputPath) writeJson(path.resolve(outputPath), result);
  return result;
};
