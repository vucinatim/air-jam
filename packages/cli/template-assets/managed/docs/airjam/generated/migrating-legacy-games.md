<!-- Generated from content/docs/getting-started/migrating-legacy-games/page.mdx. Do not edit directly. -->
<!-- Canonical public doc: https://airjam.io/docs/getting-started/migrating-legacy-games -->

# Migrating Legacy Games

This guide is for older Air Jam games that still use the pre-v1 app shape.

If you are starting fresh, use [Quick Start](./quick-start.md) instead.

If you are using an LLM to help with the migration, copy this guide into the
conversation first. Codex or Claude are the best fit for this kind of
repo-wide migration work.

## Node.js Minimum

Air Jam 1.0 authoring requires Node.js 22.15 or newer for devtools, the CLI and MCP,
create-airjam and generated projects. The declaration loader uses synchronous
module hooks to enforce its framework-free boundary through imports, `require`
and `createRequire`. The SDK and server retain their Node.js 22.0 minimum.

## When You Need This Guide

You are likely on the old shape if your game still has some of these patterns:

- `AirJamProvider` in `App.tsx`
- flat files like `src/host-view.tsx`, `src/controller-view.tsx`, and `src/store.ts`
- `HostShell` / `ControllerShell`
- old store actions like `joinTeam(team, playerId?)`
- controller code that calls `controller.sendInput(...)` directly in a loop

The v1 goal is not “make old code barely compile”.

The goal is:

1. move to the canonical v1 runtime shape
2. keep boundaries clean between runtime, replicated state, and game logic
3. remove old shell/provider assumptions instead of carrying them forward

## Prerelease Local Migration Note

If you are migrating an old game against a local unreleased Air Jam workspace before packages are published, keep the setup split clean:

1. install `@air-jam/sdk` from the local package or a local tarball
2. do not depend on `@air-jam/server` through a direct `file:` package reference if it still carries monorepo-only `workspace:*` internals
3. for prerelease local dev, resolve `air-jam-server` from your nearby Air Jam workspace checkout or use tarballs once you are doing package validation

This is only a prerelease migration concern. The release goal is published packages or tarball validation, not permanent cross-repo path coupling.

## The Target Shape

The current canonical app shape looks like this:

```text
src/
  airjam.config.ts
  app.tsx
  routes/
    host-view.tsx
    controller-view.tsx
  game/
    input.ts
    store.ts
    ...
```

Not every migrated game must match that exact folder tree.

What matters is the boundary model:

1. `defineAirJamGame(...)` declares the game in core; `createAirJamApp(game, options)` binds its browser runtime
2. `app.tsx` owns route-level `<airjam.Host>` and `<airjam.Controller>` wrappers
3. host/controller runtime owner hooks mount only in those route entry files
4. replicated state uses the current `createAirJamStore` action contract
5. host-local simulation stays separate from replicated store state

## Migration Checklist

Use this order. Do not jump around randomly.

1. Replace `AirJamProvider` bootstrap with `createAirJamApp`
2. Move host/controller ownership into route wrappers
3. Migrate replicated store actions to `(ctx, payload)`
4. Remove `HostShell` / `ControllerShell`
5. Decide what belongs in replicated store state versus host-local simulation
6. Modernize controller input only if the game actually has continuous input
7. Clean up old shell/theme workarounds and dead legacy branches
8. Re-run local validation before changing game behavior

## Step 1: Move Runtime Setup Into `airjam.config.ts`

Old shape:

```tsx filename="src/App.tsx"
import { AirJamProvider } from "@air-jam/sdk";
import { gameInputSchema } from "./types";

export function App() {
  return (
    <AirJamProvider
      serverUrl={import.meta.env.VITE_AIR_JAM_SERVER_URL}
      publicHost={import.meta.env.VITE_AIR_JAM_PUBLIC_HOST}
      input={{
        schema: gameInputSchema,
        latch: {
          booleanFields: ["action"],
        },
      }}
    >
      ...
    </AirJamProvider>
  );
}
```

