import type { PlayerId } from "@air-jam/engine";
import type { ClientReport } from "@air-jam/engine/net/client";
import type { Session, SessionStatus } from "@air-jam/engine/play";
import type { Practice } from "@air-jam/engine/testing";
import { useState } from "react";
import { RINGER, ROUND } from "../game/tuning";
import { Ringer, Round } from "../game/world";
import type { Way } from "../seat";
import { colorsOf, PLACE_COLORS } from "../view/palette";
import { LineStrip } from "./line-strip";
import { useWatched, type Beat } from "./watch";

interface HudProps {
  readonly session: Session;
  readonly beat: Beat;
  readonly way: Way;
  /** The line in between, when there is one to spoil. */
  readonly practice: Practice | null;
  readonly invitation: string | null;
  readonly report: ClientReport | null;
  readonly onQuiet: (quiet: boolean) => void;
}

const count = (amount: number) => Array.from({ length: amount }, (_, i) => i);

const slowWords = (own: boolean, full: boolean) => {
  if (!own) return "Slow connection on their side";
  return full
    ? "Connection full. Your ringer waits until it clears"
    : "Slow connection. It’s the line, not you";
};

/** Three beads and the words beside them, while a connection is slow. */
const SlowSign = ({
  words,
  mirrored = false,
}: {
  words: string | null;
  mirrored?: boolean;
}) => (
  <p
    role="status"
    className={`flex w-fit items-center gap-2 rounded-full px-3 py-1 transition duration-300 ${mirrored ? "flex-row-reverse" : ""} ${words ? "bg-ink/70" : "-translate-y-1 opacity-0"}`}
  >
    {words && (
      <>
        <span
          aria-hidden
          className={`flex gap-1 ${mirrored ? "flex-row-reverse" : ""}`}
        >
          {count(3).map((index) => (
            <span
              key={index}
              className="late bg-gold size-1.5 rounded-full"
              style={{ animationDelay: `${index * 200}ms` }}
            />
          ))}
        </span>
        {words}
      </>
    )}
  </p>
);

/** Two who play directly share one connection, and nobody can say whose fault it is. */
const LineBetween = ({
  session,
  beat,
  report,
}: Pick<HudProps, "session" | "beat" | "report">) => {
  const words = useWatched(beat, () => {
    const { decidedBy, me, status, world } = session;
    if (decidedBy === null || status.phase !== "playing") return null;
    const other = world.players.find(({ id }) => id !== decidedBy);
    if (!other?.connected) return null;
    if (me === other.id && report?.poor)
      return "The line between you is full. Your ringer waits";
    return other.slow ? "Slow connection between you" : null;
  });
  return (
    <div className="absolute inset-x-0 top-6 flex justify-center">
      <SlowSign words={words} />
    </div>
  );
};

const Side = ({
  session,
  beat,
  report,
  player,
}: Pick<HudProps, "session" | "beat" | "report"> & {
  player: PlayerId;
}) => {
  const mine = () =>
    session.world.each(Ringer).find(({ owner }) => owner === player);
  const health = useWatched(beat, () => mine()?.ringer.health ?? 0);
  const wins = useWatched(beat, () => mine()?.ringer.wins ?? 0);
  const own = useWatched(beat, () => session.me) === player;
  const slowly = useWatched(beat, () =>
    session.decidedBy === null && session.world.player(player)?.slow
      ? slowWords(own, report?.poor ?? false)
      : null,
  );
  const place = useWatched(beat, () => mine()?.ringer.place ?? 0);
  const right = place % 2 === 1;
  const colors = PLACE_COLORS[place];
  const name = own ? "You" : colors.name;
  return (
    <section
      className={`flex flex-col gap-2 ${right ? "ml-auto items-end" : "items-start"}`}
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
      <SlowSign words={slowly} mirrored={right} />
    </section>
  );
};

