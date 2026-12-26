/// <reference types="@webgpu/types" />
import type { Object3D } from "three";
import type { Component, Entity, Prefab, ReadonlyWith } from "../declarations";
import type { Session } from "../play";
import type { ReadWorld } from "../world";

/** One drawn frame. */
export interface Frame {
  /** Seconds since the last drawn frame. */
  readonly dt: number;
  /** Seconds this drawing has run, for things that only sway and glow. */
  readonly time: number;
  /** The smooth world this frame shows, to look at the others in it. */
  readonly world: ReadWorld;
}

/** What one thing looks like while it is there. */
export interface Drawn<C extends Component = Component> {
  /** Put in the scene when the thing appears and taken out when it is done. */
  readonly object?: Object3D;
  /** Every drawn frame while the thing is in the world. */
  frame?(self: ReadonlyWith<C>, frame: Frame): void;
  /** Every drawn frame after it left the world, for as long as this returns true. */
  leaving?(frame: Frame): boolean;
  /** Frees what only this thing used, such as its own geometry. */
  dispose?(): void;
}

export interface Look {
  readonly prefab: string;
  readonly draw: (self: Entity, session: Session) => Drawn;
}

/**
 * Says what everything made from a prefab looks like. The function runs once
 * for each thing that appears and keeps whatever it needs for that one.
 */
export const look = <C extends Component>(
  prefab: Prefab<C>,
  draw: (self: ReadonlyWith<C>, session: Session) => Drawn<C>,
): Look => ({ prefab: prefab.name, draw: draw as unknown as Look["draw"] });

export interface Drawing {
  /** Brings the scene to the session's world. Call it after `session.frame`. */
  frame(dt: number): void;
  dispose(): void;
}

/** Keeps a scene showing a session's world through the looks a game gives. */
export const drawWorld = (
  session: Session,
  scene: Object3D,
  looks: readonly Look[],
): Drawing => {
  const lookOf = new Map(looks.map((one) => [one.prefab, one]));
  const present = new Map<number, Drawn>();
  const leaving = new Set<Drawn>();
  let time = 0;

  const takeOut = (drawn: Drawn) => {
    if (drawn.object) scene.remove(drawn.object);
    drawn.dispose?.();
  };

  return {
    frame(dt) {
      time += dt;
      const { world } = session;
      const frame: Frame = { dt, time, world };
      const here = new Set<number>();
      for (const self of world.each()) {
        const look = lookOf.get(self.prefab);
        if (!look) continue;
        here.add(self.id);
        let drawn = present.get(self.id);
        if (!drawn) {
          drawn = look.draw(self, session);
          present.set(self.id, drawn);
          if (drawn.object) scene.add(drawn.object);
        }
        drawn.frame?.(self as ReadonlyWith<Component>, frame);
      }
      for (const [id, drawn] of present) {
        if (here.has(id)) continue;
        present.delete(id);
        leaving.add(drawn);
      }
      for (const drawn of leaving) {
        if (drawn.leaving?.(frame)) continue;
        leaving.delete(drawn);
        takeOut(drawn);
      }
    },
    dispose() {
      for (const drawn of [...present.values(), ...leaving]) takeOut(drawn);
      present.clear();
      leaving.clear();
    },
  };
};

/**
 * Whether WebGPU really puts a picture on a canvas here. Some browsers offer
 * it, report no error and show nothing; a game then draws with WebGL instead.
 */
export const webgpuShows = async (): Promise<boolean> => {
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return false;
    const device = await adapter.requestDevice();
    const canvas = new OffscreenCanvas(4, 4);
    const context = canvas.getContext("webgpu");
    const paper = new OffscreenCanvas(4, 4).getContext("2d");
    if (!context || !paper) return false;
    context.configure({
      device,
      format: navigator.gpu.getPreferredCanvasFormat(),
      alphaMode: "opaque",
    });
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: "clear",
            storeOp: "store",
            clearValue: { r: 1, g: 0, b: 0, a: 1 },
          },
        ],
      })
      .end();
    device.queue.submit([encoder.finish()]);
    paper.drawImage(canvas, 0, 0);
    const [red] = paper.getImageData(1, 1, 1, 1).data;
    device.destroy();
    return red > 200;
  } catch {
    return false;
  }
};