Target shape:

```ts filename="src/airjam.config.ts"
import { defineAirJamGame } from "@air-jam/sdk/core";
import { gameInput } from "./game/input";
import { simulation } from "./game/simulation";

export const airjam = defineAirJamGame({
  metadata: {
    slug: "space-game",
    name: "Space Game",
    tagline: "Fly together and defend the fleet.",
    category: "arcade",
    minPlayers: 1,
    maxPlayers: 4,
    inputModalities: ["buttons", "touch"],
    supportedSdkRange: "^1.0.0",
    maintainer: { name: "Air Jam" },
    version: 1,
  },
  controllerPath: "/controller",
  simulation,
  input: gameInput,
});
```

This removes runtime wiring noise from your app tree and gives you one canonical config surface.

## Step 2: Move Host And Controller Ownership Into `app.tsx`

Old shape:

```tsx filename="src/App.tsx"
<Routes>
  <Route path="/" element={<HostView />} />
  <Route path="/controller" element={<ControllerView />} />
</Routes>
```

Target shape:

```tsx filename="src/app.tsx"
import { Route, Routes } from "react-router-dom";
import { createAirJamApp, env } from "@air-jam/sdk";
import { airjam as game } from "./airjam.config";

const airjam = createAirJamApp(game, { runtime: env.vite(import.meta.env) });

export function App() {
  return (
    <Routes>
      <Route
        path="/"
        element={
          <airjam.Host>
            <HostView />
          </airjam.Host>
        }
      />
      <Route
        path={airjam.paths.controller}
        element={
          <airjam.Controller>
            <ControllerView />
          </airjam.Controller>
        }
      />
    </Routes>
  );
}
```

This is the runtime boundary. Keep it explicit.

## Step 3: Fix Store Actions First

This is the most important migration after bootstrap.

Old actions often looked like this:

```tsx filename="src/store.ts"
actions: {
  joinTeam: (team, playerId) => {
    if (!playerId) return;
    ...
  },
  setReady: (ready, playerId) => {
    if (!playerId) return;
    ...
  },
}
```

The current action model is:

The `src/game/stores/game-store.ts` path below is a starter-friendly example.
If your project already uses a different store module layout, keep the same action contract and ownership rules while migrating.

```tsx filename="src/game/stores/game-store.ts"
actions: {
  joinTeam: ({ actorId, players }, { team }) =>
    set((state) => {
      if (!actorId) return state;
      ...
    }),

  setReady: ({ actorId }, { ready }) =>
    set((state) => {
      if (!actorId) return state;
      ...
    }),
}
```

Controller-side dispatch should always look like:

```tsx filename="src/routes/controller-view.tsx"
gameStore.actions.joinTeam({ team: "team1" });
gameStore.actions.setReady({ ready: true });
```

Do not keep trailing `playerId` arguments around.

For the full store model, see [Networked State](./networked-state.md).

## Step 4: Remove `HostShell` And `ControllerShell`

Treat the old shell components as migration targets, not as permanent app structure.

Why:

1. they hide app-owned layout inside generic wrappers
2. they can leak presentational concerns into the app
3. they make theme and layout cleanup harder than it should be

Use app-owned layout instead.

If you still need a narrow layout helper, use one intentionally, for example `SurfaceViewport` for shared full-screen controller or host UI scaling.

Do not rebuild your app around a generic shell.

## Step 5: Choose The Right Migration Branch

Not every legacy game should be migrated the same way.

### Branch A: Flat Legacy App

If your app still looks like:

```text
src/
  App.tsx
  host-view.tsx
  controller-view.tsx
  store.ts
  types.ts
```

then do the full cleanup:

1. add `src/airjam.config.ts`
2. rename to `src/app.tsx`
3. move runtime entry files to `src/routes/`
4. move input/store/domain files into `src/game/`

This is the cleanest migration for older minimal apps.

### Branch B: Already Modular Legacy App

If your app already has good structure like:

```text
src/
  features/
  store/
  hooks/
  components/
```

