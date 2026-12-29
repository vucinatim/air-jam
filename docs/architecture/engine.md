# Engine

`packages/engine` is Air Jam's game engine, not published yet. This page says how
it works today; what comes next is planned in the private product repository.

## One world

A game declares its data once: components with typed fields, facts the world has
one of, and prefabs that name sets of components. The engine keeps every number
in one block of memory, so copying a world is copying bytes, and a world can be
compared, hashed, blended with another and described as plain JSON without the
game's help. Numbers are stored in 32 bits, exactly as they will travel. A field
that needs no more says its `grain`, such as `position3(0, 0, 0, { grain: 1 / 512 })`:
it is rounded to that on every machine alike, and small changes travel in a byte. A
number that is counted, such as health or what is left to do, says `{ glides: false }`,
or a picture between two steps would show it on its way from 3 to 2. Slow,
irregular data is `plain`: JSON checked by a zod schema, copied when it is set so
nothing outside can change it, and replaced whole.

A `stopwatch` holds the step something began: a swing, a dash, the last hit. It
is set once, sent once and runs by itself, smoothly in a picture and at the moment
the entity is shown at, so an animation driven by it always fits the movement.

A game in which time can slow gives `slowed`: how many steps the slower clock has lost up to
a moment, worked out from its facts. A `stopwatch({ slows: true })` runs on that clock. Nothing is
written or sent while it slows, so a picture between two steps, and `seen`, read it exactly.

Entities are visited in the order of their ids on every machine. An id says in
its top byte for whom the entity was made and counts up from there.

## Systems and rules

The hardest question in online play is what a player's own machine may work out
ahead of the authority. A game answers it by which of two words it writes:

- A **system** is what one kind of entity does in a step. `self` is the entity
  acting, and only its owner's controls can be read. The authority runs it for
  every entity. A player's machine runs it for that player's own, so controls
  feel instant. Changing another entity there is a guess that the authority's
  answer replaces.
- A **rule** is what only the game decides: phases, scores, spawning, dealing
  cards. It runs only on the authority.

The two meet through events. A system reports a hit, which its player sees and
hears at once, and a rule asks `reported(Struck)` what was reported in this step
and decides what comes of it. That way a shot that sets off thirty other things
costs the player's machine nothing and is never guessed wrong.

Secrets follow from the same split. A component or facts `knownTo: "authority"`
does not typecheck inside a system, and the chance a rule draws comes from a seed
no other machine holds. Chance in a system is shared by every machine. Both are
named by where they are drawn, not by what was drawn before, because a player's
machine runs only part of each step.

In a system, `seen` is the world as the acting player saw it and `world` is the
world as it is. In `seen`, rivals and what nobody owns stand where that player's
screen drew them, and their own entities where they are now. Aim is judged by the
first, a dodge by the second. What a player reaches for may be gone from `world`
already, because somebody else was there first.
Stopwatches run at those moments too, so a blow somebody saw land has landed in
their `seen`, and `seen.time` is the moment the others stood at.

What a system removes disappears at once on the acting player's own screen when
nobody owns it, such as a coin, and comes back only if the authority disagrees. A
rival's entity is another matter: a wrong death is not shown and taken back, so
everybody goes on drawing it until the authority has decided.

## Commands

A command declares what it accepts and who may send it, and both are required.
What does not fit never reaches the game's code. A command that is refused, or
whose code throws, leaves the world untouched and everybody else playing.

## A match

`Match` takes everything that reaches it from outside as the arrivals of one step
and holds no clock. Those arrivals are its recording, and `replay` plays them
again and compares the worlds and everything the steps reported and answered,
refusing a game that keeps something outside. A step is over when it returns, so
code that waits is refused. A
step that throws ends the match at the last good world, and the recording leads
back to the error. The secret behind rules' chance is 32 random bytes the host
draws for each match, and the stream drawn from it does not give it away.

`playLocally` from `@air-jam/engine/play` runs a match on one machine behind the
`Session` a screen talks to. A screen calls `frame` and draws `world`, which is
smooth between steps and holds only what its player may know, as it does online.

## Online

`Authority` decides a match and `Client` is one player's `Session` to it. Both
are plain programs: a host gives them the time, a `Link` to send on and the
messages that arrive.

