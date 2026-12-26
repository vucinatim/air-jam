# Room Protocol Contract

Last updated: 2026-11-24
Status: the only protocol between Air Jam devices and rooms. The Node room
server serves it for self-hosters, local development and Studio workspaces;
the hosted Arcade serves the same rooms from Durable Objects. The SDK's host
and controller runtimes speak it through room sessions.

Related docs:

1. [Runtime topology](./runtime-topology-contract.md)
2. [Framework paradigm](../framework-paradigm.md)

## Purpose

This is the wire protocol between a game's screen (the host), the players'
phones and the room that joins them, and the rules every room enforces. It is
written for anyone implementing a client or a host in another engine. Three
things in the public packages are its executable form and win over this text:

1. `@air-jam/sdk/room-protocol`: the zod schema of every frame, close codes,
   limits, the state patch and the binary input codec.
2. `packages/sdk/tests/fixtures/room-protocol-golden-frames.json`: the
   canonical encoding of every frame, including binary input as hex.
3. `@air-jam/server/room`: the `Room` every host runs.
4. `@air-jam/sdk/room-session`: the client every SDK runtime uses, which
   owns the client rules below.
5. `airjam rooms check <url>`: the acceptance scenarios any rooms origin
   must pass. A gated origin takes the page's `--origin`, a
   `--host-credential-command` run for each host connection, since a grant
   opens one, and `--connections-per-minute` under its per-address limit;
   every connection that fails to open or closes unasked is reported with
   its HTTP status, error or close code. Its load scenario measures one
   window that starts once every admitted room has its phones, reports
   latency by minute, and counts how each host was answered: a host queued
   or refused above the cap is reported, one left without an answer fails
   the check. In every scenario, a press or state still travelling when the
   window closes counts by its latency; only one that never arrives is lost.
   A failed load still reports what it measured.
   Three scenarios try what a room must refuse: `wrong-host-key` resumes the
   room without its host's key, `locked-room` sends a new phone and a
   returning one to a locked room, and `private-state` looks for other
   seats' private entries in documents, patches and a late phone's `welcome`.

## Addressing

One WebSocket per device. Role and room are in the path, so a front door or
relay routes and restricts without reading a frame. The path's `v1` is the
protocol's major version.

| Who                     | Path            |
| ----------------------- | --------------- |
| A host opening a room   | `/v1/host`      |
| A host returning to one | `/v1/host/CODE` |
| A phone                 | `/v1/play/CODE` |

