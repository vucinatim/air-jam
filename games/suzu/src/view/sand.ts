import {
  abs,
  attribute,
  cos,
  exp,
  float,
  Fn,
  length,
  max,
  min,
  mix,
  mx_noise_float,
  positionWorld,
  select,
  smoothstep,
  texture,
  transformNormalToView,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  HalfFloatType,
  LinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  OrthographicCamera,
  RenderTarget,
  Scene,
  Shape,
  ShapeGeometry,
  type Node,
  type WebGPURenderer,
} from "three/webgpu";
import { FIELD, STONES } from "../game/garden";
import { GROUND_LAST } from "./order";
import { fieldOutline } from "./outline";
import { COLORS } from "./palette";

const WIDTH = 21;
const DEPTH = 12.8;
const TEXELS_PER_METRE = 72;
const MOST_MARKS = 256;
/** Seconds between the small steps in which the sand settles; finer ones are lost to rounding. */
const SETTLE_EVERY = 0.3;
const SETTLE_BY = 0.012;

const MARK = { groove: 0, track: 1, crater: 2, foot: 3, rake: 4 } as const;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** Raked sand that keeps every mark made in it and slowly settles. */
export class Sand {
  readonly mesh: Mesh;

  private readonly target = new RenderTarget(
    WIDTH * TEXELS_PER_METRE,
    DEPTH * TEXELS_PER_METRE,
    {
      type: HalfFloatType,
      depthBuffer: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
    },
  );
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(
    -WIDTH / 2,
    WIDTH / 2,
    DEPTH / 2,
    -DEPTH / 2,
    -1,
    1,
  );
  private readonly corners = new BufferAttribute(
    new Float32Array(MOST_MARKS * 4 * 3),
    3,
  ).setUsage(DynamicDrawUsage);
  private readonly shapes = new BufferAttribute(
    new Float32Array(MOST_MARKS * 4 * 4),
    4,
  ).setUsage(DynamicDrawUsage);
  private readonly geometry = new BufferGeometry();
  private marks = 0;
  private settling = 0;
  private fresh = true;

  constructor() {
    const index = new Uint16Array(MOST_MARKS * 6);
    for (let mark = 0; mark < MOST_MARKS; mark += 1)
      index.set(
        [0, 1, 2, 2, 1, 3].map((corner) => mark * 4 + corner),
        mark * 6,
      );
    this.geometry.setAttribute("position", this.corners);
    this.geometry.setAttribute("shape", this.shapes);
    this.geometry.setIndex(new BufferAttribute(index, 1));
    const marks = new Mesh(this.geometry, markMaterial());
    marks.frustumCulled = false;
    this.scene.add(marks);

    this.mesh = new Mesh(
      new ShapeGeometry(fieldOutline(new Shape(), 0.2), 24),
      this.material(),
    );
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = GROUND_LAST.sand;
  }

  /** The trench of something heavy rolling from one point to the next. */
  groove(from: Point, to: Point, width: number, depth: number): void {
    this.line(MARK.groove, from, to, width, depth);
  }
  /** What feet and dragged hems leave. */
  track(from: Point, to: Point, width: number, depth: number): void {
    this.line(MARK.track, from, to, width, depth);
  }
  foot(at: Point, way: Point, depth: number): void {
    const long = 0.24;
    const wide = 0.15;
    this.quad(
      MARK.foot,
      depth,
      [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ].map(([u, v]) => ({
        x: at.x + way.x * v * long - way.y * u * wide,
        y: at.y + way.y * v * long + way.x * u * wide,
        u,
        v,
      })),
    );
  }
  crater(at: Point, radius: number, depth: number): void {
    this.quad(
      MARK.crater,
      depth,
      [-1, -1, 1, 1].map((u, corner) => ({
        x: at.x + u * radius,
        y: at.y + (corner % 2 === 0 ? -1 : 1) * radius,
        u,
        v: corner % 2 === 0 ? -1 : 1,
      })),
    );
  }
  /** Rakes the strip between two places along the field smooth again. */
  rake(fromX: number, toX: number): void {
    this.quad(
      MARK.rake,
      1,
      [fromX, fromX, toX, toX].map((x, corner) => ({
        x,
        y: ((corner % 2 === 0 ? -1 : 1) * DEPTH) / 2,
        u: 0,
        v: 0,
      })),
    );
  }

  /** Presses this frame's marks into the sand. */
  render(renderer: WebGPURenderer, dt: number): void {
    this.settling += dt;
    if (this.settling > SETTLE_EVERY) {
      this.settling = 0;
      this.quad(
        MARK.rake,
        SETTLE_BY,
        [-1, -1, 1, 1].map((x, corner) => ({
          x: (x * WIDTH) / 2,
          y: ((corner % 2 === 0 ? -1 : 1) * DEPTH) / 2,
          u: 0,
          v: 0,
        })),
      );
    }
    if (this.marks === 0 && !this.fresh) return;
    this.geometry.setDrawRange(0, this.marks * 6);
    this.corners.needsUpdate = true;
    this.shapes.needsUpdate = true;
    this.marks = 0;
    const { autoClear } = renderer;
    renderer.setRenderTarget(this.target);
    renderer.autoClear = this.fresh;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(null);
    this.fresh = false;
  }

  private line(
    kind: number,
    from: Point,
    to: Point,
    width: number,
    depth: number,
  ): void {
    const x = to.x - from.x;
    const y = to.y - from.y;
    const distance = Math.hypot(x, y);
    if (distance < 1e-4) return;
    const side = { x: (-y / distance) * width, y: (x / distance) * width };
    // Reaches back a little, so a bend leaves no gap between two pieces.
    const back = { x: (x / distance) * 0.03, y: (y / distance) * 0.03 };
    this.quad(kind, depth, [
      {
        x: from.x - back.x - side.x,
        y: from.y - back.y - side.y,
        u: -1,
        v: 0,
      },
      {
        x: from.x - back.x + side.x,
        y: from.y - back.y + side.y,
        u: 1,
        v: 0,
      },
      { x: to.x - side.x, y: to.y - side.y, u: -1, v: 0 },
      { x: to.x + side.x, y: to.y + side.y, u: 1, v: 0 },
    ]);
  }