On a WebSocket nothing is ever lost, only late, so each thing is said once there.
On a line that drops messages, everything is said again until the other side
confirms it. Commands are the exception that outlives a connection: a page asks
again until it has the answer, and the authority remembers, in its saves too,
which it has already carried out.

**Controls** travel stamped with their step, ahead of the authority by as much as
the worst recent delay asked for. The authority reports how early they came. When
a few are missing it holds on to what was held; after a fifth of a second the
player stands still, because they may have let go. A press that came late, by up
to half a second, is still played, with where it aimed and what its player saw.

A game seen through the player's own eyes takes where they look as a `gaze`: yaw and
pitch, finer than a mouse moves. Its page turns the camera by the mouse itself, in the
same frame, and takes only the place of the eyes from the session's world.

**Friends who are awaited.** A game whose players are not each other's rivals says
`awaitsPlayers: true`. A step whose controls come late is then not guessed at. The
match goes on without that player and takes their steps when they come, up to a
second late, each at the time and with the sight it had for them. So a bad line never
moves a player's own view, not even one that stalls all the time, which is what a game
seen through their own eyes needs. `seen` is then exactly the picture they had, made from
the same two snapshots, even where it went on by itself: a shot lands where they saw
it land, and bumping into a creature comes out the same on both sides. Everything is shown a little later than between
rivals, for an even walk, since nobody loses by it. Between rivals it would be a way to cheat.

Each friend is shown in a time of their own. When their line stalls, their steps come in
a bunch and the match takes them all at once; shown at the match's moment they would
stand and then leap. Every snapshot therefore says whose steps are late and by how much,
and a page draws that friend, and whatever is theirs, along their own steps: as much later
as nineteen in twenty of their recent stalls need. When one is longer they stand, and then
hurry after for a moment. So controls need not be sent ahead for the worst case, and what
somebody did is answered sooner on a bad line. On a good one all this is nothing. Every
step says between which two snapshots each such friend was shown, so an aim at them is
judged by where they were drawn, on the page and by the match alike. The match takes a
page's word for that only among friends, and never for what nobody owns.

Among friends, what nobody owns leaves the picture as soon as a page hears that it is
gone, without waiting for the others' moment, and an event declared `atOnce` is heard
then too: a kill answers after one trip there and back, however late the rest is shown.

**A full line**, as when somebody sends a video beside the game, shows in answers
that come later than the quickest did. Up to 400 milliseconds are covered by
sending controls earlier. When it stays worse than that for a second,
`report.poor` says so: no controls are taken, since they would be lived through
seconds late, and nothing piles up. It ends when answers come in time again.

**Snapshots** go out as the difference from the one before on a WebSocket, or from
the last one the player confirmed where messages can be lost. They hold only what
that player may know. In a match of up to eight players they go out every step, and
so do controls; in a larger one every second step, since an authority can take only
so many messages. Both ease off on a line whose answers come later than they could.

**Guessing.** The client steps its player's own entities at once. When a snapshot
disagrees, it starts over from the snapshot and takes every step since again. The
world is corrected at once; the picture keeps its place and motion and bends over
a fifth of a second towards what is right.

**Everyone else** is drawn a little in the past, between two snapshots that both
arrived. How far is set by seven in ten of the recent deliveries. A Mac's radio
goes away for almost a tenth of a second twice a second; waiting for the slowest
would show a rival a tenth of a second later all the time to cover that. Instead
they move on by themselves until the late one comes, slowing to a rest, and bend to
where they are. Controls are sent early enough for eight in ten of them to be in time. On a line
that loses packets this costs about one in ten of the hits an attacker saw land,
which waiting for every step would keep, a tenth of a second later for everyone.

`seen` on the authority is the world at that same moment, for up to three quarters
of a second back. What nobody owns may be shown at a moment of its own, described
next, and the page names those with every step. Things stand there as they really
were. While rivals went on by themselves on the player's screen, or a mistake was
bending right, the two can differ.