then do not force a cosmetic rewrite just to match a template.

Instead:

1. modernize bootstrap and route ownership
2. modernize the store action contract
3. keep healthy feature/domain modules mostly where they are

The migration guide is about boundaries, not folder cosplay.

### Branch C: Host-Simulation-Heavy App

If most of the game logic lives in a host-side hook or `useHostTick` loop, move it into a declared simulation (`defineAirJamSimulation`, declared with `defineAirJamGame({ simulation })`). `useHostTick` is removed.

1. replicated store state owns shared, synchronized state
2. the simulation owns timers, positions, physics and outcomes; it reads input from its step context, uses the step's `random` and game time instead of `Math.random()` and `Date.now()`, and dispatches store actions for outcomes such as scores
3. the host view draws with `useSimulationFrame`, plays sounds and toasts from `useSimulationEvents`, and keeps media loading and draw caches
4. what agents see moves from `useHostAgentObservation` into the simulation's `observe`

This is usually cleaner than trying to stuff the whole game loop into the replicated store, and it lets the game's tests run headless.

## Step 6: Migrate Input Based On Input Type

Do not overgeneralize input migration.

### Continuous Input Games

If your controller sends directional or analog-style input, declare those
controls and let the SDK's phone controls send them:

```tsx filename="src/game/input.ts"
import { button, defineAirJamInput, stick } from "@air-jam/sdk/core";

export const gameInput = defineAirJamInput({
  move: stick(),
  action: button("held"),
});
```

```tsx filename="src/controller/index.tsx"
import { ControlButton, Stick } from "@air-jam/sdk/ui";
import { gameInput } from "../game/input";

export function ControllerView() {
  return (
    <div className="grid h-full grid-cols-2 gap-3 p-3">
      <Stick control={gameInput.move} />
      <ControlButton control={gameInput.action}>Action</ControlButton>
    </div>
  );
}
```

The simulation reads them each step with `input(playerId)`. Remove the old
send loop, input writer and any timestamp field.

### Action-Only Or Choice-Driven Games

If the controller mainly sends taps, choices, or store actions, do not add per-frame input machinery just because another game needed it.

Use the simpler model that matches your game.

For more input details, see [Input System](./input-system.md).

## Step 7: Replace `latch` And Input Behavior Lists

Older games configure input through `latch` or `input.behavior` lists of
`pulse`, `hold` and `latest` fields. Both are gone: each control's kind carries
its meaning. A tap-safe boolean becomes `button("pressed")`, a held boolean
`button("held")`, a sticky vector `stick({ keepDirection: true })`, and any
other number an `axis()`.

## Step 8: Remove Legacy Workarounds

After bootstrap, shell, and action migration, remove old hacks that only existed because of the old shape.

Common examples:

1. theme fixes that fight shell-injected classes
2. old child-mode or shell-mode presentation branches
3. duplicated route aliases like `/host` unless you truly still need them
4. stale README instructions that still describe the old app shape

This step matters. A migration is not complete if the old assumptions are still quietly shaping the code.

## Identity Rules To Recheck

During migration, be explicit about identity.

You should know:

1. what is the Air Jam controller/session identity
2. what is the in-game avatar or character identity
3. which store keys use which identity

Do not leave this implicit.

This becomes especially important when:

1. controllers are assigned to in-game characters
2. bots exist
3. host simulation uses different IDs than controller presence

## Validation Checklist

Before calling a migration done, verify:

1. host route boots cleanly with `<airjam.Host>`
2. controller route joins cleanly with `<airjam.Controller>`
3. store actions no longer rely on trailing `playerId` arguments
4. no child component mounts a second runtime owner hook
5. shell-removal cleanup is complete
6. README and local dev commands match the migrated app shape
7. `pnpm run typecheck`
8. `pnpm run build`
9. the game still behaves correctly in local host/controller play

## Recommended Order For Real Migrations

When migrating multiple games, do them in this order:

1. smallest flat app first
2. host-simulation-heavy app second
3. already-modular app third

