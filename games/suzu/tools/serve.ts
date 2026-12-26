import { serveMatches } from "@air-jam/engine/node";
import { suzu } from "../src/game/game";
import { MATCH_PORT } from "../src/game/tuning";

/** Decides a match for two in every room: `pnpm run serve [port]`, then open the page with `?friend` and share its address. */
const server = await serveMatches(suzu, {
  port: Number(process.argv[2] ?? MATCH_PORT),
  host: "127.0.0.1",
  maxPlayers: 2,
});
console.log(`Suzu's matches are decided at ws://localhost:${server.port}`);
