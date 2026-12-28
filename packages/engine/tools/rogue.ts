import type { Game } from "../src/game";
import { MatchTable, type TableSocket } from "../src/hosts/table";
import { Client } from "../src/net/client";
import type { Bot } from "../src/play";

/**
 * Somebody well behaved plays beside a page that sends its own messages with
 * bytes turned at random. Says how often the page was shown the door, and
 * everything that broke for the other one.
 */
export const playWithRogue = (
  game: Game,
  { bot, seconds, seed }: { bot: () => Bot; seconds: number; seed: number },
) => {
  let chance = seed;
  const random = () => (chance = (chance * 16807) % 2147483647) / 2147483647;
  const faults: string[] = [];
  let now = 0;
  const table = new MatchTable(
    { ...game, players: 2 },
    { onFault: (fault) => faults.push(fault.message), keepSeatMs: 1_000 },
    (numbers) => numbers.map(() => Math.floor(random() * 2 ** 32)),
    now,
  );
  const come = (name: string, spoil: (bytes: Uint8Array) => Uint8Array) => {
    const client = new Client(game, Math.floor(random() * 2 ** 32));
    const play = bot();
    const waiting: Uint8Array[] = [];
    let isIn = false;
    let out = 0;
    let guest: ReturnType<MatchTable["accept"]>;
    const join = () => {
      const socket: TableSocket = {
        send: (message) => waiting.push(message),
        congested: () => false,
        close: () => {
          if (!isIn) return;
          isIn = false;
          out += 1;
        },
      };
      isIn = true;
      guest = table.accept(socket, now);
      guest.receive(JSON.stringify({ seat: name.padEnd(22, "-"), name }), now);
      const mine = guest;
      client.connect({
        ordered: true,
        congested: () => false,
        send: (message) => mine.receive(spoil(message), now),
      });
      client.ready();
    };
    join();
    return {
      client,
      get out() {
        return out;
      },
      frame() {
        if (!isIn) {
          guest.closed(now);
          waiting.length = 0;
          client.connect(null);
          join();
        }
        for (const message of waiting.splice(0)) client.receive(message, now);
        client.control(play({ session: client, now, random }));
        client.frame(now);
      },
    };
  };
  const good = come("good", (bytes) => bytes);
  const rogue = come("rogue", (bytes) => {
    if (random() > 0.3) return bytes;
    const turned = bytes.slice(
      0,
      random() < 0.1 ? bytes.length / 2 : undefined,
    );
    for (let index = 0; index < 1 + random() * 3; index += 1)
      turned[Math.floor(random() * turned.length)] = Math.floor(random() * 256);
    return turned;
  });
  for (let frame = 0; frame < seconds * 60; frame += 1) {
    now += 1000 / 60;
    good.frame();
    rogue.frame();
    try {
      table.advance(now);
    } catch (error) {
      faults.push(`THE STEP THREW: ${(error as Error).stack?.slice(0, 700)}`);
      break;
    }
    const { broken } = table.authority.match;
    if (broken) {
      faults.push(
        `THE MATCH IS BROKEN: ${broken.message} ${(broken.cause as Error | undefined)?.stack?.slice(0, 700)}`,
      );
      break;
    }
  }
  return {
    seconds: now / 1000,
    rogueOut: rogue.out,
    goodOut: good.out,
    tick: table.authority.match.world.tick,
    faults: [...new Set(faults)],
  };
};
