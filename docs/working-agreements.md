# Working Agreements

Last updated: 2026-11-30
Status: stable operating rules

This file defines how humans and agents should use the Air Jam repo operating system.

Its purpose is:

1. faster orientation
2. lower ambiguity
3. fewer doc-role conflicts
4. cleaner phase closure

This file should stay stable and low-churn.

This copy governs the public framework repository. Private product plans,
hosted operations and production deployment procedures have their own owner
in the private product repository. Keep the same review and effect-authority
standards across that boundary without copying product implementation here.

## Read Order

When starting work, prefer this order:

1. [../README.md](../README.md)
2. [docs-index.md](./docs-index.md)
3. [current-state.md](./current-state.md)
4. [documentation-taxonomy.md](./documentation-taxonomy.md)
5. the relevant active plan
6. the canonical machine execution state when the active plan defines one
7. [work-ledger.md](./work-ledger.md) only if historical context is needed

Agents should not need to scan the ledger before they can tell what matters now.

## Agent Operating Loop

Use this loop unless a task clearly requires something more specific:

1. orient from:
   1. `README.md`
   2. `docs/docs-index.md`
   3. `docs/current-state.md`
2. open only the relevant active plan
3. inspect the plan's canonical machine execution state when one exists
4. claim one dependency-ready work item when the active plan defines a machine program
5. work inside the current ownership boundaries
6. validate the intended slice and retain evidence
7. complete or block the claimed item explicitly
8. continue another independent ready item rather than waiting unnecessarily
9. update docs only where the rules below require it
10. explicitly close the phase if the slice is actually complete

If an agent jumps from chat context straight into edits without checking the current repo surfaces, it is operating incorrectly.

## Development Check Layers

Quality gates surround development; they are not the development loop.

`integrationBranch` in `scripts/repo/lib/check-plan.mjs` sets the default local check base to `release/1.0`
and flips to `main` at launch.

1. `pnpm check:instant` is the continuous local loop. It checks diff hygiene,
   changed JSON, and JavaScript syntax with a warm target of `<=1s`.
2. `pnpm check:changed` is the coherent-change gate. It runs cached ESLint and
   cached affected-project TypeScript checks in parallel with a warm target of
   `<=5s`.
   Edits inside scaffold-enabled game directories also run create-airjam's
   template freshness check for only the touched templates, using the generator's
   canonical source discovery; this scoped check still runs if it exceeds the warm target.
   If a packaged template is stale, run `pnpm --filter create-airjam templates:generate`
   and then `pnpm check:changed`. The template tooling checks all templates by default;
   `pnpm --filter create-airjam templates:check --game minimal` checks one game input.
   During a larger uncommitted batch, use `-- --files <paths...>` to check only
   the files currently being edited without losing the full pre-push gate.
3. the changed gate must stay bounded. Central toolchain changes or more than
   four affected TypeScript projects immediately request `pnpm check:batch`
   instead of turning the fast command into a hidden whole-repo run.
4. `pnpm check:batch` is intentionally slower. It owns generated-source checks,
   full typechecking, linting, canonical guards, and fast tests for a substantial
   change batch before push.
5. pull-request CI runs the fast tier only: static contracts, one workspace
   build with full type safety, and unit tests consuming that build. These
   converge on the stable required `checks` result. Package-touching PRs also
   retain the immutable `public-release-candidate` artifact; creating archives
   builds and audits packages and enforces the install matrix's package-size
   budgets against those archives, without running release sanity processes.
   Across both workflows a PR must cost at most 15 machine-minutes, with no
   job exceeding five minutes. Branch protection still requires only `checks`.
   Real processes, sockets, browsers, subprocesses, durable filesystem fixtures,
   standalone package qualification and performance smoke run nightly and on
   `workflow_dispatch`. The full Linux/macOS/Windows × Node 22/24 install matrix
   and its aggregate evidence run on those triggers and before publication to
   `latest`. Prerelease publication under `next` or `beta` requires the four-cell
   `publication` scope (Linux/Windows × Node 22/24), keeping macOS runner capacity
   outside its critical path. Promotion to `latest` requires the full scope.
   Release sanity runs before scheduled candidate creation and before either
   creating or recovering a publication candidate. Archive creation alone is
   not release qualification.
