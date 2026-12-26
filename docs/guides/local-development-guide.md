# Local Development Guide

Last updated: 2026-10-09

Status: current guide

Related docs:

1. [../framework-paradigm.md](../framework-paradigm.md)
2. [../contracts/runtime-topology-contract.md](../contracts/runtime-topology-contract.md)
3. [../architecture/agent-tooling-architecture.md](../architecture/agent-tooling-architecture.md)
4. [../working-agreements.md](../working-agreements.md)

## Purpose

This guide explains the intended local development and validation loop for Air
Jam projects and maintainers.

## Canonical Front Door

For normal public-framework development, use:

```bash
pnpm run dev
```

This starts the SDK watcher, standalone room server and selected reference game.
It does not start the private Arcade/Studio application or require a product
account, product database or cloud credentials. Select another reference game
with `pnpm run dev -- --game=pong`; inspect available games with
`pnpm run dev -- --help`.

The default game and server ports are 5173 and 4000. When another development
session owns them, choose unused ports rather than stopping that session:

```bash
AIR_JAM_SERVER_PORT=4311 VITE_PORT=4310 pnpm run dev -- --game=pong
```

Startup checks the requested ports and fails without killing their owners. The
message names each owner and gives two free ports as lines for `.env.local`, which
wins over `.env`; the shell wins over both.
Stopping this command shuts down only its own child processes. The SDK's first
successful build must complete before the game starts.

In generated projects, `pnpm run dev` (`airjam dev`) owns the server and game
processes it launches. Ctrl-C, terminal closure (SIGHUP), and SIGTERM stop them,
including descendants started through pnpm, so their ports are available for the
next run. They stay in the caller's process group, so a caller that stops its
group, such as Studio closing a workspace, stops them too. `airjam dev` borrows a
room server only when this project started it, and such a server stays running.

A process counts as this project's only when a record under `.airjam/devtools/`
holds its number together with its start time (and the boot, on Linux):
`managed-processes.json`, `dev-topology.json` and `room-server.json`. `status`,
`dev stop` and `reset:local` go by that alone. They look at the ports the project is
set to use, end what is recorded, including what a crash left behind, and report
everything else without stopping it.

Workspace package builds record their process ID and hostname in the build lock.
A later build immediately reclaims a lock whose process has died on this host
and logs the recovery. A waiting build logs its holder once; the five-minute
timeout remains for live holders, other hosts and locks without an owner record.

The CLI dev launcher merges a source-fence plugin with the game's loaded Vite
configuration; a game's own plugin list does not disable it. Studio's grouped writer
atomically raises `.airjam/devtools/source-change.json` with an `applying` phase and
an absolute `expiresAt` timestamp before changing files. It settles that same marker
with `phase: "settled"`, a unique `id`, `committed`, and `files` entries containing
relative `path`, final watcher `event` (`add`, `change`, or `unlink`) and SHA-256
`hash` (or null for an absent file). The dev server holds watcher dispatch and
incoming requests while applying. For a commit it replays final file events, waits
for Vite’s file/cache bookkeeping, invalidates module graphs and sends one full
reload. Async-local replay context suppresses the per-file browser updates,
including sends after asynchronous plugin hooks. Configuration and environment changes
use Vite’s native server restart instead. A rollback settles without reloading;
final hashes suppress delayed events. An applying fence expires after 60 seconds if
the writer crashes. Generated `.airjam` artifacts remain outside Vite's normal
watcher. This protocol affects development only; production builds are unchanged.
The launcher also serves new public files from disk before the page response when
Vite's watcher has not registered them yet, including direct shell writes. This
dev-only fallback stays inside the public directory and retains media headers,
range requests and conditional responses.

Do not treat preview-only flows or raw lower-level commands as the normal
starting point unless the task explicitly needs them.

## What The Normal Loop Looks Like

1. run `pnpm run dev`
2. open the host preview
3. use visible preview controllers for UI smoke proof
4. use semantic session tooling for reliable gameplay proof
5. inspect logs or topology when behavior is unclear
6. reset local state when the runtime gets weird

## First Commands To Reach For

```bash
pnpm run dev
pnpm run status
pnpm run reset:local
pnpm run repo -- workspace logs --view=signal
pnpm run repo -- workspace topology --game pong --mode standalone-dev
```

## Preferred Proof Split

### Browser Proof

Use the browser for:

1. visible controller and host UI checks
2. click-through validation
3. layout and rendering proof

### Semantic Proof

Use semantic session tooling for:

1. gameplay assertions
2. repeated match flow validation
3. reliable state checks
4. deterministic action invocation

## When To Inspect Topology

Use topology inspection when:

1. a host or controller URL looks wrong
2. a local mode is resolving the wrong backend
3. private Arcade and public standalone assumptions diverge
4. preview or hosted behavior feels mixed with local behavior

## Debugging Rule

When behavior is unclear, inspect the unified log stream before adding random
temporary logging.

The preferred first read is:

```bash
pnpm run repo -- workspace logs --view=signal
```

## Product and Framework Development

The private product owns Arcade, Studio, its database and hosted service
composition. Product-only work uses its pinned public packages and its own
`pnpm run dev`; public contributors do not need that checkout.

For changes spanning both repositories, the private product's
[local development guide](https://github.com/vucinatim/air-jam-platform/blob/main/docs/guides/local-development-guide.md)
owns its source-attachment commands and contract. Release qualification still
requires clean installed packages, not an attached developer checkout.

## Standalone Server Image

The public server image contains the server's production dependency closure,
not the product application, database adapters or complete workspace.

```bash
docker build -f packages/server/Dockerfile -t airjam-server .
docker run --rm -p 127.0.0.1:4000:4000 -e AIR_JAM_AUTH_MODE=disabled airjam-server
```

This example explicitly allows unauthenticated local sessions and binds only to
localhost. Do not expose it as the managed Air Jam service. Production defaults
require authentication and reject startup without an explicit authentication
adapter. Authenticated self-hosting uses the server's typed library entrypoint;
the private product supplies its own hosted adapters to that same runtime.

The image exposes `/health` and `/ready` and drains on SIGTERM. Qualify deployment
architecture and authentication separately before changing any service source.
