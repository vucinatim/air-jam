# Runtime Topology Contract

Last updated: 2026-10-13
Status: current contract

Related docs:

1. [../framework-paradigm.md](../framework-paradigm.md)
2. [Local development guide](../guides/local-development-guide.md)
3. [../capability-inventory.md](../capability-inventory.md)

## Purpose

This document defines the contract for resolving runtime origins and surface
roles across local, Arcade, hosted, and preview contexts.

## Core Rule

Every Air Jam surface should resolve the same runtime facts from one explicit
topology contract.

No surface should silently guess:

1. app origin
2. backend origin
3. socket origin
4. public host
5. controller base URL
6. surface role

## What The Contract Resolves

The topology contract resolves:

1. runtime mode
2. app origin
3. backend origin
4. socket origin
5. public host
6. host URL
7. controller base URL
8. asset base path
9. proxy strategy
10. surface role

## Supported Modes

The contract currently needs to support:

1. standalone local development
2. live Arcade development
3. built Arcade testing
4. secure local development
5. hosted production and preview deployment contexts

## Ownership Rule

The topology package is the source of truth for:

1. endpoint shape
2. mode interpretation
3. URL resolution rules

SDK, platform, devtools, and machine tooling should consume the contract rather
than re-deriving it independently.

The public workspace starts standalone games. Live and built Arcade
orchestration and provider deployment topology belong to the private product,
which consumes the same public topology contract.

## Development Surface Addressing

An explicitly authored provider topology stays fixed. For environment defaults,
the SDK resolves the trusted window bootstrap first, then a complete local
development URL topology, then the baked environment topology or normal
environment inference. Production defaults do not accept URL overrides; a
local override must be complete and remain a local development mode.

The standalone dev front door includes the canonical topology in host and
controller URLs. Host-issued local controller joins propagate that topology
while retaining the room. Harness joins also preserve
it when attaching to an owned room. Arcade and production admission keep their
existing contracts.

This lets an external preview and a contained browser share one dev server with
different surface addresses. Each supplies its complete topology; neither needs
to restart the server merely because the other started it first. Separate
browser contexts and owned rooms remain required for isolated agent playtests.

## Failure Rule

For a running local game, the CLI's Vite launcher writes the resolved topology
to the game's ignored `.airjam/devtools/dev-topology.json`, owned by the Vite
process. Like the rest of `.airjam/devtools/`, it is run state, never source.
`airjam topology --mode=standalone-dev` (and agent game sessions using it) reads
that record before the game's environment files. A workspace's root port
overrides therefore reach inspection through the same topology the game uses.
The launcher removes its record on exit. A record counts only while the process with
its number and start time still runs.
Without a running game, topology inspection continues to resolve the game's
environment. Production topology never reads the development record.

If runtime topology cannot be resolved cleanly, startup or tooling should fail
explicitly rather than falling back to hidden heuristics.

The cost of a hard failure is lower than:

1. stale local routes
2. controller URLs that look valid but are wrong
3. mixed preview/prod assumptions
4. platform/runtime disagreement about public hosts

### Phone reach and local controllers

`publicHost` names the origin phones can open: a public origin or a LAN relay.
Omit it when no phone can reach the host. The SDK normalizes loopback hosts
(`127.0.0.0/8`, `::1`, `localhost` and its subdomains) to absent; it never
substitutes `appOrigin` for missing phone reach. Serialization preserves that absence.

`host.joinUrl` is derived from this phone reach and is empty with
`joinUrlStatus: "unavailable"` when reach is absent. Join UI then shows a plain
explanation, with no QR or address. `host.localControllerUrl` uses `appOrigin`
for on-screen controllers on the same computer. Never show it as a phone QR.
Updating phone reach refreshes the join link without restarting the room.
