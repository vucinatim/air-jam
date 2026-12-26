import { look } from "@air-jam/engine/three";
import { float, uv } from "three/tsl";
import {
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  SphereGeometry,
  Vector2,
} from "three/webgpu";
import { SeedBody } from "../game/world";
import { colorsOf, PLACE_COLORS } from "./palette";
import { Ribbon } from "./ribbon";
import type { Scenery } from "./scenery";

const TRAIL_POINTS = 12;

/** A spinning top of light: small, slow, and plainly somebody's. */
export const seedLook = ({ sand, stage }: Scenery) => {
  const shape = new LatheGeometry(
    [
      [0, -0.24],
      [0.05, -0.18],
      [0.24, 0.0],
      [0.25, 0.05],
      [0.12, 0.13],
      [0.04, 0.17],
      [0.035, 0.27],
      [0, 0.28],
    ].map(([x, y]) => new Vector2(x, y)),
    24,
  );
  const core = new SphereGeometry(0.13, 16, 12);
  const materials = PLACE_COLORS.map(({ main, light }) => {
    const trail = new MeshBasicNodeMaterial({
      color: light,
      transparent: true,
      depthWrite: false,
    });
    trail.opacityNode = float(1).sub(uv().x).pow(1.4).mul(0.55);
    return {
      top: new MeshStandardNodeMaterial({
        color: main,
        roughness: 0.4,
        emissive: light,
        emissiveIntensity: 0.55,
      }),
      core: new MeshBasicNodeMaterial({ color: light }),
      trail,
    };
  });

  // One of each colour lies under the garden from the start, so the first one sown is no surprise to the graphics card.
  const buried = new Group();
  for (const { top, core: glow, trail } of materials)
    buried.add(
      new Mesh(shape, top),
      new Mesh(core, glow),
      new Ribbon(TRAIL_POINTS, trail).mesh,
    );
  buried.position.y = -2;
  stage.scene.add(buried);

  return look(SeedBody, (self, { world }) => {
    const material =
      materials[PLACE_COLORS.indexOf(colorsOf(world, self.owner))];
    const top = new Mesh(shape, material.top);
    top.castShadow = true;
    const spin = new Group();
    spin.add(top, new Mesh(core, material.core));
    const trail = new Ribbon(TRAIL_POINTS, material.trail);
    const object = new Group();
    object.add(spin, trail.mesh);
    const points = new Float32Array(TRAIL_POINTS * 3);
    const { position } = self.body;
    for (let point = 0; point < TRAIL_POINTS; point += 1)
      points.set([position.x, 0.34, position.y], point * 3);
    const last = { x: position.x, y: position.y };
    let shrink = 1;
    const lay = () =>
      trail.shape(points, (along) => 0.13 * (1 - along) * shrink);

    return {
      object,
      frame({ body: { position } }, { time }) {
        spin.position.set(position.x, 0.4, position.y);
        spin.rotation.set(
          Math.sin(time * 11) * 0.2,
          time * 26,
          Math.cos(time * 11) * 0.2,
        );
        sand.track(last, position, 0.13, 0.03);
        last.x = position.x;
        last.y = position.y;
        points.copyWithin(3, 0, (TRAIL_POINTS - 1) * 3);
        points.set([position.x, 0.36, position.y], 0);
        lay();
      },
      leaving({ dt }) {
        spin.visible = false;
        shrink -= dt * 7;
        lay();
        return shrink > 0;
      },
      dispose: () => trail.mesh.geometry.dispose(),
    };
  });
};
