# `@air-jam/cli`

The canonical project and operator CLI for Air Jam.

`create-airjam` only creates a project. The generated project then depends on
this package for its complete ongoing lifecycle: development, inspection,
semantic game control, AI-pack maintenance, MCP setup, hosted game records,
and releases.

## Discover the contract

```bash
pnpm exec airjam --help
pnpm exec airjam session --help
pnpm exec airjam mcp --help
pnpm exec airjam release --help
pnpm exec airjam game analytics --help
pnpm exec airjam game media --help
pnpm exec airjam docs --help
pnpm exec airjam rooms check --help
```

## Machine-first local lifecycle

These commands return stable JSON documents and are safe for terminal agents
to compose:

```bash
pnpm exec airjam status --dir .
pnpm exec airjam evaluate --dir .
pnpm exec airjam dev start --dir .
pnpm exec airjam session open --dir .
pnpm exec airjam session read <session-id> --dir .
pnpm exec airjam session invoke <session-id> <action-id> --payload '{}'
pnpm exec airjam session capture <session-id> --dir .
pnpm exec airjam session close <session-id> --dir .
pnpm exec airjam dev stop --dir .
pnpm exec airjam reset local --dir .
```

`dev start` joins this project's own running game and refuses a port that anything
else holds, with two free ports for `.env.local`. `dev stop` and `reset local` end
only this project's own processes; `reset local` reports the rest.

`airjam evaluate` is the canonical complete evaluation contract. It runs
typecheck, lint, tests, and the production build, then returns every gate in one
stable `air-jam-complete-evaluation/v1` JSON document. The MCP equivalent is
`airjam.evaluate`; use individual quality gates only to narrow a failure.

A semantic session starts or reuses the canonical Air Jam dev process, opens a
real controller/runtime connection, exposes the game's published semantic
actions and authoritative snapshot, and releases processes it created when the
last session closes. The project-local broker is authenticated, loopback-only,
and can capture canonical desktop-host and phone-controller screenshots into
the owning project's `.airjam/artifacts/session-visuals` directory. It can be
inspected or stopped explicitly:

```bash
pnpm exec airjam session broker status --dir .
pnpm exec airjam session broker stop --dir .
```

## Agent clients

The Air Jam MCP exposes the same underlying project, development, semantic
session, quality, and release services to Codex, Claude, and other MCP clients.

```bash
pnpm exec airjam mcp doctor --dir . --json
pnpm exec airjam mcp init --dir .
pnpm exec airjam mcp config --profile portable --dir .
pnpm exec airjam mcp config --profile codex --dir .
pnpm exec airjam mcp config --profile claude-desktop --dir .
```

The portable declaration is `.mcp.json`. Codex and Claude Desktop use their
own client registration formats; `mcp doctor` reports declarations and actual
client registrations separately. `mcp init` adds the `airjam` server to an existing
`.mcp.json` and keeps everything else in it; `--force` renews that one entry.

