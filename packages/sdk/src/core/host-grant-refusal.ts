import { AIR_JAM_HOSTED_ENVIRONMENTS } from "./hosted-rooms";

/** No answer, a busy service or a broken one: asking again may get a grant. */
export const mayAnswerLater = (status: number | null) =>
  status === null || status === 429 || status >= 500;

/**
 * Says, to whoever is looking at the page, why a host got no grant to open
 * its room and what its developer can do. Air Jam gives one answer for every
 * refused App ID, so this names what to check and never claims which it was.
 */
export const describeHostGrantRefusal = ({
  endpoint,
  appId,
  pageOrigin,
  status,
}: {
  endpoint: string;
  appId: string | undefined;
  pageOrigin: string;
  /** The answer's HTTP status; null when the page could read no answer. */
  status: number | null;
}): string => {
  const url = new URL(endpoint, pageOrigin);
  const hosted = AIR_JAM_HOSTED_ENVIRONMENTS.find(
    ({ platformOrigin }) => platformOrigin === url.origin,
  );
  if (!hosted || hosted.platformOrigin === pageOrigin)
    return status === null
      ? `No room yet: this page could read no answer from ${url.href}.`
      : `No room opened: ${url.href} answered ${status} without a host grant.`;

  const studio = `${hosted.platformOrigin}/studio`;
  if (!appId)
    return `No room opened: this game has no App ID. If it's yours, copy the App ID from its Security page at ${studio}, set it as VITE_AIR_JAM_APP_ID where the game is built, and build it again.`;
  if (status === 403)
    return `Air Jam doesn't open rooms for this App ID at ${pageOrigin}. If this is your game, open its Security page at ${studio} and add ${pageOrigin} to Allowed origins. If it's already there, check that this site uses the App ID shown there. Then reload.`;
  if (status === null)
    return `No room yet: this page could read no answer from ${hosted.platformOrigin}. Check the connection and any blocker. If this is your game, also check that ${pageOrigin} is in Allowed origins on its Security page at ${studio}. Trying again…`;
  if (status === 429)
    return "No room yet: Air Jam got too many requests for this game or from this network. Trying again…";
  return `No room opened: Air Jam couldn't answer properly just now (${status}). ${mayAnswerLater(status) ? "Trying again…" : "Reload to try again."}`;
};
