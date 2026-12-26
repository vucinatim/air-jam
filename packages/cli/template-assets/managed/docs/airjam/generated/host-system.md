<!-- Generated from content/docs/how-it-works/host-system/page.mdx. Do not edit directly. -->
<!-- Canonical public doc: https://airjam.io/docs/how-it-works/host-system -->

# Host System

The Air Jam host system manages game sessions and input routing. This page explains how hosts work in different modes and how input flows through the system.

### Standalone Host

The simplest mode—your game connects directly to the Air Jam server.

**Usage:**

```tsx filename="src/app.tsx"
import { createAirJamApp, env } from "@air-jam/sdk";
import { airjam as game } from "./airjam.config";

export const airjam = createAirJamApp(game, {
  runtime: env.vite(import.meta.env),
});

const HostShell = () => (
  <airjam.Host
    onPlayerJoin={(player) => spawnPlayer(player)}
    onPlayerLeave={(id) => removePlayer(id)}
  >
    <HostView />
  </airjam.Host>
);

// Players' controls reach the game in its simulation steps:
// step: (sim, { input, players }) => players.forEach((p) => process(sim, input(p.id)))
const HostView = () => <GameCanvas />;
```

`createAirJamApp` binds the game declaration from `src/airjam.config.ts` to the
browser and returns `Host`, `Controller` and `paths`.

### Arcade Mode (Outer App + Embedded Game)

In arcade mode, the platform runs the outer Arcade app and your game runs as an embedded Air Jam host inside an iframe.

The important rule is:

1. Arcade owns platform surface state
2. your game owns gameplay state
3. the room owns membership, seats and the latest copy of every channel

## One Room, Served to Each Frame

The Arcade's shell is the room's only host. It never hands its connection to a
game: when it shows a game, it serves that game's frame a view of its room over
a `MessagePort`, and each game's controller page gets the same kind of view of
its phone's seat.

- A frame sees and publishes only its own channels: everything outside the
  Arcade's own `arcade.*` channels, such as `airjam.room` and its stores
- A frame that reaches outside its scope is closed `unauthorised`; the room and
  the shell carry on
- A new frame for the same surface replaces the old one, which closes as
  `replaced`
- Which game is showing lives in the shell's `arcade.surface` channel; its
  `epoch` identifies one showing of one game

Your game uses the normal input lane, replicated state lane and signal lane, as
it would standalone.

### 1. Arcade Launch

```
[Arcade shell]                [Room]                      [Phone]
    │                             │                            │
    │ hello (host key, seats)     │                            │
    │ ───────────────────────────▶│                            │
    │                             │                            │
    │ welcome { code: "ABCD" }    │                            │
    │ ◀───────────────────────────│                            │
    │                             │                            │
    │  Display QR Code            │                            │
    │  with room code             │     Scan QR Code           │
    │                             │ ◀──────────────────────────│
    │                             │                            │
    │                             │     hello (phone key)      │
    │                             │ ◀──────────────────────────│
    │                             │                            │
    │ seats [p1]                  │     welcome { seat: p1 }   │
    │ ◀───────────────────────────│ ──────────────────────────▶│
```

### 2. Game Launch

```
[Arcade shell]                          [Your Game]        [Phone]
    │                                       │                   │
    │ arcade.surface → { kind: "game" }     │                   │
    │ ─────────────────────────────────────────────────────────▶│
    │                                       │                   │
    │ Load iframe ─────────────────────────▶│                   │
    │                                       │                   │
    │   room bridge request (MessagePort)   │                   │
    │ ◀─────────────────────────────────────│                   │
    │                                       │                   │
    │   serve a scoped view of the room ───▶│                   │
    │                                       │                   │
    │                                       │   Load game UI    │
```

### 3. Active Gameplay

While the game shows, every seat's input reaches your game:

```ts
// Your game's simulation reads controls as usual inside the mounted host runtime.
step: (sim, { input, players }) => {
  for (const player of players) play(sim, player.id, input(player.id));
},
```

#### When a phone drops

A phone that loses its connection, or is locked, keeps its place while the room
waits for it to come back (two minutes by default). The game hears at once: the
player stays in `players` with `connected: false`, and becomes connected again
when the phone is back.

