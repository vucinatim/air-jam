import {
  joinRoom,
  matchObject,
  MeetingObject,
  meetInRoom,
} from "@air-jam/engine/durable-object";
import { suzu } from "../src/game/game";

type Env = {
  MATCHES: DurableObjectNamespace;
  MEETINGS: DurableObjectNamespace;
};

/** Introduces two players who play directly. */
export { MeetingObject };

/** Decides one match for two players. */
export const SuzuMatch = matchObject(suzu, (env: Env) => env.MATCHES);

/** The page itself is served as files; only its matches are asked for here. */
export default {
  fetch: (request, { MATCHES, MEETINGS }) =>
    new URL(request.url).pathname.startsWith("/meet/")
      ? meetInRoom(request, MEETINGS)
      : joinRoom(request, MATCHES),
} satisfies ExportedHandler<Env>;