6. use batch validation for a new system or architectural boundary, a coherent
   multi-file behavioral refactor, or roughly `1,000+` meaningful changed
   lines. Do not invoke it between ordinary edits.
7. treat latency targets as product requirements. Record cold versus warm
   timing honestly, preserve caches between local runs, and narrow or remove a
   slow test when it does not protect a meaningful contract.
8. fast CI runs once on the protected, up-to-date pull-request merge
   candidate. Do not repeat the same suite after merge; Railway deployment
   status and live health checks own post-merge production verification.
9. cancel superseded CI revisions so obsolete commits do not consume feedback
   time or runner capacity.

`pnpm test` and `pnpm test:repo-contracts` select the fast tier by default.
`pnpm test:slow` runs the moved coverage; `pnpm check:release` includes both tiers.
Keep the fewest tests that guard behavior callers rely on, at the lowest level
that proves it: a function before a process, a component before a browser.
Delete implementation-detail and duplicate tests; shrink slow workloads instead
of adding timeouts or retries. Each fast test should finish well under a second.
The budget is 60 CPU seconds for the whole fast suite and 600 for the slow tier,
counting user and system CPU for the test command and its children. Wall time
is informational: shared-host load must not determine a test budget. Adding
coverage past the budget means cutting other tests, never increasing the allowance.
Locally run only slow files touched by a change; full slow and long workloads
belong to nightly checks, release gates or explicit requests.
The canonical test selection lives in `scripts/repo/lib/test-plan.mjs`; existing
process/fixture suites are marked there, and new slow files use
`.slow.test.ts` / `.slow.test.mjs` (server integration files are also slow).
Package-local test scripts still run their complete package suite.

CI builds packages once and restores their `dist` outputs in test jobs. To use
that same test path locally, build first, then run or inspect a tier:

```bash
pnpm build
pnpm --silent run repo -- check tests --tier fast
pnpm --silent run repo -- check tests --tier slow --project devtools
pnpm --silent run repo -- check tests --tier slow --files packages/devtools/tests/play-run-latency.slow.test.ts
pnpm --silent run repo -- check tests --tier slow --plan --json
```

Both nightly workflows check out `release/1.0` while it is the integration
branch. The install workflow resolves that branch once in its candidate job;
every matrix cell and the aggregate check out that exact commit. Candidate
creation and cell verification use it as their expected source identity,
retaining strict checkout matching even when the schedule's event SHA is on
`main`. GitHub activates schedules only from the default branch, so their
workflow definitions must also be present on `main`. Manual dispatch runs the
selected ref and provides pre-merge proof of the scheduled lanes.

Inspect the selected work without running it through:

```bash
pnpm --silent run repo -- check plan --json
```

Run scaffold smoke/package builds separately from a live dev stack in the same
checkout: they rebuild shared SDK outputs, whereas the dev watcher owns those
outputs while pages are running. Stop only an owned stack through the canonical
local reset, confirm its process has exited, run the smoke, then restart through
`pnpm run dev` and open fresh runtime surfaces. Do not weaken artifact freshness
checks or add browser retries to hide concurrent-build failures.

## Review Authority

Air Jam separates subjective product authority from implementation assurance:

1. the maintainer owns direction, paradigm, scope, product taste and polish,
   business tradeoffs, material risk acceptance, and public-launch judgment
2. the maintainer is not the routine line-by-line code reviewer and is not
   expected to translate agent findings into a manual GitHub approval
3. Bee's staffed candidate review provides the canonicality pass for every
   candidate part, public included, replacing the pre-push Canonicalizer
   session; the integrating lead posts the single final GitHub review on the
   complete green pull request
