import { normalView, positionViewDirection } from "three/tsl";
import {
  BoxGeometry,
  Color,
  DynamicDrawUsage,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Object3D,
  type BufferGeometry,
  type Material,
} from "three/webgpu";
import { between } from "./motion";
import { COLORS } from "./palette";

interface Speck {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  size: number;
  /** How far it is drawn out along its flight. */
  long: number;
  gravity: number;
  drag: number;
  swell: boolean;
}

const placing = new Object3D();

/** A fixed number of small things in the air; a new one takes the place of the oldest. */
class Swarm {
  readonly mesh: InstancedMesh;
  private readonly specks: (Speck | null)[];
  private next = 0;

  constructor(geometry: BufferGeometry, material: Material, most: number) {
    this.mesh = new InstancedMesh(geometry, material, most);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.specks = Array.from({ length: most }, () => null);
    placing.scale.setScalar(0);
    placing.updateMatrix();
    for (let index = 0; index < most; index += 1) {
      this.mesh.setMatrixAt(index, placing.matrix);
      this.mesh.setColorAt(index, COLORS.sand);
    }
  }

  add(speck: Speck, color: Color): void {
    this.specks[this.next] = speck;
    this.mesh.setColorAt(this.next, color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.next = (this.next + 1) % this.specks.length;
  }

  frame(dt: number): void {
    let moved = false;
    this.specks.forEach((speck, index) => {
      if (!speck) return;
      moved = true;
      speck.age += dt;
      const kept = Math.exp(-speck.drag * dt);
      speck.vx *= kept;
      speck.vz *= kept;
      speck.vy = speck.vy * kept - speck.gravity * dt;
      speck.x += speck.vx * dt;
      speck.y += speck.vy * dt;
      speck.z += speck.vz * dt;
      if (speck.y < 0.02) {
        speck.y = 0.02;
        speck.vy *= -0.3;
        speck.vx *= 0.6;
        speck.vz *= 0.6;
      }
      const part = speck.age / speck.life;
      const size =
        part >= 1
          ? 0
          : speck.size *
            (speck.swell
              ? Math.min(1, part * 6) * (1 - part) ** 0.7
              : 1 - part * part);
      placing.position.set(speck.x, speck.y, speck.z);
      placing.scale.set(size, size, size);
      if (speck.long > 0) {
        placing.lookAt(
          speck.x + speck.vx,
          speck.y + speck.vy,
          speck.z + speck.vz,
        );
        placing.scale.z =
          size * (1 + speck.long * Math.hypot(speck.vx, speck.vy, speck.vz));
      } else placing.rotation.set(index, index * 1.7 + speck.age * 2, 0);
      placing.updateMatrix();
      this.mesh.setMatrixAt(index, placing.matrix);
      if (part >= 1) this.specks[index] = null;
    });
    if (moved) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Thick in the middle and gone at the rim, so overlapping puffs read as one cloud. */
const cloudMaterial = () => {
  const material = new MeshStandardNodeMaterial({
    roughness: 1,
    transparent: true,
    depthWrite: false,
  });
  const facing = normalView.dot(positionViewDirection).max(0);
  material.opacityNode = facing.pow(1.6).mul(0.62);
  return material;
};

interface Way {
  readonly x: number;
  readonly y: number;
}

/** Everything that flies up: clouds of sand, its grains, and sparks. */
export class Dust {
  readonly object = new Group();
  private readonly clouds = new Swarm(
    new IcosahedronGeometry(1, 3),
    cloudMaterial(),
    220,
  );
  private readonly grains = new Swarm(
    new BoxGeometry(1, 1, 1),
    new MeshStandardNodeMaterial({ roughness: 1 }),
    420,
  );
  private readonly sparks = new Swarm(
    new BoxGeometry(1, 1, 1),
    new MeshBasicNodeMaterial(),
    160,
  );
  private readonly cloudColor = new Color("#f6e4c3");

  constructor() {
    this.grains.mesh.castShadow = true;
    this.object.add(this.clouds.mesh, this.grains.mesh, this.sparks.mesh);
  }

  frame(dt: number): void {
    this.clouds.frame(dt);
    this.grains.frame(dt);
    this.sparks.frame(dt);
  }

  /** Sand thrown one way, from a foot or a dash. */
  kick(at: Way, way: Way, amount: number, speed: number): void {
    for (let index = 0; index < amount; index += 1) {
      const spread = between(-0.5, 0.5);
      const x = way.x * Math.cos(spread) - way.y * Math.sin(spread);
      const y = way.x * Math.sin(spread) + way.y * Math.cos(spread);
      const pace = speed * between(0.35, 1);
      if (index % 3 === 0)
        this.clouds.add(
          {
            x: at.x + between(-0.15, 0.15),
            y: 0.12,
            z: at.y + between(-0.15, 0.15),
            vx: x * pace * 0.7,
            vy: between(0.3, 1.1),
            vz: y * pace * 0.7,
            age: 0,
            life: between(0.28, 0.5),
            size: between(0.2, 0.42),
            long: 0,
            gravity: -0.6,
            drag: 6,
            swell: true,
          },
          this.cloudColor,
        );
      else this.grain(at, x * pace, between(1, 3.4), y * pace);
    }
  }

  /** A ring of sand thrown up by a blow. */
  burst(at: Way, strength: number, way?: Way): void {
    const amount = Math.round(10 + strength * 26);
    for (let index = 0; index < amount; index += 1) {
      const angle = (index / amount) * Math.PI * 2 + between(-0.2, 0.2);
      const pace = between(2, 5) * (0.6 + strength);
      const x = Math.cos(angle) * pace + (way?.x ?? 0) * strength * 5;
      const y = Math.sin(angle) * pace + (way?.y ?? 0) * strength * 5;
      if (index % 3 === 0)
        this.clouds.add(
          {
            x: at.x,
            y: 0.15,
            z: at.y,
            vx: x * 1.3,
            vy: between(0.4, 1.4),
            vz: y * 1.3,
            age: 0,
            life: between(0.35, 0.65),
            size: between(0.26, 0.52) * (0.7 + strength * 0.5),
            long: 0,
            gravity: -0.4,
            drag: 5.5,
            swell: true,
          },
          this.cloudColor,
        );
      else this.grain(at, x, between(2, 6) * (0.5 + strength * 0.7), y);
    }
  }

  spark(at: Way, height: number, way: Way, amount: number, color: Color): void {
    for (let index = 0; index < amount; index += 1) {
      const angle = Math.atan2(way.y, way.x) + between(-0.9, 0.9);
      const pace = between(5, 17);
      this.sparks.add(
        {
          x: at.x,
          y: height,
          z: at.y,
          vx: Math.cos(angle) * pace,
          vy: between(-1, 6),
          vz: Math.sin(angle) * pace,
          age: 0,
          life: between(0.16, 0.36),
          size: between(0.035, 0.06),
          long: 0.75,
          gravity: 16,
          drag: 3,
          swell: false,
        },
        color,
      );
    }
  }

  private grain(at: Way, vx: number, vy: number, vz: number): void {
    this.grains.add(
      {
        x: at.x + between(-0.2, 0.2),
        y: 0.08,
        z: at.y + between(-0.2, 0.2),
        vx,
        vy,
        vz,
        age: 0,
        life: between(0.4, 0.8),
        size: between(0.035, 0.075),
        long: 0,
        gravity: 17,
        drag: 1.4,
        swell: false,
      },
      COLORS.sand,
    );
  }
}
