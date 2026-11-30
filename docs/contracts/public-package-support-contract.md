# Public Package Support Contract

Last updated: 2026-11-30

Status: canonical 1.0 candidate contract

## Public Package Graph

Air Jam releases one coordinated six-package graph:

1. `@air-jam/sdk`
2. `@air-jam/cli`
3. `@air-jam/mcp-server`
4. `@air-jam/server`
5. `create-airjam`
6. `@air-jam/devtools`

All six packages use one version during the 1.0 release line. Generated
projects receive mutually compatible versions from the packaged scaffold
manifest. The publish workflow orders the graph so a package is never released
before its Air Jam dependencies exist.

The public package graph may not contain `workspace:`, `link:`, `file:`, a
private monorepo path, or a dependency on an unpublished Air Jam package after
packing.

Devtools exposes explicit operation modules, documented in its
[package guide](../../packages/devtools/README.md). Functions and public
option/result types share the owning import; controller operations use
`@air-jam/devtools/controller`. There is no catch-all devtools root export.
Visual harnesses use `@air-jam/devtools/harness/visual`; project MCP
configuration uses `@air-jam/devtools/mcp-config`. MCP retains its
already-published `./config` export and root exports
from 0.9.2 as a thin contract adapter to that single implementation. Removing
those existing public contracts requires a separate maintainer decision; new
consumers use devtools directly.

CLI and MCP pin devtools to the coordinated version (`workspace:*` before
packing). This keeps their executable helper contracts on the exact family
qualified together rather than allowing an independently resolved toolchain.

Creator MDX is authored only in `content/docs`. The CLI build generates its
packaged documentation snapshot; generated copies are not tracked source.
Installed-artifact tests verify page contents, the renderer contract and
integrity checks against the authored catalog.

## Certified Runtime Matrix

Air Jam 1.0 certifies the following matrix:

| Operating-system family | GitHub proof runner | Node.js 22 LTS | Node.js 24 LTS |
| ----------------------- | ------------------- | -------------- | -------------- |
| Linux                   | `ubuntu-latest`     | required       | required       |
| macOS                   | `macos-latest`      | required       | required       |
| Windows                 | `windows-latest`    | required       | required       |

