import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { IcosahedronGeometry, type BufferGeometry } from "three/webgpu";

/** A ball of even triangles that share their corners, which are then worked out once, not six times. */
export const roundShape = (detail: number): BufferGeometry => {
  const ball = new IcosahedronGeometry(1, detail);
  // Its texture coordinates jump at a seam and would keep corners apart.
  ball.deleteAttribute("uv");
  return mergeVertices(ball);
};
