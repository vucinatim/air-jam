<!-- Generated from content/docs/sdk/networked-state/page.mdx. Do not edit directly. -->
<!-- Canonical public doc: https://airjam.io/docs/sdk/networked-state -->

# Networked State

`createAirJamStore` is the canonical shared-state lane for Air Jam:

- Host is the only source of truth.
- Controllers dispatch actions through RPC.
- Host applies actions, then state sync is broadcast back.

Use this lane for replicated game state, not per-frame input.

A phone's copy of a store is only a copy. Each time the host's state arrives it
replaces every field, and a field the host does not have becomes `undefined`.
Values that belong to one phone, such as an open menu, a half-typed answer or
the selected tab, do not belong in a networked store: keep them in React state
or in a store of the phone's own, and send the host an action once they matter
to the game.

A store is a plain object from `@air-jam/sdk/core`, so game logic can use it
without React. Components read it with `useAirJamStore`.

## Private per-player state

A store can declare one `privateField`: a map keyed by `controllerId`. Use it for
hidden hands, roles or shopping lists. The host keeps every entry. The room's
public state broadcast never contains this field; each phone receives only its
own entry through targeted delivery, including after a reconnect.

```tsx
import { createAirJamStore } from "@air-jam/sdk/core";
import { useAirJamPrivateState } from "@air-jam/sdk";

type MarketState = {
  round: number;
  secrets: Record<string, { shoppingList: string[] }>;
  actions: {};
};

const marketStore = createAirJamStore<MarketState, "secrets">(
  () => ({ round: 1, secrets: {}, actions: {} }),
  { privateField: "secrets" },
);

function ShoppingList() {
  const ownEntry = useAirJamPrivateState(marketStore);
  return <p>{ownEntry?.shoppingList.join(", ") ?? "Waiting for your list"}</p>;
}
```

When supplying an explicit state type, name the private field as the second type
argument so the hook infers that entry even when the store has other maps.
Declare this store in the game just like a public store. The hook returns
`undefined` until this controller's entry arrives, and when the host removes it.
Host actions update the map normally. Only changed entries are sent; public-only
changes do not resend private data. Embedded controllers use the same private
lane through their MessagePort bridge.

Agent `projectSnapshot` receives the public fields and a private map containing
only the requested controller's entry (an empty map without a controller).
Host-authority `rawStores` and host restore retain the whole map. Keep private
values out of other public fields and explicitly author any end-of-round reveal.
Private state derives from the replicated store, so headless runs and replays use
the same authoritative state; it is not a separate RPC or an encrypted channel.

## Canonical Action Model

Actions always use this shape on the host:

1. First argument: `ctx` (identity, role, `players` and game time `now`)
2. Second argument: `payload` (either `undefined` or one typed plain-object payload)

Dispatch always goes through the store's `actions`:

1. `gameStore.actions.someAction()`
2. `gameStore.actions.someAction({ ...payload })`

No trailing `controllerId` arguments and no multi-argument action payloads.
No primitive, array, or event-like root payloads.

## Create a Store

This example uses a starter-friendly `stores/` folder shape.
The important contract is the action model and ownership boundary, not the exact filename.

```tsx filename="src/game/stores/game-store.ts"
import { createAirJamStore, type AirJamActionContext } from "@air-jam/sdk/core";

type Team = "team1" | "team2";

interface GameState {
  phase: "lobby" | "playing";
  teamAssignments: Record<string, Team>;
  scores: { team1: number; team2: number };
  actions: {
    joinTeam: (ctx: AirJamActionContext, payload: { team: Team }) => void;
    scorePoint: (ctx: AirJamActionContext, payload: { team: Team }) => void;
    setPhase: (
      ctx: AirJamActionContext,
      payload: { phase: "lobby" | "playing" },
    ) => void;
  };
}

export const gameStore = createAirJamStore<GameState>((set) => ({
  phase: "lobby",
  teamAssignments: {},
  scores: { team1: 0, team2: 0 },
  actions: {
    joinTeam: ({ actorId }, { team }) =>
      set((state) => ({
        teamAssignments: {
          ...state.teamAssignments,
          [actorId]: team,
        },
      })),
    scorePoint: (_ctx, { team }) =>
      set((state) => ({
        scores: {
          ...state.scores,
          [team]: state.scores[team] + 1,
        },
      })),
    setPhase: (_ctx, { phase }) => set({ phase }),
  },
}));
```

## Declare the Store

The host and controllers sync a store only when the app declares it:

```ts filename="src/airjam.config.ts"
import { defineAirJamGame } from "@air-jam/sdk/core";
import { gameStore } from "./game/stores/game-store";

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
  stores: [gameStore],
});
```

A declared store syncs for as long as the host or controller runs, whether or
not any component is reading it. Reading a store the app does not declare
throws `AJ_STORE_NOT_DECLARED`.

## Use on Controller

This controller example matches the starter template surface layout.
It assumes your app has already mounted `airjam.Controller`.

```tsx filename="src/controller/index.tsx"
import { useAirJamController, useAirJamStore } from "@air-jam/sdk";
import { gameStore } from "../game/stores/game-store";

export const ControllerView = () => {
  const controller = useAirJamController();
  const teamAssignments = useAirJamStore(
    gameStore,
    (state) => state.teamAssignments,
  );

  const myTeam = controller.controllerId
    ? teamAssignments[controller.controllerId]
    : null;

  return (
    <div>
      <p>My team: {myTeam ?? "unassigned"}</p>
      <button onClick={() => gameStore.actions.joinTeam({ team: "team1" })}>
        Join Team 1
      </button>
    </div>
  );
};
```

