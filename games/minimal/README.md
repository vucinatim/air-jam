# Air Jam Minimal Template

The smallest possible Air Jam game. Everyone who joins gets a big TAP button
on their phone; every tap bumps a shared count shown huge on the host screen.
The join QR shows until the first tap, when the host declares the game
`playing`; Reset clears the count and brings the QR back.

Use this template when you want a clean slate to build on.

The TAP button uses native button activation: touch, mouse, Enter, and Space
all send one discrete tap. It is disabled while the controller is disconnected.

## What's here

```
src/
├── airjam.config.ts   # game metadata plus SDK runtime/controller/input config
├── main.tsx           # React entry — mounts <BrowserRouter> and <App>
├── app.tsx            # Routes: "/" → host, "/controller" → controller
├── game/
│   ├── input.ts       # Controller → host input schema (empty here)
│   └── store.ts       # Networked state + actions (the tap counter)
├── host/
│   └── index.tsx      # What the TV shows
└── controller/
    └── index.tsx      # What a phone shows
```

That's the whole game. About 150 lines of actual TypeScript across the three
files in `game/`, `host/`, and `controller/`.

## Three lanes, only two used

The SDK offers three ways to move data between the host and controllers:

| Lane   | What it's for                             | Used here?                    |
| ------ | ----------------------------------------- | ----------------------------- |
| State  | Replicated store + host-authoritative RPC | Yes — `useMinimalStore`       |
| Signal | Out-of-band UX (haptics, toasts)          | No — keep this starter simple |
| Input  | High-frequency per-frame controller input | No — taps are discrete events |

When you need continuous controller input (stick, paddle), declare controls
with `defineAirJamInput`, bind the SDK's phone controls to them and read them
in a simulation step. See the `pong` template for a worked example.

## Run it

```bash
pnpm install
pnpm dev
```

Then open the printed URL on a laptop (host) and scan the QR on your phone
(controller).

## Extend it

Good places to grow from here:

1. **Add a game phase.** Replace the flat counter with a 30-second round: add
   `matchPhase: "lobby" | "playing" | "ended"` to the store, a countdown on
   the host, and a disabled state on the controller between rounds. Declare
   it with the host's `useHostMatchPhase`, calling the countdown `countdown`:
   Studio pictures the game for its Arcade card a couple of seconds into
   `playing`.
2. **Add real input.** Turn the button into a held accelerator: declare
   `defineAirJamInput({ accelerate: button("held") })`, render a
   `ControlButton` for it, and read `input(playerId).accelerate` in a
   simulation step.
3. **Add per-player identity.** `controller.selfPlayer` exposes the connected
   player profile (name, color). Show it on both surfaces. Plug
   `ControllerPlayerNameField` into the controller for editable names.
4. **Add a toast.** Use `useSendSignal()` on the host and call
   `sendSignal("TOAST", { message: "…" })` to show a banner on controllers —
   good for round results.

When any of those grow, look at `pong` as a reference for the same primitives
in a fuller shape.

## License

This game's code is MIT-licensed (see `LICENSE`): change it, ship it and sell
what you create from it. When `create-airjam` scaffolds it, that MIT licence
also covers the files it adds from `@air-jam/cli`: `AGENTS.md`, `CLAUDE.md`,
`.claude/`, `skills/`, `.airjam/` and the Air Jam docs in `docs/airjam/`. What
you add is yours, under any licence you choose.
The Air Jam packages it uses are licensed under FSL-1.1-MIT with the
[Air Jam Game Exception](https://github.com/vucinatim/air-jam/blob/d7c62e673c1bad05661dd3f6078cd2be4ac8fb91/LICENSE.md#air-jam-game-exception),
which allows creating and selling games with them.