4. the current GitHub policy does not require a routine human approval; this is
   an explicit maintainer decision retained in the private product's production
   rollout incident audit, while CI, review conversations and branch protection
   remain mandatory

## Release Line

Until the 1.0 launch, `release/1.0` is the one integration branch in each
repository, agreed with Tim on 2026-10-20. `main` stays the reviewed production
baseline and takes `release/1.0` at launch, as the candidate the launch
sequence below deploys before announcing.

`integrationBranch` in `scripts/repo/lib/check-plan.mjs` sets the default local check base to `release/1.0`
and flips to `main` at launch.

Until then this section takes precedence over two rules below: pull-request
slices must stand on `release/1.0` rather than on `main`, and `release/1.0` is
the sanctioned long-lived integration line rather than a stack to avoid.
Incremental production deployment applies to fixes that land on `main`, not to
1.0 roadmap work.

1. cut each roadmap item's branch from the current `release/1.0` tip and open
   its pull request into `release/1.0`; merge it only with a successful
   canonical `checks` job, the single final GitHub review clear or its
   conversations resolved, and no planned edits remaining. On 2026-10-21 Tim
   decided that public `release/1.0` carries the same branch protection as
   public `main`: the strict, up-to-date `checks` job and resolved
   conversations, enforced for admins too. Private `release/1.0` cannot be
   protected on the current GitHub plan, so agents enforce these gates there
   under that repository's agent-enforced merge-gate exception
2. update the item's readiness status in the private release program in the
   same change: in the private pull request itself, or in a paired private
   pull request for public work
3. start the next item from the new tip; run items in parallel only when they
   touch independent files
4. merge any fix that has to land on `main` forward into `release/1.0`
5. open no other long-lived parent branch; older feature branches stay as
   history

## Review Stacks And Integration

For the `2026-10-03` intermediate-delivery batch, Tim explicitly authorized a
separate GPT-6.1 Sol reviewer in place of Claude because Claude is out of credits.
This substitution covers the canonicality-focused pre-push pass and the later
single green-PR GitHub review. Independence, review coverage, GitHub evidence,
CI, conversation resolution and production validation requirements below stay
unchanged. Record the actual reviewer model; do not claim an Opus or Canonicalizer
tool verdict. This is a batch-specific exception, not a permanent policy change.

Stacked pull requests are review slices, not permission to merge a knowingly
incomplete intermediate state to `main`.

Use these rules:

1. keep pull requests small and independently production-valid; merge stacks
   bottom-up only when each slice can safely stand on `main`
2. use the instant and changed gates during implementation; do not run full CI,
   Canonicalizer, or Claude Opus between ordinary edits
3. before pushing a substantial batch, run `pnpm check:batch`. Bee's staffed
   review of the registered candidate replaces the pre-push Canonicalizer
   session for every part, public included; it covers code organization,
   canonicality, unnecessary complexity, and architectural fit. Resolve its
   actionable findings before acceptance
4. skip Canonicalizer for a small, focused change that does not introduce a new
   system, cross several implementation files, or carry meaningful structural
   risk
5. after push, wait for the open pull request's CI and required provider
   previews to become green. Do not invoke Claude Opus while the PR is still
   changing or while mechanical checks are pending
6. only when the integrating agent believes the green PR is ready to merge,
   give the GitHub pull-request URL to `claude-opus-5` once. The reviewer reads
   the GitHub diff and records its summary and any line-specific findings as a
   GitHub review beside the code; do not substitute a local review fixture,
   terminal-only verdict, or manually transcribed evidence comment
7. request at most one GitHub Opus review per pull request. If it identifies a
   blocker, resolve the visible review conversation and rerun only the affected
   mechanical checks; do not start an automatic review loop
8. merge when the canonical `checks` job and required provider statuses are
   successful, the single GitHub Opus review is clear or its actionable
   conversations are resolved, and no planned edits remain
