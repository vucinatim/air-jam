import type { Session } from "@air-jam/engine/play";
import { Plane, Raycaster, Vector2, Vector3 } from "three/webgpu";
import { Body, Ringer } from "../game/world";
import type { Stage } from "./stage";

type Button = "strike" | "dash" | "seed";

const MOVES: Record<string, readonly [number, number]> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};
const KEYS: Record<string, Button> = {
  Space: "dash",
  ShiftLeft: "dash",
  KeyE: "seed",
};
const MOUSE: Record<number, Button> = { 0: "strike", 2: "seed" };

/** Keyboard and mouse, turned into the game's controls before each frame. */
export const createHands = (
  canvas: HTMLElement,
  stage: Stage,
  session: Session,
) => {
  const held = new Set<string>();
  const buttons = { strike: false, dash: false, seed: false };
  let aim = { x: 1, y: 0 };
  const report = () => {
    let x = 0;
    let y = 0;
    for (const code of held) {
      const move = MOVES[code];
      if (!move) continue;
      x += move[0];
      y += move[1];
    }
    const length = Math.hypot(x, y) || 1;
    session.control({
      move: { x: x / length, y: y / length },
      aim,
      ...buttons,
    });
  };
  // Reported at once, so a tap shorter than a frame still counts.
  const set = (button: Button, down: boolean) => {
    buttons[button] = down;
    report();
  };
  const pointer = new Vector2(0.3, 0);
  const shoulder = new Plane(new Vector3(0, 1, 0), -0.6);
  const ray = new Raycaster();
  const spot = new Vector3();

  window.addEventListener("keydown", (event) => {
    if (event.repeat || event.metaKey || event.ctrlKey) return;
    held.add(event.code);
    const button = KEYS[event.code];
    if (button) set(button, true);
    if (event.code in MOVES || button) event.preventDefault();
  });
  window.addEventListener("keyup", (event) => {
    held.delete(event.code);
    const button = KEYS[event.code];
    if (button) set(button, false);
  });
  window.addEventListener("blur", () => {
    held.clear();
    for (const button of Object.keys(buttons)) set(button as Button, false);
  });
  window.addEventListener("pointermove", (event) => {
    pointer.set(
      (event.clientX / window.innerWidth) * 2 - 1,
      1 - (event.clientY / window.innerHeight) * 2,
    );
  });
  canvas.addEventListener("pointerdown", (event) => {
    const button = MOUSE[event.button];
    if (button) set(button, true);
  });
  window.addEventListener("pointerup", (event) => {
    const button = MOUSE[event.button];
    if (button) set(button, false);
  });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  return {
    /** Turns what is held into controls; call it once a frame, before the session's. */
    drive() {
      const mine = session.world
        .each(Body, Ringer)
        .find(({ owner }) => owner === session.me);
      ray.setFromCamera(pointer, stage.camera);
      if (mine && ray.ray.intersectPlane(shoulder, spot)) {
        const { position } = mine.body;
        const x = spot.x - position.x;
        const y = spot.z - position.y;
        const away = Math.hypot(x, y);
        if (away > 0.05) aim = { x: x / away, y: y / away };
      }
      report();
    },
  };
};