**What nobody owns**, such as a ball, stands between two moments: the player is
drawn now and a rival a little in the past. So the ball has a moment of its own.
It comes to the player's as they get near enough to touch it, which is why it
answers at once, and to the rival's when they are much nearer, so nobody is seen
kicking a ball that already left. On the way its time runs up to a third faster or
slower, more only when the player reaches it sooner than that. Because the page
works it out by the game's own systems, it also keeps to its walls when nothing
new comes. This needs to know where entities are, which is what `position2` and
`position3` say. An entity without one joins the player's moment when their
systems change it.
What only rules move, such as creatures, cannot be worked out on a page. It stands
with the others however near it is, and costs the page nothing but the drawing.
At most 16 things are shown apart from the others' moment at once, those the player
could reach soonest.

**Mistakes** in the picture bend right rather than jump. A large one takes longer,
so that nothing races across the screen much faster than it can move.

**The past.** A match keeps its last 128 snapshots to judge what somebody saw. Only the
newest are whole worlds; the older ones lie folded as bare bytes and are unfolded when
somebody looks that far back. A platform that gives a match little memory depends on it.

**Telling many.** What changed is worked out and written once for everybody who may know
the same and has the same snapshot already, which among friends is nearly always all of
them. Taking each player's own steps with their own sight is what grows with every player.

## Playing with a friend

A game says with `players` how many it is for. This is all a page needs to play it
online:

```ts
const room = roomInAddress(); // from "@air-jam/engine/room"
const session = joinMatch(arena, room, { name: "Ana" }); // from "@air-jam/engine/join"
```

**The invitation.** `roomInAddress` takes the room named in the page's address, or
makes a new one and puts it there, so `room.invitation`, or simply the address, is
what a friend needs. The site the page came from decides the match, at `/match/` and
the room's code, which is too long to be guessed.

**The seat.** `room.seat` is a secret kept by the tab. Whoever has it has the seat,
so a lost connection or a reloaded page comes back to the same place, and a new tab
gets another. Somebody who closed their tab and opens the link again finds their place too:
the browser remembers the key with which it last had a seat in this room, and a tab that
was turned away changes nothing about it. If the old page still seems to be there, the new
one waits up to three seconds: once the old one says goodbye or falls silent, the seat is
theirs, and if somebody still plays there it stays with them. The key from before goes on leading back to it, for the browser
may have missed that the new one counts, but nobody takes a seat from whoever sits there with it. A key is good for this one room only, because another player's computer
may be what decides the match and reads it. A page connects again by itself and
shows the last picture meanwhile. A page whose player turned to another tab draws
nothing, but it goes on answering what it hears and keeps its seat. A seat waits a
minute for its player, then it is free and the lead passes on. It does not wait for
a page that never followed this match, such as one from before an update. When two
pages have the same seat, as in a duplicated tab, the newer one plays and the older
is `refused`.

**Ready.** A page that still loads should not lose a round. `session.ready()` says that
the player can see the game, and rules read `world.player(id)?.ready`. Once is enough:
the engine says it again after a lost connection, and to a match that had to begin anew.
When a round starts stays the game's to decide, and a game with no such moment leaves it.

**A pause.** `session.pause(true)` says that the player wants one, and everybody reads
from `world.player(id)?.paused` who waits. A game that declares `pauses: true` stands
still once everybody connected has asked: no time passes, no stopwatch runs and nothing
moves, on the server too. Commands are still carried out and seen by both, so a menu can
change what somebody carries. Who closes their page or loses the line does not count.
When somebody no longer pauses, a short count brings all back in, which
`session.standing` tells, and everything goes on from just where it stood.
No time passes for what is done meanwhile: the tick and every stopwatch stay as they
were. `World.revision` counts on instead, and it is what names a snapshot, a place in a
recording and what a page says it has.

**A slow line.** `world.player(id)?.slow` says whether somebody's connection is too
slow just now to play well, on everybody's screen alike; the words are the game's.
It is what their own page says of how long moves go unanswered, and that page says
nothing while it is hidden or hardly draws. Nobody else can tell: a player who falls
silent may have a cut line or a page that stands still. After ten seconds they are
no longer `connected`. When `session.decidedBy` names a player, the match runs on that
player's own machine and every line leads there. A slow one is then between the two,
and nobody can say whose fault it is.

**Another way in.** `joinMatch` needs a place: a seat, and `reach`, which makes one
attempt to reach whoever decides and gives back a `Line` (`@air-jam/engine/line`).
`overWebSocket(url)` is one way. Whatever hands out rooms its own way brings its own
place, and the game does not notice.

## A player's own page decides

Two friends need no server for their match. The page that made the invitation can
decide it, in a worker of its own:

