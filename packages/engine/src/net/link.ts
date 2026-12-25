/**
 * One side of a connection, whatever carries it. Messages may be lost, late
 * or out of order: both sides say everything again until it is confirmed.
 */
export interface Link {
  send(message: Uint8Array): void;
  /** True while earlier messages still wait to leave; a newer one can take their place. */
  congested(): boolean;
}