## Use on Host

This host example also matches the starter template surface layout.
It assumes your app has already mounted `airjam.Host`.

```tsx filename="src/host/index.tsx"
import { useAirJamStore } from "@air-jam/sdk";
import { gameStore } from "../game/stores/game-store";

export const HostView = () => {
  const phase = useAirJamStore(gameStore, (state) => state.phase);
  const scores = useAirJamStore(gameStore, (state) => state.scores);

  return (
    <div>
      <p>Phase: {phase}</p>
      <p>
        {scores.team1} - {scores.team2}
      </p>
      <button onClick={() => gameStore.actions.setPhase({ phase: "playing" })}>
        Start
      </button>
      <button onClick={() => gameStore.actions.scorePoint({ team: "team1" })}>
        Team 1 +1
      </button>
    </div>
  );
};
```

## Action Flow

1. Controller calls `actions.someAction()` or `actions.someAction({ ...payload })`.
2. The phone's session sends a request on the store's channel.
3. The room stamps it with the phone's seat, which becomes `ctx.actorId`.
4. Host executes action handler `(ctx, payload)`, updates state and answers.
5. Host publishes what changed; the room keeps the latest copy and sends each
   phone the change, with only its own private entry.
6. If the phone's connection drops before the answer arrives, the action
   resolves `unconfirmed`: it may or may not have run, and the state the phone
   mirrors shows which.

## Rules

1. Keep all networked mutations inside `actions`.
2. Always dispatch via `store.actions`; do not call `store.getState().actions.*` directly.
3. Use one payload object per action for stable evolution.
4. Root payloads must be omitted or plain objects.
5. `T | undefined` payload unions are not valid roots. If an action has no payload, omit it entirely.
6. Nested values must stay RPC-serializable.
7. Never set a networked store's fields from a controller; the next state from the host replaces them.
8. Use `ctx.actorId` for identity-aware actions (team join, ownership, etc.).
9. `ctx.actorId` is always the dispatcher identity. If host code dispatches through `store.actions`, then `ctx.actorId` is the host.
10. Read time as `ctx.now`, never `Date.now()`: it is game time, the simulation's when the game declares one, so a reloaded screen goes on from it and headless runs and replays see the same time. Store deadlines in it and let the simulation act on them; phones show what the host writes to the store, such as whole seconds left, because they cannot read the host's clock.
11. If the host intentionally needs to run the same semantic player action as controller `X`, use `store.asPlayer("X")` instead of inventing a target payload for an actor-owned action.
12. Keep per-frame gameplay input in declared controls, read in simulation steps, not in this store.
13. Forget a player only once they are gone from `ctx.players`. It holds everyone with a place in the room; a locked phone's player is there with `connected: false` and comes back. During a match, keep even those who are gone: the same phone may [walk back in](https://airjam.io/docs/how-it-works/host-system#when-a-phone-drops).
14. Put what must survive a reload of the screen in a store; see [One room, one run](https://airjam.io/docs/how-it-works/host-system#one-room-one-run).
15. For a host-only side effect of an action, such as a sound, use `useHostActionListener(store, listener)`.

## Accept And Reject Examples

If a store action returns `void`, Air Jam treats it as accepted.

Return `rejectAirJamAction(...)` when the semantic action should fail with a clear machine-readable reason, and return `acceptAirJamAction(result)` when the semantic action should succeed with explicit result data:

```tsx
import {
  acceptAirJamAction,
  createAirJamStore,
  rejectAirJamAction,
} from "@air-jam/sdk/core";

export const gameStore = createAirJamStore((set, get) => ({
  aliveByPlayerId: {} as Record<string, boolean>,
  cooldownMsByPlayerId: {} as Record<string, number>,
  actions: {
    fire: ({ actorId }) => {
      if (!actorId || get().aliveByPlayerId[actorId] === false)
        return rejectAirJamAction("player_dead", "Dead players cannot fire.");
      const cooldownMs = 4500;
      set((state) => ({
        cooldownMsByPlayerId: {
          ...state.cooldownMsByPlayerId,
          [actorId]: cooldownMs,
        },
      }));
      return acceptAirJamAction({ cooldownMs });
    },
  },
}));
```

Use this pattern when the caller needs a real semantic outcome.

## Embedded Arcade Runtimes

When a game runs inside Arcade, `createAirJamStore` still works the same way in game code.

The SDK/runtime automatically resolves the correct replicated store domain from the embedded runtime context, so you should:

1. keep normal `createAirJamStore(...)` usage in games
2. not parse Arcade URL params in app/game code
3. not pick custom store domains in game code just to work when embedded

## API Summary

`createAirJamStore<T>(initializer)` from `@air-jam/sdk/core` returns a store to
declare in `defineAirJamGame({ stores })`. It provides:

1. `actions`, dispatching with `() => Promise` or `(payloadObject) => Promise` signatures.
2. `getState()` and `subscribe()` for logic outside React.
3. `asPlayer(controllerId)`, a host-only dispatch map for explicit player impersonation of semantic actions.

React reads it with `useAirJamStore(store, selector)` and listens to host-applied
actions with `useHostActionListener(store, listener)`.

`T` must include an `actions` object with host handlers `(ctx, payload) => void`, where `payload` is `undefined` or a plain object.
