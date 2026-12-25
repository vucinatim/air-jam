import type { Practice } from "@air-jam/engine/testing";

/** One line's numbers as a person says them: the delay is there and back. */
export interface Line {
  readonly delay: number;
  readonly jitter: number;
  readonly loss: number;
}

export const LINES = [
  { name: "Perfect", line: { delay: 0, jitter: 0, loss: 0 } },
  { name: "Good", line: { delay: 40, jitter: 5, loss: 0.1 } },
  { name: "Far", line: { delay: 150, jitter: 15, loss: 0 } },
  { name: "Bad", line: { delay: 150, jitter: 25, loss: 2 } },
] as const satisfies readonly { name: string; line: Line }[];

export const networkOf = ({ delay, jitter, loss }: Line) =>
  ({
    delayMs: delay / 2,
    jitterMs: jitter,
    loss: loss / 100,
    carries: "stream",
  }) as const;

export const FIRST_LINE: Line = LINES[0].line;

export const spoil = ({ match }: Practice, line: Line) => {
  match.network = networkOf(line);
};
export const holdBack = ({ covers }: Practice, share: number) => {
  covers.others = share;
};

export const nameOf = (line: Line) =>
  LINES.find(
    ({ line: { delay, jitter, loss } }) =>
      delay === line.delay && jitter === line.jitter && loss === line.loss,
  )?.name;