```ts
// match-worker.ts
decideInWorker(arena); // from "@air-jam/engine/worker"

// the page, everything else as above
const room = directRoomInAddress(
  () =>
    new Worker(new URL("./match-worker.ts", import.meta.url), {
      type: "module",
    }),
);
```

The site only introduces the pages to each other. After that they talk directly, from
machine to machine, so each learns the other's internet address. Where the two
networks do not allow it, or the browser does not, the room carries the match after
six seconds, and the players notice only that the way is longer. A friend who comes
while nobody decides finds the session `waiting`, and joins when the other page is
there. When that page is loaded again, its match goes on from at most two seconds
before; when it is closed, the match is over, because its secrets are on that machine
alone. A second tab opened from it takes the match over, and the first cannot take it
back, or it would set everyone back to what it last knew.

It is a worker because a hidden page's own timers run once a second. And the page
holds a silent sound output open from the first click or key on: without sound Chrome
counts a hidden page as background work, and its worker stutters too.

The player whose page decides joins like anyone else, over a port into the worker. In
a fair match, which is the default, that line is held back by as much as the others'
take, up to a quarter of a second and following them calmly. Their own moves still answer at once, but they lose the
head start they would have at whatever both see at the same time, and each sees the
other's moves later by as much. `directRoomInAddress(start, { fair: false })` leaves
it out.

The rooms are `serveMeetings()` from `@air-jam/engine/node` on this machine, and on
Cloudflare the class `MeetingObject` behind `meetInRoom(request, objects)`. It keeps
nothing in memory, so a room in which nobody speaks costs nothing.

## The server

`serveMatch` from `@air-jam/engine/node` decides one match on this machine:

```ts
const server = await serveMatch(arena, { port: 4100 });
const reach = overWebSocket("ws://localhost:4100");
const session = joinMatch(
  arena,
  { reach, seat: newSeatKey() },
  { name: "Ana" },
);
```

`serveMatches` does the same for as many matches as there are addresses, so it serves
every room of a page beside it. A match is over when nobody's seat waits any more.

`save()` returns the match and its seats as text, and `serveMatch(game, { saved })`
goes on from there: the world, the clock, the seats, the chance and the past that
aiming looks back on. When the game has since declared other data, that match cannot
go on, so another begins in its place. A page still open from before is told to
reload (`outdated`), and comes into the new match. When only what a page and a match
say to each other has changed, the page reloads as well, but into the same match.
The text holds the match's secret, so it belongs where players cannot read it.

The recording of a served match reaches back between one and two minutes, from a
save on the way, so a long match costs no more memory than a short one.

**Who doesn't behave.** A page may send ninety messages a second and a burst of 180. One
that sends more, or anything that is no message of the game, is shown out at once; its seat
waits for it like any lost one, and nobody else notices. At most 64 sockets may stand at
the door without saying who they are, and then the first of them has to go. A socket that
breaks while something is sent takes only its own player with it. Should a step ever fall
over, a Cloudflare object ends itself, and another goes on from the last save.

Everything about the people around a match (greeting them, their seats, who is
silent, when to stop) is `MatchTable`, a plain program. A platform's host only
gives it sockets, time and random numbers. The match stands still while nobody is
connected.

`matchObject(game, (env) => env.MATCHES)` from `@air-jam/engine/durable-object` makes the same server a
Cloudflare Durable Object class. The platform stops an object without warning, so
it saves every second and whenever a seat changes hands: a crash sets the
match back to the last save that reached the disk. When everyone has been gone for as long as their seats
wait, it forgets the match. `joinRoom(request, objects)` answers the pages: it sends them
to the object that decides their room's match, and turns away any that are not of the
same site. A whole game online is then:

```ts
export const ArenaMatch = matchObject(arena, (env: Env) => env.MATCHES);
export default {
  fetch: (request, env) => joinRoom(request, env.MATCHES),
} satisfies ExportedHandler<Env>;
```

Cloudflare puts an object in any of several cities around whoever asked first and
never moves it, which can double the way. So a new room has several made, and its
match goes to one in the city its first player came in through. The room keeps
leading there for as long as that match lives.

## Drawing

`@air-jam/engine/three` keeps a three.js scene showing a session's world. A game
says what a thing looks like with a look, one for each prefab:

