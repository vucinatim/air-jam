<!-- Generated from content/docs/for-agents/page.mdx. Do not edit directly. -->
<!-- Canonical public doc: https://airjam.io/docs/for-agents -->

# For Agents

This page is the fastest entrypoint for LLM agents and automation tools.

## What Air Jam Is

Air Jam is a source-available, AI-native framework for multiplayer games
controlled by phones.
Hosts run in your game, inputs are routed through the Air Jam server, and both
humans and agents work against typed controller, runtime, state, and release
surfaces instead of guessing through UI only.

There are two ways to create a game. People who don't write code describe it in
the Air Jam desktop app; send them to
[Create Your First Game](https://airjam.io/docs/create/your-first-game). Everything else on this
page is for a coding agent working in a game project: local project instructions,
CLI commands, MCP tools, runtime observations, and hosted release services form one
development path.

## Connect to a Project

Run these commands from a generated game project with dependencies installed:

```bash
pnpm exec airjam --help
pnpm exec airjam mcp doctor --dir . --json
pnpm exec airjam mcp config --profile portable --dir .
```

New projects include `.mcp.json`. If a project has no declaration, use
`pnpm exec airjam mcp init --dir .`; it does not overwrite an existing declaration
unless you explicitly pass `--force`.

Some clients use their own registration formats instead of reading `.mcp.json`:

```bash
pnpm exec airjam mcp config --profile codex --dir .
pnpm exec airjam mcp config --profile claude-desktop --dir .
```

These commands render configuration; they do not install it into the client.
Use the rendered command, arguments, and absolute project directory when adding
the server. `mcp doctor` distinguishes project declarations from detected client
registrations. Confirm that the connected client discovers Air Jam's tools before
treating the connection as working.

[Supported Agents](./supported-agents.md) lists the clients tested end to end.

## Connect to the Air Jam App

A person who creates in the app can let their own agent work on the same game:

1. Open the project, open the **⋯** menu beside **History** and choose **Connect
   your own agent…**.
2. Choose **Claude Code**, **Codex** or **Other**, then follow the steps it shows.
   **Other** gives the address for any agent with MCP settings.
3. Ask the agent for a change. Its steps appear in the app's chat, and it saves a
   version when it is done.

The connection works while the project is open in the app, for up to 24 hours.
Anyone who has the copied text can edit the project, so keep it private.

## Operate and Evaluate

For gameplay assertions, use `airjam.open_game_session`,
`airjam.read_game_session`, `airjam.invoke_game_session_action`, and
`airjam.close_game_session`. Read each session's published actions and state;
do not guess game-specific action IDs. `airjam.capture_game_session_visuals`
adds host and phone-controller screenshots to the same session.

In Studio, `studio_press_phone` taps, holds or types on one named mounted Studio phone
and returns its private screen in the same call. Coordinates are fractions 0..1 of
`studio_observe_current_game`'s `surface=phone` image. Tap a field before typing;
a hold captures while pressed, then releases. Reuse the requestId UUID for retries.
Guest/real phones and older runtimes return an explicit unavailable reason.

MCP is optional. A terminal agent can use the same services:

```bash
pnpm exec airjam session open --dir .
pnpm exec airjam session read <session-id> --dir .
pnpm exec airjam session invoke <session-id> <action-id> --payload '{}'
pnpm exec airjam session capture <session-id> --dir .
pnpm exec airjam session close <session-id> --dir .
```

A session starts or reuses the canonical development process. If you start it
yourself, use `pnpm run dev`, not raw Vite. Use semantic state for repeatable
gameplay checks and rendered screenshots or browser interaction for visual polish.
During editing, run the relevant focused checks. Before sharing a completed game,
run `pnpm exec airjam evaluate --dir .` or the `airjam.evaluate` tool for the complete
typecheck, lint, test, and build result.

The [Quick Start publishing guide](https://airjam.io/docs/getting-started/quick-start#terminal-or-agent-publishing)
covers CLI authentication, hosted release submission, inspection, and explicit
publication. Local development and evaluation do not require hosted publishing.

## Decision-model Players

An `AirJamPlayerContract` from `@air-jam/devtools/testing` describes play with
`brief` and `turn`. A turn returns `{ state, question, options }` or `null` when
the seat has nothing to do. Offer 1 to 16 named options, each with a plain-language
`when` and its `control`. Zero options is invalid; use `null` to wait.

A single sensible move is allowed: for example, a lobby turn can offer only
`join` with `control: { kind: "action", actionId: "join_match" }`. The run owner
takes that control directly without calling a decision model or incurring model
cost. Do not invent a second option to satisfy validation. Multiple options ask
the run's model to choose. Automatic answers retain the choice and control in the
trace, marked `Only option; no model asked.`, and count toward the seat's optional
`answers.automatic` summary. The policy receives the choice just like a model
answer on its next step.

## Read These First

1. [Introduction](./introduction.md)
2. [Quick Start](./quick-start.md)
3. [Architecture](./architecture.md)
4. [Host System](./host-system.md)
5. [Project Structure](./project-structure.md)
6. [Controller UI](./controller-ui.md)
7. [State and Rendering](./state-and-rendering.md)
8. [SDK Hooks](./sdk-hooks.md)
9. [Debugging and Logs](./debugging-and-logs.md)
10. [Unified Dev Logs](./unified-dev-logs.md)

## SDK Focus Areas

- [Input System](./input-system.md)
- [Networked State](./networked-state.md)

## Machine Discovery

- [AI Pack Manifest](/ai-pack/manifest.json)
- [LLMs Index](https://airjam.io/llms.txt)
- [Sitemap](https://airjam.io/sitemap.xml)
- [Robots](https://airjam.io/robots.txt)
