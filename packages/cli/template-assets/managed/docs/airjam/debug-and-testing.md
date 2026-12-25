# Debug And Testing

Debuggability and testability should be designed in from the start.

## Debug Workflow

Use this order:

1. inspect the canonical Air Jam dev log stream first, preferably through the Air Jam MCP when available
2. use framework diagnostics second
3. use domain-level debug helpers third
4. add custom logs only where they add real value

## Canonical Dev Log Stream

The standard Air Jam development path writes one unified local stream to:

```text
.airjam/logs/dev-latest.ndjson
```

Use:

1. `airjam.read_logs` with `view=signal`
2. `pnpm exec air-jam-server logs --view=signal`
3. `pnpm exec air-jam-server logs`
4. direct file reads when you need the raw NDJSON stream

Important behavior:

1. the file resets when the Air Jam server process restarts
2. host, controller, server, and standard dev-runner events should land in the same stream on the normal development path
3. this should be the first place to look before adding ad hoc logs

## Query Strategy

Start with the narrowest useful identifier:

1. `traceId` for host bootstrap, reconnect, and room ownership stories
2. `roomId` for one full multiplayer room story
3. `controllerId` for one player/controller failure path
4. `runtimeKind` and `runtimeEpoch` for embedded runtime issues

Use `pnpm exec air-jam-server logs --view=signal` first when you want the quickest high-signal read.

Use `--process` when the likely failure is in one local process such as `platform`, `server`, or the active game dev server.

Use direct file reads or broader filtering when you need:

1. exact append order
2. full raw payloads
3. plumbing events that signal view intentionally hides

## Structure Rules

1. keep debug helpers under `src/game/debug/`
2. keep debug-only code isolated from hot gameplay paths
3. use structured logs instead of random console spam
4. make debug overlays removable without destabilizing core code

## Testing Rules

1. test pure domain logic with unit tests
2. test important gameplay systems with behavior tests
3. add focused tests when changing real behavior
4. prefer observable behavior over implementation details

## Test Copies And Git

A sealed test builds an exact copy of the game under `.airjam/devtools/`. Git's bookkeeping is
not part of the game: `git status` or a commit never changes it, and a commit alone reuses the
last build. The copy has a small repository of its own, pinned to the commit you had checked out,
so a build that asks Git for a version gets the game's answer, and nothing run in the copy can
write to your repository. A reused build keeps the version it was built with. Builds with the
same `package.json`, `pnpm-lock.yaml`, `.npmrc` and `pnpm-workspace.yaml` share their installed
packages. Anything kept that has changed is rebuilt, never reported as a failure.

You may keep editing while a test runs: it plays the copy. When the run's record says
`build.gameChangedSince: true`, your newest edits were not in that test, so run it again.

## Keys In Test Copies

Each sealed test keeps a `source.zip` of the game under `.airjam/artifacts/runs/<runId>/`. It leaves out
environment files, key files, Git history and everything the game's `.gitignore` ignores;
`AIRJAM-LEFT-OUT.txt` inside it lists them. A key written into any other file is still in there.

Copies made before Air Jam 1.0 can hold the keys from `.env.local`. If
`git ls-files .airjam/artifacts .airjam/devtools` lists any and the repository was ever pushed, tell the
creator to replace those keys: deleting the files does not remove them from the history.

## Decision-model Playtesting

Declare an `AirJamPlayerContract` from `@air-jam/devtools/testing` with `brief`
and `turn`. Return `{ state, question, options }` with 1 to 16 named options,
each carrying `when` and `control`, or `null` when the seat has nothing to do.
Zero options is invalid. A single sensible move, such as joining a lobby, is
allowed: the run owner takes that option's control directly with no model call
or cost. Do not add a fake alternative. Multiple options ask the model to choose.
The trace keeps the choice and control with the note `Only option; no model
asked.`; the seat's optional `answers.automatic` count distinguishes these
automatic answers in the run record.

In Studio, `studio_press_phone` taps, holds or types on one named mounted Studio phone
and returns its private screen in the same call. Coordinates are fractions 0..1 of
`studio_observe_current_game`'s `surface=phone` image. Tap a field before typing;
a hold captures while pressed, then releases. Reuse the requestId UUID for retries.
Guest/real phones and older runtimes return an explicit unavailable reason.

## Starter Template Testing Pattern

If the project ships the starter testing layout, keep using it:

1. `tests/game/domain/` for pure gameplay rules
2. `tests/game/stores/` for pure state transitions
3. `tests/game/engine/` for focused runtime helpers
4. `tests/game/adapters/` for host/controller or transport-facing mapping
5. `tests/game/ui/` for shared game-facing UI primitives that can be validated without full app shells

Default order:

1. write the pure test first
2. add adapter or shared UI coverage second
3. add heavier integration tests only when the boundary really requires them

## Architecture Consequence

If game logic is too entangled with React, rendering, or transport to test cleanly, that usually means the structure should be improved.
