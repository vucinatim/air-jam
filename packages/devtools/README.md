# Air Jam Devtools

The Node authoring and evaluation toolchain shared by Air Jam CLI, MCP and
Studio consumers. Games use `@air-jam/sdk`; tools use the explicit devtools
module that owns their operation. There is no catch-all root import.

## Entry points

| Import suffix         | Responsibility                                                    |
| --------------------- | ----------------------------------------------------------------- |
| `package-manager`     | Resolve the caller's pnpm executable for child processes          |
| `context`             | Discover and inspect a game or declared workspace                 |
| `games`               | Inspect games and their available capabilities                    |
| `dev`                 | Start, inspect, reset and stop managed development                |
| `live-dev`            | Record this project's dev processes and check its ports           |
| `logs`                | Read the unified development log stream                           |
| `controller`          | Connect virtual controllers, send input and inspect runtime state |
| `agent`               | Inspect semantic game contracts and invoke actions                |
| `game-session`        | Own a complete semantic playtest session                          |
| `game-session-broker` | Broker sessions for tool hosts                                    |
| `visual`              | List scenarios and capture game visuals                           |
| `harness/visual`      | Define and run visual or prefab capture harnesses                 |
| `quality`             | Run project quality gates and complete evaluations                |
| `mcp-config`          | Inspect, write and repair project MCP configuration               |
| `platform-auth`       | Authenticate optional hosted operations                           |
| `platform-games`      | Manage optional hosted game metadata                              |
| `platform-game-media` | Manage optional hosted game media                                 |
| `release`             | Prepare and operate optional hosted releases                      |
| `rooms-check`         | Run the room acceptance scenarios against any rooms origin        |

Functions and their public option/result types share an entry point:

```ts
import { startDev, type StartDevOptions } from "@air-jam/devtools/dev";

const options: StartDevOptions = { cwd: process.cwd(), mode: "standalone-dev" };
const development = await startDev(options);
```

CLI and MCP are the normal human/agent front doors. Import these modules when
embedding the same operations in another tool host. Packaged executable helpers
are implementation details used by that version of devtools, not independent
public entry points.

## Workspace and package contracts

Ordinary game projects need no workspace declaration. A workspace owns its
entrypoint and supported modes through the
[workspace runtime contract](../../docs/contracts/workspace-runtime-contract.md),
not through a guessed repository layout or a root SDK dependency.

All six Air Jam packages release together. Upgrade the coordinated family
together; documented module exports and their types follow the
[public support contract](../../docs/contracts/public-package-support-contract.md).
Hosted clients are optional: local development, inspection and evaluation do
not require an Air Jam platform account.

`resolvePnpmExecutable` from `@air-jam/devtools/package-manager` resolves pnpm
from the caller's PATH before launching child processes, including dev, topology
and server commands. The executable is passed by absolute path
so Windows package-manager shims locate their own installation even when the
game uses a different working directory. Custom dev and topology scripts still
run through pnpm.

## Dependency installation

`installDependencies` from `@air-jam/devtools/dependencies` installs with frozen
lockfiles and independent package copies by default. Its `packageImportMethod`
option accepts `"copy"` (default) or `"clone-or-copy"`, passed directly to pnpm.
Use `clone-or-copy` for copy-on-write clones on supporting filesystems such as
APFS, with pnpm copying elsewhere:

```ts
import { installDependencies } from "@air-jam/devtools/dependencies";

await installDependencies(projectDirectory, {
  packageImportMethod: "clone-or-copy",
});
```

An install may take as long as it needs while anything moves, down to the bytes
of one download, and ends with an error once nothing has for two minutes. A
failed install leaves its unfinished `node_modules` for you to continue or
remove. `onProgress` receives
`{ packages, ready }` as it moves. Wait for the call instead of adding a
deadline; `signal` is for cancelling.

The returned observation reports actual import methods (`copy` or `clone`).
Hardlinks remain rejected because workspace writes must not mutate the store.

## Owned process lifetime

Owned runtimes and policy/evaluator helpers enter a process scope before loading
game profiles or opening browser pages. One guardian per tool process owns their
cleanup. POSIX uses marked process groups, inherited ownership and creation
identities; its recovery records live under `.airjam/devtools/process-scopes`.
Windows uses verified kernel jobs with kill-on-close and no breakaway. It requires
PowerShell 7.4+ (`pwsh`), which most Windows desktops do not include by default;
install it with `winget install Microsoft.PowerShell`. Its packaged job helper
compiles in memory. Blocked initialization fails admission without weakening the
machine's policy; unrelated commands do not require the guardian.
Sanitized Node helper environments preserve the parent's `ELECTRON_RUN_AS_NODE`
when set, so an embedded Electron executable continues running as Node.
Set `NODE_DEBUG=airjam-process-scope` to inspect Windows guardian startup phases.
Failures include bounded startup diagnostics without requiring debug logging.

Guardian preparation has a separate ceiling: 30 seconds on Windows, 10 seconds
on POSIX. Four fresh Windows runner measurements took 3.65–4.38 seconds; an
earlier cold compilation was cut off at 7.5 seconds, so its full duration is
unknown. The Windows ceiling leaves room for first-use compilation rather than
changing gameplay or input deadlines. Run cancellation interrupts its wait;
preparation remains part of end-to-end operation time. One monotonic deadline
owns readiness across the broker and helper, with a margin for reporting errors.
`NODE_DEBUG=airjam-process-scope` records preparation duration and helper stages.

Maintainers can measure first-use startup on fresh Windows runners with
`gh workflow run public-install-matrix.yml --ref <branch> -f windows_startup_diagnostics=true`.
That diagnostic uses a 120-second measurement ceiling, then checks normal process
ownership and policy deadlines. The measured probe alone does not qualify normal
admission; the full package matrix remains the delivery gate.

Closing a direct child is insufficient. Stop and unexpected root exit close the
scope and require a bounded cleanup receipt. A lost broker triggers the same
cleanup through the guardian. Unconfirmed cleanup refuses further admission;
Studio can preserve the draft and recycle game compute. Other scopes remain
independent. These mechanisms manage trusted process lifetimes; the container or
VM remains the boundary for hostile game code and filesystem access.

## License

FSL-1.1-MIT with the
[Air Jam Game Exception](https://github.com/vucinatim/air-jam/blob/d7c62e673c1bad05661dd3f6078cd2be4ac8fb91/LICENSE.md#air-jam-game-exception):
you may create games with Air Jam and sell them, commercially included; you may
not offer it as a competing engine, game-creation platform or game hosting
service. Each version becomes MIT two years after its release. See `LICENSE.md`.
