import { joinRoom, matchObject } from "@air-jam/engine/durable-object";
import { suzu } from "../src/game/game";

type Env = { MATCHES: DurableObjectNamespace };

/** Decides one match for two players. */
export const SuzuMatch = matchObject(suzu, (env: Env) => env.MATCHES, {
  maxPlayers: 2,
});

const ROOM = /^\/match\/([a-z0-9]{10})$/;

/** Sends each room's players to the object that decides their match; the page itself is served as files. */
export default {
  fetch(request, { MATCHES }) {
    const { origin, pathname } = new URL(request.url);
    const [, room] = ROOM.exec(pathname) ?? [];
    if (!room) return new Response("There is nothing here.", { status: 404 });
    // Only Suzu's own page may play, or any site could open matches here.
    if (request.headers.get("origin") !== origin)
      return new Response("Suzu is played from its own page.", { status: 403 });
    return joinRoom(request, MATCHES, room);
  },
} satisfies ExportedHandler<Env>;
