import { playLocally } from "@air-jam/engine/play";
import { practiceOnline } from "@air-jam/engine/testing";
import { createRoot } from "react-dom/client";
import { createBot } from "./game/bot";
import { suzu } from "./game/game";
import { ready, Ringer } from "./game/world";
import { Hud } from "./menu/hud";
import { FIRST_LINE, networkOf } from "./menu/line-strip";
import { Beat } from "./menu/watch";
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
const asked = new URLSearchParams(location.search);
const watching = asked.has("watch");
const seed = Date.now() >>> 0;
const practice = asked.has("alone")
  ? null
  : practiceOnline(suzu, {
      bots: [createBot()],
      network: networkOf(FIRST_LINE),
      seed,
    });
const session = practice?.session ?? playLocally(suzu, { name: "You", seed });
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
    practice={practice}
    onQuiet={sound.mute}
  />,
);

let last = performance.now();
const show = (now: number) => {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  session.frame(now);
  draw(dt);
  beat.tell();
};

/** Draws under the cover until frames come quickly, so the first round starts smooth. */
const warm = { since: performance.now(), quick: 0, done: false };
const warmUp = (tookMs: number) => {
  const mine = session.world
    .each(Ringer)
    .some(({ owner }) => owner === session.me);
  if (!mine) return;
  warm.quick = tookMs < 40 ? warm.quick + 1 : 0;
  const late = performance.now() - warm.since > LONGEST_WARMING_MS;
  if (warm.quick < 10 && !late) return;
  warm.done = true;
  if (!stage.shows()) return cover.say(NOT_DRAWN);
  cover.lift();
  void session.send(ready, {});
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