Node.js 20 is not part of the 1.0 contract because it reached end of life in 2026. Node.js 22 and 24 are the supported LTS release lines at the time of this
decision. Authoring tools (`@air-jam/devtools`, `@air-jam/cli`,
`@air-jam/mcp-server` and `create-airjam`) and the workspace require Node.js
22.15 or newer. The declaration loader uses synchronous module hooks to cover
imports, `require` and `createRequire`. The SDK and server retain
`node >=22.0.0`. Newer Node versions are
not artificially rejected, but a non-LTS or future release is not certified
until it joins the matrix. See the Node.js project's
[release lifecycle](https://nodejs.org/en/about/previous-releases).

The operating-system claim covers the current GitHub-hosted runner family and
the architecture recorded in each evidence document. It does not claim every
historical OS version or CPU architecture.

## Canonical Machine Proof

The support contract is discoverable and executable without reading workflow
YAML:

```bash
pnpm --silent run repo -- release install-matrix spec --json
pnpm --silent run repo -- release install-matrix verify \
  --candidate <candidate-directory> \
  --json
pnpm --silent run repo -- release install-matrix aggregate \
  --evidence-root <downloaded-cell-evidence> \
  --json
```

The canonical matrix source is
`scripts/repo/programs/public-install-matrix.json`. The default `full` scope
requires all six cells. Nightly/manual installation checks and publication to
`latest` require this full proof. Prerelease publication under `next` or `beta`
uses `--scope publication` on both `spec` and `aggregate`, requiring Linux and
Windows on Node 22/24. macOS remains supported and proven nightly, but its
hosted-runner capacity cannot block a prerelease. A version must pass the full
scope before promotion to `latest`.

Each workflow retains one JSON document per selected cell plus one aggregate
document. The candidate is built and packed once before the matrix begins;
cells never rebuild it. Aggregation requires exactly the selected scope's cells
and fails unless every cell proves the same exact commit, candidate digest,
and package digest/integrity set.

Each run retains exact environments, package integrity, timings and aggregate
evidence. Earlier whole-product release audits belong to the private repository;
they do not certify this changed six-package candidate.

Each candidate cell must prove:

1. the exact six public packages build and pack
2. candidate bytes publish to a run-scoped registry
3. the registry never proxies `@air-jam/*` or `create-airjam`
4. `npx` uses a run-scoped empty cache so an older same-version public package
   cannot produce a false pass
5. `npx --yes create-airjam@<candidate-version>` creates and installs a clean
   project
6. installed lockfile integrity matches the exact packed tarballs
7. no local dependency spec or private repository path survives
8. `create-airjam`, `airjam`, `air-jam-server`, and `airjam-mcp` report their
   installed version
9. CLI help, JSON doctor/config, and MCP initialization/tool discovery work
10. managed development start, status, and stop work
11. generated-project typecheck, lint, tests, and production build pass
12. package-size, scaffold-install, and total-cell budgets pass
13. the packaged scaffold extraction budgets are present in the cell evidence
    and match the runtime-enforced contract

The installed lifecycle must remain portable rather than delegating operating-
system differences to callers. Package-manager and version commands resolve
through the shared portable process boundary; managed development owns start,
status, process-tree supervision, and stop; and workspace paths use one
canonical filesystem identity. CI temporary workspaces use the runner-owned
temporary root so Windows legacy short-path aliases cannot make the runtime and
toolchain disagree about project identity.

## Candidate Versus Public npm

The matrix intentionally proves unpublished candidate bytes before any public
mutation. It uses a fresh registry with npm only as the upstream for non-Air
Jam dependencies. This makes pull-request proof repeatable and prevents an old
public Air Jam version from producing a false pass.

The final release rehearsal publishes one immutable candidate to the npm
prerelease channel under explicit production approval, reruns the same
installation contract against those public bytes, and verifies SHA-512 and
provenance before promotion. Candidate proof does not claim that an unpublished
version already exists on npm.

## Budgets

The machine manifest owns launch budgets rather than prose or CI YAML:

1. per-package tarball byte ceilings
2. one total public-graph tarball ceiling
3. a ten-minute cold scaffold-and-install ceiling per cell
4. a thirty-minute complete cell ceiling
5. a 64 MiB compressed archive ceiling
6. a 512-entry archive ceiling
7. a 128 MiB total extracted-byte ceiling
8. a 32 MiB single extracted-file ceiling
9. a 100:1 per-file and aggregate compression-ratio ceiling

Candidate creation enforces the same per-package and total tarball ceilings
immediately after packing, including on pull requests. It reuses the archives
already built for the candidate; no install cell or additional build is needed.
Each nightly/manual install cell also enforces those ceilings on its installed
candidate bytes. The SDK retains source maps pointing to its shipped `src`
tree without embedding repeated source text in every bundle's map.

The extraction values live in the shipped
`packages/create-airjam/scaffold-resource-budgets.json` contract. The runtime
preflights entry type, portable path uniqueness, count, size, and compression
ratio before writing. It extracts into a hidden sibling staging directory,
removes that staging output on failure, and only exposes the requested project
directory after every archive entry is complete. Malicious count, size, ratio,
and corrupted-stream fixtures protect that behavior.

`create-airjam` currently carries the six version-matched templates and has a
larger explicit ceiling than the runtime packages. The measured value remains
visible in every run; growth cannot occur silently. Reducing that package is a
product optimization, while crossing the declared ceiling is a release failure.

## Compatibility And Upgrade Policy

After 1.0:

1. documented public exports, commands, JSON schemas, MCP tools, and error
   semantics follow semantic versioning
2. a supported Node LTS line is removed only in a major Air Jam release or
   after its upstream end-of-life with an announced support change
3. generated projects upgrade the coordinated Air Jam package graph together
4. private modules and undocumented behavior receive no compatibility promise
5. the self-hosted development/runtime lane must continue to work without an
   Air Jam platform account; Arcade publication remains an optional hosted
   capability
