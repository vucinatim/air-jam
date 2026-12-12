# The Office

Workplace-chaos party game for one host screen and a room full of phones.

Players join as office workers, move around the floor, complete tasks, take breaks, and try to keep the company running before the whole office spirals into exhaustion and boredom.

## Local Development

Work from the game directory:

```bash
pnpm dev
```

Optional HTTPS setup for device testing:

```bash
pnpm secure:init
pnpm dev -- --secure
```

Optional tunnel fallback:

```bash
pnpm exec airjam secure:init --mode=tunnel --hostname my-game-dev.example.com --tunnel my-game-dev
pnpm dev -- --secure --secure-mode=tunnel
```

## Controller

Every connected player selects a coworker before the shift starts. During play,
hold or drag the directional pad to move and hold WORK to interact. The pad
keeps its displayed direction when the controller rotates; its center is neutral.
WORK also supports Space/Enter hold and release when keyboard-focused.

Pause, disconnection, leaving gameplay, and page interruption discard held
controls. Returning to play requires a fresh gesture, rather than resuming an
old movement or work action.

The host advances every participant's energy, happiness, tasks, and breaks
even before their first input sample. Missing input means no movement or new
WORK press; it does not freeze the player. Pausing the match still pauses its
simulation for everyone.

## Scripts

- `pnpm dev` starts the local game plus Air Jam server
- `pnpm topology --mode=standalone-dev` prints the resolved local runtime topology
- `pnpm exec air-jam-server logs` reads the canonical unified dev log
- `pnpm typecheck` runs TypeScript without emitting
- `pnpm test` runs game-store, host simulation, and controller interaction tests
- `pnpm build` creates the production build
- `pnpm exec airjam release bundle --dir .` creates the hosted release zip for the dashboard

## Project Shape

```text
src/
  airjam.config.ts
  app.tsx
  host/
  controller/
  game/
    stores/
  routes/
  components/
  hooks/
```

The runtime boundary matches the repo reference shape:

- `host/` owns host-only runtime mounting
- `controller/` owns controller-only runtime mounting
- `game/stores/` owns shared match state and actions

## Notes

- Public media assets live under `public/`.
- `matchPhase` is the canonical lifecycle (`lobby | playing | ended`) and `runtimeState` is only the explicit pause/play runtime state.
- Match flow, penalties, and player-state mutation stay host-authoritative.
- This game is scaffoldable through `create-airjam`, so docs and scripts should stay export-safe.

## License

This game's code is MIT-licensed (see `LICENSE`): change it, ship it and sell
what you create from it. When `create-airjam` scaffolds it, that MIT licence
also covers the files it adds from `@air-jam/cli`: `AGENTS.md`, `CLAUDE.md`,
`.claude/`, `skills/`, `.airjam/` and the Air Jam docs in `docs/airjam/`. What
you add is yours, under any licence you choose.
The Air Jam packages it uses are licensed under FSL-1.1-MIT with the
[Air Jam Game Exception](https://github.com/vucinatim/air-jam/blob/d7c62e673c1bad05661dd3f6078cd2be4ac8fb91/LICENSE.md#air-jam-game-exception),
which allows creating and selling games with them.
