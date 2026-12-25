import { playLocally } from "@air-jam/engine/play";
import { practiceOnline } from "@air-jam/engine/testing";
import { createRoot } from "react-dom/client";
import { createBot } from "./game/bot";
import { suzu } from "./game/game";
import { Hud } from "./menu/hud";
import { FIRST_LINE, networkOf } from "./menu/line-panel";
import { Beat } from "./menu/watch";
import "./style.css";
import { createHands } from "./view/hands";
import { showSuzu } from "./view/show";
import { createSound } from "./view/sound";
import { createStage } from "./view/stage";

const canvas = document.querySelector<HTMLCanvasElement>("#garden")!;
const asked = new URLSearchParams(location.search);
const alone = asked.has("alone");
const watching = asked.has("watch");
const seed = Date.now() >>> 0;
const practice = alone
  ? null
  : practiceOnline(suzu, {
      bots: [createBot()],
      network: networkOf(FIRST_LINE),
      seed,
    });
const session = practice?.session ?? playLocally(suzu, { name: "You", seed });
const stand = createBot();

const stage = await createStage(canvas);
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
  if (watching) session.control(stand({ session, now, random: Math.random }));
  session.frame(now);
  draw(dt);
  beat.tell();
};
let running = true;
const frame = (now: number) => {
  if (!running) return;
  requestAnimationFrame(frame);
  if (!watching) hands.drive();
  show(now);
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