That order usually sharpens the guide fastest:

1. first app proves the basic recipe
2. second app forces the harder boundary decisions
3. third app benefits from the refined guide and should migrate more cleanly

## From 0.9 To 1.0

Games written against the 0.9 SDK, including agent-made Studio games, start
with one command in the game's directory:

```bash
pnpm exec airjam migrate --from 0.9.3
```

It applies every mapping below that needs no judgment, raises the game's
`@air-jam/*` version ranges, and names each remaining place as a decision that
links to the section explaining it. It rewrites only code it can trace to an
Air Jam import, so the game's own data and methods that merely share a name
stay as they are. It never deletes or stubs code it does not recognise, and it
changes nothing that is already in the 1.0 shape, so running it again, or
without `--from` after installing, is safe. While any decision is open it
writes nothing, and every decision's line refers to the files as they are:
decide them, then run it again. The Studio runs the same migrations when it
updates an older game. Each section says what migrate does for it; work
through the decisions and any remaining compiler errors with this section
open.

### The game is declared in core

`src/airjam.config.ts` exports only the named `airjam = defineAirJamGame(...)`
declaration from `@air-jam/sdk/core`. Move metadata into its `metadata` field;
remove the separate metadata export. Its entire import graph must stay free of
React, the SDK root, TSX and CSS. The loader names the importing file with
`AJ_DECLARATION_NOT_FRAMEWORK_FREE` when that boundary is crossed.

Move `createAirJamApp` to `app.tsx` and call
`createAirJamApp(airjam, { runtime: env.vite(import.meta.env) })`. The binding
returns `Host`, `Controller`, `paths` and `session`; game data stays on the
declaration. Passing the former options object as the first argument fails
with an error naming `defineAirJamGame` as its replacement.

Import agent helpers and their types from `@air-jam/sdk/core`. A declared
`testing` path, relative to the config, names the development module:

```ts
import { defineAirJamTesting } from "@air-jam/devtools/testing";
import { gamePlayer } from "./player";

export const testing = defineAirJamTesting({
  player: gamePlayer,
  profiles: { scoring, diagnostics },
  // Optional: visual: { scenarios: [...] }, using the game's declared agent.
});
```

The declared player is offered as `model` in every profile. Remove each
profile's manually created model policy; the name is reserved and fails with
`AJ_TEST_POLICY_RESERVED` when authored. Visual packs no longer declare their
own agent. Tools read the game through `airjam.inspect_game` and its
`declaration.agent` field.

`airjam migrate` makes this move when `airjam.config.ts` calls
`createAirJamApp` with one options object: the options become
`defineAirJamGame`, `runtime` moves to `createAirJamApp(airjam, { runtime })`
in the file that renders `airjam.Host` and `airjam.Controller`, and agent
helpers move to core imports. It also gives agent snapshot contexts an empty
`players` list. It stops on options
`defineAirJamGame` has no field for and on a declaration whose imports reach
React, the SDK root, TSX or CSS.

Remove capacity from runtime options. `metadata.maxPlayers` is the capacity
for both browser and headless rooms: a four-player game refuses a fifth phone.
Remove identity fields from `airjam-template.json`; it now holds only scaffold
and export flags. Regenerate template catalogs after changing declarations.

### Stores Are Plain Objects

`createAirJamStore` moved to `@air-jam/sdk/core` and returns a store object,
not a hook. Declare every store in the app; reading an undeclared store throws
`AJ_STORE_NOT_DECLARED`.

```ts
// 0.9
import { createAirJamStore } from "@air-jam/sdk";
export const useGameStore = createAirJamStore<GameState>((set) => ({ ... }));

// 1.0
import { createAirJamStore } from "@air-jam/sdk/core";
export const gameStore = createAirJamStore<GameState>((set) => ({ ... }));
// airjam.config.ts
defineAirJamGame({ stores: [gameStore], ... });
```

