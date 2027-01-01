# Agent Session Contract

Last updated: 2026-10-17
Status: current contract

Related docs:

1. [../vision.md](../vision.md)
2. [../architecture/agent-tooling-architecture.md](../architecture/agent-tooling-architecture.md)
3. [../capability-inventory.md](../capability-inventory.md)

## Purpose

This document defines the preferred machine-control contract for game execution
inside Air Jam.

## Core Position

The canonical agent-control path is semantic game-session control, not raw DOM
automation.

That means tools should prefer:

1. open a game session
2. send semantic controller input
3. read session state
4. invoke host or game actions
5. close the session

## Canonical Operations

The session contract should support:

1. session open
2. session input
3. session read
4. action invoke
5. session close
6. owned host/controller visual capture
7. fresh read-only semantic/runtime observation with explicit visual coverage

## What This Contract Is For

Use it for:

1. gameplay assertions
2. deterministic setup and teardown
3. match flow testing
4. score/state inspection
5. semantic control by agents

## What It Is Not For

Do not treat it as:

1. a replacement for visible browser proof
2. a direct substitute for release/media flows
3. a generic arbitrary runtime shell

Browser surfaces still matter for:

1. visible UI proof
2. layout validation
3. public-surface trust checks

## Boundary Rule

### Session owner and project scope

Ordinary SDK, MCP and CLI session operations use one detached broker per project
root. Sessions outlive their client/tool process and reconnect by UUID within
that project. Every session operation accepts `cwd` (CLI `--dir`); pass the
original project explicitly when the caller runs elsewhere. Lookups never search
other projects. Summaries include `ownerInstanceId`; a restarted owner cannot
resume its predecessor's browser or session IDs.

The broker validates the shared operation schemas, binds only loopback, protects
its owner record with file mode 0600 and authenticates every request against its
instance and secret. Exclusive creation admits only one owner. Shutdown rejects
new work, drains in-progress opens and disconnects their late controllers.
Fifteen minutes without a session operation expires that session; one hour is
the maximum session lifetime. An empty owner exits after five minutes. A run still
being admitted, sealed, played or torn down is work, however long it takes;
the five minutes count from when it ends.

`airjam session status`, `airjam status`, `airjam session stop` and `airjam reset
local` expose owner inspection and cleanup. Discovery never automatically deletes
an unhealthy owner's record. Explicit stop removes a stale record only after
establishing that its recorded process is gone; an alive unresponsive process
must be stopped before repair. This prevents competing recoveries from deleting a
new owner's discovery. Sessions do not survive owner/container loss.

The visual scenario harness instantiates the same internal runtime around its
own browser surface. Its sessions remain local to that explicit harness owner;
browser handles are never serialized into an ordinary session request.

### Player participation and host ownership

A room code or controller join URL grants participation, not ownership of the
host. Explicit attachments retain ordinary player inputs and raw controller
state/action tools. Semantic interpretation requires an owned host; it never
loads local source to interpret another browser's deployment. Session open
reports `semanticAccess: participant-only`, no semantic actions; semantic reads
and invocations reject with `contract_runtime_not_owned`. Omit the explicit room
or join URL to open a separate owned test host. No action uses a fabricated host
identity.

An implicit game session acquires a browser host it actually owns rather than
assuming a discovered local room belongs to it. Host actions travel through
the existing private runtime-owner IPC to that game's browser realm. The SDK's
`@air-jam/sdk/runtime-control` contract exposes a callable
`window[AIR_JAM_RUNTIME_CONTROL_KEY].invoke({ roomId, storeDomain, actionName,
payload })` for live host stores. It calls the normal local action dispatcher,
preserving host context, action listeners, acknowledgements and replication.
It is separate from the JSON inspection snapshot, not a network endpoint,
arbitrary evaluation API, or cross-origin message bridge.

Room/domain ownership and runtime readiness are checked at invocation. Missing,
ambiguous, stale, or unmounted bindings reject. An embedded game can control its
own game store, not the Arcade shell; the harness never substitutes the shell
when its owned game frame is missing. Closing a session disposes only the
runtime that session owns. Attaching to someone else's room never starts,
replaces, or stops their host.

Phone reconnect authority is independent: the controller creates a private resume
secret with `crypto.getRandomValues` (256 bits) and persists it with its room-scoped
controller binding before sending its first join. The server adopts that secret
only when creating a seat; every join naming an existing seat must prove the same
secret, including same-socket joins. Public controller/device IDs are hints, not
credentials. A provider remount reuses the binding even if its first acknowledgement
was lost, or if its first join never reached the server. Stopping a runtime releases
its listeners; only explicit, acknowledged leave retires its seat.
The secret travels only in the private join request and local binding storage,
never acknowledgements, public presence, game-frame welcome messages, inspection
snapshots, room URLs, or logs. Ordinary room-code joining and
cooperative player controls need no new human approval.

The session contract should stay above the raw transport layer.

Agents should not need to know:

1. socket wire details
2. iframe bridge details
3. room epoch plumbing

They should be able to reason in terms of:

1. session
2. player input
3. host/game action
4. readable state

## Bounded participant control

`controlGameSessionParticipant` / `airjam.control_game_session_participant` and
`airjam session control <id> --command <json>` share one guarded participant
path. The command supplies `expected` (the complete fresh observation identity),
`lease: { id, sequence }` and `operation`. Operations are `release`, `input`
(with a game-schema payload and `ttlMs` from 50 to 2000), or `action` (a discovered
semantic `actionId` and optional semantic `input`). The session derives the room
and controller from its authenticated connection. It never accepts an actor or
raw store action on this path.

Input and action operations also require `deadlineMs`, expressed in the observed
host document's monotonic clock. Compute it from
`observation.clock.startedAtMs + maximumDecisionAgeMs`, with a maximum age of
2000 ms. Never substitute the caller's clock: a browser and a container have
different clock origins. The host refuses an expired admission (`stale_decision`)
or a deadline more than 2000 ms ahead (`invalid_deadline`) before mutation.
Input TTL begins only on admission and independently bounds how long movement
can remain held. Receipt replay happens before age validation and never renews
input. Release needs no age deadline, so cleanup remains possible after expiry.