Codes are 4 to 8 characters of `A-Z0-9`. Front doors assign four from
`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, which has no look-alikes. A local host
that wants a particular code, such as `GAME`, connects to `/v1/host/GAME`
without an `instance`; a local server opens the room with that code when no
room holds it. Hosted front doors always choose the code.

## Keys, join and resume

A client generates a key of 128 random bits and stores it before it first
connects. Its first frame is `hello` with that key. The same key always means
the same host or seat, so a join is idempotent: a `welcome` lost in transit is
recovered by saying hello again.

A `hello` carrying `instance` is a resume: the client names the room instance
its key belongs to. A resume never creates a seat. If the room is a different
instance (its code was reused) or no longer knows the key, the room closes the
connection as `not-found` and the client asks its player to join again.

The room remembers a dropped seat's key after it has freed the seat, so the
same phone, and only that phone, gets its seat back for as long as the room
lives and has a free chair.

When a key arrives on a new connection while its old one is still open (two
tabs, Wi-Fi to cellular with the old socket silently dead), the new
connection takes over at once and the old one is closed as `replaced`, which
tells it not to reconnect. Nothing without the key can take a live seat.

## Frames

Text frames are JSON objects with a `type`. Binary frames are input. The
literal text frames `ping` and `pong` are the heartbeat: clients send `ping`
every 20 seconds and the room answers `pong`.

Within a version change is additive. Receivers ignore frame types and fields
they do not know, including new fields in a `welcome`'s `limits`. They take a
seat `kind` they do not know for a `phone`, a `refused` reason they do not
know for a refusal like any other, and limits larger than their own release
would configure; `hello` and
`welcome` list optional `features`. A breaking change is `/v2`, served beside
`/v1`. A frame's JSON may nest at most 32 levels deep; a deeper one closes its
connection as `limits-broken` before anything walks it.

### From a host

| Frame      | Fields                                                         | Meaning                                                                                                                          |
| ---------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `hello`    | `key`, `instance?`, `sdk`, `features?`, `credential?`, `seats` | Open or reclaim the room. `credential` is for the gate; `seats` the players its game takes (1–16), which the room never guesses. |
| `state`    | `channel`, `revision`, `document`, `fingerprint?`, `private?`  | A channel's whole document.                                                                                                      |
| `state`    | `channel`, `revision`, `base`, `set`, `unset`                  | A patch from revision `base` to `revision`.                                                                                      |
| `response` | `seat`, `id`, `result`                                         | The answer to a phone's request.                                                                                                 |
| `signal`   | `seat?`, `kind`, `payload?`                                    | A one-shot message to one seat or every phone: haptics, toasts, sounds.                                                          |
| `room`     | `seats?`, `locked?`                                            | Players wanted; whether new players are admitted at all.                                                                         |
| `remove`   | `seat`                                                         | Free a seat and close its phone for good.                                                                                        |
| `drop`     | `channel`                                                      | Discard a channel.                                                                                                               |
| `activity` | `activity` (string or null)                                    | What is on screen; only where the gate allows it, as for a launcher.                                                             |
| `end`      | —                                                              | Close the room now.                                                                                                              |

### From a phone

| Frame      | Fields                                                              | Meaning                                                                                           |
| ---------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `hello`    | `key`, `instance?`, `sdk`, `features?`, `kind`, `profile?`, `page?` | Join or resume. `kind` is `phone`, `preview` or `agent`; `page` names the page the phone runs in. |
| binary     | input frame                                                         | The seat's whole control state.                                                                   |
| `request`  | `id`, `channel`, `name`, `payload?`                                 | A store action or other call the host answers.                                                    |
| `profile`  | `label?`, `avatarId?`                                               | Change name or avatar.                                                                            |
| `leave`    | —                                                                   | Give the seat up now.                                                                             |
| `baseline` | —                                                                   | The seat's controls start again from zero, as a newly loaded controller frame's do.               |

A profile is `label` (1–24 characters), `avatarId` (1–48) and
`localSeatLabel` (1–32), a label shown instead of the player's own while a
local seat plays through the phone.

### From the room

| Frame      | To     | Fields                                                                                                                                       |
| ---------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `welcome`  | host   | `code`, `instance`, `seats`, `channels` (whole, with `fingerprint` and `private`), `limits`, `features`, `seatsWanted`, `locked`, `activity` |
| `welcome`  | phone  | `code`, `instance`, `seat`, `seats`, `channels` (as this seat may see them), `limits`, `features`, `host`                                    |
| `wait`     | host   | `position`, while admission is queued                                                                                                        |
| `seat`     | all    | `seat`: `id`, `number`, `label`, `color`, `avatarId?`, `kind`, `connected`; to the host also `inputBaseline?`                                |
| `left`     | all    | `seat`, freed                                                                                                                                |
| `host`     | phones | `present`: the screen went away or came back                                                                                                 |
| binary     | host   | one or more input records                                                                                                                    |
| `state`    | phones | a document or patch, without other seats' private entries                                                                                    |
| `need`     | host   | `channel`: send the whole document                                                                                                           |
| `request`  | host   | `seat`, `id`, `channel`, `name`, `payload?`                                                                                                  |
| `response` | phone  | `id` with `result`, or `refused` with a reason, today `host-away`, when the room answered itself                                             |
| `signal`   | phones | `kind`, `payload?`                                                                                                                           |
| `drop`     | phones | `channel`                                                                                                                                    |

`hello` is acknowledged by `welcome`; nothing else is. A request is answered
by `response`. If the connection drops first the caller treats the request as
unconfirmed and decides whether to try again. The room delivers an answer
only to the connection the request arrived on, once, so a reloaded phone,
whose request ids start again, never takes an answer meant for its earlier
page; it remembers the latest 256 unanswered requests per connection.

## Input

Input is binary and the room never decodes it. A game's declared controls fix
the layout, in declaration order:

| Control | Bytes | Encoding                                                              |
| ------- | ----- | --------------------------------------------------------------------- |
| stick   | 2     | x then y, each a signed byte in hundredths (−100 to 100)              |
| axis    | 1     | a signed byte in hundredths                                           |
| button  | 1     | the top bit is down; the low seven bits count presses and wrap at 128 |

A phone frame is the kind byte `1` and those bytes: a stick and two buttons
are 5 bytes. The host counts each seat's presses from the difference between
one counter and the next, so a lost or late frame loses no tap, and what a
seat has pressed is never counted again whoever goes away and comes back:

- A phone that reconnects from the same page keeps its counters, and the host
  counts on from the last ones it read. Taps made while only the phone was
  away arrive with its first controls and are played when it was back within
  five seconds. After a longer absence nobody means them any more, so its
  first controls only say where its counters stand.
- A phone names its page in every `hello`. When a seat returns from another
  page (a reload, or a tab taking it over), its counters start again from
  zero, so the room's `seat` frame to the host carries `inputBaseline: true`
  and the host counts on from zero. A page that serves its seat to a newly
  loaded controller frame, known by the page its `hello` names, sends
  `baseline` for the same reason; a frame that comes back is not a new one.
- A host that was away cannot know what it missed. The first controls each
  seat sends after the host's `welcome` say where its counters stand and are
  no press, so taps made while the screen was away are not played. For that a
  phone sends its controls after joining and whenever the host becomes
  present, even when nobody has touched them yet. When the screen was away
  too, even for a moment, taps count again from a phone's first controls after
  the screen's return; what was tapped before that is not played.

In each case the host lets go of what the seat held until its next controls.

The room checks the frame's length and rate (see the Limits rule) and
forwards a host frame: the
kind byte `1`, then per record two bytes of seat number (big-endian), one byte
of length and the control bytes. A host that pays per message may join records
that arrive together into one frame; the room never waits to batch. Input is
dropped while the host is away and never stored.

Phones send on change, at most once per `limits.inputIntervalMs`. Button edges
go at once; stick movement waits for the interval and counts only when it
moves two hundredths, except to the centre and the rim.

## State

A channel is a named JSON document the host alone writes: a game's store, a
launcher's shell, the SDK's presentation state. The room keeps a copy of each.

The SDK's presentation document (`airjam.room` for a game) says whether play
runs and how phones hold themselves. `waiting` beside a paused state means the
host paused by itself because nobody was there: any phone may offer to resume.
Its `run` is what a host's next page needs
beside the stores to go on with the match: the game time and steps, when it was
saved, the match phase, the settings and who has a place, by seat id. It is
written with every change and once a second while somebody plays. Fields may be
added; a reader ignores what it does not know, and a `run` it cannot read is no
match to go on with.

- A document frame replaces the copy. A patch applies to the copy only when
  its `base` is the copy's revision; otherwise the room drops it and sends
  `need`. A copy is also behind when one of its state frames was dropped over
  the rate. A copy that is behind asks again once a second, after the host's
  state lane has reopened, until a document arrives, since the answer can be
  dropped too and a host may send nothing more on its own. Copies and copies
  waiting for their first document together count against `channels`.
- A patch's `unset` paths are removed, then its `set` pairs assigned. Paths
  descend only through plain objects; arrays and other values are replaced
  whole, and a value may be `null`. A patch that removes a missing key or runs
  a path through anything but a plain object does not fit.
- Phones receive the same revisions as the host sent. A phone that sees a
  patch whose base is not its own revision ignores patches until a document
  arrives.
- `private` names a top-level field keyed by seat id. Each phone sees only its
  own entry, in `welcome`, documents and patches; a patch that only touched
  others' entries still reaches it, empty, so its revisions stay whole.
- A joining or returning phone is served its copies in `welcome` without the
  host. A returning host gets every copy whole with its `fingerprint`, the
  store's shape, and takes its state back only when the fingerprint matches.
- State is never echoed to the host.

A document weighs the JSON bytes of its keys and of every value that is not a
plain object; punctuation is not counted. A channel may weigh at most
`limits.stateBytes`, and a host whose copy would outgrow it is closed.
Punctuation makes a `state` frame's text longer than its document's weight, so
the text may be up to four times `stateBytes` and `frameBytes` more; every
other text frame keeps to `frameBytes`.

## Rules

| Rule         | What the room does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Seats        | Ids `p1`, `p2`… in join order, never given to anybody else in the room and never shown. A seat's `number` is the one players see: the lowest no seat in the room holds, kept while the room holds the seat. A free colour, the profile, or "Player N" ("Agent N" for an agent) by that number.                                                                                                                                                                                                                                                   |
| Admission    | A new player is refused as `locked` while the room is locked, otherwise as `full` before the host has said how many seats it wants or beyond them (held seats count). The key of a held seat is always let in; the key of a freed one also when the room is locked, but not when it is full.                                                                                                                                                                                                                                                     |
| Seat hold    | A dropped phone's seat is shown disconnected and held for `seatHoldMs` (two minutes; zero for agents), then freed. The hold runs only while the host is here: while it is away no seat is freed, and every hold starts again when it returns.                                                                                                                                                                                                                                                                                                    |
| Freed seats  | The room remembers the key, id, profile and private entries' owner of the last 64 people's seats it freed this way, never of an agent's nor of one given up or removed. The number is there so that a device joining under ever new keys cannot make the room grow without end. Its phone gets the same id back, with its number and colour unless somebody took them. Until the owner does something, a change of the controls after the first this connection sent or a request, a returned seat has no hold and is freed as soon as it drops. |
| Host grace   | A dropped host keeps its room for `hostGraceMs` (ten minutes, never zero); phones are told the screen is away. A room whose opening host never arrives waits one minute. Then the room closes. Phones are told the screen is present on every new host connection, even one replacing a connection the room still held, and when a room is restored, so they send their controls again.                                                                                                                                                          |
| Routing      | Input and requests go to the host stamped with the seat; responses go to the connection that asked, and signals to the seats they name.                                                                                                                                                                                                                                                                                                                                                                                                          |
| Confirmation | Nothing is acknowledged on its own: `left` confirms a `remove` or a `leave`, the room's next `seat` frame for that seat confirms a `profile`, with the name and avatar it stored, and the new room's `welcome` confirms a host opening it. The SDK settles each call from these and reports it unconfirmed when the link closes first.                                                                                                                                                                                                           |
| Limits       | See [Rates and floods](#rates-and-floods). Frames that do not parse are struck, and more than `strikesPerSecond` in one second closes the connection. A frame or document over its size closes it at once.                                                                                                                                                                                                                                                                                                                                       |
| Lifecycle    | The host's `end`, the host grace, `maximumAgeMs` and the operator's stop close the room and every connection.                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Deadlines are applied whenever the room is called, so a late timer never lets
a device do something the rules say has expired. A late wake closes the room
for whichever of the host grace and the maximum age passed first, at that
time.

### Rates and floods

A phone whose network stalls delivers what it sent meanwhile in one burst
when the network returns, so the room tells a backlog from a flood by how
much a connection sends over time, not by how its frames arrive.

- **Over rate.** Each lane (input, state, other text frames) admits its rate
  per connection in one-second windows. A frame past it is dropped without
  blame. For input the latest state wins: the room holds a phone's newest
  input that arrived over the rate and forwards it when the window ends, and
  press counters carry the taps in between. A dropped state patch heals
  through `need`; a dropped request goes unanswered and resolves
  `unconfirmed`.
- **Answers.** A `response` a phone waits for spends neither rate nor flood
  allowance: the host owes one to every request the room lets through, and
  the phones' own rates bound those. Any other `response` counts like every
  text frame. A restored room no longer knows which requests were open, so
  each phone that stayed connected may still be sent as many such answers as
  the room would have remembered for it: the 256 unanswered requests it keeps
  per connection.
- **Flood.** Every arrival, admitted, dropped or ignored (a `ping`, a frame
  type the room does not know, one that does not parse), spends the lane's
  flood allowance. It starts at ten seconds of the lane's rate, earns twice the
  rate each second and holds at most thirty seconds of it. A backlog was
  earned while the connection was silent, so it never closes a phone; a
  connection that keeps sending well over its rate runs the allowance out
  and closes as `limits-broken` within seconds (under two at ten times the
  rate), so a hosted front door does not pay for long for frames it drops.

### Close codes

Terminal codes tell the client not to reconnect. Every other close, including
a code missing from this table such as a lost network, is retried with backoff
and jitter, and at once when the device comes back online or the page becomes
visible.

| Reason                | Code | Terminal | When                                                |
| --------------------- | ---- | -------- | --------------------------------------------------- |
| `replaced`            | 4000 | yes      | A newer connection presented the key                |
| `removed`             | 4001 | yes      | The host removed the seat                           |
| `left`                | 4002 | yes      | The phone gave up its seat                          |
| `closed`              | 4003 | yes      | The room closed                                     |
| `not-found`           | 4004 | yes      | No such room instance, or the key is not known      |
| `full`                | 4005 | yes      | No seat for a new player                            |
| `unauthorised`        | 4006 | yes      | The host key or credential is wrong                 |
| `unsupported-version` | 4007 | yes      | The `hello` could not be read                       |
| `limits-broken`       | 4008 | yes      | Too large, unreadable, or flooding                  |
| `locked`              | 4009 | yes      | The host locked the room to new players             |
| `restarting`          | 4100 | no       | The server is shutting down or cannot read its room |
| `try-later`           | 4101 | no       | Admission is unavailable for now                    |

### Limits

Fixed when the room opens; `welcome` carries them. Hosted policy may tighten
them per account or app.

| Limit              | Default    |
| ------------------ | ---------- |
| `seats`            | 16         |
| `channels`         | 8          |
| `inputIntervalMs`  | 16         |
| `inputBytes`       | 64         |
| `inputsPerSecond`  | 120        |
| `stateBytes`       | 65,536     |
| `statesPerSecond`  | 60         |
| `frameBytes`       | 8,192      |
| `framesPerSecond`  | 60         |
| `strikesPerSecond` | 64         |
| `seatHoldMs`       | 120,000    |
| `hostGraceMs`      | 600,000    |
| `maximumAgeMs`     | 86,400,000 |

## Clients

A client is a host or phone session. Its rules are the session's own, so
every SDK surface behaves the same.

- **Links.** A session runs over a link: a WebSocket to a rooms origin, a
  `MessagePort` a parent page serves, or a loopback into rooms in the same
  process. A link never calls its handlers synchronously.
- **Frames a page serves.** A page serves a frame's port in one of two ways.
  A frame that is a device of its own, such as a preview controller, gets
  links the page opens to the room for it, frames passing through unchanged.
  A frame that shares the page's place in the room, such as a game inside a
  launcher or its controller inside the launcher's controller page, gets a
  room that is a view of the page's own session, scoped to the channels the
  frame may use (`createScopedHostConnector`, `createScopedPhoneConnector`).
  The page's session stays the room's one connection and one writer, so the
  room's rules apply once, there:
  - The frame's welcome is built from the page's session: its seat or seats,
    limits, and its latest documents of the frame's channels.
  - Revisions on a scoped link are the link's own. A host frame's documents
    and patches apply to a copy the page keeps, and the page's session
    publishes the result to the room with the room's revisions; a phone
    frame receives whole documents numbered for its link. They are never
    room revisions.
  - A host frame publishes, answers the requests the page passed it, signals,
    configures seats and removes players. A phone frame sends input, makes
    requests on its channels as the page's seat, changes the profile and
    leaves. Anything else, a channel outside the scope, `activity` or `end`,
    closes the frame's link as `unauthorised`; nothing a frame sends reaches
    the page's session except through these calls.
  - The page keeps each seat's latest input record, so a host frame attached
    after the phones last sent theirs starts with every seat's controls. A
    record is cleared when its seat leaves, so there is at most one per seat.
  - While the page's session is away, the frame's links close as lost and
    their hellos wait for its next welcome; when it closes for good, they
    close with its reason. A page ends a frame's links for good when the
    surface they belong to ends, and a launcher's host may drop the frame's
    channels with them.
- **Hello.** Every new link starts with `hello`. A host that was given a code
  returns to `/v1/host/CODE`; after the first `welcome` every hello is a
  resume that names the instance. A host given a credential provider fetches
  a fresh credential for each hello that opens a room, since a gate may spend
  each one once, and sends none when it resumes. A provider that could not be
  asked (`RoomCredentialUnavailableError`: no answer, a busy or a broken
  service) counts as a lost link and is asked again; any other failure is a
  refusal and ends the session as `unauthorised`.
- **Dialling.** A link that has not opened after 10 seconds, or not been
  welcomed or queued 5 seconds after its hello, is given up and tried again;
  one still opening when the device wakes is dialled again at once.
- **Heartbeat.** A client sends `ping` every 20 seconds and treats a link
  that has answered nothing 10 seconds later as dead. A host tab whose timers
  are throttled may send none; the server's protocol-level pings keep it.
- **Asking.** When a player does something and the room has said nothing for a
  second, the phone also sends a `ping`, at most one at a time. Half a second
  without a word makes the session say the room is not answering, until the
  next word arrives, so the person can be told. It never ends the link: a slow
  connection is only the heartbeat's to give up.
- **Reconnecting.** On a close that is not terminal the session reconnects
  after a delay that doubles from 250 ms to at most 5 seconds, with jitter
  over its upper half, and at once when the device comes back online or the
  page becomes visible (a browser page passes `browserDeviceWakeEvents`; a
  session has no wake events otherwise). Its status carries the room's reason
  for closing, or none when the link just died. A terminal close ends the session
  for good.
- **Requests.** A request resolves `answered`, `refused` (`host-away`),
  `unconfirmed` when the link dropped after sending it or no answer came in
  time (5 seconds by default), or `busy` when it is exclusive and one of the
  same channel and name still waits. Requests made while the link is down
  are sent once the room welcomes the session again.
- **Input.** As in [Input](#input). Every frame, edge or movement, is kept at
  least the room's input rate apart. While the link still holds data sent earlier (a WebSocket's
  `bufferedAmount` above zero), input waits and only the latest controls go
  once it drains, so a stall queues no stale input.
- **Frame size.** A text frame over `limits.frameBytes` would close the device
  for good, so a session leaves it unsent and says so in a diagnostic. A
  request resolves `unconfirmed`, as does one whose answer was too large.
- **Signals.** A host's session keeps its signals within `framesPerSecond`,
  counting its other text frames that are neither `state` nor an answer. A
  quarter of a second's worth may leave at once; past that they leave at a
  steady pace, in order, and one identical to a signal already waiting for
  the same phone joins it. So repeated buzzes thin out while a different
  message still arrives.
- **State.** A host publishes whole documents; the session sends the patch
  from the room's copy, or the document when the room holds none, asks with
  `need`, the fingerprint or private field changed, or the patch would weigh
  more. Documents published in one turn leave as one frame, and frames are
  spaced to stay within `statesPerSecond`. After each `welcome` the room's
  copies are the base of the next patch, except channels the host dropped
  while its link was down, and what the host wanted the room to look like
  meanwhile (seats, locked, activity, channels it dropped) is asserted again.

## Hosts

A host runs `Room` and does only transport:

1. Route by path. A host opening a room (on `/v1/host`, or on
   `/v1/host/CODE` without an `instance` where codes may be asked for)
   passes its `hello` to the gate first:
   open (with limits, labels, the starting activity and whether the host may
   change it), wait (send `wait` and ask again), or refuse (close
   `unauthorised` or `try-later`). On open it calls `Room.open` with a code
   and instance of its choosing and the host's key.
2. Call `connect(connection, role, hello, now)` with the first frame and the
   role from the path, `receive` for each later frame, `disconnect` when a
   socket closes, and `wake` at `nextWake()`. Answer `ping` itself if it can.
3. Apply each returned effect in order: send, close with the reason's code,
   or record the fact. A `closed` fact means the room is finished.
4. Persist `save()`'s changes if rooms must survive the process; on restart
   call `Room.restore` with the merged state and the connections still open.
   Saved state carries a schema number; a room saved by a newer release
   closes its connections as `restarting` and does not come back.

`MemoryRoomHost` in `@air-jam/server/room` is this wiring for rooms held in
memory: the Node room server and loopback links share it. It packs host-bound
input that is ready in the same turn into one frame, sending anything queued
for a host before a text frame that follows it. `createRoomServer` in
`@air-jam/server/room-server` puts it behind `node:http` and `ws`: hosts may
ask for a code, the origin is checked against `AIR_JAM_ALLOWED_ORIGINS`,
connection attempts per address are limited by the host registration and
controller join limits, a request target that is not a path is refused with
400, every socket gets a protocol-level ping every 10 seconds and is dropped
after 45 seconds of silence, a socket with more than 4 MB waiting to leave is
dropped (its seat or host is held, and its return is served from the room's
copies), a connection that says no `hello` within 15 seconds is closed as
`try-later`, and stopping it closes every device as `restarting`.

The core takes no clock, timer, randomness or storage. The gate, the limits
object and the facts stream are the only seams for policy: facts are
`opened`, `seat-joined`, `seat-dropped`, `seat-left`, `activity` and
`closed`, each with the time, room code, instance and the gate's labels. An
`activity` fact carries the new `activity` and the `previous` one it
replaced, so it reads on its own. The
public package ships two gates, open to all and a shared master key.
