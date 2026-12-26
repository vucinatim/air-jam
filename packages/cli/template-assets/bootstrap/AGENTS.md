# Air Jam Project Contract

This project is designed to work well with both humans and coding agents.

This file and the project-local `skills/` directory are bootstrap-owned: once
the project is created, they belong to the project and Air Jam updates never
overwrite them. Canonical framework references live under `docs/airjam/` and
may be refreshed independently with `airjam ai-pack update`.

The goal is not fast messy output.

The goal is to keep the game easy to grow, easy to test, and easy to refactor as scope increases.

## First Read Order

For any non-trivial task, read these in order:

1. `docs/airjam/agent-gold-path.md`
2. `docs/airjam/docs-index.md`
3. `skills/index.md`
4. the relevant code you are about to change
5. the template `README.md` if it includes a concrete starter module map

Do not treat chat history as the source of truth for project state.

## Core Workflow

For meaningful work:

1. inspect the existing structure before coding
2. consult the smallest relevant local docs slice
3. consult the matching skill only when the task fits that skill boundary
4. if the repo includes starter modules that already demonstrate the boundary, extend those before creating a new home for the work
5. refactor first if the requested change clearly does not fit the current structure
6. implement the smallest correct change
7. keep durable notes in the user's requested place, or create a focused plan document only when the task genuinely needs one
8. run relevant validation

Package-manager mutations are single-writer operations. Wait for project
creation and its initial install to finish before inspecting or changing the
generated dependency graph. Never run concurrent `pnpm install`, `add`,
`update`, or equivalent commands against the same workspace.

## Canonical Local Guidance

### `docs/airjam/`

This is the local operational docs pack.

Use local docs first.

If you only need the shortest correct operational path, start with `docs/airjam/agent-gold-path.md` before reading the broader index.

Use hosted Air Jam docs only when:

1. local docs do not cover the topic
2. you need the latest canonical public guidance
3. the task is explicitly about updating or syncing docs
4. you need to inspect whether the local AI pack is behind the provenance-backed snapshot in the installed CLI via `pnpm exec airjam ai-pack status --dir . --json`

### `skills/`

These are project-owned local workflow modules.

They teach how to work in this repo and are never overwritten by Air Jam
guidance updates.

Do not load all skills for every task.

Use the one that matches the current problem.

## Air Jam Machine-Operation Rule

Use the Air Jam MCP or the canonical `airjam` CLI first for Air Jam-native
workflows. MCP is the normal lane for MCP-capable clients; the CLI is the
equivalent terminal-agent lane and is fully discoverable through `--help`.

Use these machine surfaces to:

1. inspect the project and available games
2. inspect one game's config and semantic agent contract
3. read the canonical unified dev logs
4. start dev, inspect dev status, and inspect runtime topology
5. read live game-session snapshots and invoke host staging actions when a game exposes them
6. run focused quality gates
7. read action metadata before guessing payloads or intended effects

MCP-capable clients start with:

1. `pnpm exec airjam mcp doctor --dir . --json`
2. `pnpm exec airjam mcp init --dir .` if `airjam` is missing from `.mcp.json`; `--force` renews that entry only

Terminal agents can operate the semantic lifecycle directly with:

1. `pnpm exec airjam status --dir .`
2. `pnpm exec airjam dev start --dir .`
3. `pnpm exec airjam session open --dir .`
4. `pnpm exec airjam session read <session-id> --dir .`
5. `pnpm exec airjam session invoke <session-id> <action-id> --payload '{}'`
6. `pnpm exec airjam session close <session-id> --dir .`
7. `pnpm exec airjam dev stop --dir .`

The local lifecycle commands above return JSON documents. Use ad hoc shell
logic only when neither the Air Jam MCP nor the `airjam` CLI exposes the needed
operation.

If the current game does not expose the action an agent needs, add a small game-owned host staging action first instead of defaulting to browser-only UI automation.

## Browser And Machine Workflow Rule

For local host/controller UI work, follow the environment's global browser policy:

1. use the Air Jam MCP alongside browser work for logs, topology, host staging actions, runtime inspection, and quality gates
2. do not treat browser automation as the primary game-control path when a host staging action or semantic game action can express the intent directly
3. start the app with `pnpm run dev`; do not fall back to raw `vite` or a separate preview-only script
4. keep host and preview controllers in the same host screen when possible; add multiple preview controllers from the host workspace instead of opening unrelated browser tabs
5. for visible controller UI smoke tests, interact with preview controllers through real browser click/drag/release gestures; do not synthesize pointer events into controller iframes from parent-page eval
6. for reliable gameplay, physics, scoring, reset, and state assertions, use the semantic agent contract and Air Jam MCP game-session actions
7. if local runtime state feels stale, use Air Jam status/log/reset tooling before debugging gameplay code: `pnpm exec airjam status`, `pnpm exec airjam reset local`, and `pnpm exec air-jam-server logs --view=signal`. Reset ends only this project's own processes
8. after editing host-only runtime refs, physics loops, or `useHostActionListener` side effects, hard refresh the host or run `pnpm exec airjam reset local` if actions appear duplicated or rendered state no longer matches replicated state

When a clean-slate game stops being trivial:

1. add `src/game/contracts/agent.ts` and wire it through `src/airjam.config.ts` `agent` once the game has named phases, semantic actions, or non-trivial lobby/setup rules
2. prefer these small explicit agent seams over leaving important semantics trapped in UI-only flows
3. make multiplayer games startable or ready-able from controllers; the host screen should not be the only place where play begins
4. keep the host's `useHostMatchPhase` declaration true to what the screen shows whenever you add or change a screen: Studio pictures the game for its Arcade card while it declares `playing`, so the countdown before a round or serve, a round's title card or caption until it clears and the scores between rounds are `countdown`, while timers and scores during live play are `playing` (`docs/airjam/agent-gold-path.md`)

## Game Agent Contract Rule

If the template ships `src/game/contracts/agent.ts`, treat that file as the canonical semantic agent surface for the game.

Use it before inferring gameplay semantics from raw store domains, controller RPC names, or visible UI.

Do not generate a second parallel agent contract when the template already owns one.

## Architecture Rules

Keep boundaries explicit:

1. `src/host/` owns host-only composition
2. `src/controller/` owns controller-only composition
3. `src/game/domain/` owns pure game rules and types
4. `src/game/engine/` owns runtime orchestration
5. `src/game/adapters/` owns framework and transport integration
6. `src/game/ui/` owns game-facing UI modules
7. `src/game/prefabs/` owns reusable authored content with stable metadata and config

If the repo still uses an older structure, move toward this model instead of adding more mixed concerns.

## State And Rendering Rules

1. keep high-frequency input out of replicated store actions
2. keep authoritative gameplay state separate from local UI state
3. do not use one mega store for unrelated concerns
4. use narrow Zustand selectors
5. keep per-frame runtime values out of React state when React rendering is not needed
6. use refs for hot mutable values
7. keep simulation logic out of React render flow

### 3D Rule

If the project uses R3F or Three:

1. keep scene code separate from gameplay rules
2. establish a deliberate lighting and shadow setup early
3. keep grounding and placement deterministic
4. use Rapier only when true physics behavior adds real value

### 2D Rule

If the project uses canvas:

1. keep gameplay rendering in canvas, not DOM layout
2. keep simulation and drawing separate
3. keep world units separate from screen and CSS sizing
4. use generated SVGs only when they are curated into a consistent art language

## UI Rules

### Controller

A game whose `inputModalities` include `'joystick'` always gets a landscape controller; the SDK applies it, so do not set orientation; lay it out with `GamepadLayout` from `@air-jam/sdk/ui`: the stick under the left thumb, the actions under the right in a square the same size, and only short status between them.

1. gameplay controller UI should live inside an absolute `inset-0` root
2. prefer large touch targets
3. disable accidental text selection
4. avoid dense dashboard-like layouts
5. keep controls obvious and simple

### Host

1. the active game surface should fill an absolute `inset-0` root
2. avoid accidental overflow
3. keep overlays separate from gameplay layout
4. keep host shell modules separate from gameplay viewport modules

### Visual Direction

1. avoid random HTML clutter
2. avoid emoji-as-icon UI
3. prefer fluid layouts over hard-coded sizes
4. build reusable game UI modules instead of one-off markup
5. when the template already ships a visual system, extend its theme tokens and semantic utilities before adding new ad hoc styling

### Icon Rule

Prefer:

1. `@tabler/icons-react` for shell, menus, navigation, settings, and system actions
2. `react-icons` `Gi*` exports for abilities, status effects, pickups, damage types, and other gameplay-facing symbols

Do not mix many icon libraries casually.

Wrap icon usage behind local UI/game icon modules where practical so the project can swap or curate icons later.

## Prefab Rules

1. reusable content should live under `src/game/prefabs/`
2. keep prefab metadata, defaults, and runtime component boundaries clear
3. keep prefab placement deterministic instead of relying on hand-tuned floating offsets
4. move larger rules into domain or system modules instead of hiding them inside prefab components

## Testing And Debugging Rules

1. keep gameplay logic testable without full rendering where practical
2. add unit or behavior tests when changing real behavior
3. inspect the canonical Air Jam dev log stream first for multiplayer/runtime issues
4. start with `pnpm exec air-jam-server logs --view=signal`
5. narrow with `--trace`, `--room`, `--controller`, `--runtime`, `--process`, or `--source`
6. prefer `pnpm exec air-jam-server logs`, or read `.airjam/logs/dev-latest.ndjson` directly
7. remember that `dev-latest.ndjson` resets when the Air Jam server process restarts
8. use framework diagnostics after the canonical log stream, not instead of it
9. keep debug helpers isolated from hot gameplay paths
10. if the local AI workflow files look stale or inconsistent, inspect them with `pnpm exec airjam ai-pack status --dir . --json` and `pnpm exec airjam ai-pack diff --dir . --json`
11. use `pnpm exec airjam ai-pack update --dir . --json` for a newer installed pack, or `pnpm exec airjam ai-pack repair --dir . --json` to explicitly restore same-version drift; neither command merges local customizations

## Escalation Rule

If a requested change clearly requires a cleaner boundary, say so directly and do the refactor first or split the work into:

1. boundary cleanup
2. feature implementation

Do not preserve a weak structure just because the short-term patch looks smaller.

Always suggest the next highest long term value task at the end of your response.

## One game declaration

Read `airjam.inspect_game` for the versioned `declaration`, including
`declaration.agent`, controls, controller path and metadata. The game's
`src/airjam.config.ts` exports `airjam = defineAirJamGame(...)` from
`@air-jam/sdk/core`; agent helpers also come from core. Keep React, the SDK
root, TSX and CSS out of its graph. `app.tsx` alone binds it with
`createAirJamApp(airjam, { runtime })`.

Capacity comes from `metadata.maxPlayers`. The `testing` path names a module
exporting `testing = defineAirJamTesting({ player, profiles, visual })` from
`@air-jam/devtools/testing`. Profiles author scripted policies only; a declared
player is offered as the reserved `model` policy in every profile. Optional
`visual.scenarios` uses the game's declared agent. A profile's `setup` brings
the room to where its test starts; its `handBack` returns the creator's room,
usually with `return_to_lobby`, once the test ends and before its players
leave, so the game never plays on without them. Profiles that join play already
under way hand it back too. Declare `handBack: []` only when the game has no
phase to leave, such as a shared counter; a missing one is reported as
`undeclared` in the run record. Do not duplicate identity in template flags or read config source with
regular expressions.

## Declared settings

Declare creator tuning values with `defineAirJamSettings` and `setting` from
`@air-jam/sdk/core`, in the game declaration's `settings` field. Remove the
constants they replace. Read values in simulation create/step/observe contexts
and typed action contexts; host rendering uses `useAirJamSettings`. Controllers
show copies in replicated state. Lobby player choices stay store state.

Inspect descriptors in `airjam.inspect_game` → `declaration.settings`.
Use `airjam.read_game_settings({ gameSessionId })` for live values and revision,
then `airjam.update_game_settings({ gameSessionId, patch, expectedRevision })`
under host authority. Only `live: true` values can change; non-live values go
in `airjam.start_game_run({ settings, ... })` for a fresh room. Stale revisions
require a fresh read. Input log version 3 records initial values and ordered
settings updates for replay. See `docs/airjam/generated/settings.md`.

Declared assets and theme are read through `airjam.inspect_game` in
`declaration.assets` and `declaration.theme`. Keep sounds, images and loaded
files in `defineAirJamAssets`, colours and font families in `defineAirJamTheme`,
and pass both to `defineAirJamGame`. The React binding owns audio mounts and
theme CSS variables; games consume the declared objects and never duplicate them.
