import type { Session } from "@air-jam/engine/play";
import { drawWorld } from "@air-jam/engine/three";
import { Color } from "three/webgpu";
import { ROUND, seconds } from "../game/tuning";
import {
  Body,
  Burst,
  Hurt,
  Rang,
  Ringer,
  Round,
  Slipped,
  Smashed,
} from "../game/world";
import { bellLook } from "./bell-look";
import { Dust } from "./dust";
import { createGarden } from "./garden";
import { colorsOf } from "./palette";
import { ringerLook } from "./ringer-look";
import { Sand } from "./sand";
import { seedLook } from "./seed-look";
import type { Sound } from "./sound";
import type { Stage } from "./stage";

/** Where the rake starts and ends, beyond the field on both sides. */
const EDGE = 11;

/** Puts a session on the stage. Call the result once per frame, after the session's own. */
export const showSuzu = (session: Session, stage: Stage, sound: Sound) => {
  const sand = new Sand();
  const dust = new Dust();
  stage.scene.add(createGarden(), sand.mesh, dust.object);
  const scenery = { session, stage, sand, dust, sound };
  const drawing = drawWorld(session, stage.scene, [
    ringerLook(scenery),
    bellLook(scenery),
    seedLook(scenery),
  ]);

  const sparkOf = (player: number | null) =>
    new Color(colorsOf(session.world, player).light).multiplyScalar(2.2);
  const white = new Color("#fff3d6").multiplyScalar(2);
  session.on(Smashed, ({ at, toward, speed, by }) => {
    const strength = Math.min(1, speed / 32);
    dust.burst(at, 0.35 + strength * 0.7, toward);
    dust.spark(at, 0.8, toward, 10 + Math.round(strength * 16), sparkOf(by));
    sand.crater(at, 1.1 + strength * 0.7, 0.09);
    stage.shake(0.35 + strength * 0.65, toward.x, toward.y);
  });
  session.on(Hurt, ({ at, toward, with: tool, by }) => {
    const strength = tool === "bell" ? 1 : tool === "mallet" ? 0.55 : 0.25;
    dust.burst(at, strength, toward);
    dust.spark(at, 0.8, toward, 8 + strength * 14, white);
    if (tool === "bell") dust.spark(at, 0.8, toward, 14, sparkOf(by));
    stage.shake(strength * 0.95, toward.x, toward.y);
  });
  session.on(Rang, ({ at, toward, speed, against }) => {
    if (against === "ground") return;
    const strength = Math.min(1, speed / 28);
    if (speed > 6) dust.spark(at, 0.7, toward, 4 + strength * 12, white);
    if (speed > 4) stage.shake(strength * 0.55, toward.x, toward.y);
  });
  session.on(Burst, ({ at, by }) => {
    dust.spark(at, 0.4, { x: 0, y: -1 }, 8, sparkOf(by));
    dust.burst(at, 0);
  });
  session.on(Slipped, ({ at }) => dust.burst(at, 0.2));

  // How far the rake has come, and the round it came for.
  let raked = EDGE;
  let rakedFor = 0;
  return (dt: number) => {
    const { world } = session;
    const round = world.facts(Round);
    if (round.number !== rakedFor) {
      rakedFor = round.number;
      raked = -EDGE;
    }
    if (raked < EDGE) {
      // A picture that stuttered past the raking still finds the sand smooth.
      const part =
        round.phase === "ready"
          ? Math.min(1, round.entered / (seconds(ROUND.ready) * 0.55))
          : 1;
      const reach = (part * 2 - 1) * EDGE;
      if (reach > raked) sand.rake(raked, reach);
      raked = Math.max(raked, reach);
    }
    drawing.frame(dt);
    dust.frame(dt);
    sand.render(stage.renderer, dt);
    const mine = world
      .each(Body, Ringer)
      .find(({ owner }) => owner === session.me);
    stage.follow(mine?.body.position.x ?? 0, mine?.body.position.y ?? 0, dt);
    stage.render();
  };
};