Ben's phone locks for a minute, or he takes a call. What does your game do to
him, and to everybody else? If you decide nothing, it plays on without him: his
ship drifts, his turn never ends, or his team lets every word through because
nobody is there to catch one. A fast duel may hold still for him, a quiz may
stop expecting his answer, and a race may let a bot drive. The simulation step
gets `reconnectingPlayerIds` for whichever you choose:

```ts
step: (sim, { players, reconnectingPlayerIds }) => {
  if (reconnectingPlayerIds.length > 0) return; // hold until everyone is back
  // ...
},
```

Outside the simulation, `getReconnectingPlayerIds(players)` from
`@air-jam/sdk/core` gives the same list from `useAirJamHost()` state.

After the two minutes the place goes free, `onPlayerLeave` runs and somebody
else can sit down. The room still knows whose place it was: the same phone gets
its `playerId` back, and its private entry, for as long as the room lives and
has a free chair. So keep what somebody earned until the match ends, and walking
back in simply works. Keep their name beside it: `players` holds only those with
a place, and the final score still has to say who won the second round. Somebody
who left on purpose, or was removed, comes back as a new player.

Somebody who takes an old place back and does nothing is not waited for: the
place goes free as soon as that phone drops again. Doing something is an action
or a moved control, and a tilted phone counts as a moved control, because the
room cannot tell a hand from a pocket.

#### One room, one run

A run of your game lives exactly as long as its room.

- **The screen comes back to its room** (a reload, a closed lid, a lost
  network): the run goes on. The stores, the game time, the pause, the settings
  and everybody's place are as they were, and nobody is announced as joining
  again. Whoever left meanwhile is reported as leaving. The room waits ten
  minutes for its screen, and nobody loses a place while it waits.
- **The room is a new one**: the old run is over. Every store is back at its
  declared state, the simulation is created anew, game time starts at zero and
  the host's components mount afresh. Whoever scans first starts from nothing.

You write nothing for either. It works when three things are true:

1. **What must survive a reload is in a store**: the phase, scores, teams, whose
   turn it is. A simulation is created again after a reload, so ball positions
   and particles start over, and so would a score or a countdown kept only
   there. Store when a countdown began, and work out what is left.
