import type { Practice } from "@air-jam/engine/testing";
import { useState } from "react";
import { useWatched, type Beat } from "./watch";

/** One line's numbers as a person says them: the delay is there and back. */
interface Line {
  readonly delay: number;
  readonly jitter: number;
  readonly loss: number;
}

const LINES = [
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

const Slider = ({
  label,
  shown,
  value,
  least = 0,
  most,
  step,
  onChange,
}: {
  label: string;
  shown: string;
  value: number;
  least?: number;
  most: number;
  step: number;
  onChange: (value: number) => void;
}) => (
  <label className="flex w-32 flex-col">
    <span className="flex justify-between text-sm">
      <span>{label}</span>
      <span className="tabular-nums">{shown}</span>
    </span>
    <input
      type="range"
      min={least}
      max={most}
      step={step}
      value={value}
      className="accent-gold h-5 w-full cursor-pointer"
      onChange={(event) => onChange(Number(event.currentTarget.value))}
      // Keys belong to the game again as soon as the slider is let go.
      onPointerUp={(event) => event.currentTarget.blur()}
    />
  </label>
);

const nameOf = (line: Line) =>
  LINES.find(
    ({ line: { delay, jitter, loss } }) =>
      delay === line.delay && jitter === line.jitter && loss === line.loss,
  )?.name;

/** Makes the connection worse while playing, to feel what the engine does about it. */
export const LineStrip = ({
  practice,
  beat,
}: {
  practice: Practice;
  beat: Beat;
}) => {
  const [line, setLine] = useState<Line>(FIRST_LINE);
  const [patience, setPatience] = useState(practice.covers.others);
  const { report } = practice;
  // Read a few times a second: a number that changes every frame cannot be read.
  useWatched(beat, () => Math.floor(performance.now() / 300));
  const change = (next: Line) => {
    setLine(next);
    practice.match.network = networkOf(next);
  };
  const chosen = nameOf(line);
  return (
    <section
      aria-label="Connection"
      className="rise bg-ink/80 pointer-events-auto flex items-center gap-5 rounded-2xl px-5 py-2"
    >
      <div className="bg-paper/10 flex rounded-full p-1">
        {LINES.map(({ name, line: preset }) => (
          <button
            key={name}
            type="button"
            aria-pressed={chosen === name}
            className="aria-pressed:bg-paper aria-pressed:text-ink hover:bg-paper/15 cursor-pointer rounded-full px-3 py-1.5 text-sm transition-colors duration-150"
            onClick={(event) => {
              event.currentTarget.blur();
              change(preset);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <Slider
        label="Delay"
        shown={`${line.delay} ms`}
        value={line.delay}
        most={300}
        step={10}
        onChange={(delay) => change({ ...line, delay })}
      />
      <Slider
        label="Jitter"
        shown={`${line.jitter} ms`}
        value={line.jitter}
        most={100}
        step={5}
        onChange={(jitter) => change({ ...line, jitter })}
      />
      <Slider
        label="Loss"
        shown={`${line.loss} %`}
        value={line.loss}
        most={10}
        step={0.5}
        onChange={(loss) => change({ ...line, loss })}
      />
      <Slider
        label="Patience"
        shown={`${Math.round(patience * 100)} %`}
        value={Math.round(patience * 100)}
        least={50}
        most={100}
        step={5}
        onChange={(value) => {
          practice.covers.others = value / 100;
          setPatience(value / 100);
        }}
      />
      <p className="w-40 text-sm whitespace-nowrap tabular-nums">
        Rival seen {Math.round(report.behindMs)} ms ago
      </p>
    </section>
  );
};
