import { serveMatches, serveMeetings } from "@air-jam/engine/node";
import { suzu } from "../src/game/game";
import { MATCH_PORT } from "../src/game/tuning";

/**
 * Decides a match for two in every room, and on the next port introduces those
 * who play directly: `pnpm run serve [port]`, then open the page with `?friend`
 * or `?direct` and share its address.
 */
const port = Number(process.argv[2] ?? MATCH_PORT);
const host = "127.0.0.1";
const server = await serveMatches(suzu, { port, host });
await serveMeetings({ port: port + 1, host });
console.log(`Suzu's matches are decided at ws://localhost:${server.port}`);
