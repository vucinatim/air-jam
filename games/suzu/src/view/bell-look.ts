import { look } from "@air-jam/engine/three";
import { Lamp } from "@air-jam/engine/three/lamp";
import {
  abs,
  float,
  length,
  max,
  mix,
  mx_noise_float,
  normalView,
  positionLocal,
  positionViewDirection,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import {
  Color,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from "three/webgpu";
import { isFrozen } from "../game/ringer";
import { BELL } from "../game/tuning";
import { BellBody, Rang, Smashed } from "../game/world";
import { approach, clamp01, Spring } from "./motion";
import { colorsOf } from "./palette";
import { Ribbon } from "./ribbon";
import type { Scenery } from "./scenery";

const TRAIL_POINTS = 22;

export const bellLook = ({ sand, dust, stage }: Scenery) => {
  // Made once for every bell: a new material or light has the graphics card prepare again, which is a stutter.

  const glowColor = uniform(new Color("#ffffff"));
  const glow = uniform(0);

  const bronze = new MeshStandardNodeMaterial({ metalness: 0.95 });
  const at = positionLocal.div(BELL.radius);
  const patina = mx_noise_float(at.mul(2.6)).mul(0.5).add(0.5);
  // The slit of a round bell: two eyes and the line between them.
  const eyes = length(vec2(abs(at.x).sub(0.62), at.z)).sub(0.13);
  const line = max(abs(at.z).sub(0.045), abs(at.x).sub(0.62));
  const slit = smoothstep(0.012, -0.012, eyes.min(line)).mul(
    smoothstep(0, -0.1, at.y),
  );
  const facing = normalView.dot(positionViewDirection).max(0);
  // Lit, the bronze itself takes the colour of whoever struck it.
  const metal = mix(
    mix(vec3(0.95, 0.62, 0.28), vec3(0.62, 0.36, 0.17), patina),
    glowColor,
    glow.clamp(0, 1).mul(0.85),
  );
  bronze.colorNode = mix(metal, vec3(0.02, 0.012, 0.01), slit);
  bronze.roughnessNode = mix(float(0.26), float(0.46), patina);
  bronze.emissiveNode = glowColor
    .mul(glow)
    .mul(slit.mul(14).add(float(1).sub(facing).pow(1.7).mul(3.2)).add(0.38));

  const sphere = new SphereGeometry(BELL.radius, 56, 40);
  const ring = new TorusGeometry(BELL.radius * 0.995, 0.045, 12, 72);
  const lamp = new Lamp("#ffffff", 0, 6, 1.6);
  stage.scene.add(lamp);
  const trailMaterial = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
  });
  trailMaterial.colorNode = glowColor.mul(1.5);
  trailMaterial.opacityNode = float(1)
    .sub(uv().x)
    .pow(1.6)
    .mul(smoothstep(0, 0.25, uv().y))
    .mul(smoothstep(1, 0.75, uv().y))
    .mul(glow.clamp(0, 1))
    .mul(0.72);

  return look(BellBody, (_self, session) => {
    const shell = new Group();
    const ball = new Mesh(sphere, bronze);
    const band = new Mesh(ring, bronze);
    band.rotation.x = Math.PI / 2;
    ball.castShadow = band.castShadow = true;
    ball.receiveShadow = true;
    shell.add(ball, band);
    const squash = new Group();
    squash.add(shell);

    const trail = new Ribbon(TRAIL_POINTS, trailMaterial);
    const points = new Float32Array(TRAIL_POINTS * 3);
    let trailStep = 0;

    const object = new Group();
    object.add(squash, trail.mesh);

    const turn = new Quaternion();
    const axis = new Vector3();
    const plump = new Spring(1, 620, 17);
    const last = { x: 0, y: 0 };
    let settled = false;
    let airborne = true;

    const stops = [
      session.on(Smashed, () => plump.kick(-6)),
      session.on(Rang, ({ speed }) => plump.kick(-Math.min(6, speed * 0.2))),
    ];

    return {
      object,
      frame({ body: { position, velocity }, bell }, { dt, time, world }) {
        const x = position.x - last.x;
        const y = position.y - last.y;
        const distance = settled ? Math.hypot(x, y) : 0;
        const speed = Math.hypot(velocity.x, velocity.y);
        const held = isFrozen(bell);
        if (distance > 1e-5) {
          axis.set(y / distance, 0, -x / distance);
          turn.setFromAxisAngle(axis, distance / BELL.radius);
          shell.quaternion.premultiply(turn).normalize();
          if (bell.height === 0)
            sand.groove(
              last,
              position,
              0.62,
              0.075 + 0.055 * clamp01(speed / 25),
            );
        }
        if (airborne && bell.height === 0) {
          airborne = false;
          sand.crater(position, 1.9, 0.12);
          dust.burst(position, 1);
          stage.shake(0.9, 0.2, 1);
          plump.kick(-9);
        }
        if (speed > 14 && !held && settled && Math.random() < dt * 40)
          dust.kick(
            position,
            { x: -velocity.x / speed, y: -velocity.y / speed },
            3,
            speed * 0.22,
          );
        last.x = position.x;
        last.y = position.y;

        const lit = bell.litBy !== null;
        if (lit)
          (glowColor.value as Color).set(colorsOf(world, bell.litBy).main);
        glow.value = approach(
          glow.value,
          lit ? 0.75 + bell.rally * 0.16 : 0,
          lit ? 40 : 5,
          dt,
        );
        lamp.color.copy(glowColor.value as Color);
        lamp.intensity = glow.value * 16;
        lamp.position.set(position.x, 1.5, position.y);

        const tall = plump.frame(dt);
        const wide = 1 / Math.sqrt(Math.max(0.6, tall));
        squash.scale.set(wide, tall, wide);
        const shiver = held ? 0.055 : 0;
        squash.position.set(
          position.x + Math.sin(time * 162) * shiver,
          BELL.radius * tall - 0.06 + bell.height,
          position.y + Math.cos(time * 198) * shiver,
        );

        const from = [position.x, 0.42, position.y];
        if (!settled) {
          for (let point = 0; point < TRAIL_POINTS; point += 1)
            points.set(from, point * 3);
          settled = true;
        }
        trailStep += dt;
        if (trailStep > 1 / 60) {
          trailStep %= 1 / 60;
          points.copyWithin(3, 0, (TRAIL_POINTS - 1) * 3);
        }
        points.set(from, 0);
        trail.shape(points, (along) => BELL.radius * 0.8 * (1 - along * 0.85));
      },
      dispose() {
        for (const stop of stops) stop();
        trail.mesh.geometry.dispose();
        glow.value = 0;
        lamp.intensity = 0;
      },
    };
  });
};
