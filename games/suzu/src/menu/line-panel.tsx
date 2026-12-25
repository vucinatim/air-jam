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
  most,
  step = 1,
  onChange,
}: {
  label: string;
  shown: string;
  value: number;
  most: number;
  step?: number;
  onChange: (value: number) => void;
}) => (
  <label className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
    <span>{label}</span>
    <span className="tabular-nums">{shown}</span>
    <input
      type="range"
      min={0}
      max={most}
      step={step}
      value={value}
      className="accent-gold col-span-2 h-6 w-full cursor-pointer"
      onChange={(event) => onChange(Number(event.currentTarget.value))}
      // Keys belong to the game again as soon as the slider is let go.
      onPointerUp={(event) => event.currentTarget.blur()}
    />
  </label>
);

/** Makes the connection worse while playing, to feel what the engine does about it. */
export const LinePanel = ({
  practice,
  beat,
}: {
  practice: Practice;
  beat: Beat;
}) => {
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState<Line>(FIRST_LINE);
  const [patience, setPatience] = useState(practice.covers.others);
  const { report } = practice;
  const tenths = useWatched(beat, () => Math.floor(performance.now() / 300));
  const roundTrip = Math.round(report.roundTripMs);
  const behind = Math.round(report.behindMs);
  const change = (next: Line) => {
    setLine(next);
    practice.match.network = networkOf(next);
  };
  const chosen = LINES.find(
    ({ line: { delay, jitter, loss } }) =>
      delay === line.delay && jitter === line.jitter && loss === line.loss,
  );
  return (
    <div className="pointer-events-auto relative">
      {open && (
        <section
          aria-label="Connection"
          className="rise bg-ink/85 text-paper absolute right-0 bottom-12 flex w-80 origin-bottom-right flex-col gap-4 rounded-2xl p-5 text-base"
          data-sample={tenths}
        >
          <div className="bg-paper/10 grid grid-cols-4 gap-1 rounded-full p-1">
            {LINES.map(({ name, line: preset }) => (
              <button
                key={name}
                type="button"
                aria-pressed={chosen?.name === name}
                className="aria-pressed:bg-paper aria-pressed:text-ink hover:bg-paper/15 cursor-pointer rounded-full py-1.5 text-sm transition-colors duration-150"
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
            label="Delay, there and back"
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
            label="Lost packets"
            shown={`${line.loss} %`}
            value={line.loss}
            most={10}
            step={0.5}
            onChange={(loss) => change({ ...line, loss })}
          />
          <Slider
            label="Rival: recent or smooth"
            shown={`${Math.round(patience * 100)} %`}
            value={Math.round((patience - 0.5) * 100)}
            most={50}
            step={5}
            onChange={(value) => {
              practice.covers.others = 0.5 + value / 100;
              setPatience(practice.covers.others);
            }}
          />
          <dl className="border-paper/20 grid grid-cols-[1fr_auto] gap-y-1 border-t pt-3 tabular-nums">
            <dt>Measured round trip</dt>
            <dd>{roundTrip} ms</dd>
            <dt>Rival is shown from</dt>
            <dd>{behind} ms ago</dd>
          </dl>
        </section>
      )}
      <button
        type="button"
        aria-expanded={open}
        className="quiet-button"
        onClick={(event) => {
          event.currentTarget.blur();
          setOpen(!open);
        }}
      >
        Line: {chosen?.name.toLowerCase() ?? `${line.delay} ms`}
      </button>
    </div>
  );
};
