import type { PlayerId } from "@air-jam/engine";
import type { Session } from "@air-jam/engine/play";
import type { Practice } from "@air-jam/engine/testing";
import { useState } from "react";
import { RINGER, ROUND } from "../game/tuning";
import { Ringer, Round } from "../game/world";
import { seatColors } from "../view/palette";
import { LineStrip } from "./line-strip";
import { useWatched, type Beat } from "./watch";

interface HudProps {
  readonly session: Session;
  readonly beat: Beat;
  /** The line in between, when there is one to spoil. */
  readonly practice: Practice | null;
  readonly onQuiet: (quiet: boolean) => void;
}

const count = (amount: number) => Array.from({ length: amount }, (_, i) => i);

const Side = ({
  session,
  beat,
  player,
}: Pick<HudProps, "session" | "beat"> & { player: PlayerId }) => {
  const mine = () =>
    session.world.each(Ringer).find(({ owner }) => owner === player);
  const health = useWatched(beat, () => mine()?.ringer.health ?? 0);
  const wins = useWatched(beat, () => mine()?.ringer.wins ?? 0);
  const colors = seatColors(player);
  const name =
    useWatched(beat, () => session.me) === player ? "You" : colors.name;
  const right = player % 2 === 0;
  return (
    <section
      className={`flex flex-col gap-2 ${right ? "items-end" : "items-start"}`}
      aria-label={`${name}: ${health} health, ${wins} rounds won`}
    >
      <div
        className={`flex items-center gap-3 ${right ? "flex-row-reverse" : ""}`}
      >
        <span className="text-2xl leading-none">{name}</span>
        <span className={`flex gap-1.5 ${right ? "flex-row-reverse" : ""}`}>
          {count(ROUND.wins).map((index) => (
            <span
              key={index}
              className="border-paper/70 size-2.5 rounded-full border transition-colors duration-300"
              style={{
                backgroundColor: index < wins ? "var(--color-gold)" : undefined,
              }}
            />
          ))}
        </span>
      </div>
      <div className={`flex gap-1.5 ${right ? "flex-row-reverse" : ""}`}>
        {count(RINGER.health).map((index) => (
          <span
            key={index}
            className="bg-ink/45 ring-paper/20 h-3.5 w-9 overflow-hidden rounded-full ring-1"
          >
            <span
              className={`block size-full rounded-full transition duration-300 ease-out ${right ? "origin-right" : "origin-left"}`}
              style={{
                backgroundColor: colors.main,
                boxShadow: `inset 0 1px 0 ${colors.light}`,
                transform: `scaleX(${index < health ? 1 : 0})`,
              }}
            />
          </span>
        ))}
      </div>
    </section>
  );
};

const Call = ({ session, beat }: Pick<HudProps, "session" | "beat">) => {
  const line = useWatched(beat, () => {
    const { world } = session;
    const { phase, entered, number, winner } = world.facts(Round);
    const mine = winner === session.me;
    const { name } = seatColors(winner);
    if (phase === "ready") return `Round ${number}`;
    if (phase === "over" && entered > 0.65) {
      if (winner === null) return "Both down";
      return mine ? "You take it" : `${name} takes it`;
    }
    if (phase === "won" && entered > 0.65)
      return mine ? "You win" : `${name} wins`;
    return "";
  });
  return (
    <p
      key={line}
      role="status"
      className="call text-ink absolute inset-x-0 top-[25%] text-center text-7xl"
    >
      {line}
    </p>
  );
};

const KEYS = [
  ["W A S D", "run"],
  ["Mouse", "aim"],
  ["Click", "strike"],
  ["Space", "dash"],
  ["E or right click", "sow a seed"],
] as const;

export const Hud = ({ session, beat, practice, onQuiet }: HudProps) => {
  const [quiet, setQuiet] = useState(false);
  const [spoiling, setSpoiling] = useState(false);
  const broken = useWatched(beat, () =>
    session.status.phase === "broken" ? session.status.reason : null,
  );
  const known = useWatched(beat, () => session.world.tick > 60 * 25);
  return (
    <main className="font-suzu text-paper pointer-events-none fixed inset-0 p-6 text-shadow-sm">
      <div className="flex items-start justify-between">
        <Side session={session} beat={beat} player={1} />
        {practice && <Side session={session} beat={beat} player={2} />}
      </div>
      <Call session={session} beat={beat} />
      <footer className="absolute inset-x-6 bottom-5 flex items-center justify-between">
        <a className="quiet-button" href={practice ? "?alone" : "?"}>
          {practice ? "Practise alone" : "Fight the bot"}
        </a>
        {practice && spoiling ? (
          <LineStrip practice={practice} beat={beat} />
        ) : (
          <ul
            className={`bg-ink/55 flex gap-6 rounded-full px-5 py-2 transition-opacity duration-700 ${known ? "opacity-0" : ""}`}
          >
            {KEYS.map(([key, does]) => (
              <li key={key} className="flex items-baseline gap-2">
                <kbd className="bg-paper/20 font-suzu rounded-md px-2 py-0.5 text-sm">
                  {key}
                </kbd>
                <span className="text-base">{does}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-1">
          {practice && (
            <button
              type="button"
              aria-pressed={spoiling}
              className="quiet-button"
              onClick={(event) => {
                event.currentTarget.blur();
                setSpoiling(!spoiling);
              }}
            >
              Connection
            </button>
          )}
          <button
            type="button"
            className="quiet-button"
            onClick={(event) => {
              event.currentTarget.blur();
              onQuiet(!quiet);
              setQuiet(!quiet);
            }}
          >
            {quiet ? "Sound off" : "Sound on"}
          </button>
        </div>
      </footer>
      {broken && (
        <p className="absolute inset-x-0 top-1/2 text-center text-2xl">
          The game broke: {broken}
        </p>
      )}
    </main>
  );
};