2. **Times are game time.** Store `ctx.now` (or a step's `now`), never
   `Date.now()`; it goes on where it stopped, so a deadline in a store still
   means the same moment. With or without a simulation, it stands still while
   the game is paused or its screen away.
3. **`create` reads the stores.** After a reload they already hold the match
   under way and `now` is its game time: begin from them, not from the lobby.

```ts
create: ({ now }) => {
  const { phase, roundStartedAt } = gameStore.getState();
  return { roundMs: phase === "playing" ? now - roundStartedAt : 0 };
},
```

Keep nothing about a match in module variables: they outlive the run.

#### When nobody is there

Two seconds after the screen loses its room, people are told and game time
stands still. When the screen is back and a match was under way, the match
waits, paused, for somebody to go on. It waits the same way after the screen's
computer slept or its tab was hidden for five seconds, and once every phone in
the match has dropped.

The SDK says so on the screen and gives every phone a Continue button, in the
Arcade too, so you draw nothing for it, and `useAirJamHost()` says
`awaitsPeople: true`, as `useAirJamController()` does on the phone, so that a
pause screen of your own can stay away. A moved
control, an action, or a key or touch at the screen goes on as well. A match
that only agents play never waits. Tell the SDK when a match is under way with `useHostMatchPhase`: a lobby
never waits, and its game time is not saved every second as a match's is.

### 4. Game Exit

```
[Phone]               [Arcade shell]                       [Your Game]
    │                     │                                     │
    │ exit (arcade.surface request)                             │
    │ ───────────────────▶│                                     │
    │                     │ arcade.surface → { kind: "browser" }│
    │                     │ Close the game's view ─────────────▶│
    │                     │ Drop the game's channels            │
    │                     │ Destroy iframe ────────────────────▶│
    │ ◀── Show Arcade controller                                │
```

### Standalone Mode

```tsx
<airjam.Host roomId="GAME">
  <HostView />
</airjam.Host>;

// Inside HostView:
const host = useAirJamHost();
// host.roomId contains the room code
// host.joinUrl contains full URL for QR code
```

Opening the room stays automatic:

1. local dev: no credential
2. hosted rooms: the SDK fetches a short-lived grant from `hostGrantEndpoint`
   for each room it opens, and sends render-crash reports to the platform
   unless the app passes its own `reportError`
3. after a reload, the host returns to its room with its key and keeps its
   players

Game code does not change between those modes.

### Embedded Game Mode (Arcade)

```tsx
// The SDK detects that it is embedded and asks the page around it for the room.
// Game code should not parse the embedding params directly.
const host = useAirJamHost();

// Closing and switching games belong to the Arcade.
// Game hosts keep gameplay logic in host callbacks and simulation steps.
```

### Player Lifecycle

```tsx
const HostShell = () => (
  <airjam.Host
    onPlayerJoin={(player) => {
      // player.id - The seat the room gave ("p1", "p2", …)
      // player.label - Display name ("Player 1", or the name they chose)
      // player.color - Assigned color ("#FF5733")
      // player.kind - "phone", "preview" or "agent"
      // player.connected - false while the phone is away
      // player.avatarId - Optional chosen avatar
      spawnPlayerEntity(player);
      announceJoin(player.label);
    }}
    onPlayerLeave={(controllerId) => {
      removePlayerEntity(controllerId);
    }}
  >
    <HostView />
  </airjam.Host>
);
```

### Accessing Players

```tsx
// Current player list
host.players.forEach((player) => {
  console.log(player.label, player.color);
});

// Player count
const playerCount = host.players.length;

// Find specific player
const player = host.players.find((p) => p.id === targetId);
```

### Player Colours

Each player starts with a colour the room picks. When the game decides a
player's colour (a team, a stand, a car), it says so, and every device shows
the player that way: the screen's player bar and controller windows, the
player's own phone, and `player.color` in the game and its controllers.

```tsx
host.setPlayerColor(playerId, team === "red" ? "#ef4444" : "#3b82f6");
```

Colours are hex, `#rrggbb`. Draw players from `player.color` so the game
and Air Jam never disagree.

## Controller Presentation State

The host publishes a small presentation for the phones: whether the game is
playing or paused, and how to hold the phone. Networked stores own the real
multiplayer state; a short message for the players is a toast signal or a
store field.

A game whose `inputModalities` include `'joystick'` always gets a landscape controller; the SDK applies it, so do not set orientation; lay it out with `GamepadLayout` from `@air-jam/sdk/ui`: the stick under the left thumb, the actions under the right in a square the same size, and only short status between them.

```tsx
const host = useAirJamHost();
host.pauseRuntime();
host.resumeRuntime();

// Controllers read controller.runtimeState and controller.controllerOrientation
```

## Match Phase

Only the game knows whether it is in its lobby, counting down, being played or
over. Declare it from the host with the phase the game already keeps, in the
SDK's words: `lobby`, `countdown`, `playing` and `ended`. The game keeps owning
its phase in its own store; the SDK only reports what the game declares, and it
stays separate from pausing the runtime.

Map a game's own phases onto them by what the screen shows. `playing` is the
game being played, including a dramatic reveal full of its characters.
`countdown` covers the pauses around play: the start countdown, a round's
title card and the scores between rounds. A countdown, title or caption
announcing a round is `countdown` until it clears, even when it is drawn over
live play that players can already move in, and so is the count before each
serve. Timers and scores shown during live play are part of `playing`. `ended` is only the final results.
When such a moment lives in the simulation rather than the store, derive the
declared phase from both, as the Pong starter does for its serve countdown.

```tsx
const matchPhase = useAirJamStore(gameStore, (state) => state.matchPhase);
useHostMatchPhase(matchPhase);
```

Studio pictures the game for its Arcade artwork a couple of seconds into each
stretch it declares `playing`, and agents read it from host observations
(`host.matchPhase`, sampled before and after). A game that declares none is
never taken to be in play.

## Error Handling

The SDK says over the game what a person needs to know about the room: that the
screen lost its connection and is trying again, that it waits in line for a
room, or why no room could open. In the Arcade, the Arcade says it. Reconnecting
is automatic, so a game draws none of this itself.

`host.lastError` holds the reason a room can't open and what its developer can
do about it, for a game that also shows it in its lobby.

`JoinUrlControls` shows that reason in place of the join link when you pass it
`error={host.lastError}`, as the starter games do.
