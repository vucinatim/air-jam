import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Mesh,
  type Material,
} from "three/webgpu";

/** A strip of cloth or light through points that move every frame. */
export class Ribbon {
  readonly mesh: Mesh;
  private readonly positions: BufferAttribute;
  private readonly normals: BufferAttribute;

  constructor(
    readonly length: number,
    material: Material,
  ) {
    material.side = DoubleSide;
    this.positions = new BufferAttribute(new Float32Array(length * 6), 3);
    this.normals = new BufferAttribute(new Float32Array(length * 6), 3);
    this.positions.setUsage(DynamicDrawUsage);
    this.normals.setUsage(DynamicDrawUsage);
    const uvs = new Float32Array(length * 4);
    const index: number[] = [];
    for (let point = 0; point < length; point += 1) {
      const along = point / (length - 1);
      uvs.set([along, 0, along, 1], point * 4);
      if (point === length - 1) continue;
      const first = point * 2;
      index.push(first, first + 2, first + 1, first + 2, first + 3, first + 1);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", this.positions);
    geometry.setAttribute("normal", this.normals);
    geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
  }

  /** Lays the strip flat to the ground through `points`, x, y, z after one another. */
  shape(points: Float32Array, widthAt: (along: number) => number): void {
    for (let point = 0; point < this.length; point += 1) {
      const before = Math.max(0, point - 1) * 3;
      const after = Math.min(this.length - 1, point + 1) * 3;
      const x = points[after] - points[before];
      const y = points[after + 1] - points[before + 1];
      const z = points[after + 2] - points[before + 2];
      const flat = Math.hypot(x, z) || 1;
      const width = widthAt(point / (this.length - 1));
      const sideX = (-z / flat) * width;
      const sideZ = (x / flat) * width;
      const at = point * 3;
      this.positions.setXYZ(
        point * 2,
        points[at] + sideX,
        points[at + 1],
        points[at + 2] + sideZ,
      );
      this.positions.setXYZ(
        point * 2 + 1,
        points[at] - sideX,
        points[at + 1],
        points[at + 2] - sideZ,
      );
      const steep = Math.hypot(flat, y) || 1;
      const normal = [
        (-x * y) / (flat * steep),
        flat / steep,
        (-z * y) / (flat * steep),
      ] as const;
      this.normals.setXYZ(point * 2, ...normal);
      this.normals.setXYZ(point * 2 + 1, ...normal);
    }
    this.positions.needsUpdate = true;
    this.normals.needsUpdate = true;
  }
}
