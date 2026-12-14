# Code Review

![Air Jam Boxing Arena cover](public/sprites/cover.png)

`code-review` is a fast local-multiplayer boxing game built on the Air Jam host/controller model.
Players join from their phones, pick a team slot, and control fighters inside a shared ring on the host screen.

## Controller

Touch controls work immediately: hold the directional arrows to move, tap Left
or Right to punch, and hold Guard to block. The same buttons support keyboard
activation. Pausing, leaving the controller or losing the connection releases
held controls; returning requires a fresh gesture.

Choose **Enable tilt** during play to use motion instead of arrows. Choosing a
team never requests sensor permission. **Use touch** remains available to leave
tilt mode or cancel a pending request; denied/unavailable motion keeps the touch
pad usable. Motion requires browser support and a secure context, and some
browsers require explicit permission from a user gesture. See
[browser motion permission requirements](https://developer.mozilla.org/en-US/docs/Web/API/DeviceOrientationEvent/requestPermission_static).

## What This Game Teaches

- explicit host and controller runtime ownership
- a small Air Jam store with contracts, domain rules, and engine code separated from presentation
- focused host/controller hooks for input, canvas, audio, sprites, and runtime loops
- a simple browser-first party-game loop that is easy to extend
- hosted release bundling through `airjam release bundle`

## Local Development

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

To run only this game locally:

```bash
pnpm dev -- --web-only
```

## Scripts

- `pnpm dev` starts the local Air Jam server and Vite app
- `pnpm secure:init` prepares local trusted HTTPS for secure browser APIs
- `pnpm dev -- --secure` runs the game in secure mode
- `pnpm topology --mode=standalone-dev` prints the resolved local runtime topology
- `pnpm exec airjam secure:init --mode=tunnel --hostname my-game-dev.example.com --tunnel my-game-dev` enables the optional tunnel fallback
- `pnpm typecheck` runs the TypeScript project check
- `pnpm test` runs domain and controller interaction tests
- `pnpm build` creates the production web build
- `pnpm exec airjam release bundle --dir .` produces the hosted Arcade release zip

## Project Structure

```text
src/
  host/
    components/
    hooks/
    index.tsx
  controller/
    components/
    hooks/
    index.tsx
  game/
    contracts/
    domain/
    engine/
    stores/
    ui/
  airjam.config.ts
  app.tsx
  main.tsx
tests/
  game/
public/
  sounds/
  sprites/
```

## Notes

- Public runtime art and audio live under `public/`.
- `host/` and `controller/` are surface-specific; `game/` is shared by both.
- Source Photoshop/export helper files are intentionally not included in scaffolded projects.
- The scaffolded template keeps the same runtime structure as this source game.

## License

This game's code is MIT-licensed (see `LICENSE`): change it, ship it and sell
what you create from it. When `create-airjam` scaffolds it, that MIT licence
also covers the files it adds from `@air-jam/cli`: `AGENTS.md`, `CLAUDE.md`,
`.claude/`, `skills/`, `.airjam/` and the Air Jam docs in `docs/airjam/`. What
you add is yours, under any licence you choose.
The Air Jam packages it uses are licensed under FSL-1.1-MIT with the
[Air Jam Game Exception](https://github.com/vucinatim/air-jam/blob/d7c62e673c1bad05661dd3f6078cd2be4ac8fb91/LICENSE.md#air-jam-game-exception),
which allows creating and selling games with them.