9. never use an admin bypass to evade CI, an unresolved review conversation, or
   branch protection. Change a branch-protection rule only through an explicit
   maintainer decision recorded before merge
10. after a cumulative integration, return to small independently mergeable
    pull requests rather than allowing another long-lived stack to become the
    normal delivery model

## Production Delivery And Public Launch

Merging production-ready code and announcing Air Jam 1.0 are separate events.

1. every merge to `main` must be safe to deploy and operate without depending
   on an unpublished future merge
2. deploy coherent changes incrementally and verify their terminal production
   state instead of holding all implementation for launch day
3. exercise public packages through exact tarballs and the prerelease channel
   before promoting those versions to `latest`
4. exercise hosted games as hidden releases before making them visible in the
   public Arcade
5. cut one immutable candidate only after the preceding release gates close,
   deploy that exact candidate before announcing it, and retain live smoke,
   rollback, degradation, observability, and cost evidence
6. coordinate stable package promotion, public release visibility, final docs,
   the launch article, and distribution as one explicit launch sequence
7. prefer disposable release-candidate or preview infrastructure until measured
   evidence justifies paying for an always-on staging environment
8. never describe a queued deployment as deployed; terminal provider success
   and post-deploy health are required evidence
9. after a product-affecting merge, identify the exact merged commit for every
   affected deployable service in provider state, wait for literal terminal
   `SUCCESS`, and complete the private product's canonical production rollout
   validation before calling the rollout complete; explicitly classify
   unaffected services and confirm their preceding successful deployment stays
   live rather than requiring a new deployment for an unchanged artifact
10. if that exact deployment fails, preserve the failed attempt as incident
    evidence and recover it before merging unrelated work; an older successful
    deployment still serving traffic does not make the new rollout successful

## Agent-First Operability

Air Jam treats agent operation as a product contract, not an internal
convenience.

A new operator capability is complete only when:

1. agents can discover it through the repo CLI, MCP, or another canonical
   machine-readable contract
2. agents can inspect current state and health without scraping a UI
3. the supported lifecycle, including safe maintenance and repair, is available
   through that contract
4. structured reads have stable JSON output; machine consumers invoke repo
   commands through `pnpm --silent run repo -- ... --json` when stdout must be
   the JSON document alone
5. mutations are explicit, safe to automate, and share domain logic with the UI
6. tests and docs cover the machine path

The canonical repo entrypoint is `pnpm run repo -- --help`. Agents should prefer
repo-owned commands over ad hoc SQL, browser-only operation, or provider-specific
shell sequences whenever the repo CLI owns the job.

The product's 1.0 readiness program and its mutations run in the private
repository. Public maintainer commands expose framework checks, package
qualification and release preparation; do not restore product readiness
dependencies to this workspace.

### Agent Freedom And Operational Authority

Agent-first does not mean wrapping an intelligent agent in a rigid workflow.
Air Jam should make the system legible and operable, then constrain only the
effects whose blast radius justifies it.

Use four authority bands:

1. **Observe and reason**: inspection, logs, state reads, diagnosis,
   correlation, simulation, and recommendations should be broad, fast, and
   approval-free. Redaction and access control still apply.
2. **Build and prove**: agents may choose implementation structure, edit a
   branch, run tests, and operate isolated staging through the normal review
   boundary. Do not replace judgment with a mandatory step script.
3. **Reversible production action**: require an exact target, bounded scope,
   idempotency where replay is possible, independent verification, and a known
   stop or rollback path. Add preview only when it materially reduces risk.
4. **Material authority**: destructive data changes, secret or auth-policy
   changes, budget increases, irreversible provider mutations, and public
   publication require explicit approval plus durable evidence.

Before adding a service, table, queue, state machine, lease, adapter, or policy
layer, identify the invariant it enforces. It belongs now only when at least one
of these is true:

1. a current correctness, security, cost, concurrency, replay, or audit
   requirement cannot be enforced more simply