const Call = ({
  session,
  beat,
  way,
}: Pick<HudProps, "session" | "beat" | "way">) => {
  const line = useWatched(beat, () => {
    const { world } = session;
    const { phase, entered, number, winner } = world.facts(Round);
    const mine = winner === session.me;
    const { name } = colorsOf(world, winner);
    if (phase === "practice" && way === "friend") return "Waiting for a friend";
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
      className="call text-ink absolute inset-x-0 top-[25%] text-center text-6xl"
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
  ["E", "sow a seed"],
] as const;

const HINTS_FOR_MS = 40_000;

const WAYS = [
  { way: "bot", href: "?", says: "Fight the bot" },
  { way: "friend", href: "?friend", says: "Fight a friend" },
  { way: "alone", href: "?alone", says: "Practise alone" },
] as const satisfies readonly { way: Way; href: string; says: string }[];

const troubleOf = (status: SessionStatus): string | null => {
  switch (status.phase) {
    case "reconnecting":
      return "Connection lost. Coming back to your seat";
    case "waiting":
      return "Waiting for your friend to come back";
    case "refused":
      return `No seat here: ${status.reason}`;
    case "outdated":
      return "The game has changed. Reload the page to play on.";
    case "broken":
      return `The game broke: ${status.reason}`;
    default:
      return null;
  }
};

const Invitation = ({
  session,
  beat,
  link,
}: Pick<HudProps, "session" | "beat"> & { link: string }) => {
  const [copied, setCopied] = useState<"no" | "yes" | "refused">("no");
  const alone = useWatched(beat, () => session.world.players.length < 2);
  if (!alone) return null;
  const place =
    "rise bg-ink text-paper pointer-events-auto absolute inset-x-0 top-[73%] mx-auto w-fit rounded-full px-6 py-3 text-lg";
  // Some browsers keep the clipboard to themselves; the link can still be taken by hand.
  if (copied === "refused")
    return <p className={`${place} select-text`}>{link}</p>;
  return (
    <button
      type="button"
      className={`${place} hover:bg-ink/85 focus-visible:outline-ink cursor-pointer transition duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-97`}
      onClick={(event) => {
        event.currentTarget.blur();
        navigator.clipboard.writeText(link).then(
          () => setCopied("yes"),
          () => setCopied("refused"),
        );
      }}
    >
      {copied === "yes"
        ? "Copied. Send it to your friend"
        : "Copy the link for a friend"}
    </button>
  );
};

export const Hud = ({
  session,
  beat,
  way,
  practice,
  invitation,
  report,
  onQuiet,
}: HudProps) => {
  const [quiet, setQuiet] = useState(false);
  const [spoiling, setSpoiling] = useState(false);
  const trouble = useWatched(beat, () => troubleOf(session.status));
  const seated = useWatched(beat, () =>
    session.world
      .each(Ringer)
      .sort((one, other) => one.ringer.place - other.ringer.place)
      .map(({ owner }) => owner)
      .join(" "),
  );
  const known = useWatched(beat, () => performance.now() > HINTS_FOR_MS);
  return (
    <main className="font-suzu text-paper pointer-events-none fixed inset-0 p-6 text-shadow-sm">
      <div className="flex items-start justify-between">
        {seated
          .split(" ")
          .filter(Boolean)
          .map((id) => (
            <Side
              key={id}
              session={session}
              beat={beat}
              report={report}
              player={Number(id)}
            />
          ))}
      </div>
      <LineBetween session={session} beat={beat} report={report} />
      <Call session={session} beat={beat} way={way} />
      {invitation && (
        <Invitation session={session} beat={beat} link={invitation} />
      )}
      <footer className="absolute inset-x-6 bottom-5 flex items-center justify-between gap-4">
        <nav className={`flex items-center gap-1 ${spoiling ? "hidden" : ""}`}>
          {WAYS.filter((one) => one.way !== way).map(({ href, says }) => (
            <a key={href} className="quiet-button" href={href}>
              {says}
            </a>
          ))}
        </nav>
        {practice && spoiling ? (
          <LineStrip practice={practice} beat={beat} />
        ) : (
          <ul
            className={`bg-ink/55 hidden gap-6 rounded-full px-5 py-2 whitespace-nowrap transition-opacity duration-700 lg:flex ${known ? "opacity-0" : ""}`}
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
      {trouble && (
        <p
          role="alert"
          className="rise bg-ink/80 absolute top-6 left-1/2 -translate-x-1/2 rounded-full px-5 py-2 text-lg"
        >
          {trouble}
        </p>
      )}
    </main>
  );
};
