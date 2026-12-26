/** One side of a connection, whatever carries it. */
export interface Link {
  /**
   * Whether everything sent arrives, in order, as on a WebSocket. Then each
   * thing is said once: a line that is slow because it is full would only
   * fill further with what was said before. Otherwise both sides say
   * everything again until it is confirmed.
   */
  readonly ordered: boolean;
  send(message: Uint8Array): void;
  /** True while earlier messages still wait to leave; a newer one can take their place. */
  congested(): boolean;
}
