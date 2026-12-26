/**
 * The ground is drawn after everything that stands on it, so no part of it is
 * worked out only to be covered: the sand first, then the moss beneath it.
 */
export const GROUND_LAST = { sand: 1, moss: 2 } as const;
