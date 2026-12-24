import type { ResolvedAirJamRuntimeTopology } from "../runtime-topology";
import { AIR_JAM_HOSTED_ROOMS_ORIGIN } from "./hosted-rooms";

/** What a host that has not reached its room server yet tells its developer. */
export const describeUnopenedRoom = ({
  appOrigin,
  backendOrigin,
  proxyStrategy,
}: Pick<
  ResolvedAirJamRuntimeTopology,
  "appOrigin" | "backendOrigin" | "proxyStrategy"
>): string =>
  proxyStrategy === "none" && backendOrigin === appOrigin
    ? `No room yet: this game looks for its room server on its own site, ${appOrigin}. If its rooms are elsewhere, set VITE_AIR_JAM_SERVER_URL where the game is built (Air Jam's are at ${AIR_JAM_HOSTED_ROOMS_ORIGIN}) and build it again. Trying again…`
    : `No room yet: can't open one at ${backendOrigin}. Trying again…`;

/** What a host tells its developer when the room server itself turned it away. */
export const describeUnauthorisedRoom = (
  { backendOrigin }: Pick<ResolvedAirJamRuntimeTopology, "backendOrigin">,
  sentGrant: boolean,
): string =>
  sentGrant
    ? `No room opened: ${backendOrigin} didn't accept this page's host grant. Reload to ask for a new one.`
    : `No room opened: ${backendOrigin} opens rooms only with a host grant, and this game has none to send. Set VITE_AIR_JAM_HOST_GRANT_ENDPOINT to the address that gives one, and build it again.`;