| 0.9                                                                                                             | 1.0                                                              |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `useGameStore((s) => s.score)`                                                                                  | `useAirJamStore(gameStore, (s) => s.score)` from `@air-jam/sdk`  |
| `useGameStore.useActions().joinTeam(...)`                                                                       | `gameStore.actions.joinTeam(...)`                                |
| `useGameStore.asPlayer(id)`                                                                                     | `gameStore.asPlayer(id)`                                         |
| `useGameStore.getState()`, `.subscribe`                                                                         | `gameStore.getState()`, `gameStore.subscribe`                    |
| `useGameStore.useHostActionListener(listener)`                                                                  | `useHostActionListener(gameStore, listener)` from `@air-jam/sdk` |
| `useGameStore.useLiveStateRef().current`                                                                        | `gameStore.getState()`, always current                           |
| `acceptAirJamAction`, `rejectAirJamAction`, `AirJamActionContext` and the other store types from `@air-jam/sdk` | the same names from `@air-jam/sdk/core`                          |
| `createAirJamStore(init, { storeDomain })`                                                                      | unchanged, from `@air-jam/sdk/core`                              |
| `Date.now()` inside an action                                                                                   | `ctx.now`, the game time the action runs at                      |

`airjam migrate` rewrites each of these uses for a store it finds being called
as a hook, and adds the store to `stores`. It keeps the store's name; rename a
`useGameStore` at your leisure.

Shells that compose runtimes themselves, such as the Arcade, pass their
stores to `AirJamHostRuntime` and `AirJamControllerRuntime` from
`@air-jam/sdk/arcade/runtime` with the `stores` prop.

### Actions Receive Players

`ctx.connectedPlayerIds` is gone. Actions receive `ctx.players`: everyone who
has a place in the room, each with `connected`. The old list left out a player
whose phone was locked, so a game that pruned by it forgot somebody who was
about to come back.

```ts
joinTeam: ({ actorId, players }, { team }) =>
  set((state) => join(state, actorId, players.map((player) => player.id), team)),
```

`airjam migrate` rewrites it this way. Where only awake phones should count,
such as deciding whether everybody is ready, filter by `player.connected`.