The Claude Desktop profile targets the selected game's absolute directory.
Merge its `airjam` entry into Desktop's configuration through **Settings >
Developer > Edit config**, preserving other connectors, then restart Desktop
and check its connection status. Rendering a profile does not register it;
`claude mcp add` is a Claude Code command, not a Desktop installer. See the
[`@air-jam/mcp-server` setup guide](https://github.com/vucinatim/air-jam/tree/main/packages/mcp-server#discover-and-connect) for details.

## Platform machine authentication

Sign in, change the creator name shown on games and in rooms, then inspect the current profile:

```bash
pnpm exec airjam auth login --environment beta
pnpm exec airjam auth profile --environment beta --display-name "Party Maker" --json
pnpm exec airjam auth whoami --environment beta --json
pnpm exec airjam auth sessions --environment beta --json
pnpm exec airjam auth sessions revoke <session-id> --environment beta --json
pnpm exec airjam auth login --platform-url http://127.0.0.1:3000
pnpm exec airjam auth status --all --json
```

`auth login` waits for approval in the browser; choosing Cancel there ends it at once
with a nonzero exit.

`auth profile` trims the name and requires 1–50 characters. It returns the updated
user (`id`, `name`, `email`, `role`) with `--json`, or prints the display name.
Validation errors and missing or expired sessions fail with a nonzero exit.
`auth whoami` reads the current name from the platform. Both commands accept
`--environment beta|production` or `--platform-url <url>` for local and custom
platforms. These options apply to all platform commands, including game, media,
analytics and release operations. Use only one selector.

Selection is explicit option, then `AIRJAM_PLATFORM_URL`, then the sole stored
login if exactly one exists. With several saved platforms and no selector, the
command fails and names the platforms to choose from. With no saved login,
name a platform when signing in; there is no implicit local default.

Each origin (scheme, host and port) has its own login under `~/.airjam/auth/`
(or `$AIRJAM_STATE_DIR/auth/`). Signing in, refreshing or logging out affects only
that origin. On first read the old `platform-session.json` moves intact to its
origin's file and is removed; existing approvals survive. If the origin's slot
already exists, it takes precedence over the old file.

`auth status --environment beta --json` inspects the chosen saved login without
network requests. `auth whoami --environment beta --json` verifies it with the
platform and refreshes when needed. `auth status --all --json` and
`auth whoami --all --json` list all saved logins locally, with no access or refresh
tokens. MCP `airjam.auth_status` accepts `environment`, `platformUrl` and `all`;
MCP release tools accept the same selectors and use the same storage.

Access tokens expire after one hour. CLI and MCP automatically exchange the
refresh token and atomically save the new pair in the existing credential file.
Refresh tokens rotate after each use and expire after 30 idle days; replaying a
spent token revokes the whole session. Concurrent processes serialize refreshes
through a credential-file lock. Existing logins convert on their first use
without browser approval. Explicit access tokens are caller-managed.

`auth sessions` lists this account’s live machine sessions (ID, client name,
creation and last use); `auth sessions revoke <id>` revokes one. Both support
`--json` and either platform selector. Logout revokes the selected session and removes
only its saved credential. A revoked or idle-expired session requires `auth login`.
The machine contract currently grants one fixed account scope; client names
are display metadata.

CLI and MCP platform operations share one authentication transport. A saved
login is bound to the platform origin that issued it: changing the platform URL
cannot silently send that saved token to another server. Log in to the other
platform, or deliberately supply its own explicit token and target instead.
Equivalent host casing, default ports, and trailing slashes do not change the
origin. Self-hosted HTTPS targets are supported; HTTP is limited to loopback
development addresses.

Invalid target URLs fail rather than falling back to localhost. API paths stay
on the selected origin, and redirects are rejected rather than replaying
tokens or device codes elsewhere. Device login stores the requested platform
only after the response confirms the same origin. This destination boundary
does not change token scopes, expiry, or server-side ownership checks.

## Framework guidance ownership

The CLI owns the canonical managed framework pack under `docs/airjam/`.
Project instructions (`AGENTS.md`, `CLAUDE.md`, and `skills/`) are copied only
during bootstrap and belong to the project afterward.

```bash
pnpm exec airjam ai-pack status --dir . --json
pnpm exec airjam ai-pack diff --dir . --json
pnpm exec airjam ai-pack update --dir . --json
```

AI-pack updates replace managed framework guidance only. They never overwrite
project-owned agent instructions or skills.

## Programmatic assets

The installed package includes all public creator pages and their portable
metadata. Read them without an account, network request or source checkout:

```bash
pnpm exec airjam docs list --json
pnpm exec airjam docs read sdk/ui-components --json
```

`readDocumentationSnapshot()` from `@air-jam/cli/documentation` returns the
package version and verified MDX content, page identities and navigation
metadata. Content and metadata originate in the public repository's
`content/docs/` catalog. The private website supplies rendering components and
generates its build inputs from this snapshot; it does not maintain a second
authored copy. MDX component names are presentation slots, not imports of private
application code. Only trusted package documentation is compiled this way,
never creator-uploaded MDX. The API reads do not write project files.

Scaffolding code can resolve the two explicit asset roots and portable MCP
declaration through `@air-jam/cli/scaffold`. Vite projects use
`@air-jam/cli/vite-config`.

`AIR_JAM_BUILD_BASE` optionally sets the Vite build base for immutable hosted
artifacts, for example `/v/<generation>/`. It defaults to `/` and must be an
absolute directory path ending in `/`. The embedding application supplies the
matching public runtime topology; ordinary local development is unchanged.

Repository-owned development orchestration can use the typed
`@air-jam/cli/development` entrypoint for local network discovery, environment
loading, runtime topology construction and secure-development state. It shares
the CLI implementation; consumers do not import files inside its source tree.
Reading state or constructing a topology does not initialize certificates or
change tunnel configuration. `runSecureInitCli()` is the explicit setup action,
with the same arguments and effects as `airjam secure:init`.

`readAiPackSnapshot()` from `@air-jam/cli/ai-pack` returns the verified
packaged manifest and a `Map<string, Buffer>` of managed file contents. Consumers
can serve that exact snapshot without a CLI source checkout, network request or
second pack generator. Invalid manifests, paths or content hashes fail the read;
it does not modify the package or a creator's project.

## Hosted release lifecycle

`airjam release inspect --release <id>` and `airjam release list --game <slug-or-id>`
include the exact play link for hidden and listed releases.
`airjam release archive --release <id>` retires an owned release and prints its
updated summary as JSON. Each accepts `--platform-url`; authentication uses the
existing machine session. See the [hosted release guide](../../docs/guides/hosted-release-guide.md).

## Hosted catalog media

Inspect all existing thumbnails, covers and preview clips, restore an earlier
asset as current for its kind, or archive an asset by ID:

```bash
pnpm exec airjam game media list --game my-game --json
pnpm exec airjam game media assign --game my-game --asset-id <asset-id> --json
pnpm exec airjam game media archive --game my-game --asset-id <asset-id> --json
```

`list` is an alias for `inspect`. The game accepts its slug or ID. All three
commands accept `--platform-url` and use the saved machine session. Each has
`--help`; omit `--json` for readable terminal output.

Listing returns `{ game, active, assets }`. Each asset includes `id`, `kind`
(`thumbnail`, `cover`, `preview_video`), `status`, `isActive`, and its file
metadata. `active` holds the current asset ID for each kind. Assign and archive
return `{ game, active, asset }` from the same platform service. With `--json`,
stdout contains exactly that JSON document. Missing games or assets fail with
the platform's not-found message and a nonzero exit status.

Assignment reuses an existing asset without uploading it again. The platform
validates ownership and whether the asset can be assigned. Archiving clears
the slot if the asset is current. Use `upload` to add new files and `clear`
to archive whichever asset is current for a kind.

## Creator gameplay analytics

Sign in with `airjam auth login`, then read the analytics from your game's **Analytics** section in Create:

```bash
airjam game analytics overview --game my-game --days 14 --json
airjam game analytics sessions --game my-game --limit 8 --json
```

`--game` accepts an owned slug or ID. `--platform-url` selects the platform.
Overview days are 1–90 (default 14); session limits are 1–25 (default 8).
Without `--json`, the command prints a readable summary.
The overview JSON contains `days`, `totals` and UTC `daily` buckets; sessions JSON
is an array of recent session records, newest first. Dates are ISO strings and
missing dates remain null. Empty games return zero totals and an empty session
array. Session records retain room IDs, controller seconds, eligible playtime
and trust flags; these are recorded runtime facts, not unique-player counts.
Unauthenticated requests fail and games belonging to someone else return not-found.

## Game App IDs and slugs

Sign in with `airjam auth login` to inspect or manage an owned game's App ID:

```bash
airjam game app-id inspect --game my-game --json
airjam game app-id origins --game my-game --origin https://game.example --origin http://localhost:5173 --json
airjam game app-id origins --game my-game --clear --json
airjam game app-id regenerate --game my-game --yes --json
airjam game slug-available --slug new-name --game my-game --json
```

Inspection returns the key, allowed origins, active state, creation time and last
use. Origins replace the full allowlist; URLs are normalized to origins and
deduplicated by the platform. An App ID opens rooms only on the origins in this
list: a new game's list is empty, and `--clear` empties it again, so until you add
your site no room opens there. Regeneration breaks
deployed games using the previous key and refuses without `--yes`.
Slug availability returns `{ "available": true | false }`; omit `--game` for a
new game, or supply an owned slug or ID to exclude that game when renaming.
These commands call the hosted platform; they do not publish or deploy a game.

## Keeping local setting defaults

```bash
airjam game settings keep --set ballSpeed=400 --dir ./pong --json
```

Repeat `--set name=value` to keep several settings together. Values are parsed
using each declared kind. This rewrites only the `default:` literals in the
`defineAirJamSettings` selected by `src/airjam.config.ts`, preserving comments
and formatting. The game must have its own `typescript` dependency. The JSON
result contains `file` and `kept: [{ key, from, to }]`; equal values are reported
unchanged and write nothing. Unknown keys, invalid values and ambiguous or
computed defaults fail with an `AJ_*` refusal before any source is written.

## Moving a game to a new Air Jam release

```bash
airjam migrate --dir ./my-game --from 0.9.3
```

Each breaking Air Jam release ships migrations for the API it changed, and this
command runs those between `--from` and the CLI's own version. Without `--from`
it checks every migration up to this release; each one changes only code still
in its old shape, so the order you install and migrate in does not matter. It
edits source in place, preserving formatting, and raises `@air-jam/*` version
ranges in `package.json`; exact pins and `file:` or `workspace:` specifiers are
reported for you to change. The game must have its own `typescript` dependency.

Where a change needs a judgment about how the game should behave, migrate never
guesses: it names each place as a decision with the section of
[Migrating Legacy Games](https://airjam.io/docs/getting-started/migrating-legacy-games)
that explains it, and exits non-zero. `--dry-run` reports without writing.
`--json` prints `{ from, to, applied, decisions, notes, dependencies }`, where a
decision has `migration`, `file`, `line`, `column`, `message` and `guide`.

## License

FSL-1.1-MIT with the
[Air Jam Game Exception](https://github.com/vucinatim/air-jam/blob/d7c62e673c1bad05661dd3f6078cd2be4ac8fb91/LICENSE.md#air-jam-game-exception):
you may create games with Air Jam and sell them, commercially included; you may
not offer it as a competing engine, game-creation platform or game hosting
service. Each version becomes MIT two years after its release. See `LICENSE.md`.