2. two real consumers already need the shared boundary
3. an observed failure or measured load result demonstrates the need

Otherwise retain the intended boundary in the roadmap or suggestions backlog
without implementing the mechanism. Prefer one complete CLI or MCP path over
simultaneously shipping CLI, MCP, API, and UI adapters with no users. New
adapters remain thin clients of the same service when demand appears. One
machine path is the floor for an operational capability, not permission to ship
a UI-only lifecycle.

Contracts should describe authority, inputs, outputs, invariants, and evidence.
They should not prescribe an agent's reasoning sequence. A smarter future
agent should become more capable on Air Jam without first needing the control
plane rewritten.

### Agent Operating Ecosystem

The intended autonomous system is an ecosystem for long-running local agents,
not one central autonomous daemon:

1. **Sensors**: application health, structured errors, runtime events,
   synthetics, SLO state, deployments, queues, cost, logs, screenshots, and
   authoritative gameplay state remain easy to query and correlate.
2. **Shared memory**: GitHub issues and pull requests hold durable cross-agent
   discussion and delivery history; readiness state holds release-program
   claims and dependencies; evidence artifacts retain exact proof.
3. **Hands**: the Air Jam repo CLI and MCP, GitHub, Railway, and local tools
   expose focused actions with stable results. Purpose-specific tools are
   preferable to a new generic orchestration language.
4. **Agents**: one or more agents may run on periodic or event-triggered loops,
   investigate signals, claim disjoint work, collaborate, implement fixes, and
   open reviewed pull requests using their own judgment.
5. **Effect boundaries**: production, security, cost, deletion, and publication
   controls remain authoritative regardless of which model or agent proposes
   the action.

Do not force every signal through GitHub or every action through Air Jam. The
ecosystem should preserve native provider strengths while normalizing the few
identities and evidence links agents need to move coherently between local
work, Railway, and GitHub. Swarm coordination should begin with claims,
idempotency, and visible ownership on existing surfaces; add a dedicated
orchestrator only when observed contention or scheduling needs justify one.

The private product owns the detailed operating ecosystem strategy, production
loops and release program. Public runtime sensors and creator tools remain
available independently to external agents.

## Doc Roles

### `README.md`

Use for:

1. repo identity
2. primary command surface
3. top-level app and package shape
4. outward links

Do not use it as the main current-state tracker.

### `docs/docs-index.md`

Use for:

1. navigation
2. read order
3. active plan and planned next pointers
4. core docs vs archive split
5. pointers into the live docs taxonomy

### `docs/current-state.md`

Use for:

1. current focus
2. what is done
3. what is open
4. immediate next steps
5. the small set of plans that currently govern work

Update only at:

1. phase closures
2. real reprioritizations
3. repo operating system changes

Do not update it for every minor implementation step.

### `docs/work-ledger.md`

Use for:

1. append-only historical progress
2. milestone closures
3. major validations
4. notable decisions worth preserving in time order

Do not use it as the main quick-read status file.

### `docs/working-agreements.md`

Use for:

1. stable operating rules
2. read order
3. doc roles
4. update rules
5. phase-close ritual

### Plan Docs

Use plan docs for:

1. direction
2. execution sequence
3. boundaries
4. close gates
5. stop rules

### Machine Execution Programs

Use a machine execution program only when a large active plan benefits from
dependency-aware autonomous scheduling.

It owns:

1. work-item state and ownership
2. dependencies and ready-work derivation
3. estimates and blockers
4. typed evidence references
5. explicit human and production checkpoints

It does not own product scope or duplicate the plan narrative. The plan remains
the product authority, and the repo CLI remains the supported mutation surface.

### Vision And Strategy Docs

Use these docs for:

1. long-horizon product direction
2. architecture explanation
3. public positioning
4. future-state intent

Do not use a vision or strategy doc as a substitute for an executable plan.

Use:

