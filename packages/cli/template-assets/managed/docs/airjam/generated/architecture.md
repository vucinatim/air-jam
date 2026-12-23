<!-- Generated from content/docs/how-it-works/architecture/page.mdx. Do not edit directly. -->
<!-- Canonical public doc: https://airjam.io/docs/how-it-works/architecture -->

# Architecture

Air Jam's source-available framework has three core components: the room server, game SDK,
and creator harness. Reference games show how they work together for multiplayer
gaming with smartphone controllers.

The important current rule is that Air Jam has one framework model, not one model for standalone games and a different model for Arcade.

Arcade is an Air Jam app around another Air Jam app.

## Components

The Arcade and Studio at [airjam.io](https://airjam.io) are a separately operated
product, not an application in this public repository. Their hosted services
compose the same open runtime; standalone games need neither that product nor
its database. The diagrams include hosted surfaces to show how embedding works.

### 1. Room server (`packages/server`)

**Role:** Keeps rooms: it seats phones, carries their controls to the game's
host and the host's state to the phones

**Technology:** Node.js and `ws`; the room itself is plain synchronous code
(`@air-jam/server/room`), so the hosted Arcade runs the same rooms elsewhere

Every device holds one WebSocket to its room. A game's host connects to
`/v1/host` and gets a room code; a phone connects to `/v1/play/CODE` and gets
a seat (`p1`, `p2`, …). The room speaks the room protocol
(`@air-jam/sdk/room-protocol`):

- **Hello and welcome.** Each device sends a key that only it knows; the same
  key gets the same place back after a reload or a dropped network.
- **Channels.** The host publishes named state documents (the room's
  presentation, each networked store); the room keeps the latest copy and
  sends phones what changed.
- **Requests and signals.** A phone asks the host to run an action and gets
  one answer; the host sends haptics, toasts and sounds to one seat or all.
- **Input.** Controls travel in small binary frames; the room delivers the
  latest of each seat's to the host.

### 2. SDK (`packages/sdk`)

**Role:** Developer toolkit for building Air Jam games

**Technology:** TypeScript, Zustand, Zod; React for the binding

**Architecture:**

The SDK is one runtime in two layers:

1. **The core** (`@air-jam/sdk/core`) owns a room: the connection, players,
   input, networked stores and their sync, the game's simulation on the SDK
   clock, signals and the agent contract. It imports no React and no DOM, so
   the same game runs in a browser, in Node without drawing, or faster than
   real time in headless tests.
2. **The React binding** (`@air-jam/sdk`) starts the core for a host or a
   controller page and lets components read it: `useAirJamHost`,
   `useAirJamController`, `useAirJamStore`, `useSimulationFrame`. Hooks
   subscribe to the core; they never keep a second copy of the runtime.

A game declares metadata, stores, simulation, controls and its agent contract
once in `src/airjam.config.ts` with `defineAirJamGame` from core.
`app.tsx` binds it with `createAirJamApp(airjam, { runtime })`. Store
definitions and simulations import from `@air-jam/sdk/core`; components import
from `@air-jam/sdk`.

**Entry points.** Each import path has one purpose:

| Import path                                             | Purpose                                                                                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `@air-jam/sdk`                                          | React binding: host and controller surfaces and hooks, audio and platform settings                                      |
| `@air-jam/sdk/core`                                     | Framework-free game declaration, agent helpers, networked stores, simulations and runtimes                              |
| `@air-jam/sdk/ui`                                       | Ready-made React components for host and controller shells                                                              |
| `@air-jam/sdk/styles.css`                               | Styles for those components                                                                                             |
| `@air-jam/sdk/metadata`                                 | The game's catalog metadata declaration                                                                                 |
| `@air-jam/sdk/prefabs`                                  | Placeable scene pieces with previews                                                                                    |
| `@air-jam/sdk/preview`                                  | Preview controllers shown beside a host during development                                                              |
| `@air-jam/sdk/protocol`                                 | Shared schemas: players, actions, leased control, runtime reports                                                       |
| `@air-jam/sdk/room-protocol`                            | The room protocol: frames, close codes, channels and the input codec                                                    |
| `@air-jam/sdk/room-session`                             | A host's or phone's session in a room, and connectors for WebSockets and embedded frames                                |
| `@air-jam/sdk/runtime-topology`                         | Where a runtime connects in each run mode                                                                               |
| `@air-jam/sdk/runtime-control`                          | Calling a running host: agent requests, actions and observations                                                        |
| `@air-jam/sdk/runtime-inspection`                       | Reading what a running host or controller publishes for tools                                                           |
| `@air-jam/sdk/agent-tooling`                            | Checking and evaluating a game's agent contract                                                                         |
| `@air-jam/sdk/controller-bridge`                        | Serving an embedded controller page its seat from the page around it                                                    |
| `@air-jam/sdk/arcade/*`                                 | Embedding games in the Arcade: `bridge/host`, `bridge/controller`, `bridge/iframe`, `host`, `runtime`, `surface`, `url` |
| `@air-jam/sdk/release`, `@air-jam/sdk/platform-machine` | Contracts with the hosted platform for releases and the CLI                                                             |

Games use the first five or six; the rest serve the CLI, MCP server, devtools,
the server and the hosted platform.

### 3. Creator Harness

The public CLI, MCP server and harness packages support project creation,
development, semantic game sessions, visual inspection and release preparation.
The same contracts work with external agents and the managed Studio; creator
tools do not depend on private application source.

### Reference Game: Air Capture (`games/air-capture`)

**Role:** Reference implementation showcasing SDK capabilities

**Technology:** React, Vite, React Three Fiber, Rapier Physics

**Demonstrates:**

- Host-side game logic with physics
- Controller UI with joystick and buttons
- Player spawning/despawning on join/leave
- Haptic feedback on collisions
- Multiple game modes (CTF, survival)

## Core Lane Model

Air Jam uses three lanes and they should stay separate:

1. **Input lane** for players' controls: declared with `defineAirJamInput`, filled by phone controls, agents or replays, and read once per simulation step
2. **Replicated state lane** for replayable shared state via `createAirJamStore`
3. **Signal / command lane** for coarse UX/runtime messages such as haptics, toasts, pause, and exit

This is the same model in standalone games and in Arcade-embedded games.

## Run Modes

The SDK automatically detects and adapts to different deployment scenarios:

### Standalone Mode

Your game connects straight to a room server over a WebSocket.

```
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│  Your Game   │◀───▶│  AirJam      │◀───▶│  Controller  │
│  (Host)      │     │  Server      │     │  (Phone)     │
└──────────────┘     └──────────────┘     └──────────────┘
```

**Use case:** Self-hosted games, development, custom deployments

### Arcade Mode

Game runs inside an iframe on the Air Jam Platform.

```
┌─────────────────────────────────────────┐
│  Air Jam Platform (Parent)              │
│  ┌───────────────────────────────────┐  │
│  │  Your Game (iframe)               │  │
│  │  • Room served by the Arcade      │  │
│  │  • Same room, its own channels    │  │
│  └───────────────────────────────────┘  │
└─────────────────────────────────────────┘
```

**Use case:** Featured on Air Jam arcade, game discovery

### Bridge Mode

Controller runs inside platform's runtime wrapper (iframe communication).

```
┌─────────────────────────────────────────┐
│  Platform Controller Runtime (Parent)   │
│  ┌───────────────────────────────────┐  │
│  │  Your Controller UI (iframe)      │  │
│  │  • Seat served via MessagePort    │  │
│  │  • Seamless game switching        │  │
│  └───────────────────────────────────┘  │
└─────────────────────────────────────────┘
```

**Use case:** Arcade mode controllers, persistent session

### Input Path (Controller → Game)

```
1. Player holds a stick or button rendered by the SDK's phone controls
2. The controller's input lane updates the declared control's state
3. Once per display frame, if anything changed, the SDK sends one binary
   input frame
4. The room passes each seat's latest frame to the host
5. The host's input lane decodes it against the declared controls
6. Before each simulation step, the host samples every player's controls and
   applies each kind's meaning (a pressed button reads true for one step)
7. The step reads input(playerId)
```

### Signal Path (Game → Controller)

```
1. Game detects collision
2. Host calls sendSignal("HAPTIC", { pattern: "heavy" }, playerId)
3. The host's session sends a signal to that seat
4. The room delivers it to the seat's phone
5. Controller SDK receives signal
6. SDK triggers navigator.vibrate() with pattern
7. Player feels haptic feedback
```

### Opening a room

- A host's hello may carry a credential for the server's gate; a local server
  needs none, and a self-hosted production server composes its own gate
  (`createRoomServer({ gate })`) or runs open to any host
- A host returning to its room proves itself with its key alone, so a reload
  keeps the room and its players
- An embedded game never opens a room of its own: the Arcade serves it the
  Arcade's room over a MessagePort, scoped to that game's channels

### Room Isolation

- Each room has a unique code
- Phones can only join with the code, and hold their seat by their key
- Input reaches only the room's host

### Input Validation

- Every incoming input is checked against the game's declared controls
- Invalid input is dropped with an `AJ_INPUT_INVALID` diagnostic
- Agents' input passes the same check before they take a seat
