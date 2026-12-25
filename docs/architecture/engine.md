# Engine

`packages/engine` is Air Jam's game engine, not published yet. This page says how
it works today; what comes next is planned in the private product repository.

## One world

A game declares its data once: components with typed fields, facts the world has
one of, and prefabs that name sets of components. The engine keeps every number
in one block of memory, so copying a world is copying bytes, and a world can be
compared, hashed, blended with another and described as plain JSON without the
game's help. Numbers are stored in 32 bits, exactly as they will travel. Slow,
irregular data is `plain`, checked by a zod schema and replaced whole.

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
world as it is. Aim is judged by the first, a dodge by the second.

## Commands

A command declares what it accepts and who may send it, and both are required.
What does not fit never reaches the game's code. A command that is refused, or
whose code throws, leaves the world untouched and everybody else playing.

## A match

`Match` takes everything that reaches it from outside as the arrivals of one step
and holds no clock. Those arrivals are its recording, and `replay` plays them
again and compares the worlds, refusing a game that keeps something outside. A
step that throws ends the match at the last good world, and the recording leads
back to the error.

`playLocally` from `@air-jam/engine/play` runs a match on one machine behind the
`Session` a screen talks to. A screen calls `frame` and draws `world`, which is
smooth between steps.
