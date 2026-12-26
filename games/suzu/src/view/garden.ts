import { Lamp } from "@air-jam/engine/three/lamp";
import {
  float,
  hash,
  instanceIndex,
  mix,
  mx_noise_float,
  normalLocal,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  time,
  vec3,
} from "three/tsl";
import {
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Object3D,
  Path,
  PlaneGeometry,
  Shape,
  SphereGeometry,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
} from "three/webgpu";
import { STONES } from "../game/garden";
import { GROUND_LAST } from "./order";
import { fieldOutline } from "./outline";
import { COLORS } from "./palette";
import { roundShape } from "./round-shape";

const color = ({ r, g, b }: Color) => vec3(r, g, b);

/** The same garden every time, whoever draws it. */
const createChance = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
  return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
};

const curb = (
  inner: number,
  outer: number,
  height: number,
  material: MeshStandardNodeMaterial,
) => {
  const shape = fieldOutline(new Shape(), outer);
  shape.holes.push(fieldOutline(new Path(), inner));
  const mesh = new Mesh(
    new ExtrudeGeometry(shape, {
      depth: height,
      bevelSize: 0.045,
      bevelThickness: 0.045,
      bevelSegments: 3,
      curveSegments: 20,
    }),
    material,
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};

const stoneGeometry = (chance: () => number) => {
  const geometry = new IcosahedronGeometry(1, 12);
  const positions = geometry.attributes.position;
  const bumps = Array.from({ length: 7 }, () => ({
    way: new Vector3(
      chance() - 0.5,
      chance() - 0.3,
      chance() - 0.5,
    ).normalize(),
    size: 0.05 + chance() * 0.13,
  }));
  const at = new Vector3();
  for (let index = 0; index < positions.count; index += 1) {
    at.fromBufferAttribute(positions, index);
    const swell = bumps.reduce(
      (sum, { way, size }) => sum + Math.max(0, at.dot(way)) ** 3 * size,
      0.93,
    );
    at.multiplyScalar(swell);
    positions.setXYZ(index, at.x, at.y, at.z);
  }
  geometry.computeVertexNormals();
  return geometry;
};

export const createGarden = () => {
  const chance = createChance(20261225);
  const between = (low: number, high: number) => low + chance() * (high - low);
  const garden = new Group();
  const placing = new Object3D();

  const mossMaterial = new MeshStandardNodeMaterial({ roughness: 1 });
  const ground = positionWorld.xz;
  const mossTone = mx_noise_float(ground.mul(0.55))
    .mul(0.5)
    .add(mx_noise_float(ground.mul(5)).mul(0.3))
    .add(mx_noise_float(ground.mul(26)).mul(0.25))
    .add(0.45);
  mossMaterial.colorNode = mix(
    color(COLORS.mossDeep),
    color(COLORS.moss),
    mossTone,
  );
  const moss = new Mesh(new PlaneGeometry(90, 70), mossMaterial);
  moss.rotation.x = -Math.PI / 2;
  moss.position.y = -0.06;
  moss.receiveShadow = true;
  moss.renderOrder = GROUND_LAST.moss;
  garden.add(moss);

  const timber = new MeshStandardNodeMaterial({ roughness: 0.75 });
  timber.colorNode = mix(
    color(COLORS.woodDark),
    color(COLORS.wood),
    mx_noise_float(positionWorld.mul(vec3(1.4, 9, 1.4)))
      .mul(0.5)
      .add(0.4),
  );
  const gravel = new MeshStandardNodeMaterial({ roughness: 1 });
  gravel.colorNode = mix(
    vec3(0.34, 0.33, 0.33),
    vec3(0.62, 0.6, 0.57),
    mx_noise_float(ground.mul(13)).mul(0.5).add(0.5),
  );
  garden.add(curb(0.06, 0.4, 0.42, timber));
  garden.add(curb(0.4, 1.15, 0.03, gravel));

  const rock = new MeshStandardNodeMaterial({ roughness: 0.92 });
  const grey = mx_noise_float(positionLocal.mul(3)).mul(0.5).add(0.5);
  const mossy = smoothstep(
    0.35,
    0.85,
    normalLocal.y.add(mx_noise_float(positionLocal.mul(4)).mul(0.5)),
  );
  rock.colorNode = mix(
    mix(vec3(0.27, 0.26, 0.28), vec3(0.5, 0.48, 0.47), grey),
    color(COLORS.moss),
    mossy.mul(0.75),
  );
  const addStone = (x: number, y: number, radius: number, height: number) => {
    const stone = new Mesh(stoneGeometry(chance), rock);
    stone.position.set(x, height * 0.12, y);
    stone.scale.set(radius, height, radius);
    stone.rotation.y = chance() * 6;
    stone.castShadow = stone.receiveShadow = true;
    garden.add(stone);
  };
  for (const { x, y, radius } of STONES) addStone(x, y, radius, 0.72);
  addStone(-11.8, 4.9, 0.8, 0.6);
  addStone(-12.7, 4.1, 0.5, 0.35);
  addStone(12.2, -4.7, 0.9, 0.8);
  addStone(11.2, -6.7, 0.5, 0.35);

  const bushes: { x: number; z: number; size: number }[] = [];
  const ring = [
    [-12.2, -1.6, 1.25],
    [-13.1, 0.5, 0.9],
    [12.4, 1.1, 1.25],
    [13.4, -1.0, 0.85],
    [-5.6, -8.2, 1.2],
    [-3.7, -8.6, 0.85],
    [2.2, -8.2, 1.3],
    [4.5, -8.8, 1.0],
    [6.6, -8.1, 0.75],
    [-8.6, -8.5, 0.95],
    [-3.0, 7.9, 0.95],
    [-1.4, 8.3, 0.7],
    [5.8, 8.0, 1.1],
    [7.7, 8.4, 0.8],
    [-9.0, 7.8, 0.9],
    [13.6, 5.2, 1.3],
    [-14.6, -4.4, 1.5],
    [15.2, -3.6, 1.4],
    [-15.4, 2.8, 1.6],
    [15.6, 2.4, 1.2],
  ] as const;
  for (const [x, z, size] of ring) bushes.push({ x, z, size });
  const bushMaterial = new MeshStandardNodeMaterial({ roughness: 1 });
  const leafy = mx_noise_float(positionLocal.mul(9)).add(
    mx_noise_float(positionLocal.mul(21)).mul(0.6),
  );
  bushMaterial.colorNode = mix(
    vec3(0.09, 0.16, 0.05),
    vec3(0.36, 0.47, 0.15),
    leafy.mul(0.5).add(0.5).mul(normalLocal.y.mul(0.35).add(0.65)),
  );
  bushMaterial.positionNode = positionLocal.add(
    normalLocal.mul(leafy.mul(0.045)),
  );
  const bushMesh = new InstancedMesh(
    roundShape(12),
    bushMaterial,
    bushes.length,
  );
  bushes.forEach(({ x, z, size }, index) => {
    placing.position.set(x, size * 0.3, z);
    placing.scale.set(size, size * 0.72, size);
    placing.rotation.set(0, chance() * 6, 0);
    placing.updateMatrix();
    bushMesh.setMatrixAt(index, placing.matrix);
  });
  bushMesh.castShadow = bushMesh.receiveShadow = true;
  garden.add(bushMesh);

  const bark = new MeshStandardNodeMaterial({
    color: "#4a3329",
    roughness: 0.95,
  });
  const leafShape = new PlaneGeometry(0.34, 0.34);
  leafShape.rotateX(-Math.PI / 2);
  const leafMaterial = new MeshStandardNodeMaterial({
    roughness: 0.8,
    side: 2,
  });
  const which = hash(instanceIndex);
  leafMaterial.colorNode = mix(
    mix(vec3(0.62, 0.07, 0.03), vec3(0.9, 0.2, 0.05), which.mul(2).clamp(0, 1)),
    vec3(1.0, 0.5, 0.1),
    smoothstep(0.7, 1, which),
  );
  // Five points cut from a square, close enough to a maple leaf from here.
  leafMaterial.positionNode = positionLocal.add(
    vec3(0, sin(time.mul(1.7).add(which.mul(40))).mul(0.05), 0),
  );
  const addMaple = (x: number, z: number, height: number, lean: number) => {
    const top = new Vector3(x + lean, height, z + 0.5);
    const trunk = new CatmullRomCurve3([
      new Vector3(x, -0.1, z),
      new Vector3(x + lean * 0.1, height * 0.35, z),
      new Vector3(x + lean * 0.6, height * 0.7, z + 0.3),
      top,
    ]);
    const mesh = new Mesh(new TubeGeometry(trunk, 20, 0.16, 8), bark);
    mesh.castShadow = true;
    garden.add(mesh);
    const clumps = Array.from({ length: 9 }, (_, index) => ({
      x: top.x + between(-2, 2),
      y: top.y + between(-0.7, 0.8),
      z: top.z + between(-1.5, 1.5),
      size: index === 0 ? 1.5 : between(0.8, 1.4),
    }));
    const amount = 1500;
    const leaves = new InstancedMesh(leafShape, leafMaterial, amount);
    for (let index = 0; index < amount; index += 1) {
      const clump = clumps[index % clumps.length];
      const angle = chance() * Math.PI * 2;
      const out = Math.sqrt(chance()) * clump.size;
      placing.position.set(
        clump.x + Math.cos(angle) * out,
        clump.y + between(-0.28, 0.28) * clump.size,
        clump.z + Math.sin(angle) * out,
      );
      placing.rotation.set(
        between(-0.6, 0.6),
        chance() * 6,
        between(-0.6, 0.6),
      );
      placing.scale.setScalar(between(0.55, 1.1));
      placing.updateMatrix();
      leaves.setMatrixAt(index, placing.matrix);
    }
    leaves.castShadow = leaves.receiveShadow = true;
    garden.add(leaves);
  };
  addMaple(-12.6, -7.0, 4.2, 1.5);
  addMaple(12.8, -7.8, 3.6, -1.1);
  addMaple(13.4, 7.6, 2.0, 0.3);

  const cutStone = new MeshStandardNodeMaterial({
    color: "#8d8880",
    roughness: 0.95,
  });
  const paper = new MeshBasicNodeMaterial();
  paper.colorNode = vec3(1.0, 0.72, 0.36).mul(
    float(2.1).add(sin(time.mul(3.1)).mul(0.12)),
  );
  const addLantern = (x: number, z: number) => {
    const lantern = new Group();
    const add = (geometry: BufferGeometry, y: number, material = cutStone) => {
      const mesh = new Mesh(geometry, material as MeshStandardNodeMaterial);
      mesh.position.y = y;
      mesh.castShadow = material === cutStone;
      mesh.receiveShadow = true;
      lantern.add(mesh);
    };
    add(new CylinderGeometry(0.34, 0.44, 0.18, 6), 0.05);
    add(new CylinderGeometry(0.15, 0.2, 0.85, 12), 0.5);
    add(new CylinderGeometry(0.4, 0.26, 0.16, 6), 0.98);
    add(
      new CylinderGeometry(0.24, 0.24, 0.36, 6),
      1.22,
      paper as unknown as MeshStandardNodeMaterial,
    );
    add(new CylinderGeometry(0.1, 0.62, 0.32, 6), 1.54);
    add(new SphereGeometry(0.11, 12, 10), 1.76);
    lantern.position.set(x, 0, z);
    const light = new Lamp("#ffae5e", 9, 7, 1.7);
    light.position.y = 1.2;
    lantern.add(light);
    garden.add(lantern);
  };
  addLantern(-11.3, -3.9);
  addLantern(11.5, 4.2);
  return garden;
};
