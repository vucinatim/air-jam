# `@air-jam/mcp-server`

The official Air Jam MCP server exposes the same project, development,
evaluation, semantic game-session, and hosted-release services as the Air Jam
CLI.

## Discover and connect

```bash
pnpm exec airjam mcp doctor --dir . --json
pnpm exec airjam mcp config --profile portable --dir .
pnpm exec airjam-mcp
```

The portable project declaration is `.mcp.json`. Codex and Claude Desktop can
also use their explicit profiles through `airjam mcp config`.

For Claude Desktop, generate the client-global configuration for your game:

```bash
pnpm exec airjam mcp config --profile claude-desktop --dir . --json
```

The result includes the destination `configPath` and JSON `content`. In
Claude Desktop's **Settings > Developer > Edit config**, merge the `airjam`
entry into `mcpServers`, preserving any existing connectors. Restart Desktop
and check the server's connection status in Developer settings. This profile
pins the game's absolute directory so Desktop can find its installed MCP
package regardless of where the app launches. The `pnpm` executable must be
available to Desktop; if it cannot find it, use its absolute executable path
in the entry's `command` field.

Rendering a profile does not install it. `claude mcp add` registers a server
with Claude Code, not Claude Desktop. Use `airjam mcp doctor --dir . --json`
to inspect registration; registration alone does not prove a live connection.

## Complete evaluation

Call `airjam.evaluate` before sharing a game and again after any repair. It
runs typecheck, lint, tests, and the production build, returning one stable
`air-jam-complete-evaluation/v1` result. Use `airjam.run_quality_gate` when you
only need to narrow a failure.

For reliable gameplay assertions, use `airjam.open_game_session`,
`airjam.read_game_session`, `airjam.invoke_game_session_action`, and
`airjam.close_game_session`. Use `airjam.capture_game_session_visuals` to
capture the owning room's canonical host and controller views when the client
cannot launch its own browser. Browser interaction remains visual proof rather
than the primary automation lane.

## Platform sign-in

CLI and MCP share the same saved logins, one per platform origin. Sign in with
`airjam auth login --environment beta` or `--platform-url <url>` for a local or
custom platform. `airjam.auth_status` accepts `environment: "beta"` (or
`"production"`), `platformUrl`, or `all: true` to list every saved login without
tokens. Hosted release tools accept the same platform selectors. Without one,
`AIRJAM_PLATFORM_URL` selects the platform, then the sole saved login; several
saved platforms require an explicit choice. See the [CLI auth guide](../cli/README.md#platform-machine-authentication).

## Hosted releases

`airjam.release_inspect` and `airjam.release_list` return exact `playUrl` links,
including hidden live releases. `airjam.release_archive` accepts `releaseId` and
optional `platformUrl`, uses the same owner-checked service as Create's
**Releases** section, and returns the updated release. Archiving retires the release; it
does not publish anything.

A cancelled or timed-out call returns nothing, and many clients time out after
60 seconds. Before a publish request is sent, a cancel stops the work and nothing
becomes public; after that, the request can still take effect, or the platform
may refuse it. Look with
`airjam.release_list` and `airjam.release_inspect` before repeating a release
call. See the [hosted release guide](../../docs/guides/hosted-release-guide.md).

## License

FSL-1.1-MIT with the
[Air Jam Game Exception](https://github.com/vucinatim/air-jam/blob/d7c62e673c1bad05661dd3f6078cd2be4ac8fb91/LICENSE.md#air-jam-game-exception):
you may create games with Air Jam and sell them, commercially included; you may
not offer it as a competing engine, game-creation platform or game hosting
service. Each version becomes MIT two years after its release. See `LICENSE.md`.