A run of the game now lives as long as its room. Read
[One room, one run](https://airjam.io/docs/how-it-works/host-system#one-room-one-run) and check
that scores and deadlines are in a store, in game time.

### Settings are declared

Move tunable speed, force, damage, health, duration and count constants into
`defineAirJamSettings` from `@air-jam/sdk/core`, and pass the result as the
`settings` field of `defineAirJamGame`. Keep a leaf settings module and infer
its values with `AirJamSettingsValues<typeof gameSettings>`. Delete the old
constants. Lobby choices remain store state.

Read `settings` in simulation create, step and observe contexts, and in
`AirJamActionContext<GameSettings>`. Supply the fourth simulation type parameter
for typed values. Host drawing uses `useAirJamSettings(gameSettings)`; copy any
phone display values into the store rather than reading settings on controllers.

Only settings declared `live: true` can change during a host's lifetime.
`airjam.read_game_settings` returns the current values and revision;
`airjam.update_game_settings` takes an atomic patch and `expectedRevision`.
Unknown, invalid, stale and non-live updates fail with `AJ_SETTING_UNKNOWN`,
`AJ_SETTING_INVALID`, `AJ_SETTING_STALE` and `AJ_SETTING_NOT_LIVE` respectively.
Start a new room through `airjam.start_game_run({ settings: { ... }, ... })`
for a non-live value. Input logs require `version: 3`, resolved initial
`settings` and ordered settings events. Version 3 replaces version 2’s
Socket.IO event names with room events: `seat` (join, update or disconnect),
`left` (seat freed), `input`, `runtime`, `action` and `settings`. Version 1
and 2 logs must be recorded again; changing only the version field is not a
conversion.

`airjam migrate` moves empty logs and expectations on a log's version to 3,
renames `airjam:settings` checks to `settings` and removes `record: true`, since
host runtimes always record. It stops on a log with recorded entries and on
other version 2 event names.

See [Game Settings](./settings.md) for declarations, host hooks and CLI
commands.

### Sound controls belong to Air Jam Settings

Remove `HostMuteButton` from `@air-jam/sdk/ui` and
`useHostAudioMutePreference` (including `HostAudioMutePreference`) from
`@air-jam/sdk`; these exports have been removed. Delete game-owned mute
buttons, stored mute preferences and the props, playback gates or
`audio.mute(...)` calls driven by them. Air Jam's Settings dialog owns room
volume, music, effects and mute.

A game opened on its own, outside the Air Jam app, Arcade or Studio, has no
in-game sound controls: it uses default sound levels and the device's volume.

The binding's audio runtime applies those levels to `useAudio` and
`MusicPlaylist` automatically. Keep a playlist's `playing` tied only to the
game's playback lifecycle. For external music players such as YouTube, use
`useMusicVolume()` from `@air-jam/sdk`: it returns the effective music level,
including room volume and mute. A zero level silences the player; do not keep
a separate mute preference.

`airjam migrate` removes `HostMuteButton` with the props that only fed it.
Where the game's own mute preference fed `useAudio`'s `mute` or a
`MusicPlaylist` prop, it reads as never muted, since room mute now silences
that audio, and the preference goes once nothing else uses it. It stops where
the preference's toggle or value goes anywhere else, such as the game's own
audio component or a speech announcer, because only the game knows whether
that sound should follow room mute.

### Assets and theme are declared

Move sound manifests into `defineAirJamAssets` from `@air-jam/sdk/core` and
pass the result as `assets` in `defineAirJamGame`. Import `SoundConfig` from
`@air-jam/sdk/core`. Declare images and other loaded files there too, using
served paths under `public/`. Read their paths
from the object and remove old manifests and path imports. Use sound `surface`
marks for host-only or controller-only audio. Remove game-owned `<AudioRuntime>`
mounts; the binding supplies it on each surface. Keep playlist and playback
logic inside that binding.

Move colours and font families into `defineAirJamTheme` and pass it as `theme`.
Map existing Tailwind names to `--airjam-color-*` and `--airjam-font-*` with
`@theme inline`. Canvas and 3D drawing read the same theme object. Remove
repeated colour and font literals; shadows and gradients remain CSS.
Inspection now fails `AJ_ASSET_MISSING` for a declared file that is absent.

See [Game Assets and Theme](./assets-and-theme.md) for the complete shapes.

### The SDK Owns The Loop

`useHostTick` is removed. Per-step game logic moves into a declared
simulation; components only draw it.

```tsx
// 0.9
useHostTick({
  mode: "fixed",
  intervalMs: 16,
  onTick: ({ deltaSeconds }) => stepGame(world, deltaSeconds),
});

// 1.0: src/game/simulation.ts
export const simulation = defineAirJamSimulation<World, GameInput, GameEvent>({
  stepMs: 16,
  create: ({ random }) => createWorld(random),
  step: (world, { dtSeconds, input, players, random, emit }) =>
    stepGame(world, dtSeconds),
  observe: (world) => ({ score: world.score }),
});
// airjam.config.ts
defineAirJamGame({ simulation, ... });
```

| 0.9                                          | 1.0                                                                                                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `useHostTick({ onTick })`                    | the simulation's `step`                                                                                                                                      |
| `useHostTick({ onFrame })`, `fixedStepAlpha` | `useSimulationFrame(({ sim, alpha }) => draw(sim, alpha))`                                                                                                   |
| `HostTickInfo.deltaSeconds`, `.tick`         | the step context's `dtSeconds`, `tick`                                                                                                                       |
| `Math.random()` in game logic                | the step context's `random`                                                                                                                                  |
| `useHostAgentObservation({ read, capture })` | `read` becomes the simulation's `observe`; `useHostAgentCapture(draw)` draws into the supplied canvas, and its returned function runs after the game renders |
| UI state derived from the world              | `useSimulationSelector((sim) => value)`                                                                                                                      |
| one-off feedback such as sounds              | `emit` in `step`, `useSimulationEvents` in a component                                                                                                       |

Moving per-step logic into a simulation decides how the game runs, so
`airjam migrate` names each use of these hooks as a decision rather than
rewriting it. It does move an image capture to `useHostAgentCapture` drawing
with `drawAgentCanvas`, calling the returned function after each simulation
frame.

### Input Is Declared

The `input: { schema, behavior }` config, controller send loops and the host's
`getInput` are removed. A game declares its controls, the SDK's phone controls
send them, and the simulation reads them each step.

```tsx
// 0.9: src/game/contracts/input.ts
export const gameInputSchema = z.object({ direction: z.number(), fire: z.boolean() });
// airjam.config.ts
createAirJamApp({ input: { schema: gameInputSchema, behavior: { pulse: ["fire"] } }, ... });
// controller
const writeInput = useInputWriter();
useControllerTick(() => writeInput({ direction: directionRef.current, fire: fireRef.current }), {
  intervalMs: 16,
});
<button onPointerDown={() => (directionRef.current = -1)} onPointerUp={() => (directionRef.current = 0)}>Up</button>
// host
const { direction, fire } = host.getInput(playerId) ?? { direction: 0, fire: false };

// 1.0: src/game/contracts/input.ts
import { axis, button, defineAirJamInput } from "@air-jam/sdk/core";
export const gameInput = defineAirJamInput({ direction: axis(), fire: button("pressed") });
// airjam.config.ts
defineAirJamGame({ input: gameInput, simulation, ... });
// controller
import { AxisButton, ControlButton } from "@air-jam/sdk/ui";
<AxisButton control={gameInput.direction} value={-1}>Up</AxisButton>
<ControlButton control={gameInput.fire}>Fire</ControlButton>
// simulation step
step: (sim, { input, players }) => {
  for (const player of players) {
    const { direction, fire } = input(player.id);
  }
},
```

| 0.9                                                       | 1.0                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| a boolean in `behavior.pulse` or `latch`                  | `button("pressed")`: true for exactly one step per press                       |
| any other boolean                                         | `button("held")`                                                               |
| a number from -1 to 1                                     | `axis()`, sent by `AxisButton` with a `value`                                  |
| a `{ x, y }` vector                                       | `stick()`, or `stick({ keepDirection: true })` for a vector in `behavior.hold` |
| a timestamp or sequence field                             | nothing: the SDK orders input by step                                          |
| buttons with pointer handlers writing refs                | `ControlButton`, `AxisButton` and `Stick`, styled through `data-active`        |
| `useInputWriter` and `useControllerTick` send loops       | nothing: the controller runtime sends on change, once per frame                |
| `host.getInput(playerId)` or `useGetInput` in a host tick | `input(playerId)` in the simulation's `step`; it always returns every control  |
| `z.infer<typeof gameInputSchema>`                         | `AirJamInputValues<typeof gameInput>` from `@air-jam/sdk/core`                 |

Choices, menus and other taps that are not per-step play stay store actions.

Choosing controls decides how the game plays, so `airjam migrate` names an
`input: { schema }` declaration and each send loop or `getInput` use as a
decision rather than rewriting it. It does declare `joystick` input for a
controller that renders a `Stick`, which 1.0 requires and which gives the phone
a landscape controller. A joystick game's `SurfaceViewport` asking for any
other orientation throws, so migrate names it as a decision: lay that screen
out in landscape and remove its `orientation`.

### Removed Exports

These exports are gone; use the replacement.

| Removed                                                                                         | Use instead                                                                                    |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@air-jam/sdk/arcade`, `@air-jam/sdk/arcade/bridge`                                             | the leaf that owns the concept, such as `@air-jam/sdk/arcade/bridge/host`                      |
| `useHostTick`, `HostTickInfo`, `HostTickOptions`, `HostFrameInfo`                               | a declared simulation, above                                                                   |
| `useHostAgentObservation`                                                                       | the simulation's `observe` and `useHostAgentCapture`                                           |
| `AirJamSyncedStoreHook`                                                                         | `AirJamStore` from `@air-jam/sdk/core`                                                         |
| `useConnectionStatus()`                                                                         | `useAirJamHost((s) => s.connectionStatus)` or `useAirJamController((s) => s.connectionStatus)` |
| `usePlayers()`                                                                                  | `useAirJamHost((s) => s.players)`                                                              |
| `isActiveMatchPhase`, `isEndedMatchPhase`, `isStandardMatchPhase`, `standardMatchPhases`        | compare the phase directly; `toShellMatchPhase` stays                                          |
| `AirJamErrorBoundary`, `PlatformSettingsBoundary`                                               | nothing: `createAirJamApp` and the session runtimes mount both                                 |
| `getEffectiveAudioVolume`, `useAudioCategoryVolume`, `mergeRoomPlatformSettingsSnapshot`        | `useMusicVolume`, `useAirJamSurfaceSettings`                                                   |
| `parseAirJamGameMetadata`                                                                       | `airJamGameMetadataSchema.safeParse`                                                           |
| `RoomCode`, `RunMode`, `AirJamActionAccepted`, `AirJamActionRejected` from `@air-jam/sdk`       | the same types from `@air-jam/sdk/protocol`                                                    |
| `SignalPayload`, `SignalType`, `ControllerStatePayload`, `ControllerUpdatePlayerProfileAck`     | nothing: games talk through stores, signals and declared input                                 |
| `isInternalActionName`, `resolveControllerJoinSource`, `JoinUrlStatus` from `@air-jam/sdk/core` | internal; `JoinUrlStatus` comes from `@air-jam/sdk`                                            |
| `buttonVariants`, `getPlayerAvatarImageUrl`, `resolvePlayerAvatarSeed` from `@air-jam/sdk/ui`   | `Button`, `PlayerAvatar`                                                                       |
| `useInputWriter`, `useControllerTick`, `ControllerTickInfo`, `ControllerTickOptions`            | declared controls and the SDK's phone controls, above                                          |
| `useGetInput`, the host's `getInput`                                                            | `input(playerId)` in a simulation step                                                         |

Tool and platform paths also dropped helpers only the SDK itself used:
`arcade/bridge/controller` (`AIRJAM_CONTROLLER_BRIDGE_RESPONSE`,
`AIRJAM_CONTROLLER_PRESENTATION_SYNC`, `createControllerPresentationSyncMessage`,
`parseControllerBridgeResponseMessage`), `arcade/bridge/host`
(`AIRJAM_HOST_BRIDGE_RESPONSE`), `arcade/bridge/iframe` (the bridge init and
settings sync messages), `arcade/surface` (implicit store domain resolution),
`arcade/url` (`urlBuilder`, `arcadeSurfaceRuntimeUrlParams`, which stays in
`arcade/surface`), `controller-bridge`, `preview`, `runtime-control`,
`runtime-inspection`, `agent-tooling` and `metadata`. The
[architecture guide](./architecture.md) lists what each path
keeps.

`airjam migrate` moves imports whose names kept their meaning, removes unused
imports of removed names, and names every remaining use of a removed export as
a decision.

### The game's agents read Air Jam's guide

Games created from the Pong template before 1.0 got Pong's own generic
`AGENTS.md` in place of Air Jam's guide, so their agents read web-app
conventions instead of how an Air Jam game works. When `AGENTS.md` is still
that guide, `airjam migrate` replaces it with Air Jam's guide and keeps every
section the game added to it, such as its look and sound notes, after the
guide. If Pong's own sections were edited, it cannot tell them from the game's
notes, so it leaves the file as it is and says so: replace Pong's sections with
the guide in `node_modules/@air-jam/cli/template-assets/bootstrap/AGENTS.md`
and keep the game's own.

## Related Docs

1. [Quick Start](./quick-start.md)
2. [Debugging and Logs](./debugging-and-logs.md)
3. [Input System](./input-system.md)
4. [Networked State](./networked-state.md)
5. [Hooks](./sdk-hooks.md)
