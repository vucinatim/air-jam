# Air Jam Framework Docs Index

Last updated: 2026-10-20
Status: public framework navigation

This repository owns the open SDK, runtime, standalone server, creator tools,
reference games and creator documentation. Product plans, Studio, Arcade,
accounts, deployment operations and historical whole-product audits belong to
the private product repository.

## Read first

1. [Repository overview](../README.md)
2. [Current state](./current-state.md)
3. [Working agreements](./working-agreements.md)
4. [Documentation taxonomy](./documentation-taxonomy.md)
5. The contract or guide for the subsystem being changed

The [work ledger](./work-ledger.md) records framework milestones rather than
acting as another task tracker.

## Direction and implemented capabilities

- [Framework vision](./vision.md)
- [Framework paradigm](./framework-paradigm.md)
- [Capability inventory](./capability-inventory.md)
- [Discoverability vision](./discoverability-vision.md)
- [Agent tooling architecture](./architecture/agent-tooling-architecture.md)
- [Engine](./architecture/engine.md): the game engine being built for 1.0, not published yet
- [Repository memory model](./monorepo-operating-system.md)
- [Durable framework follow-ups](./suggestions.md)

## Active plans

- [SDK core layering](./plans/sdk-core-layering-plan.md): a framework-free core
  with React as its binding, an SDK-owned clock for headless and replayable
  play, a written protocol for other engines, and agent lanes that keep
  agent-written games on the supported path
- [Game declaration](./plans/game-declaration-plan.md): one React-free
  `airjam.config.ts` declaring state, step, settings, assets, theme, test
  profiles and the player contract, read by every tool through one loader
- [SDK input system](./plans/sdk-input-system-plan.md): declared controls with
  fixed meanings, pluggable sources for phones, keyboards, gamepads, agent
  seats and replays, and one input lane on the game clock

## Runtime and authoring contracts

- [Runtime topology](./contracts/runtime-topology-contract.md)
- [Room protocol](./contracts/room-protocol-contract.md)
- [Workspace discovery and lifecycle](./contracts/workspace-runtime-contract.md)
- [Environment contracts](./contracts/environment-contracts.md)
- [Semantic agent sessions](./contracts/agent-session-contract.md)
- [Runtime inspection](./contracts/runtime-inspection-contract.md)
- [Embedded surface protocol](./contracts/arcade-surface-contract.md)
- [Game shell composition](./contracts/composition-shell-contract.md)
- [Game metadata](./contracts/game-metadata-contract.md)
- [AI pack manifest](./contracts/ai-pack-manifest-contract.md)

The embedded protocol retains its existing Arcade names. That protocol is
public; the first-party Arcade implementation is not required to run a game.

## Creator and contributor guides

- [Local development](./guides/local-development-guide.md)
- [Standalone server composition](./guides/server-composition-guide.md)
- [Agent development](./guides/agent-development-guide.md)
- [Devtools library](../packages/devtools/README.md)
- [AI pack workflow](./guides/ai-pack-workflow-guide.md)
- [Hosted publishing client](./guides/hosted-release-guide.md)
- [Legacy game migration](./guides/legacy-game-migration-guide.md)

Creator pages have one authored source in `content/docs/`, ordered by
`content/docs/catalog.json`. The CLI packages that source for agent guidance and
website consumption. Discover it with `airjam docs list --json`; the managed
website renders the package snapshot without owning a second documentation tree.

## Package delivery

- [Public package support](./contracts/public-package-support-contract.md)
- [Release trust](./contracts/public-package-release-trust-contract.md)
- `pnpm --silent run repo -- pack verify-local --json` for exact local archives
- `pnpm --silent run repo -- release install-matrix spec --json` for the
  supported clean-install matrix

The local separation candidate is not published or production-qualified.
Production source handover is governed by the private product's separation
plan; public ownership removal must not trigger an old product deployment.
