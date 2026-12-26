# Suzu

Two ringers with mallets fight around a great bronze bell in a raked garden. It is
the first game on [Air Jam's engine](../../docs/architecture/engine.md) and the
place where its promise is felt: smash the bell and it rings, lights in your colour
and hurts only the other; everything leaves its mark in the sand, so a jump on a bad
connection would show as a broken groove.

```bash
pnpm --filter suzu dev      # http://localhost:4870
pnpm --filter suzu serve    # decides the matches of ?friend and introduces the players of ?direct
pnpm --filter suzu feel     # plays bots over pretend networks and finds jumps
```

- `?` fights the bot over a line you can spoil with Connection.
- `?friend` makes a room and puts it in the address, which is the invitation for the
  other player; `?alone` leaves you with the bell and the sand.
- `?direct` makes one whose match is decided by the browser of whoever invited, and
  played directly between the two machines; `&fair=no` leaves that player the head
  start they have by it.
- `patience=old` beside either waits longer for late deliveries, as Suzu did at first,
  to feel the difference: `?friend&patience=old`.
- `?watch` lets a bot play your seat, and `?webgl` draws without WebGPU.

`src/game` holds the rules and knows nothing of drawing; every number that decides
the feel is in `src/game/tuning.ts`. `src/view` draws and sounds, `src/menu` is
React.