  private quad(
    kind: number,
    strength: number,
    corners: readonly { x: number; y: number; u: number; v: number }[],
  ): void {
    if (this.marks === MOST_MARKS) return;
    corners.forEach(({ x, y, u, v }, corner) => {
      const vertex = this.marks * 4 + corner;
      this.corners.setXYZ(vertex, x, -y, 0);
      this.shapes.setXYZW(vertex, u, v, kind, strength);
    });
    this.marks += 1;
  }

  private material(): MeshStandardNodeMaterial {
    const pressed = (at: Node<"vec2">) =>
      texture(this.target.texture, at.div(vec2(WIDTH, DEPTH)).add(0.5));
    const heightAt = Fn(([at]: [Node<"vec2">]) => {
      const mark = pressed(at);
      return rakedHeight(at)
        .mul(float(1).sub(mark.g.clamp(0, 1)))
        .add(mark.r);
    });
    const material = new MeshStandardNodeMaterial({ roughness: 1 });
    const at = positionWorld.xz;
    const step = 0.022;
    const slope = vec2(
      heightAt(at.add(vec2(step, 0))).sub(heightAt(at.sub(vec2(step, 0)))),
      heightAt(at.add(vec2(0, step))).sub(heightAt(at.sub(vec2(0, step)))),
    ).div(step * 2);
    material.normalNode = transformNormalToView(
      vec3(slope.x.negate(), 1, slope.y.negate()).normalize(),
    );
    const height = heightAt(at);
    const grain = mx_noise_float(at.mul(38)).mul(0.05);
    const drifts = mx_noise_float(at.mul(0.35)).mul(0.5).add(0.5);
    const base = mix(
      vec3(COLORS.sand.r, COLORS.sand.g, COLORS.sand.b),
      vec3(COLORS.sandLight.r, COLORS.sandLight.g, COLORS.sandLight.b),
      drifts.mul(0.35),
    );
    material.colorNode = mix(
      base.mul(grain.add(1)),
      vec3(COLORS.sandDeep.r, COLORS.sandDeep.g, COLORS.sandDeep.b),
      smoothstep(0.01, -0.11, height).mul(0.62),
    );
    return material;
  }
}

/** How far a point lies from the field's edge; positive inside. */
const insideEdge = (at: Node<"vec2">) => {
  const along = abs(at).sub(
    vec2(FIELD.halfWidth - FIELD.corner, FIELD.halfDepth - FIELD.corner),
  );
  return length(max(along, 0))
    .add(min(max(along.x, along.y), 0))
    .sub(FIELD.corner)
    .negate();
};

/** The rake's pattern: long lines, rings round the stones, a border along the edge. */
const rakedHeight = Fn(([at]: [Node<"vec2">]) => {
  const spacing = 0.31;
  const fromStones = STONES.map(({ x, y, radius }) =>
    length(at.sub(vec2(x, y))).sub(radius),
  ).reduce((nearest, next) => min(nearest, next));
  const fromEdge = insideEdge(at);
  const lines = (along: Node<"float">) => {
    const wave = cos(along.mul((Math.PI * 2) / spacing))
      .mul(0.5)
      .add(0.5);
    return wave.mul(wave);
  };
  // Each pull of the rake runs softly over the one before.
  const over = (depth: Node<"float">, rows: number) =>
    smoothstep(spacing * rows + 0.05, spacing * rows - 0.05, depth);
  return mix(
    mix(lines(at.y), lines(fromEdge), over(fromEdge, 3)),
    lines(fromStones),
    over(fromStones, 4),
  ).mul(0.036);
});

const markMaterial = () => {
  const shape = attribute<"vec4">("shape", "vec4");
  const across = abs(shape.x);
  const kind = shape.z;
  const strength = shape.w;
  const bump = (at: Node<"float">, middle: number, width: number) =>
    exp(at.sub(middle).div(width).pow(2).negate());

  const groove = bump(across, 0, 0.5)
    .mul(-1)
    .add(bump(across, 0.8, 0.13).mul(0.62));
  const track = bump(across, 0, 0.5)
    .mul(-1)
    .add(bump(across, 0.78, 0.18).mul(0.5));
  const out = length(shape.xy);
  const crater = bump(out, 0, 0.45)
    .mul(-1)
    .add(bump(out, 0.74, 0.13).mul(0.7));

  const isGroove = kind.lessThan(0.5);
  const isTrack = kind.lessThan(1.5);
  const isCrater = kind.lessThan(2.5);
  const foot = bump(out, 0, 0.55)
    .mul(-1)
    .add(bump(out, 0.8, 0.16).mul(0.45));
  const height = select(
    isGroove,
    groove,
    select(isTrack, track, select(isCrater, crater, foot)),
  );
  const cover = select(
    isGroove,
    smoothstep(1, 0.86, across),
    select(
      isTrack,
      smoothstep(1, 0.6, across).mul(0.8),
      select(
        isCrater,
        smoothstep(1, 0.8, out),
        select(kind.lessThan(3.5), smoothstep(1, 0.75, out), strength),
      ),
    ),
  );
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
    toneMapped: false,
  });
  const isRake = kind.greaterThan(3.5);
  material.fragmentNode = vec4(
    select(isRake, 0, height.mul(strength)),
    select(isRake, 0, 1),
    0,
    cover,
  );
  return material;
};
