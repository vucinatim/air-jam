# Engine

`packages/engine` is Air Jam's game engine, not published yet. This page says how
it works today; what comes next is planned in the private product repository.

## One world

A game declares its data once: components with typed fields, facts the world has
one of, and prefabs that name sets of components. The engine keeps every number
in one block of memory, so copying a world is copying bytes, and a world can be
compared, hashed, blended with another and described as plain JSON without the
game's help. Numbers are stored in 32 bits, exactly as they will travel. Slow,
irregular data is `plain`: JSON checked by a zod schema, copied when it is set so
nothing outside can change it, and replaced whole.

A `stopwatch` holds the step something began: a swing, a dash, the last hit. It
is set once, sent once and runs by itself, smoothly in a picture and at the moment
the entity is shown at, so an animation driven by it always fits the movement.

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

Secrets follow from the same split. A component or facts `knownTo: "authority"`
does not typecheck inside a system, and the chance a rule draws comes from a seed
no other machine holds. Chance in a system is shared by every machine. Both are
named by where they are drawn, not by what was drawn before, because a player's
machine runs only part of each step.

In a system, `seen` is the world as the acting player saw it and `world` is the
world as it is: rivals stand where that player's screen drew them, and everything
else where it is now. Aim is judged by the first, a dodge by the second.

Removing another player's entity in a system is a guess nobody is shown: their
machine and this one draw it until the authority agrees.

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
messages that arrive. Everything either side says is said again until the other
confirms it, so the same messages work on a WebSocket and on a connection that
drops them.

**Controls** travel stamped with their step, ahead of the authority by as much as
the worst recent delay asked for. The authority reports how early they came. When
they come too late it holds on to what was held, and a press that missed its step
counts at the next.

**Snapshots** go out every second step as the difference from the last one the
player confirmed, and hold only what that player may know.

**Guessing.** The client steps its player's own entities at once. When a snapshot
disagrees, it starts over from the snapshot and takes every step since again. The
world is corrected at once; the picture keeps its place and motion and bends over
a fifth of a second towards what is right.

**Everyone else** is drawn a little in the past, between two snapshots that both
arrived. How far is set by nine in ten of the recent deliveries. Waiting for the
slowest would make a rival on a WebSocket losing one packet in fifty a quarter of
a second staler and the picture barely smoother; instead they move on by
themselves until the late one comes, and bend to where they are. `seen` on the authority is that same moment, for up to three quarters of a
second back.

**What nobody owns**, such as a ball, stands between two moments: the player is
drawn now and a rival a little in the past. So the ball has a moment of its own.
It is now while it is nearest the player, which is why it answers a touch at once,
and the rival's while it is nearest a rival, so nobody is seen kicking a ball that
already left. In between it slides. This needs to know where entities are, which
is what `position2` and `position3` say. An entity without one joins the player's
moment when their systems change it.

## The server

`serveMatch` from `@air-jam/engine/node` decides one match on this machine, and
`joinMatch` from `@air-jam/engine/join` is a page's session to it:

```ts
const server = await serveMatch(arena, { port: 4100 });
const session = joinMatch(arena, "ws://localhost:4100", { name: "Ana", seat });
```

`seat` is a secret the page keeps, made by `newSeatKey`. Whoever has it has the
seat, so a lost connection or a reloaded page comes back to the same place. A page
connects again by itself and shows the last picture meanwhile. A seat waits a
minute for its player, then it is free and the lead passes on.

`save()` returns the match and its seats as text, and `serveMatch(game, { saved })`
goes on from there: the world, the clock, the seats, the chance and the past that
aiming looks back on. A save made by a version of the game that declares other data
is refused. The text holds the match's secret, so it belongs where players cannot
read it.

The recording of a served match reaches back between one and two minutes, from a
save on the way, so a long match costs no more memory than a short one.

Everything about the people around a match (greeting them, their seats, who is
silent, when to stop) is `MatchTable`, a plain program. A platform's host only
gives it sockets, time and random numbers. The match stands still while nobody is
connected.

`matchObject(game)` from `@air-jam/engine/durable-object` makes the same server a
Cloudflare Durable Object class. The platform stops an object without warning, so
it saves every two seconds and whenever a seat changes hands: a crash sets the
match back by at most that. When everyone has been gone for as long as their seats
wait, it forgets the match. It has run in Cloudflare's runtime on one machine,
through a restart, and not yet in their network, where pauses still have to be
measured.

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

A 3D game draws the same picture for less work, and a cooler machine, with a few
habits. Hand over only what is there: set an `InstancedMesh`'s `count` to the specks
in the air instead of drawing the rest at size zero. Let round shapes share their
corners (`mergeVertices`), above all when a material moves them, since three.js
gives an icosahedron six copies of each. Draw the ground last with `renderOrder`,
so no part of it is worked out only to be covered. In Suzu the first two took the
corners worked out for a picture from 871 thousand to 302 thousand.

A game does not say what stands still. Keeping still shadows in a map of their own
would spare Suzu some 95 thousand small triangles a picture, and cost a second set
of shadow reads for every lit point, some 24 million on a Retina screen.

The game owns the scene, the camera and the renderer, and calls `session.frame`,
then `drawing.frame`, then renders. React draws menus and numbers from the same
world, never the frame. `webgpuShows` says whether WebGPU really reaches the canvas
in this browser: some offer it, report no error and show nothing.

## Measuring feel

`pretendMatch` from `@air-jam/engine/testing` plays whole matches with bots in one
process and no real time, over a network that delays, loses and, as a WebSocket
does, holds everything back behind one lost packet.
`practiceOnline` puts a person in one seat of such a match, on this machine alone,
with a line that can be changed while they play.
`pnpm --filter @air-jam/engine feel` compares the pretend networks with a perfect
line, worst moments included.
