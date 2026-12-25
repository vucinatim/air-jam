import { webgpuShows } from "@air-jam/engine/three";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import {
  float,
  mix,
  normalWorld,
  pass,
  screenUV,
  smoothstep,
  vec3,
  vec4,
} from "three/tsl";
import {
  BackSide,
  Color,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshBasicNodeMaterial,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  RenderPipeline,
  Scene,
  SphereGeometry,
  Vector3,
  WebGPURenderer,
} from "three/webgpu";
import { FIELD } from "../game/garden";
import { COLORS } from "./palette";

const TILT = (53 * Math.PI) / 180;
const FIELD_OF_VIEW = 25;

export interface Stage {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  /** Leans the picture towards a place on the field. */
  follow(x: number, y: number, dt: number): void;
  /** A knock to the camera, from 0 to 1. */
  shake(strength: number, x?: number, y?: number): void;
  render(): void;
  /** Whether the frame just rendered really reached the canvas. */
  shows(): boolean;
}

export const createStage = async (
  canvas: HTMLCanvasElement,
  onLost: () => void,
): Promise<Stage> => {
  const renderer = new WebGPURenderer({
    canvas,
    antialias: true,
    forceWebGL:
      new URLSearchParams(location.search).has("webgl") ||
      !(await webgpuShows()),
  });
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  await renderer.init();
  renderer.onDeviceLost = onLost;

  const scene = new Scene();
  scene.background = new Color("#2c3a22");
  scene.environment = skyLight(renderer);
  scene.environmentIntensity = 0.55;

  const sun = new DirectionalLight(COLORS.sun, 3.1);
  sun.position.set(-11, 13, -9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(3072, 3072);
  Object.assign(sun.shadow.camera, {
    left: -17,
    right: 17,
    top: 12,
    bottom: -12,
    near: 1,
    far: 42,
  });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 2.5;
  scene.add(sun, sun.target);
  scene.add(new HemisphereLight(COLORS.sky, new Color("#8a7a80"), 1.15));

  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 1, 120);
  const pipeline = new RenderPipeline(renderer);
  const scenePass = pass(scene, camera);
  const picture = scenePass.getTextureNode("output");
  const glow = bloom(picture, 0.38, 0.55, 1.15);
  const fromMiddle = screenUV.sub(0.5).length();
  const shade = mix(float(1), float(0.72), smoothstep(0.42, 0.86, fromMiddle));
  pipeline.outputNode = vec4(picture.rgb.add(glow.rgb).mul(shade), 1);

  const at = new Vector3();
  const knock = { strength: 0, x: 0, y: 0, time: 0 };
  let distance = 40;

  const resize = () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const half = Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    const forDepth = (FIELD.halfDepth * Math.sin(TILT) + 1.15) / half;
    const forWidth = (FIELD.halfWidth + 1.3) / (half * camera.aspect);
    distance = Math.max(forDepth, forWidth) + FIELD.halfDepth * Math.cos(TILT);
  };
  window.addEventListener("resize", resize);
  resize();

  return {
    renderer,
    scene,
    camera,
    follow(x, y, dt) {
      const ease = 1 - Math.exp(-dt * 5);
      at.x += (x * 0.09 - at.x) * ease;
      at.z += (y * 0.09 - at.z) * ease;
      knock.time += dt;
      knock.strength *= Math.exp(-dt * 11);
      const swing = Math.cos(knock.time * 62) * knock.strength;
      camera.position.set(
        at.x + knock.x * swing,
        Math.sin(TILT) * distance,
        at.z + Math.cos(TILT) * distance + knock.y * swing,
      );
      camera.lookAt(at.x + knock.x * swing, 0, at.z + knock.y * swing);
    },
    shake(strength, x = 0.7, y = 0.7) {
      if (strength < knock.strength) return;
      const length = Math.hypot(x, y) || 1;
      Object.assign(knock, {
        strength: strength * 0.3,
        x: x / length,
        y: y / length,
        time: 0,
      });
    },
    render: () => pipeline.render(),
    shows() {
      const paper = new OffscreenCanvas(9, 9).getContext("2d");
      if (!paper) return true;
      paper.drawImage(canvas, 0, 0, 9, 9);
      const [red, green, blue] = paper.getImageData(4, 4, 1, 1).data;
      return red + green + blue > 0;
    },
  };
};

/** A soft evening sky for bronze to mirror. */
const skyLight = (renderer: WebGPURenderer) => {
  const scene = new Scene();
  const material = new MeshBasicNodeMaterial({ side: BackSide });
  const up = normalWorld.negate();
  const toSun = up.dot(vec3(-0.57, 0.67, -0.47)).max(0);
  material.colorNode = mix(
    vec3(0.42, 0.27, 0.16),
    mix(vec3(1.0, 0.72, 0.48), vec3(0.42, 0.56, 0.86), up.y.max(0)),
    smoothstep(-0.12, 0.1, up.y),
  )
    .add(vec3(1, 0.82, 0.55).mul(toSun.pow(24)).mul(9))
    .add(vec3(1, 0.7, 0.42).mul(toSun.pow(4)).mul(0.8));
  scene.add(new Mesh(new SphereGeometry(10, 48, 32), material));
  return new PMREMGenerator(renderer).fromScene(scene, 0.02).texture;
};
