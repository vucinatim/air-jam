---
name: airjam-mcp
description: Use when operating an Air Jam project through its first-party MCP tools for inspection, development, semantic game sessions, logs, quality gates, and releases.
---

# Air Jam MCP

Use this skill when the project includes the Air Jam MCP and the task involves Air Jam-native dev workflows.

## Default Order

1. inspect the project through the Air Jam MCP first
2. inspect the relevant game through the Air Jam MCP
3. read canonical logs through the Air Jam MCP before adding custom logging
4. run the smallest relevant quality gate through the Air Jam MCP
5. fall back to shell commands only when the MCP does not expose the required operation
6. when host staging actions exist, read the published action metadata before guessing payloads

## Tool Bias

Prefer the Air Jam MCP for:

1. project and game inspection
2. unified dev log reads
3. dev process start/stop/status
4. topology inspection
5. live game-session reads and host staging action invocation
6. quality gates
7. hosted releases; read the Hosted Release Rule in `docs/airjam/agent-mcp.md` before publishing

For terminal-only agents, use the canonical `pnpm exec airjam` equivalents.
The persistent `airjam session open/read/input/invoke/close` lifecycle exposes
the same semantic game contract as MCP without requiring a client plugin and
returns JSON for composition.

If the game does not yet expose the control an agent needs, prefer adding a small game-owned host staging action over automating the visible browser UI.

If the template ships `src/game/contracts/agent.ts`, treat that file as the canonical semantic agent surface and use the MCP agent tools before inferring raw controller/store semantics.

When local UI verification matters, pair the Air Jam MCP with the current agent or client's built-in browser or in-app browser tooling first.

If Claude Code Desktop preview launches the app, use the committed `.claude/launch.json`; it runs Air Jam's preview-managed adapter for Claude Preview. If another browser or preview tool wants a launch command, use `pnpm run dev`.
Do not use raw `vite` for normal Air Jam development because it skips the local Air Jam backend.
If you need HTTPS/secure dev, use the normal `pnpm run dev -- --secure` flow.
For Claude Code or similar preview surfaces, keep host and preview controllers in the same visible preview screen when possible. Add multiple preview-controller windows from the host workspace for multiple local players instead of opening unrelated OS browser tabs unless the user asks for tabs.
For visible controller UI smoke proof, use real browser click/drag/release gestures on preview controllers. Do not synthesize pointer events into controller iframes from parent-page eval.
If `airjam.start_dev` refuses a taken port, put the two lines from its message in `.env.local` and call it again. `airjam.reset_local` ends only this project's own processes and reports the rest.
After editing host-only runtime refs, physics loops, or `useHostActionListener` side effects, hard refresh the host or run `pnpm exec airjam reset local` if actions appear duplicated or rendered state no longer matches replicated state.

Use secondary browser MCPs such as Chrome DevTools only when that first-party browser tooling is unavailable or when lower-level DOM, network, or performance inspection is required.

If a clean-slate project becomes non-trivial, add a small `src/game/contracts/agent.ts` surface and wire it through `src/airjam.config.ts` `agent` before the game's important semantics drift into UI-only flows.

Prefer direct shell commands for:

1. raw git operations
2. arbitrary file inspection not covered by the MCP
3. repo maintenance outside Air Jam devtools boundaries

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
