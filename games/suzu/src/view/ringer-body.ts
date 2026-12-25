import {
  CapsuleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  MeshStandardNodeMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  type BufferGeometry,
  type Material,
} from "three/webgpu";
import { COLORS, type seatColors } from "./palette";

export const HAT_HEIGHT = 1.27;

const part = (
  geometry: BufferGeometry,
  material: Material,
  x = 0,
  y = 0,
  z = 0,
) => {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
};

const matte = (color: Color | string, roughness = 0.85) =>
  new MeshStandardNodeMaterial({ color, roughness });

/** The ringer's figure, looking along +x, in pieces the look can move. */
export const createRingerBody = (colors: ReturnType<typeof seatColors>) => {
  const cloth = matte(colors.main);
  const deep = matte(colors.deep);
  const skin = matte(COLORS.skin, 0.7);
  const ink = matte(COLORS.ink, 0.5);
  const wood = matte(COLORS.wood, 0.7);
  const straw = matte(COLORS.straw, 0.9);
  straw.side = DoubleSide;
  const lacquer = matte(colors.main, 0.42);
  lacquer.side = DoubleSide;

  const root = new Group();
  const robe = part(
    new LatheGeometry(
      [
        [0.0, 0.1],
        [0.4, 0.1],
        [0.47, 0.14],
        [0.45, 0.26],
        [0.39, 0.48],
        [0.36, 0.64],
        [0.31, 0.78],
        [0.2, 0.88],
        [0, 0.92],
      ].map(([x, y]) => new Vector2(x, y)),
      36,
    ),
    cloth,
  );
  const hem = part(new TorusGeometry(0.425, 0.045, 10, 40), deep, 0, 0.16);
  hem.rotation.x = Math.PI / 2;
  const sash = part(
    new CylinderGeometry(0.395, 0.415, 0.11, 32),
    deep,
    0,
    0.47,
  );
  const knot = part(new SphereGeometry(0.1, 12, 10), deep, -0.41, 0.47);

  const head = new Group();
  head.position.y = 1.08;
  head.add(part(new SphereGeometry(0.3, 28, 22), skin));
  const eyes = new Group();
  for (const side of [-1, 1]) {
    const eye = part(new CapsuleGeometry(0.038, 0.062, 6, 10), ink);
    eye.position.set(0.272, -0.02, side * 0.112);
    eye.castShadow = false;
    eyes.add(eye);
    const cheek = part(new SphereGeometry(0.056, 10, 8), matte("#ef9f86"));
    cheek.position.set(0.234, -0.105, side * 0.17);
    cheek.scale.set(0.35, 0.6, 1);
    cheek.castShadow = false;
    head.add(cheek);
  }
  head.add(eyes);

  const hat = new Group();
  hat.position.y = HAT_HEIGHT;
  const brim = part(new ConeGeometry(0.53, 0.3, 48, 1, true), lacquer, 0, 0.12);
  const rim = part(new TorusGeometry(0.525, 0.022, 8, 56), straw, 0, -0.03);
  rim.rotation.x = Math.PI / 2;
  const crown = part(new ConeGeometry(0.235, 0.118, 36), straw, 0, 0.225);
  const button = part(new SphereGeometry(0.052, 12, 10), deep, 0, 0.292);
  hat.add(brim, rim, crown, button);
  hat.rotation.z = 0.3;
  hat.position.x = -0.07;

  /** Turns round the shoulders; the mallet reaches out along +x. */
  const swing = new Group();
  swing.position.y = 0.62;
  swing.rotation.order = "YZX";
  const handle = part(new CylinderGeometry(0.036, 0.042, 1.02, 10), wood);
  handle.rotation.z = Math.PI / 2;
  handle.position.x = 0.74;
  const block = new Group();
  block.position.x = 1.24;
  const woodHead = part(new CylinderGeometry(0.235, 0.235, 0.62, 24), wood);
  woodHead.rotation.x = Math.PI / 2;
  block.add(woodHead);
  for (const end of [-1, 1]) {
    const band = part(
      new CylinderGeometry(0.25, 0.25, 0.085, 24),
      deep,
      0,
      0,
      end * 0.215,
    );
    band.rotation.x = Math.PI / 2;
    const face = part(
      new CylinderGeometry(0.205, 0.205, 0.02, 24),
      straw,
      0,
      0,
      end * 0.312,
    );
    face.rotation.x = Math.PI / 2;
    block.add(band, face);
  }
  const hands = [0.3, 0.52].map((x) =>
    part(new SphereGeometry(0.115, 14, 12), skin, x),
  );
  swing.add(handle, block, ...hands);
  const sleeves = [-1, 1].map((side) => {
    const sleeve = part(new ConeGeometry(0.17, 0.42, 16), cloth);
    sleeve.position.set(0.17, 0.62, side * 0.21);
    return sleeve;
  });

  const feet = [-1, 1].map((side) => {
    const foot = part(new SphereGeometry(0.115, 14, 10), ink);
    foot.scale.set(1.35, 0.62, 0.9);
    foot.position.set(0.05, 0.075, side * 0.17);
    return foot;
  });
  const chest = new Group();
  chest.add(robe, hem, sash, knot, head, hat, swing, ...sleeves);
  root.add(chest, ...feet);
  root.scale.setScalar(1.12);

  const flash = new Color("#fff4dc");
  const glowing = [cloth, deep, lacquer, straw, skin, wood];
  return {
    root,
    chest,
    head,
    eyes,
    hat,
    swing,
    sleeves,
    feet,
    /** Whitens the whole figure for the moment of a blow. */
    flash(strength: number) {
      for (const material of glowing) {
        material.emissive.copy(flash);
        material.emissiveIntensity = strength;
      }
    },
    dispose() {
      root.traverse((object) => {
        if (!(object instanceof Mesh)) return;
        (object.geometry as BufferGeometry).dispose();
        (object.material as Material).dispose();
      });
    },
  };
};
