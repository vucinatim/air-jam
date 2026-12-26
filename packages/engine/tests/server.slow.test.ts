import { setTimeout as rest } from "node:timers/promises";
import { expect, it } from "vitest";
import { joinMatch, newSeatKey, type OnlineSession } from "../src/hosts/join";
import { overWebSocket } from "../src/hosts/line";
import { serveMatch, serveMatches } from "../src/hosts/node";
import { defineGame } from "../src/index";
import { ballArena, Body, Fighter } from "./ball-arena";

const duel = defineGame({ ...ballArena, players: 2 });

const until = async (holds: () => boolean, sessions: OnlineSession[]) => {
  const deadline = performance.now() + 30_000;
  while (!holds()) {
    if (performance.now() > deadline) throw new Error("It never came to that.");
    for (const session of sessions) {
      session.control({ move: { x: 1, y: 0 } });
      session.frame(performance.now());
    }
    await rest(16);
  }
};

it("serves a match over real sockets, turns strangers away and goes on after a restart", async () => {
  let server = await serveMatch(duel);
  const { port } = server;
  const url = `ws://127.0.0.1:${port}`;
  const at = (seat = newSeatKey()) => ({ reach: overWebSocket(url), seat });
  const seat = newSeatKey();
  const ana = joinMatch(duel, at(seat), { name: "Ana" });
  const bor = joinMatch(duel, at(), { name: "Bor" });
  const fighters = (session: OnlineSession) =>
    session.world.each(Body, Fighter);
  const mine = () => fighters(ana).find(({ owner }) => owner === ana.me);
  try {
    await until(
      () => fighters(ana).length === 2 && fighters(bor).length === 2,
      [ana, bor],
    );
    const id = mine()!.id;
    const late = joinMatch(duel, at(), { name: "Cene" });
    await until(() => late.status.phase === "refused", [ana, bor, late]);

    const garbage = new WebSocket(url);
    const code = new Promise((resolve) => {
      garbage.onclose = (event) => resolve(event.code);
    });
    garbage.onopen = () => garbage.send("not a greeting");
    expect(await code).toBe(4002);

    const saved = server.save();
    await server.close();
    await until(() => ana.status.phase === "reconnecting", [ana, bor]);
    server = await serveMatch(duel, { port, saved });
    await until(
      () => ana.status.phase === "playing" && bor.status.phase === "playing",
      [ana, bor],
    );
    await until(() => mine()?.id === id, [ana, bor]);

    const again = joinMatch(duel, at(seat), { name: "Ana" });
    await until(
      () => ana.status.phase === "refused" && again.status.phase === "playing",
      [ana, bor, again],
    );
    expect(again.me).toBe(ana.me);
    again.leave();
  } finally {
    ana.leave();
    bor.leave();
    await server.close();
  }
});

it("plays a match of its own at each address", async () => {
  const server = await serveMatches(duel);
  const join = (room: string, name: string) =>
    joinMatch(
      duel,
      {
        reach: overWebSocket(`ws://127.0.0.1:${server.port}/${room}`),
        seat: newSeatKey(),
      },
      { name },
    );
  const sessions = [
    join("one", "Ana"),
    join("one", "Bor"),
    join("two", "Cene"),
  ];
  const names = () =>
    sessions.map(({ world }) => world.players.map(({ name }) => name).sort());
  try {
    await until(
      () =>
        names().every(({ length }, index) => length === (index < 2 ? 2 : 1)),
      sessions,
    );
    expect(names()).toEqual([["Ana", "Bor"], ["Ana", "Bor"], ["Cene"]]);
  } finally {
    for (const session of sessions) session.leave();
    await server.close();
  }
});
