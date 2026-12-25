import type { SessionStatus } from "@air-jam/engine/play";
import { createRoot } from "react-dom/client";
import { createBot } from "./game/bot";
import { line, ready, Ringer } from "./game/world";
import { LineWatch } from "./line-watch";
import { Hud } from "./menu/hud";
import { Beat } from "./menu/watch";
import { takeSeat } from "./seat";
import "./style.css";
import { createCover } from "./view/cover";
import { createHands } from "./view/hands";
import { showSuzu } from "./view/show";
import { createSound } from "./view/sound";
import { createStage } from "./view/stage";

const NOT_DRAWN =
  "This browser is not drawing the garden. Try updating it, or open Suzu in another one.";
const LONGEST_WARMING_MS = 6000;

const cover = createCover();
const canvas = document.querySelector<HTMLCanvasElement>("#garden")!;
const watching = new URLSearchParams(location.search).has("watch");
const { way, session, practice, report } = takeSeat();
const watch = new LineWatch();
const stand = createBot();

const stage = await createStage(canvas, () =>
  cover.say("The picture stopped. Reload the page to go on."),
).catch((error: unknown) => {
  cover.say(NOT_DRAWN);
  throw error;
});
const hands = createHands(canvas, stage, session);
const sound = createSound(session);
const draw = showSuzu(session, stage, sound);
const beat = new Beat();
createRoot(document.querySelector("#root")!).render(
  <Hud
    session={session}
    beat={beat}
    way={way}
    practice={practice}
    watch={watch}
    onQuiet={sound.mute}
  />,
);

let last = performance.now();
const show = (now: number) => {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  session.frame(now);
  draw(dt);
  beat.tell(now);
};

/** What a player reads while there is no match to show. */
const waitingFor = (status: SessionStatus) => {
  if (status.phase === "refused")
    return `You can’t join: ${status.reason[0].toLowerCase()}${status.reason.slice(1)}`;
  if (status.phase === "outdated")
    return "The game has changed. Reload the page to play.";
  return way === "friend" ? "Looking for the match" : "Raking the sand";
};

/** Draws under the cover until frames come quickly, so the first round starts smooth. */
const warm = { since: 0, quick: 0, done: false, shown: false };
const warmUp = (tookMs: number) => {
  const mine = session.world
    .each(Ringer)
    .some(({ owner }) => owner === session.me);
  if (!mine) {
    cover.say(waitingFor(session.status), session.status.phase === "refused");
    return;
  }
  cover.say("Raking the sand");
  warm.quick = tookMs < 40 ? warm.quick + 1 : 0;
  warm.since ||= performance.now();
  const late = performance.now() - warm.since > LONGEST_WARMING_MS;
  if (warm.quick < 10 && !late) return;
  warm.done = true;
  if (!stage.shows()) return cover.say(NOT_DRAWN);
  warm.shown = true;
  cover.lift();
};

const SAY_AGAIN_MS = 1000;
let saidAt = Number.NEGATIVE_INFINITY;
/**
 * Keeps the match knowing that this player can see the garden and how their
 * line is. A lost match starts anew and has heard neither.
 */
const keepTold = (now: number) => {
  const mine = session.world
    .each(Ringer)
    .find(({ owner }) => owner === session.me);
  if (!mine || now - saidAt < SAY_AGAIN_MS) return;
  if (!mine.ringer.ready) void session.send(ready, {});
  else if (mine.ringer.slowLine !== watch.slow)
    void session.send(line, { slow: watch.slow });
  else return;
  saidAt = now;
};

let running = true;
const frame = (now: number) => {
  if (!running) return;
  requestAnimationFrame(frame);
  const took = now - last;
  if (watching) session.control(stand({ session, now, random: Math.random }));
  else hands.drive();
  show(now);
  if (!warm.done) warmUp(took);
  if (report && session.status.phase === "playing")
    watch.look(now, report.aheadSteps);
  if (warm.shown) keepTold(now);
};
requestAnimationFrame(frame);

if (import.meta.env.DEV)
  // Takes over the clock, so a scripted scene can be filmed frame by frame.
  Object.assign(window, {
    session,
    practice,
    stage,
    show,
    pause: () => {
      running = false;
      return last;
    },
  });
