import { look } from "@air-jam/engine/three";
import {
  atan,
  float,
  mx_noise_float,
  positionLocal,
  smoothstep,
  uniform,
  vec2,
} from "three/tsl";
import {
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  RingGeometry,
  Vector3,
} from "three/webgpu";
import { actAge, isFrozen } from "../game/ringer";
import { DASH, STRIKE } from "../game/tuning";
import { Hurt, RingerBody } from "../game/world";
import { ActClock } from "./act-clock";
import { approach, approachAngle, clamp01, easeOut, Spring } from "./motion";
import { PLACE_COLORS } from "./palette";
import { Ribbon } from "./ribbon";
import { createRingerBody, HAT_HEIGHT } from "./ringer-body";
import type { Scenery } from "./scenery";

const SCARF_POINTS = 9;
const SCARF_LINK = 0.15;

/** Where the mallet points through a swing, in radians from ahead; the other side is its mirror. */
const swingAngle = (age: number) => {
  if (age < STRIKE.from)
    return -1.9 - 0.35 * easeOut(clamp01(age / STRIKE.from));
  const through = easeOut(
    clamp01((age - STRIKE.from + 1) / (STRIKE.to - STRIKE.from + 1)),
  );
  return -2.25 + 4.25 * through;
};

/** The stroke a swing leaves in the air, like one pull of a dry brush. */
const createStroke = (color: string) => {
  const progress = uniform(0);
  const strength = uniform(0);
  const side = uniform(1);
  const material = new MeshBasicNodeMaterial({
    color,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
  const angle = atan(positionLocal.y.mul(side), positionLocal.x);
  const along = angle.add(2.0).div(3.9);
  const radius = positionLocal.xy.length();
  const across = radius.sub(0.62).div(1.13);
  const bristles = mx_noise_float(vec2(radius.mul(17), angle.mul(1.2)))
    .mul(0.5)
    .add(0.5);
  const tail = smoothstep(progress.sub(0.85), progress, along);
  const front = float(1).sub(smoothstep(progress.sub(0.02), progress, along));
  const edge = smoothstep(0, 0.35, across).mul(smoothstep(1, 0.88, across));
  material.opacityNode = smoothstep(
    float(1).sub(tail).mul(0.85),
    float(1).sub(tail).mul(0.85).add(0.22),
    bristles.mul(0.75).add(0.3),
  )
    .mul(front)
    .mul(edge)
    .mul(strength);
  const mesh = new Mesh(new RingGeometry(0.62, 1.75, 72, 1), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.66;
  const turned = new Group();
  turned.add(mesh);
  return { object: turned, mesh, progress, strength, side, material };
};

export const ringerLook = ({ sand, dust, sound }: Scenery) =>
  look(RingerBody, (self, session) => {
    const colors = PLACE_COLORS[self.ringer.place];
    const body = createRingerBody(colors);
    const stroke = createStroke("#fffaf0");
    const scarf = new Ribbon(
      SCARF_POINTS,
      new MeshStandardNodeMaterial({ color: colors.light, roughness: 0.8 }),
    );
    scarf.mesh.castShadow = true;

    // Stretching along the way of travel needs a turn before it and one back.
    const stretch = new Group();
    const unstretch = new Group();
    const tilt = new Group();
    stretch.add(unstretch);
    unstretch.add(tilt);
    tilt.add(body.root);
    const object = new Group();
    object.add(stretch, stroke.object, scarf.mesh);

    const points = new Float32Array(SCARF_POINTS * 3);
    const drift = new Float32Array(SCARF_POINTS * 3);
    const neck = new Vector3();
    const tall = new Spring(1, 520, 24);
    const tiltX = new Spring(0, 260, 21);
    const tiltZ = new Spring(0, 260, 21);
    let yaw = -self.ringer.facing;
    let swingYaw = -2.3;
    let swingUp = 0.9;
    let swingSide = 1;
    let gait = 0;
    let flash = 0;
    let strokeAge = 1;
    let blink = 2;
    let act = self.ringer.act;
    const clock = new ActClock(self.ringer.act, actAge(self.ringer));
    let lastAge = 0;
    let settled = false;
    const last = { x: 0, y: 0 };
    const lastStep = { x: 0, y: 0 };
    const speedBefore = { x: 0, y: 0 };

    const stopHurt = session.on(Hurt, ({ who }) => {
      if (who === self.owner) flash = 1;
    });

    return {
      object,
      frame({ body: { position, velocity }, ringer }, { dt, time }) {
        const age = clock.read(ringer.act, actAge(ringer));
        const held = isFrozen(ringer);
        const began = ringer.act !== act || age < lastAge - 1;
        if (began && ringer.act === "strike" && act !== "strike")
          swingSide = -swingSide;
        if (began && ringer.act === "dash") {
          tall.kick(-5);
          dust.kick(
            position,
            { x: -ringer.heading.x, y: -ringer.heading.y },
            16,
            8,
          );
        }
        if (act === "dash" && ringer.act === "free") tall.kick(3.4);
        act = ringer.act;
        lastAge = age;

        const speed = Math.hypot(velocity.x, velocity.y);
        const out = act === "out";
        const dashing = act === "dash";
        const striking = act === "strike";

        stretch.position.set(position.x, 0, position.y);
        const travel = Math.atan2(velocity.y, velocity.x);
        const pull = dashing ? 0.3 * (1 - clamp01(age / DASH.steps)) + 0.08 : 0;
        const height = tall.frame(dt);
        stretch.rotation.y = -travel;
        unstretch.rotation.y = travel;
        const wide = 1 / Math.sqrt(Math.max(0.5, height));
        stretch.scale.set(
          wide * (1 + pull),
          height * (1 - pull * 0.35),
          wide * (1 - pull * 0.3),
        );
        if (held) {
          stretch.position.x += Math.sin(time * 144) * 0.05;
          stretch.position.z += Math.cos(time * 186) * 0.05;
        }

        const pushX = dt > 0 ? (velocity.x - speedBefore.x) / dt : 0;
        const pushY = dt > 0 ? (velocity.y - speedBefore.y) / dt : 0;
        speedBefore.x = velocity.x;
        speedBefore.y = velocity.y;
        const limit = (value: number, most: number) =>
          Math.max(-most, Math.min(most, value));
        const thrown = act === "stagger" ? -0.055 : dashing ? 0.021 : 0.02;
        const leanX = out
          ? limit(velocity.x, 1) * 0.2
          : velocity.x * thrown + limit(pushX, 90) * 0.0016;
        const leanY = out
          ? limit(velocity.y, 1) * 0.2
          : velocity.y * thrown + limit(pushY, 90) * 0.0016;
        tilt.rotation.z = -tiltX.frame(dt, leanX);
        tilt.rotation.x = tiltZ.frame(dt, leanY);

        // Beaten, a ringer turns so as to fall back into the field, never over its edge.
        yaw = approachAngle(
          yaw,
          out ? -Math.atan2(position.y, position.x) : -ringer.facing,
          out ? 12 : 30,
          dt,
        );
        const angle = striking ? swingAngle(age) : 0;
        body.root.rotation.y = yaw + (striking ? angle * 0.16 * swingSide : 0);
        body.root.rotation.z = approach(
          body.root.rotation.z,
          out ? 1.45 : 0,
          out ? 9 : 14,
          dt,
        );
        body.root.position.y = approach(
          body.root.position.y,
          out ? 0.3 : 0,
          10,
          dt,
        );

        if (striking && age < STRIKE.steps * 0.8) {
          swingYaw = angle * swingSide;
          swingUp = approach(swingUp, age < STRIKE.from ? 0.35 : 0.02, 40, dt);
        } else {
          swingYaw = approachAngle(
            swingYaw,
            (dashing ? 2.7 : 2.25) * swingSide,
            dashing ? 24 : 15,
            dt,
          );
          swingUp = approach(swingUp, dashing ? 0.25 : 0.85, 13, dt);
        }
        const running = !out && !dashing && !held ? clamp01(speed / 8) : 0;
        gait += speed * dt * 1.9;
        const bob = Math.abs(Math.sin(gait)) * running;
        const breath = Math.sin(time * 2.6) * 0.012;
        body.chest.position.y = bob * 0.1 + breath;
        body.chest.rotation.x = Math.sin(gait) * 0.07 * running;
        body.swing.rotation.set(0, swingYaw, swingUp + bob * 0.09 + breath * 2);
        body.sleeves.forEach((sleeve, index) => {
          const side = index === 0 ? -1 : 1;
          sleeve.position.set(
            Math.cos(swingYaw) * 0.12 + 0.04,
            0.62,
            side * 0.26 - Math.sin(swingYaw) * 0.1,
          );
          sleeve.rotation.set(0, swingYaw, Math.PI / 2 - 0.3, "YZX");
        });
        body.feet.forEach((foot, index) => {
          const phase = gait + index * Math.PI;
          const side = index === 0 ? -1 : 1;
          const step = Math.sin(phase) * 0.24 * running;
          const way = -ringer.facing - travel;
          foot.position.set(
            0.04 + Math.cos(way) * step + (dashing ? -0.22 : 0),
            0.075 + Math.max(0, Math.cos(phase)) * 0.14 * running,
            side * 0.17 - Math.sin(way) * step,
          );
        });
        body.head.rotation.x = -tilt.rotation.x * 0.5;
        body.hat.rotation.x = Math.sin(gait) * 0.05 * running;
        body.hat.position.y =
          HAT_HEIGHT + (tall.value - 1) * 0.5 + (dashing ? 0.02 : 0);

        blink -= dt;
        if (blink < -0.11) blink = 1.5 + Math.random() * 3;
        const shut = act === "stagger" || out || blink < 0;
        body.eyes.scale.y = approach(
          body.eyes.scale.y,
          shut ? 0.14 : 1,
          45,
          dt,
        );
        flash = held ? flash : Math.max(0, flash - dt * 7);
        body.flash(flash * 0.4);

        if (striking && age >= STRIKE.from - 1) strokeAge = 0;
        else strokeAge += dt;
        stroke.object.position.set(position.x, 0, position.y);
        stroke.object.rotation.y = -Math.atan2(
          ringer.heading.y,
          ringer.heading.x,
        );
        stroke.side.value = swingSide;
        stroke.progress.value = clamp01((swingAngle(age) + 2.0) / 3.9);
        if (!striking) stroke.progress.value = 1;
        stroke.strength.value = 0.85 * clamp01(1 - strokeAge / 0.13);

        if (
          !settled ||
          Math.hypot(position.x - last.x, position.y - last.y) > 3
        ) {
          for (let point = 0; point < SCARF_POINTS; point += 1)
            points.set([position.x, 0.8 - point * 0.05, position.y], point * 3);
          drift.fill(0);
          settled = true;
          Object.assign(lastStep, { x: position.x, y: position.y });
        } else if (dashing) sand.track(last, position, 0.42, 0.085);
        const walked = Math.hypot(
          position.x - lastStep.x,
          position.y - lastStep.y,
        );
        if (walked > 0.55) {
          const side = Math.sin(gait) > 0 ? 1 : -1;
          const way = {
            x: (position.x - lastStep.x) / walked,
            y: (position.y - lastStep.y) / walked,
          };
          const at = {
            x: position.x - way.y * 0.15 * side,
            y: position.y + way.x * 0.15 * side,
          };
          if (!dashing) {
            sand.foot(at, way, 0.06);
            sound.step(at.x);
          }
          if (!dashing && speed > 6)
            dust.kick(at, { x: -way.x, y: -way.y }, 2, 2.4);
          Object.assign(lastStep, { x: position.x, y: position.y });
        }
        last.x = position.x;
        last.y = position.y;

        neck.set(
          position.x - Math.cos(ringer.facing) * 0.3,
          0.95 + body.chest.position.y,
          position.y - Math.sin(ringer.facing) * 0.3,
        );
        points.set([neck.x, neck.y, neck.z], 0);
        const still = Math.exp(-dt * 7);
        for (let point = 1; point < SCARF_POINTS; point += 1) {
          const at = point * 3;
          drift[at] = drift[at] * still + Math.sin(time * 5 + point) * dt * 0.8;
          drift[at + 1] = drift[at + 1] * still - 7 * dt;
          drift[at + 2] =
            drift[at + 2] * still + Math.cos(time * 4.2 + point) * dt * 0.8;
          const was = [points[at], points[at + 1], points[at + 2]];
          for (let axis = 0; axis < 3; axis += 1)
            points[at + axis] += drift[at + axis] * dt;
          points[at + 1] = Math.max(0.08, points[at + 1]);
          const x = points[at] - points[at - 3];
          const y = points[at + 1] - points[at - 2];
          const z = points[at + 2] - points[at - 1];
          const long = Math.hypot(x, y, z) || 1;
          const fit = Math.min(1, SCARF_LINK / long);
          points[at] = points[at - 3] + x * fit;
          points[at + 1] = points[at - 2] + y * fit;
          points[at + 2] = points[at - 1] + z * fit;
          if (dt > 0)
            for (let axis = 0; axis < 3; axis += 1)
              drift[at + axis] = limit((points[at + axis] - was[axis]) / dt, 9);
        }
        scarf.shape(points, (along) => 0.085 + along * 0.045);
      },
      dispose() {
        stopHurt();
        body.dispose();
        stroke.mesh.geometry.dispose();
        stroke.material.dispose();
        scarf.mesh.geometry.dispose();
      },
    };
  });