```ts
const seedLook = look(SeedBody, (self, session) => {
  const object = new Mesh(shape, colorOf(self.owner));
  return {
    object,
    frame({ body }, { dt, time }) {
      object.position.set(body.position.x, 0.4, body.position.y);
    },
    leaving: ({ dt }) => shrink(object, dt),
    dispose: () => {},
  };
});

const drawing = drawWorld(session, scene, [seedLook]);
```

The function runs once for each thing that appears and keeps what it needs for that
one. `frame` runs every drawn frame, `leaving` goes on after the thing left the
world for as long as it returns true, and `session.on` lets a look answer events.
Make materials and lights once, outside that function: a new one in the middle of a
game has the graphics card prepare again, and the picture stutters. A
look only reads: the world it is given cannot be changed. Read how long something
has been going on from a `stopwatch`, which runs at the moment that thing is drawn
at, and never smooth a position again, because that hides what the network does.

A server that lost its match starts another, where the same id is another thing.
`drawWorld` then draws everything anew. Whatever else a page keeps by id belongs to
one `session.run`.

A 3D game draws the same picture for less work, and a cooler machine, with a few
habits. Hand over only what is there: set an `InstancedMesh`'s `count` to the specks
in the air instead of drawing the rest at size zero. Let round shapes share their
corners (`mergeVertices`), above all when a material moves them, since three.js
gives an icosahedron six copies of each. Draw the ground last with `renderOrder`,
so no part of it is worked out only to be covered. In Suzu the first two took the
corners worked out for a picture from 871 thousand to 302 thousand.

Most of the work is the points painted, not the shapes. On an M1 Pro at 3024 by
1576 a picture of Suzu takes about 5.4 ms, and nearly two of them are its sand. A
light is worked out for every point of everything, so a point light should be a
`Lamp` from `@air-jam/engine/three/lamp`, with a `distance`: it looks the same and
costs only the points it reaches, and nothing while it is dark. Three of them saved
Suzu 0.7 ms.

A game does not say what stands still. All of Suzu's shadows together take 0.1 ms,
and keeping the still ones in a map of their own would cost a second set of shadow
reads for every lit point.

The game owns the scene, the camera and the renderer, and calls `session.frame`,
then `drawing.frame`, then renders. React draws menus and numbers from the same
world, never the frame. `webgpuShows` says whether WebGPU really reaches the canvas
in this browser: some offer it, report no error and show nothing.

## Measuring feel

`pretendMatch` from `@air-jam/engine/testing` plays whole matches with bots in one
process and no real time, over a network that delays, loses and, as a WebSocket
does, holds everything back behind one lost packet.
Whenever a screen is due, its bot acts first, then the frame is drawn, then the
watcher given to `play` sees it. The match decides its steps in between.

`practiceOnline` puts a person in one seat of such a match, on this machine alone,
with a line that can be changed while they play.
`pnpm --filter @air-jam/engine feel` compares the pretend networks with a perfect
line, worst moments included.

`tools/evening.ts` breaks a match on purpose over pretend lines, with frozen and sleeping
pages, cut lines, a server that stalls or is thrown out, and all of it at once, and tells
what each screen would notice. `tools/crowd.ts` brings many light people to a real host over
real sockets, one of whom may misbehave, and `tools/rogue.ts` turns bytes at random. A game
brings itself and its bots.

## What a system holds

Entities and their components are lent: each field is read from the world's memory
when it is asked for. A copy by `{ ...hero }` would hold none of them, so it is refused
with a sentence that says what to write instead.

## Keeping up

What stands still costs nearly nothing: worlds that are compared or blended ask
`sameAs` first, which goes over whole columns once for each snapshot, and leave
every unchanged entity alone. `pnpm --filter @air-jam/engine still 500` says what
five hundred such things cost a step and a picture.

A match whose steps come late says so to its host, at most every ten seconds and
with how many of each prefab there are: `onLate`, which the hosts write to their
log. It steps up to 15 times at once, and makes up for a pause of up to a second and a
half. What is more is lost time, and every snapshot says how much that was. A page whose
clock has run on then waits for the match, and goes back at once to a step that still
counts, or its player would stand still for everybody else until the two clocks meet. It
does so only on the match's word: a page that hardly gets to read its mail sees the same.