1. [vision.md](./vision.md) and [discoverability-vision.md](./discoverability-vision.md) for long-horizon direction
2. `docs/strategy/` for framework strategies when an active need justifies one;
   product business and hosting strategies belong to the private repository

### Capability And Reference Docs

Use:

1. [capability-inventory.md](./capability-inventory.md) for the current implemented surface
2. `docs/architecture/` for stable subsystem architecture docs
3. `docs/contracts/` for stable runtime and shell contracts
4. `docs/guides/` for stable migration and implementation guides

Keep these reference-oriented.
They should clarify what exists and how it is shaped, not become active trackers.

### Live Content Drafts

Use:

1. the private product's `docs/content/` for website and launch article drafts

Keep content drafts separate from plans and archive old outlines instead of mixing them into the live writing surface.

### Documentation Taxonomy

Use:

1. [documentation-taxonomy.md](./documentation-taxonomy.md) for category meanings and naming rules

### `docs/suggestions.md`

Use for:

1. durable non-critical follow-ups
2. architecture cleanup ideas
3. future improvements that are not the current execution path

Do not turn it into a second active tracker.

## What Not To Touch Casually

Do not casually:

1. rewrite `docs/current-state.md` for minor progress updates
2. use `docs/work-ledger.md` as a live dashboard
3. create a new top-level doc type without a clear role
4. keep completed plans mixed into the active plan surface
5. treat a future-facing vision doc like a current execution plan
6. let one temporary sprint document become a permanent repo surface

## Active Plan Lifecycle

Every real plan should be treated as one of:

### Active Plan

Small set only.

Target:

1. one to three governing plans
2. one conditional fallback implementation plan at most

These define what work should happen now.

### Planned Next

Short queue of real next phases.

These matter, but they should not govern the current implementation pass.

### Completed

Completed plans should no longer compete with active work.

They may remain useful as execution history or architecture record, but they should be archived or clearly marked as non-current.

Archive them before moving the repo's main execution focus elsewhere.

Use the archive filename rule:

1. `YYYY-MM-DD-semantic-name.md`

## Phase-Close Ritual

A phase should be considered closed only when all of the following are true:

1. the implementation is complete enough for the intended slice
2. the intended validation has passed
3. the meaningful result is appended to the ledger
4. `current-state.md` reflects the new current snapshot
5. active plan and planned next surfaces are adjusted if needed
6. completed plans are archived or clearly removed from the active surface
7. archived plans are renamed into the date-first archive format if they are not already

If those steps are not done, the phase is not really closed.

## Update Rules

### Update `current-state.md` when:

1. the current focus changes
2. an active phase closes
3. a different plan becomes the real governing plan

### Update `work-ledger.md` when:

1. a phase closes
2. a meaningful validation passes
3. a durable repo-shape or architecture milestone lands

Append. Do not rewrite history for convenience.

### Update `docs/docs-index.md` when:

1. read order changes
2. a new active plan or planned next item becomes important
3. a new reference doc becomes part of the normal operating surface

### Update `docs/archive/` when:

1. a plan stops governing current work
2. a completed or superseded snapshot should be preserved
3. a preserved snapshot still has a non-chronological archive filename

### Update `README.md` when:

1. repo identity changes
2. primary commands change
3. the top-level entry path for contributors changes materially

## Expansion Rules

When adding a new capability, system, or repo operating system surface:

1. if the work is still exploratory, start with a vision or strategy doc
2. once the work is meant to execute, write or update a plan doc
3. classify it as:
   1. active now
   2. planned next
   3. completed
4. keep the active set small
5. close it with the phase-close ritual

## Multi-Human / Multi-Agent Rule

To reduce conflicts:

1. keep the current snapshot in `docs/current-state.md`
2. keep history in `docs/work-ledger.md`
3. keep active plans bounded and explicit
4. do not invent parallel status surfaces in ad hoc docs
5. when a canonical machine execution program exists, claim work before editing
   and keep one owner per work item

If a new file starts acting like a hidden second ledger, it should be folded back into the proper surfaces.
