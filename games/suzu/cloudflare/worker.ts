import { joinRoom, matchObject } from "@air-jam/engine/durable-object";
import { suzu } from "../src/game/game";

type Env = { MATCHES: DurableObjectNamespace };

/** Decides one match for two players. */
export const SuzuMatch = matchObject(suzu, (env: Env) => env.MATCHES);

/** The page itself is served as files; only its matches are asked for here. */
export default {
  fetch: (request, { MATCHES }) => joinRoom(request, MATCHES),
} satisfies ExportedHandler<Env>;
