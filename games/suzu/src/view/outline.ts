import type { Path } from "three/webgpu";
import { FIELD } from "../game/garden";

/** The field's edge, moved outwards by `grow`. */
export const fieldOutline = <T extends Path>(path: T, grow: number): T => {
  const width = FIELD.halfWidth + grow;
  const depth = FIELD.halfDepth + grow;
  const corner = FIELD.corner + grow;
  path.moveTo(-width + corner, -depth);
  path.lineTo(width - corner, -depth);
  path.absarc(width - corner, -depth + corner, corner, -Math.PI / 2, 0);
  path.lineTo(width, depth - corner);
  path.absarc(width - corner, depth - corner, corner, 0, Math.PI / 2);
  path.lineTo(-width + corner, depth);
  path.absarc(-width + corner, depth - corner, corner, Math.PI / 2, Math.PI);
  path.lineTo(-width, -depth + corner);
  path.absarc(
    -width + corner,
    -depth + corner,
    corner,
    Math.PI,
    Math.PI * 1.5,
  );
  return path;
};
