import { serveMatch } from "@air-jam/engine/node";
import { suzu } from "../src/game/game";
import { MATCH_PORT } from "../src/game/tuning";

/** Decides one match for two players: `pnpm run serve [port]`, then both open the page with `?friend`. */
const server = await serveMatch(suzu, {
  port: Number(process.argv[2] ?? MATCH_PORT),
  host: "127.0.0.1",
  maxPlayers: 2,
});
console.log(`Suzu's match is decided at ws://localhost:${server.port}`);
