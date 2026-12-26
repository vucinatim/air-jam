<p align="center">
  <img src="./docs/assets/airjam-logo.png" alt="Air Jam" width="160" />
</p>

<h1 align="center">Air Jam</h1>

<p align="center">
  Source-available React framework and creator tools for multiplayer party games with smartphones as controllers.
</p>

<p align="center">
  <a href="https://github.com/vucinatim/air-jam/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/vucinatim/air-jam/ci.yml?branch=main&label=ci" alt="CI status" />
  </a>
  <a href="https://www.npmjs.com/package/create-airjam">
    <img src="https://img.shields.io/npm/v/create-airjam?label=create-airjam" alt="create-airjam npm version" />
  </a>
  <a href="https://airjam.io">
    <img src="https://img.shields.io/badge/site-airjam.io-00d3f3" alt="airjam.io" />
  </a>
  <a href="./LICENSE.md">
    <img src="https://img.shields.io/badge/license-FSL--1.1--MIT%20%2B%20Game%20Exception-blue" alt="FSL-1.1-MIT with the Air Jam Game Exception" />
  </a>
</p>

<p align="center">
  <a href="https://airjam.io">Website</a>
  ·
  <a href="https://airjam.io/docs/getting-started/introduction">Docs</a>
  ·
  <a href="https://github.com/vucinatim/air-jam/discussions">Discussions</a>
  ·
  <a href="https://github.com/vucinatim/air-jam/issues">Issues</a>
</p>

## What Air Jam Is

Air Jam lets you build multiplayer games where:

- the host runs on a laptop, desktop, or TV
- players join instantly by scanning a QR code
- smartphones become game controllers in the browser
- you ship without native mobile apps or app-store installs

It is designed for party games, couch multiplayer, installations, classroom games, playtesting, and AI-assisted game iteration.

## What You Get

- `@air-jam/sdk` for controller input, replicated state, runtime helpers, and host/controller contracts
- `@air-jam/server` for real-time multiplayer session handling
- `@air-jam/mcp-server` for agent and tooling integration
- `create-airjam` for scaffolding new games from production templates
- `@air-jam/cli` for project development, inspection and authoring contracts
- `@air-jam/devtools` for shared authoring, inspection and evaluation tooling

[airjam.io](https://airjam.io) is the separately operated product: hosted games,
Arcade and Studio. Local framework development and self-hosted games do not need
an Air Jam account, product database or provider credentials.

## Create A Game

```bash
npx create-airjam@latest my-game
cd my-game
pnpm install
pnpm run dev
```

Choose a template explicitly if you want a stronger starting point:

```bash
npx create-airjam@latest my-game --template pong
npx create-airjam@latest my-game --template air-capture
```

Then open the host locally, scan the QR code with your phone, and start playing.

## Why Air Jam

- No controller app download
- Real-time multiplayer built for room-scale play
- Strong host/controller contracts instead of ad hoc browser glue
- React + TypeScript + Zod end to end
- First-party reference games you can actually learn from
- A path toward AI-native game creation, testing, and publishing workflows

## Public Packages

The framework package family is:

- `@air-jam/sdk`
- `@air-jam/server`
- `@air-jam/cli`
- `@air-jam/mcp-server`
- `@air-jam/devtools`
- `create-airjam`

`latest` is the stable release. The `beta` channel carries Air Jam 1.0's
prereleases (`1.0.0-beta.N`), published from every commit on `release/1.0`:
they are not stable and may change between prereleases. `npm create airjam@beta`
starts a game against Air Jam beta at `beta.airjam.io`.

## Hosted game listing status

`airjam game list` and `airjam game inspect --game <slug-or-id>` show the
Arcade listing decision: Not requested, Waiting for approval, Listed in Arcade,
or Not approved (with the reason when supplied). Both accept `--json` and return
`arcadeListing: { status, reason }` on each game. Status is `not_requested`,
`awaiting_approval`, `approved`, or `rejected`; reason is nullable.
`arcadeVisibility` (`hidden` or `listed`) remains the creator's request and does
not establish operator approval. Run through `pnpm --silent exec airjam ... --json`
when stdout must contain only the JSON document.

## Repo Development

```bash
git clone https://github.com/vucinatim/air-jam.git
cd air-jam
pnpm install --frozen-lockfile
pnpm run dev -- --game=pong
```

The normal command starts the public SDK watcher, standalone room server and
selected reference game. It does not start the managed product or a database.
See the [local development guide](./docs/guides/local-development-guide.md)
for ports, phone access and working alongside the private product.

Useful workflows:

```bash
pnpm run repo -- --help
pnpm run status
pnpm logs --view=signal
pnpm check:instant
pnpm check:changed
```

Use `pnpm check:batch` before pushing a substantial change. Pull-request CI
qualifies types, fast tests, builds and canonical contracts, sharing the
workspace build across jobs. Package-touching PRs retain immutable candidate
archives. Slow process and fixture tests, installed foundation packages,
performance smoke and the full OS/Node installation matrix run nightly and on
manual dispatch. The full release gate remains `pnpm check:release`.

Fresh installed-package qualification is available as structured evidence:

```bash
pnpm --silent run repo -- pack verify-local --json
```

It builds one exact local package set, installs it into clean consumers, and
checks typed exports, agent helper execution and real standalone room traffic.

## Monorepo Shape

```text
games/              reference games and scaffold sources
packages/
  sdk/              game framework and runtime contracts
  engine/           the game engine being built for 1.0, not published yet
  server/           standalone realtime server
  cli/              project CLI, AI pack and development contracts
  mcp-server/       semantic agent tools
  env/              internal environment validation helper
  devtools/         shared authoring, inspection and evaluation tooling
  create-airjam/    game scaffolding
content/docs/       creator documentation source
```

Studio, Arcade, hosted policy, accounts and databases do not live in this
workspace. The private product uses the same framework package exports.

## Documentation

- [Getting Started](https://airjam.io/docs/getting-started/introduction)
- [Architecture](https://airjam.io/docs/how-it-works/architecture)
- [Contributing](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)
- [Docs Index](./docs/docs-index.md)

## Contributing

Issues, discussions, documentation improvements, SDK improvements, reference games, and tooling work are all welcome.

Before opening a PR:

1. run `pnpm check:changed`; use `pnpm check:batch` for a substantial batch
2. keep changes focused
3. update docs when behavior or contracts change

## License

Air Jam is source-available under the
[Functional Source License, Version 1.1, MIT Future License](./LICENSE.md)
(FSL-1.1-MIT) with the
[Air Jam Game Exception](./LICENSE.md#air-jam-game-exception):

- **Create and sell games freely.** You may create games with Air Jam, ship it
  inside them and sell them anywhere, commercially included. Your game's code,
  art and content stay yours.
- **No competing platforms.** You may not commercially offer Air Jam, or
  something built from it, as a game engine or development tool, a
  game-creation platform or a game hosting service.
- **Becomes MIT.** Each version becomes MIT-licensed two years after its
  release.

Starter templates and example games in [`games/`](./games) are MIT, each with
its own `LICENSE`, and so are the project files the CLI copies into every game
([`packages/cli/template-assets`](./packages/cli/template-assets/NOTICE.md)), so a
game scaffolded with `create-airjam` starts as your own code. Versions published before this licence, including every 0.x release,
remain under the MIT licence they were published with: the licence inside each
published package is the one that applies to it. This summary is for
convenience; [LICENSE.md](./LICENSE.md) is the licence.