`controller:leasedControl` / `server:leasedControl` is an additive acknowledged
transport; older servers/hosts cannot strip fields and forward ordinary input.
Observation advertises `participantControl.input` and/or `.actions` only when
the actual host supports them. A release probe establishes the controller's
lease, including for action-only games. Missing support is explicit; no fallback
to ordinary input or local-source interpretation is allowed.

The actual host checks document, room, contract, store runtime, render surface
and participant receiver generation
before routing a command. It resolves semantic actions through its cached
contract evaluator, refuses host/internal actions and uses the same controller
actor dispatcher as ordinary taps. One lease ID owns a controller's lifetime;
input, actions and release share a strictly ordered sequence. Other players
retain their own ordinary controls. Unleased writes for a leased agent are refused.

An `applied` receipt means buffered input, cleared input, or dispatched action;
it does not prove simulation or rendering. Game action acceptance/rejection is
reported separately inside the action receipt. A missing/malformed reply is
`unconfirmed`, never a claim of no effect. Retrying the identical latest envelope
returns its cached receipt with `replayed: true` and never repeats the effect.
Reusing a sequence for a different envelope is rejected; older sequences are
stale. The cache is document-local, not an exactly-once guarantee across a crash.

Input expires on the host's next input read using its own monotonic clock. Release,
final controller leave and runtime replacement clear every held/pulse/buffered
value. A discrete action and a replay never renew movement's deadline. Runtime
replacement invalidates old command identities. A disconnected or stalled writer
therefore cannot leave movement held indefinitely. Final disconnect reports
whether the server acknowledged leaving, rejected it, or left its outcome
unconfirmed; closing the socket alone is not proof of player removal.

Ordinary low-level controller input/action APIs remain for existing manual tools.
A policy uses the leased path throughout its player lifetime and closes that
player when finished. The broker's session idle/hard limits do not replace the
short host-side input deadline.

## Bounded policy runs

Portable run schemas and types live in `@air-jam/devtools/game-runs`.
Workers and browser clients can import those contracts without loading Node
execution, filesystem or browser-owner code. Runtime operations remain in
`@air-jam/devtools/game-session`; profile authoring stays in `./testing`.

`airjam session run profiles|start|read|wait|list|stop` and the corresponding MCP
`list_game_test_profiles`, `start_game_run`, `read_game_run`, `wait_game_run`, `list_game_runs`
and `stop_game_run` operations share the existing project broker. The initial
owned-run target opens its own fresh dedicated session. It never converts a
manual session or attaches to the creator's room. Read/observe remain available;
interactive input/action/control and generic session closure are refused with
`session_owned_by_run`. Only explicit run control or internal lease cleanup can
end its session; a read-only embedding cannot bypass run authority by closing it.

The `headless` target (`--headless`) plays in a room with no page. Its own
process runs the Air Jam relay on a loopback port and the game's host core,
built by the game's app (`airjam.createHostRuntime`) so its stores and host
share one SDK. Players join over that relay as in an owned run. The room's
clock is game time: the run advances the game's simulation by each decision
interval instead of waiting, and input leases, command deadlines and the play
budget run on that clock. The run's seed also seeds the simulation, so a seed
and a profile replay the same game. A headless run captures no images and
cannot be watched.

`wait` returns when final evidence and cleanup finish, or after its bounded
timeout (default 25 seconds, maximum 30 seconds). A timeout returns the current
record; disconnecting only cancels that waiter. It never stops the run. `read`
and `wait` can read a complete, correctly addressed terminal record from disk
after the broker exits, without starting another owner. An unfinished record
cannot be interpreted as a completed trial while its owner is unavailable.

`airjam session run stop-all` stops active runs in the project and confirms their
cleanup without stopping unrelated manual sessions or starting an absent broker.
An embedding application that owns the game room can use
`airjam-mcp --embedded-room` (or the matching server option). MCP then omits
every tool that would start a development server, game host, session or run of
its own, including run start, stop and steering, while retaining inspection,
logs, profile discovery, run reads and waits. The embedding application admits
runs into its room; direct CLI experiments remain local scratch and are stopped
at source boundaries.

`airjam session run cancel <run-id>` fences an uncertain admission. If the run
exists it follows normal Stop; otherwise it reserves that ID without starting a
game, so a delayed start cannot create an unsupervised player. The result is
`{runId, ownerInstanceId, fenced: true, record}`, with `record: null` when no run started. The owner identifies the broker that performed the fence, even when the record belongs to a lost earlier owner. Cancelling
is an explicit write and may establish an inert project broker; reads never do.

A request has `kind: "test"` (also the default for existing callers) or
`kind: "play"`. Test requests retain their profile, evaluator, budgets and verdict.
A play request requires the creator's `current` room and the game's
`defineAirJamTesting.player`; a missing player contract is a plain admission error.
It accepts one optional `intent` and supplies one seat (`player`, label `Player`),
player-scoped observation and controls, no images, a 100 ms cadence, a 1200 ms
decision deadline and a 1500 ms input lifetime. These match the existing profile
defaults. It creates only the generic model policy, performs no setup or reset,
and has no profile, evaluator, decision-count budget or verdict. Stop, room
revocation and the ten-minute wall-clock safety deadline end play; execution
errors still trigger cleanup. Play releases input and disconnects before stopping
the policy helper; final settling, evaluation, images and input-log capture belong
only to tests. Its record retains the terminal reason, decisions, steering and
disconnection receipts. The CLI selects this path with
`airjam session run start --kind play --current --run-id <uuid> --intent "Defend"`;
MCP `start_game_run` accepts the same kind and intent.

The caller supplies a stable UUID `runId`. An identical retry returns the same
admission, a changed request conflicts, and a retained run ID from a previous
owner cannot start another trial. Owned browser tests require a standalone game
with its own `pnpm-lock.yaml`. Admission refuses a workspace game immediately.
Create a standalone copy from the template outside the workspace, install with
pnpm, and start the test there. A local scaffold from exact tarballs keeps the
package archives beside the lockfile so the sealed copy can install the same
bytes. A manifest is persisted before asynchronous startup. Tests have up to ten
minutes to start. Their requested play-time budget (also at most ten minutes)
begins after startup. Decision-count budgets
are explicit; an incomplete budget exit is inconclusive, never a passed test.
Startup completion events identify game resolution, build sealing or reuse (owned
targets), evaluator startup (tests), policy preparation and session opening. If
the startup deadline expires, the existing `budget` end names the unfinished
step; parallel policy and session startup can leave more than one step pending.

