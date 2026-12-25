import { playLocally } from "@air-jam/engine/play";
import { createRoot } from "react-dom/client";
import { createBot } from "./game/bot";
import { suzu } from "./game/game";
import { Hud } from "./menu/hud";
import { Beat } from "./menu/watch";
import "./style.css";
import { createHands } from "./view/hands";
import { showSuzu } from "./view/show";
import { createSound } from "./view/sound";
import { createStage } from "./view/stage";

const canvas = document.querySelector<HTMLCanvasElement>("#garden")!;
const alone = new URLSearchParams(location.search).has("alone");
const session = playLocally(suzu, {
  players: alone ? ["You"] : ["You", "Bot"],
  seed: Date.now() >>> 0,
});
const bot = createBot(2, Math.random);

const stage = await createStage(canvas);
const hands = createHands(canvas, stage);
const sound = createSound(session);
const draw = showSuzu(session, stage, sound);
const beat = new Beat();
createRoot(document.querySelector("#root")!).render(
  <Hud session={session} beat={beat} alone={alone} onQuiet={sound.mute} />,
);

let last = performance.now();
const show = (now: number) => {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  if (!alone) bot(session);
  session.frame(now);
  draw(dt);
  beat.tell();
};
let running = true;
const frame = (now: number) => {
  if (!running) return;
  requestAnimationFrame(frame);
  hands.drive(session);
  show(now);
};
requestAnimationFrame(frame);

if (import.meta.env.DEV)
  // Takes over the clock, so a scripted scene can be filmed frame by frame.
  Object.assign(window, {
    session,
    stage,
    show,
    pause: () => {
      running = false;
      return last;
    },
  });
