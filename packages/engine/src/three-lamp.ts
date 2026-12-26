import { If, uniform } from "three/tsl";
import {
  PointLight,
  PointLightNode,
  type Node,
  type NodeBuilder,
} from "three/webgpu";

/** Works a lamp out only where its light arrives; beyond its reach it adds nothing anyway. */
class LampNode extends PointLightNode {
  static get type() {
    return "LampNode";
  }

  private readonly shining = uniform(0).onRenderUpdate(
    () => this.light?.intensity ?? 0,
  );

  setup(builder: NodeBuilder) {
    const away = (this.getLightVector(builder) as Node<"vec3">).length();
    const reach = this.cutoffDistanceNode as Node<"float">;
    // Without a reach of its own a lamp shines everywhere.
    const arrives = reach.lessThanEqual(0).or(away.lessThan(reach));
    If(this.shining.greaterThan(0).and(arrives), () => {
      super.setup(builder);
    });
    return null;
  }
}

/** A point light that costs only the points it reaches, so a dark or distant one is free. */
export class Lamp extends PointLight {}
Lamp.registerNode(LampNode);