The trace has a 16 MiB byte allowance, with space reserved for teardown events.
Exhaustion stops the run as `trace_budget` and records truncation; it cannot
produce a pass. Journal failures cannot prevent participant or host cleanup.
The terminal record binds the original trace path, SHA-256 and byte count, as
well as the final observation digest. A later artifact copy verifies those
receipts rather than trusting files after the live checkout changes.

Games declare `testing: "./testing/profiles.ts"` in their Air Jam config. That
module exports `testProfiles = defineAirJamTestProfiles({...})` from
`@air-jam/devtools/testing`. It is loaded only in the contained devtools policy
process, not imported into the game browser bundle. Each scenario declares its
seats, allowed play actions, explicit host/participant setup, observation scope,
timings, and named code/random/model policies. Policy factories retain local
state and receive a seeded random function; that seed does not seed game physics
or establish deterministic replay. Policy factories may initialize asynchronously
within the remaining run budget. Preparation is measured separately from each
decision. Evaluator factories and verdicts remain synchronous. Optional bounded
decision diagnostics enter the trace, never the game controls or evaluator.

Participant setup actions rejected as `stale_decision` are retried with a fresh
observation and control sequence within the remaining run time budget. Each
rejection stays in the trace and receipts. Other setup failures stop the run
before gameplay evaluation.

A profile's optional `handBack` steps, shaped like `setup`, return the creator's
room once a test in it ends: after input release, the final evaluation and the
evaluator's stop, and before the run's players disconnect. First-party games
with a lobby return to it from every profile. A stale participant action is
retried twice; other failures are cleanup errors. `cleanup.handBack` records `returned`, `failed`, or
`undeclared` when the profile has none; an empty list declares that the room
needs nothing. Owned and headless rooms close with the run and skip it, as does
a run whose players never attached.

Owned tests pin source, policy and evaluator into one sealed build. One reading
of the game's source decides its build key and what is copied; once the copy is
done, the game must still read the same. A new build is read again only once its build scope has closed, so
that one reading covers installation, compilation and anything they left running;
only then does it become reusable. A reused build is read once before play, since
no game code runs between that reading and play. Every run is read again after play.
A file changed or added while the game is being read and copied still fails the
test as `build_source_changed`, so the copy is always a state the game really had.
An edit after that does no harm: the test plays and records the copy, and
`build.gameChangedSince` in the ended run's record says whether the game's files
have moved on from the ones it tested.
The frozen dependency installer uses independent copies and records PNPM's actual
import method. Installed packages are read in full once, after installation.
Every later reading compares what the file system says about each file (device,
inode, size, modified and change time) with what it said then, and reads the file
again whenever a fact differs or cannot vouch for it: a file written in the same
clock tick as the full reading, a file system whose change time is not real, and
Windows, where every file is read. Any write sets a file's change time to now and
nothing can set it back, so a same-size write with its modified time restored is
still noticed. A copied or restored build folder has new inodes and change times
and is read again. A doubt is settled by reading, never by passing or failing.

Builds whose install inputs are the same share one set of installed packages,
kept under `.airjam/devtools/game-dependencies/` and linked into each build as
`node_modules`. The inputs are `package.json`, `pnpm-lock.yaml`,
`pnpm-workspace.yaml` and `.npmrc`, together with the toolchain identity (Node,
PNPM, platform, project root), `NODE_ENV`, `NODE_OPTIONS` and the settings PNPM
resolves, a creator's own and global ones included. They are asked of the PNPM
version that installs, because a newer one answers for itself; when that version
cannot be asked, nothing kept is reused. Credentials are left out: they decide
only whether PNPM may download. So a changed line or a new session reuses the
packages, and a changed lockfile installs new ones. A build may read any variable
into its bundle, so its own key still counts them all, and these settings too: a new session builds an
unchanged game once more, on the same packages. The shared install runs in its own copy
of the game with a pinned repository of its own, exactly as in a build's copy.
Packages are shared only when the install read nothing else of the game: not when
the project has its own install scripts, workspace members, a pnpmfile, patched
packages, local `file:`/`link:` packages or its own setting for PNPM's side-effects
cache, and not when any install script ran (a script may
depend on the game). Then, or if the shared install fails, the build installs its
own packages in its copy as before. With PNPM's side-effects cache, package
scripts usually run only the first time a store sees them. Tool caches in
`node_modules` (`.cache`, `.vite`, `.vite-temp`) are emptied before each new
build, so no build inherits another's. Kept packages are read before a new build
uses them. Packages that changed are installed afresh, and a kept build that
changed, or whose packages changed, is built afresh: never trusted, and never a
reason to fail the test. The build log says so, and why a build installed alone. A change made during a test is
still reported by that test. Source, installed graph, distribution and toolchain
identities are verified on cache reuse. The local cache retains at most three
builds and 2 GiB of logical file bytes, evicting oldest entries. Shared packages
count once and leave with the last kept build that uses them. A failed or stopped
build leaves its packages for the next try, which removes every other unused set
before installing, so at most one ever waits outside that limit. Each run retains its
original source archive (at most 16 MiB compressed) and build receipt. The
archive carries `.airjam-source.json`, the full source tree manifest whose
per-file digests reproduce the source hash; large static assets (models, audio,
video, images and fonts of 256 KiB or more) are recorded there by size and
digest instead of being copied, so asset-heavy games fit while staying pinned.
A game's identity is its source without Git's bookkeeping: `.git` is left out
wherever it appears (`SOURCE_IDENTITY_PROGRAM` in `@air-jam/devtools/source-tree`
answers "is this still the same game?"; `SOURCE_TREE_PROGRAM` still answers "is
there something new to save?" and still counts history). So `git status` or a
commit during a test does no harm, and a commit alone reuses the build. The sealed
copy gets a Git repository of its own, never a copy of the creator's: it borrows
the creator's objects read-only and is pinned to the commit and tags checked out
when the copy was made, so a build asking Git for a version gets the game's answer,
while anything that writes (an install script setting a hook path) writes only to
the copy. The creator's Git configuration, remotes included, is not in it. The commit is not part of the identity, so a build reused after a commit
keeps the version it was built with. A game whose repository has no commit gets an empty one, and a game without Git gets none. Variables that point Git elsewhere (`GIT_DIR`,
`GIT_WORK_TREE` and the like) are removed for the install and build.
Files that can hold secrets (`.env` and its variants
except `.env.example`, `.npmrc`, key files) and whatever the game's own
`.gitignore` ignores are left out the same way: named and pinned by digest, their
contents never copied. `AIRJAM-LEFT-OUT.txt` in the archive lists what is missing
and why. The archive therefore proves exactly which files were tested; it is not
a full backup, and omitted files are restored from the source revision. A digest
can confirm a guess, so it hides a real API key but not a short password.
The local cache keeps the complete pinned source, environment files included,
because the build reads them and every reuse verifies the whole tree against its
source hash. It is a verified project-local cache, not cross-tenant storage or
protection from hostile code in the same container. `.airjam/artifacts` and `.airjam/devtools` ignore themselves in Git,
and `airjam dev` refuses to serve anything under `.airjam`. Vite serves its public
folder whole, so `airjam dev` does not start with one that overlaps `.airjam`.

A session owner outlives the client that started it, and an update of the game's
packages. Its health reports an `ownerRevision`; an updated client gives an owner
of another revision no new work and fails with `owner_outdated`, which names the
command that stops it. The client never stops it unasked: another client could be
using it. Left alone, it exits after five idle minutes. Reading, stopping and
cancelling keep reaching the outdated owner.

A policy can declare an `artifacts` manifest path within pinned source. The
operator provisions its exact files under
`AIRJAM_TEST_ARTIFACTS_DIR/<manifest-sha256>/`. The trusted owner verifies paths,
byte counts and SHA-256 before importing actor code; it rejects symlinks,
unlisted files and workload-writable ancestors. Verification currently requires
a non-root POSIX workload and an independently owned read-only artifact tree.
The manifest is limited to 32 files and 4 GiB, including model sidecars. Only a
declaring policy receives the verified directory and receipt over private IPC.
Model download, conversion and provisioning belong outside the run; ordinary
code/random policies need no model runtime. The harness does not select a hosted
provider, download weights or silently change billing. A manifest's provenance
records operator-supplied source and licensing information, not a legal verdict.

### Decision-model players

A policy may return a question instead of a control: `{ ask: { state, question,
options } }`. Each option carries the plain condition under which it is correct
and an ordinary play control (an input, an action, or a release), so a model can
only choose among controls the game already accepts. Questions accept 1 to 16
options; zero options is invalid. With exactly one option, the trusted run owner
takes its control directly without asking a model or incurring model cost,
even when no model is configured. With multiple options, it puts the question to
the run's typed decision model. It plays the chosen option's control through
the same seat, lease and deadlines as any other decision. The
question shares the policy's `decisionMs` budget. A late, failed or undeclared
answer is a missed decision and releases the seat; a run whose policy offers
multiple options without a configured model ends as an error. There is no fallback policy.

Games describe how they are played with a player contract, written alongside
their profiles by whoever writes the game:
an `AirJamPlayerContract` of `{ brief, turn }`. The brief explains the game to a
reader who has never seen it. `turn({ observation, seatId })` describes the
current state in words and offers that turn's options, or returns `null` when the
seat has nothing to decide. `createAirJamPlayerPolicy(contract)` validates a
contract and turns it into an ordinary profile policy; the brief leads every
question, so a turn describes at most 30 state lines, leaving room for a goal
line once the seat is steered. Describe what a player perceives, not the
answer: a turn computed from hidden state the player cannot see measures the
contract, not the model. A game that needs control faster than a model answers
(steering a ship, for example) adds `act: { rethinkMs, create }`. `create` runs
once per seat and returns its `control`; between questions the seat keeps acting
on the model's last choice at the run's step rate for `rethinkMs` after the answer
arrives, and is asked again sooner when its goal changes or that choice is no
longer offered. A missed answer leaves nothing to act on, so the seat asks again. Every policy step carries the seat's latest model
`answer` for this purpose. `pnpm guard:canonical` requires every first-party game to offer
a decision-model player this way; Last Band Standing is pending until a text model can receive its audio clue. Decision models choose the option whose `when` matches
the state, so write each `when` against what the seat is aiming for ("the height
I am aiming for is above my paddle") and let the brief name the default aim
("unless you have been given another goal, aim at the ball"). A `when` that
computes the answer from the state alone leaves a seat's intent nothing to
change.

The model is configured only for the run owner, through
`AIRJAM_DECISIONS_ENDPOINT`, `AIRJAM_DECISIONS_MODEL` and optional
`AIRJAM_DECISIONS_TOKEN`, using the Decisions API shape that typed decision
models share (OpenRouter's, which serves Jev). The run owner removes these
variables from its own environment when it starts, so policy and evaluator
processes, game builds and every other process it spawns never receive the
endpoint or its credential. Set them only for the process that starts the run
owner, never in a shell that also runs `pnpm run dev`, because the dev server
executes game code. The run record names the `decisionModel` a run asked. The
trace records each answer's choice, control, confidence and duration, and each missed
decision's reason; a run ended by repeated misses names the last reason.
An automatic answer has confidence 1, duration 0 and the note
`Only option; no model asked.`; confidence 1 denotes a forced choice here,
not a model judgment. The policy receives its choice and confidence on the next
step in the same shape as a model answer.

### Seat intent and steering

A run may start with an intent per seat (`intents: { [seatId]: text }`, CLI
`--intent <seat=text>`): plain words a decision-model policy reads right after
the brief, such as "play cautiously" or "try to break the scoring". Policies
receive the seat's current intent in every step. `airjam session run steer
<run-id> --seat <id> --intent <text>|--clear` and MCP `airjam.steer_game_run`
change it while the run is active. Steering never sends a control: the policy
still decides, through the same seat, lease and deadlines. Every change is
recorded on the run's `steering` log with its time and source (`creator`,
`agent` or `operator`), at most 64 per run, and in the trace. Under
`--embedded-room` steering belongs to the embedding application, like start
and stop. Write an intent in the terms the game's turns already use: a fast decision
model follows "aim your paddle's centre at y=60" but cannot reliably turn "stay
near the top" into a height. Translating strategy into such goals is the
steering reasoner's job, and a run of low-confidence answers after a change
usually means the goal was too vague.

Each seat's record also summarizes how a decision model played it: questions
asked, answered and missed, the choices it made, answers below 0.6 confidence,
and stretches of three or more such answers in a row. `asked`, `answered` and
`choices` include automatic answers; the optional `automatic` count identifies
that subset, which makes no model calls and does not affect model-confidence
statistics. Older records omit `automatic`. Reading a run while it
plays returns the live summary; the final record is the digest. Records also carry
`hostPace`: the host's frames per second and simulation speed during play (1 =
real time), from the slowest fixed-step loop on the page. A passed browser test
reports this speed beside the score when measured. Its seats make decisions in
real time, so a score from slower play does not describe the same timing a
player would meet. A passed test also explains any missing clip. A clip rendered
from saved inputs identifies itself as a replay and reports the live pace when
measured.
Sustained low confidence is a signal that the brief or the game may be unclear
to a newcomer, not a measure of fun.

Each scenario also declares one synchronous evaluator and its named numeric metrics.
Policies return controls or questions, never a verdict. The evaluator
runs in a separate child through the same bounded, correlated profile IPC
transport. A stalled actor cannot block judging or final evaluation. Stdout is
bounded diagnostic output. Provider/native inference credentials are excluded
from both child environments.

The primary controller is the first seat. Extra seats are ordinary player sockets
in the same room, without extra game sessions or hosts. Each has a pinned player
identity, its own input lease/sequence and its own seeded random stream. The
parent alone owns connections, effects and deadlines. Decisions run round-robin
with one pending actor request; late replies are discarded and missed/blocked
opportunities release that seat. Three consecutive missed opportunities end the
run. Three expired effect admissions end with `decision_latency`.

One indexed journal records each logical effect, including its phase, seat,
lease sequence, attempts and actual acknowledgement. An uncertain control is
retried once with the identical envelope, without renewing movement; after abort,
only release may retry. Late policy answers cannot send controls. Each child
receives new receipts exactly once when its request is dispatched, even if its
response later times out. Policies receive their own seat's receipts; the judge
receives all seats. The harness rejects receipt gaps, duplicates and oversized
batches. Authored code need not deduplicate. Freeze the receipt boundary before
observing so a judge never compares a future effect with older state.

Stop, completion, time budget, expiry and owner shutdown use one idempotent
termination path. It gates decisions, drains effects and releases all seats.
Tests stop the actor first, wait for bounded host advancement, and collect final
evidence and judging before player leave. Extras leave before the primary host closes.
A final failed verdict overrides an earlier pass. Passing requires actual play
effects from every seat, a completed run, matching final identity/evidence and a
final passed verdict. Stop/budget cannot become a late pass. A failed normal
close escalates only the affected socket/runtime and preserves uncertain server
receipts. Failed local participant teardown keeps the owner busy instead of
admitting another run over leaked resources. Scenario assertions are authored
test logic, not an adversarial fairness guarantee.

Failed expiry cleanup appears in owner health and cannot drain unrelated sessions.
Missing pixels/capture failures and
uncertain releases/leaves remain explicit. Artifacts live under
`.airjam/artifacts/runs/<runId>/`: `record.json`, `trace.ndjson`, `policy.log`, `evaluator.log`
and, when available, a digest-bound `final-observation.json`. The owner caches
32 recent ended records; older records remain readable from disk without a
lifetime run quota. A previous owner's unfinished record is reported as
`owner_lost`, never resumed or rewritten. These artifacts
describe actual runtime evidence; authored assertions are not an independent
anti-cheat oracle. Multi-seat ownership, current-room delegation, pinned-build
formal testing and live watch share this owner.

Each run inspects its game once and reuses that inspection during participant
attachment. Complete explicit controller targets skip topology discovery. Fresh
policy preparation and attachment run concurrently, without cross-run helpers or
caches. Records expose ISO timestamps `rosterJoinedAt` (roster confirmation),
`playStartedAt` (play begins, after setup), `stopRequestedAt` (owner receipt),
`abortedAt` (play ends), `lastInputAt` (last non-release control sent) and
`releaseAcknowledgedAt` (cleanup release applied). These separate join and stop
latency from helper shutdown, and `playStartedAt` to `abortedAt` is how long the
run played; embedding applications record their
own stop receipt before forwarding cancellation.

A `current` run plays in a room another editor hosts. Its attachment carries
one controller identity per seat, issued by that editor, and an endpoint that
forwards host agent requests to its host. The run reads state, runs host setup
and observes through that endpoint, and its seats join as ordinary controllers
beside any people already playing. A profile needing more seats than the
attachment issued is refused. Profiles do not declare targets: whether a test
may use someone's room is that room owner's decision, not the game's.

HTTP 401/403/409 refusals from the current-room host retain `runtime_replaced`
and use the editor's JSON `error` text (at most 300 characters). Missing, invalid
or oversized refusal bodies fall back to the generic room-grant message.
HTTP 410 means the grant was deliberately revoked: the owner records its receipt
in `stopRequestedAt` and ends as `stopped`, even before a later cancel command.
The editor preserves the first refusal, so a real runtime replacement stays one.

## Live owned-run viewing

`watchGameRun(request, onEvent, signal)` and
`airjam session run watch <run-id> --surface host|controller:<seat-id>` expose
protocol-5 live viewing. The CLI writes bounded NDJSON. `ready` identifies the
run, exact surface and JPEG dimensions; `frame` carries an increasing sequence,
producer capture timestamp and base64 JPEG; `heartbeat` carries producer time
and its latest capture sequence, including when the screen is static. A failed
producer emits `error` and exits nonzero. Clean EOF means the run ended or the
viewer disconnected. A viewer does not extend the run's lifetime.

The host uses the already-owned Chrome page. A controller uses the same read-only
observation bridge as captures, bound to that seat's actual controller. Neither
adds a participant or creates another room. Mirror state reads are answered from
the existing controller's cached replication; they do not request extra host syncs.
An unknown seat, current-room target or stopping run is refused. There is one
producer per surface and at most two per run; a consumer fans out shared viewers.

Capture acknowledgements pace Chrome to at most 15 frames per second with the
actual viewport's longest edge capped at 1280 pixels. Each IPC or writable hop retains only the latest frame under
pressure. These limits describe capture and transport, not measured Mac latency.
Heartbeats begin after the first real frame; an unavailable initial capture fails
explicitly. Disconnect stops only the viewer, while Stop closes viewing before
runtime teardown. Original gameplay continues independently of a failed viewer.

`watched: true` and diagnostic `watch_started`, `watch_failed` and `watch_stopped`
trace events identify capture overhead. Diagnostic watch events cannot exhaust
the gameplay trace allowance or alter an otherwise passing verdict. Actual process
closure remains part of the run's authoritative cleanup proof. Broker health
reports its protocol version; updated tools refuse a stale detached owner until
it is explicitly stopped.

## Design Rule

If a future tool surface makes agent control depend more on browser event
synthesis than on semantic session operations, that is a regression in the Air
Jam control model.

## Owned visual capture

### Fresh runtime observation

`observeGameSession` / `airjam.observe_game_session` use the existing owned
runtime-control channel. The SDK's `agent({ operation: "observe", ... })`
projects the same live semantic contract used by reads. A game declares what
agents see of its simulation with the simulation's `observe(sim, context)`,
which receives the requested player/diagnostic scope and controller identity;
the host runtime publishes it with the clock's tick, with or without a page.
A supporting browser captures the visible host stage automatically, including
HTML lobbies and nested canvases. `useHostAgentCapture(capture)` optionally provides
a sharper game-rendered image, preferred whenever its draw callback returns true.
When the hook is absent or its surface is unavailable, the native stage is the
capture source. A game without a
simulation has no host-local state to show beyond its stores, which the
contract's snapshot already projects. This is a declared view of game-authored data, not an adversarial
guarantee of human-equivalent information. Raw stores and callable host actions
are not returned by observation.

Host presentation samples (`host.before` / `host.after`) include an optional
`fault`, null on a healthy host. An exception in the SDK-driven simulation frame
or its render listeners stops that loop and retains one `{ name, message, source,
stack }` fault for the runtime's lifetime. Source is the first identifiable stack
frame outside SDK/vendor code (`{ file, line, column }`), or null; stack text is
bounded to 8,192 characters. The runtime emits one error event,
`runtime.host.frame_fault`, through the dev browser log sink, with the location
in its message and the structured fault in its data. It does not retry the frame
or emit a second unhandled window error. When the existing freeze gate fires,
the run stays `host_not_advancing` / `inconclusive`; `end.message` names the
exception and location and `end.hostFault` retains the structured cause. A freeze
without a reported fault keeps the generic reason. Final input-release settling
also retains a newly observed fault in its evidence error and `end.hostFault`,
preserving the existing inconclusive verdict for a failed final capture.

A game that declares its phase with `useHostMatchPhase` adds `host.matchPhase`
(`{ before, after }`, each `lobby`, `countdown`, `playing`, `ended` or null),
absent while it declares none. It sits beside the strict presentation samples, so
readers that predate it still accept the observation and ignore the phase.

`useHostAgentCapture((target, {maxEdge}) => drawAgentCanvas(source, target, {maxEdge}))`
returns `captureFrame()`, which the game calls immediately after rendering its scene
and HUD. The callback draws into the SDK's persistent canvas and returns whether a
surface was available; it does not encode or allocate a replacement canvas. Composite
renderers draw all layers into that same target. `drawAgentCanvas` handles a single
canvas, resizing the target only when its dimensions change. Still observations encode
this canvas at 1280 px / 0.8. Native clip drawing is capped at 30 fps and follows game
rendering so WebGL drawing buffers are read before the browser discards them.
`captureAgentCanvas(source, options)` remains a standalone bounded JPEG utility.
The game hook's coverage is `render-surface`; surrounding HTML is excluded.
The native stage fallback reports `host-document` and includes the visible HTML
and nested canvases. Hosts and opted-in controllers share one HTML-in-Canvas stage
owner. Hosts enable it at mount whenever supported; controllers retain
the URL opt-in described below. Unsupported browsers retain the original DOM and can
still use a game-provided hook. Without either source, capture reports an
unavailable surface. No replacement host or generated image stands in for the
requested game.

### Room timeline and simulation moments

The optional `AirJamSimulation.moment(event): string | null | undefined` names an event
already emitted by a simulation step: for example `"Red scored, 2 to 1"`. Return nothing
for sounds, hits and haptics. The host retains at most 200 moments from this load, each
with its emitting tick and the step's epoch wall time. Air Capture declares match start,
team score (with both scores) and match win. Moments are observation data, never input-log
entries; version-2 logs and replay behavior are unchanged.

The read-only host-agent request `{ operation: "timeline-read", roomId }` returns
`{ operation: "timeline-read", timeline }`. An available timeline has runtime `identity`,
`startedAt` (epoch ms of simulation creation), `stepMs`, oldest-first `entries` and `pace`.
Entry kinds are `join`, `drop`, `leave`, `name`, `state`, `settings` and `moment`, each
with a load-local stable `id`, `tick` and epoch `at`. Controller facts include identity and
player name; only actual name changes are included. Settings include changed `values`
and `previousValues`; state entries mark actual pause/play changes. Controls and store
actions are omitted. The host composes from the existing input log when asked, merging
moments. Room facts carry the epoch wall time they were recorded, even while the
simulation is paused; moments carry the wall time of the step that emitted them.
The host keeps a separate time keyed by input-log entry index only when the recorder
actually appends that entry. These times share the input log's existing bounds and
are never written into its version-2 format or used by replay.

`pace` contains at most 360 five-second samples from the last 30 minutes: epoch `at`,
`fps` (frames / active wall seconds) and `speed` (simulated ms / active wall ms), measured
from the real host clock's existing pace counters. Paused-only windows add no false
slowdown. Without a simulation the timeline explicitly says `status: "unavailable"`,
`reason: "no-simulation"`; a pending loader says `"simulation-loading"`.

### Capturing a mounted controller

An embedder asks any mounted host or controller for a picture with the
`AIRJAM_STAGE_PICTURE` window message. `requestStagePicture(target, origin, options?)`
in `@air-jam/sdk/runtime-inspection` sends a fresh request id and returns a JPEG
Blob and dimensions, or an explicit unavailable reason. The document answers its
configured embed parent in every embedded topology, including hosted releases;
this channel does not depend on preview identity or dev agent availability.
The [runtime inspection contract](./runtime-inspection-contract.md#embedded-stage-pictures)
owns its schemas, parent/origin filtering and deadlines.

A preview controller enables capture with `aj_stage_capture=1`, which
`buildPreviewControllerUrl({ capture: true })` sets. At mount, a supporting
browser wraps it in the native HTML-in-Canvas stage used by hosts. Real phones,
which have no preview parent, retain their original DOM with or without the parameter.
Chrome 157 enables this API by default. Capture paints that controller's visible
page, including canvas pixels, at a maximum edge of 1280 px, then encodes a JPEG
Blob at quality 0.8 in the controller document and closes the bitmap. Unsupported
capture reports `unsupported`; a missing mounted phone must never be replaced
with the host or another controller's picture. There is no DOM snapshot renderer.

The dev-only `AIRJAM_CONTROLLER_AGENT` channel no longer has a standalone
`capture` operation. Its `press` operation still returns a transferable
`ControllerFrameCapture` bitmap with the press result, using the same native
capture function. Its existing ten-second `CONTROLLER_CAPTURE_TIMEOUT_MS`
deadline remains exported in `@air-jam/sdk/runtime-control`; the persisted
`ControllerCapture` format remains a JPEG with `coverage: "controller-view"`
under the `HOST_OBSERVATION_IMAGE_BYTES` budget. Host-agent `observe` likewise
keeps its optional image result and separate three-second observation deadline.

### Clips

Clips use that same capture surface and host-agent channel, without a room grant:
`clip-start {roomId, runtimeId, clipId, frameIntervalMs?, delivery?}` starts in the background;
`clip-read {roomId, clipId, stop, fromFrame, fromChunk?}` stops and reads pages. Stop before
paging to freeze indexes; follow `nextFrame` until null. Capture requests JPEG at
1280 px / 0.92 at the requested interval, with a 100 ms default and a 33 ms floor.
No captures queue. The artifact reports the recording's interval. The retained window is the
last 15 s and 4 MiB decoded image bytes, with at most `ceil(15000 / frameIntervalMs)`
frames (455 at 33 ms, 150 at the default); frames over 160 KiB or
null captures are skipped. Pages contain at most 768 KiB base64 characters.
Four recordings may be retained; each self-stops at ten minutes and stopped
recordings expire after a minute without reads. When full, a new recording
evicts only a stopped, fully delivered retry buffer, choosing the oldest
`max(stopped, lastRead)`. Reading the final page marks a stopped clip delivered;
unfinished transfers are protected from capacity eviction and still expire
after a minute without reads. `clip_busy:` means all four clips are recording
or being delivered and maps to the `busy` not-captured reason. Runtime or surface replacement
releases recordings. Missing captures distinguish busy, unsupported, unavailable,
failed, replaced, unreachable and headless screens. `clipArtifactSchema` from
`@air-jam/sdk/runtime-control` validates `clip.json`; frame offsets and duration
are measured since the original host-clock start, including any dropped prefix.
Stopping trims the retained frames at the frozen stop time before any pages are read.
For owned tests whose built game advertises replay and exposes a simulation
clock, the run owner renders the last 15 seconds of simulated play from the
saved input log after closing the live session. It uses the same pinned build
and publishes the clip only if the replay agrees with the final observation.
The renderer has one minute to finish. New pictures can extend the deadline
to ten seconds after the latest picture, up to two minutes total.
Games without replay and tests in the creator's current room still capture live.
Live capture starts alongside play and begins stopping as soon as play ends.
The clip has an integrity receipt beside the final observation. Clip failure
never changes a gameplay verdict or end reason. Its `clip-failure` trace keeps
the original error message alongside the mapped not-captured reason.

Completed live tests close their clip with the final observation from the same
runtime when it fits the clip image contract. The capture still ends at the end
of play, before the room is handed back. Browser JPEG encoding runs in a worker
when the browser permits it.

On-request Studio clips choose `delivery: "video"` and 33 ms. The SDK records its
persistent canvas through `captureStream(30)` and VP9 `MediaRecorder` at 4 Mbps,
with no per-frame image encoding or transfer on the game thread. A recording that
starts on the native stage keeps that source throughout the clip, driven by its
paint events even in a static HTML lobby. Game-hook recordings continue to follow
the game's render callback. Recording lasts
at most 60 seconds and retains at most 32 MiB of encoded video. While recording,
`video.chunks` is empty. A stopping read waits for the recorder to finish; follow
`video.nextChunk` with `fromChunk` until null to receive bounded base64 pages,
each at most 768 KiB. Each page includes stable MIME type and dimensions. Stop is
idempotent, and replacing the runtime or evicting a delivered clip releases its
stream and bytes. Test-record clips use 100 ms JPEG sampling for live and replay
capture.

Simulated hosts also record their input log from construction, including their
real seed and initial settings. `input-log-read {roomId, runtimeId, cut,
fromEntry}` reads it through this same channel without a room grant. Start
with `cut: null` and `fromEntry: 0`. The response's `page` contains the host
observation `identity`, `header` (`version`, `seed`, `settings`, `stepMs`,
`ticks`, `storeDomain`), `entryCount`, `full`, `entries` and `nextEntry`.
Subsequent requests pass `cut: {ticks: header.ticks, entryCount}` and follow
`nextEntry` until null. Entries, including pending events, keep their indexes
and ticks when flushed. Pages target 512 KiB of serialized entries; an
indivisible entry can exceed that target. A cut remains readable if the
recorder fills during the transfer.

The start is retained, bounded to 30 minutes of played game time and 16 MiB
of entries (each entry's JSON length). Crossing either freezes the recording
at the last whole step, excluding pending events from new reads. `full` is
recorder status outside the unchanged version 2 log. A new game load starts
a new recording under a new runtime identity.

`readHostInputLog(request, expectedIdentity)` from
`@air-jam/sdk/runtime-control` assembles and validates the cut and rejects
changed headers or stalled cursors. It returns `{status: "recorded", log,
full}` or `{status: "not-replayable", reason, message}`. Stable error prefixes
map `replay_unsupported:` to `no-simulation`, `replay_loading:` to `loading`
and `runtime_replaced:` to `runtime-replaced`; transport failures map to
`host-unavailable`. Without a simulation the plain message is "This game has
no simulation, so its matches cannot be replayed; record a clip instead."

`openAirJamReplay` from `@air-jam/sdk/core` opens a paused replay on a fresh
load of the same game. Its `advance({steps})` or `advance({ms})` returns the
current tick, carries fractional milliseconds, clamps at the recorded total
and applies trailing events once at the end. Reopening on a fresh load is the
backward seek path, because stores are module singletons. The existing
`replayAirJamInputLog` still runs to completion. Game code must use seeded
step randomness for exact replay.

Observations identify document, room, contract, store runtime, local surface
and participant receiver registration, plus a sequence, host-clock capture
interval, before/after ticks and store
revisions. Capture and state need not be simultaneous. Replacement during an
asynchronous read rejects the sample. Optional expected identity rejects a
stale target before capture. State projections are bounded to 128 KB each,
images to 640 KB and the complete read to three seconds. Timed-out reads never
retry a game mutation. MCP delivers supported images as native image content
alongside their metadata, rather than bury image bytes in JSON text.

Live receiver metadata includes the core runtime/connection state and, for an
input receiver, its input JSON Schema (at most 32 KB) or an explicit reason the
Zod schema is not representable. This describes the receiver actually sampled;
local source is never substituted for another document's schema. Replacing a
receiver invalidates pending controls even if the semantic contract, store epoch
and renderer remain mounted.

The browser preview answers host agent requests (observe, read, resolve and
host action invocation) from an explicitly configured development embedding
parent. Both parent window and exact origin must match; hosted production
topology does not enable it. One request is outstanding at a time and each
must name the document's own room. It exposes no arbitrary evaluation. The
embedding editor decides which requests to forward; a room code or ordinary
participant attachment does not acquire this delegation.

### Rendered host and controller interfaces

`captureGameSessionVisuals` / `airjam.capture_game_session_visuals` capture the
owned host and the acting controller's real rendered interface. The controller
view observes the existing transport through `@air-jam/sdk/controller-bridge`;
it has no separate room join or network participant. Its harness context is
bound to the owning controller session, room and controller ID. State-sync
reads use its existing replication cache; input, profile changes and other
mutations are rejected. Detaching the capture view leaves the controller connected.
The existing Arcade bridge continues to use its active surface identity and epoch.

Captures report immutable project-relative PNG paths and dimensions. Retaining
those files outside the runtime is the consuming tool host's responsibility.
Game source exports do not automatically include runtime capture directories.
Player avatars show accessible initials when artwork cannot load, including in
contained environments with restricted egress; no broader network access is needed.

## Live contract evaluation

The app's Host registers its agent contract while mounted. One SDK evaluator
owns descriptions, input validation/transformation and state projection; static
source inspection uses that same evaluator in a bounded asynchronous helper.
Live sessions never spawn that helper or import authored source into their broker.

The existing realm-local runtime control exposes `agent` read, resolve and
invoke-host operations. Reads use the owning game's authoritative store bindings,
excluding actions and preserving concrete embedded domains. Participant payloads
travel through the normal controller socket. Host semantic resolution and local
dispatch happen together against the expected contract/store identity. This adds
no network endpoint, guest capability or arbitrary evaluation interface.

Each contract registration has an instance ID; document/room/store epochs identify
the live runtime. Requests validate those identities before dispatch. Before and
after observations with different identities report `contract_changed` or
`runtime_replaced`, not a gameplay diff. Contract failures propagate. Registration
cleanup removes only its own binding; ambiguous owners reject.

Session operations are serialized with bounded deadlines. Separate sessions can
run concurrently. Close cancels active channel waits and rejects queued work.
A timed-out operation makes the session unusable until closed; a mutation is never
automatically retried because it may already have executed in the game. The owned
browser/process is disposed by the existing controller lifecycle.

## Unreleased tooling behavior changes

`@air-jam/devtools` accepts decision questions with 1 to 16 options. A sole
option now runs directly with no model call or cost, rather than failing
validation. Traces retain the choice and control with an explicit only-option
note, and the additive optional seat `answers.automatic` count marks these
answers in run records. `@air-jam/cli` ships matching creator and agent guidance.

Runs accept per-seat `intents`, records carry each seat's `intent`, `answers`
summary and a run `steering` log, `AirJamPolicyStep` carries `intent`, and
`run.steer` / `steerGameRun` / `airjam.steer_game_run` / `session run steer`
change a seat's intent during play.

`AirJamPolicyDecision` gained an `ask` variant for decision-model players, and
`@air-jam/devtools/testing` exports `AirJamPlayerContract`, `AirJamPlayControl`,
`AirJamDecisionQuestion`, `airJamDecisionQuestionSchema` and
`createAirJamPlayerPolicy`. Player contracts may declare `act`, and
decision option names accept any non-empty string. The decision provider maps
them to wire-safe IDs and restores the original name in its answer; wire IDs
are not part of a game's contract. Empty option names are rejected with an
explicit key error.
`AirJamPolicyStep` carries `answer`. Code that reads `decision.control` must handle a
question. Pong, the minimal starter, Code Review and The Office declare player
contracts and offer a `model` policy beside their code policies. Pong gains a
`match` profile against its own bot; Code Review and The Office gain their first
test profiles (`round` against the game's bot, and a solo `shift`) and host
observation surfaces for state that lives only in the host simulation.

`inspectGame` from `@air-jam/devtools/games` exposes the declared contract as
`declaration.agent`, or `null` when none is declared. Owned `game-session`
read/invoke provides live state and actions; declaration inspection describes
the authored contract.
The semantic read's `requestSync` option and CLI `session read --no-sync` option
are removed: semantic state always comes directly from the owned host. Raw
controller snapshot synchronization is unchanged. Consumers must use a matching
candidate SDK/devtools pair; no old-source interpretation fallback remains.
These changes are unpublished and require release notes when the package
candidate is eventually promoted.

The visual harness supplies its already-owned page to an internal runtime
instance. It uses the same evaluator and observations without launching another
host or interpreting source. The harness retains page lifetime ownership; session
close releases its controller. Page injection is absent from the public library,
CLI, MCP and broker JSON interfaces.
