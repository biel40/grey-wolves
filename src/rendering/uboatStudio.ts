import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Camera } from '@babylonjs/core/Cameras/camera';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder';
import { Scene } from '@babylonjs/core/scene';
import type { LightingPreset } from '../core/visualSettings.ts';
import { createPose } from './coordinates.ts';
import { Environment } from './environment.ts';
import { getLightingConfig } from './lighting.ts';
import { getQualityProfile } from './quality.ts';
import { PACK_BOAT_IDS } from '../simulation/packConfig.ts';
import { BRIDGE_TOP_Y, KEEL_Y } from './uboat/typeVIIC.ts';
import { Uboat } from './uboat/uboat.ts';

/**
 * Dev-only model studio (`?uboatstudio`): the playable Type VIIC master model on a
 * neutral stage with fixed review views, for comparing against reference photographs.
 * Keys 1-8 pick a view, W toggles the waterline plane, P raises the periscopes,
 * T opens the torpedo shutters, L cycles the lighting. `&view=<name>` selects at load.
 * `&livery=<boat>` shows an allied boat, `&livery=pack` moors all four abreast.
 */
interface StudioView {
  readonly name: string;
  readonly ortho: boolean;
  readonly alpha: number;
  readonly beta: number;
  readonly radius: number;
  readonly target: Vector3;
  readonly halfWidth?: number;
}

const MID_Y = (KEEL_Y + BRIDGE_TOP_Y) / 2;
const HALF_PI = Math.PI / 2;

// Babylon ArcRotate: alpha = 0 looks from +X (starboard) towards the boat, alpha = π/2 from +Z (bow).
export const STUDIO_VIEWS: readonly StudioView[] = [
  {
    name: 'port',
    ortho: true,
    alpha: Math.PI,
    beta: HALF_PI,
    radius: 120,
    target: new Vector3(0, MID_Y, 0),
    halfWidth: 35,
  },
  {
    name: 'starboard',
    ortho: true,
    alpha: 0,
    beta: HALF_PI,
    radius: 120,
    target: new Vector3(0, MID_Y, 0),
    halfWidth: 35,
  },
  {
    name: 'front',
    ortho: true,
    alpha: HALF_PI,
    beta: HALF_PI,
    radius: 120,
    target: new Vector3(0, MID_Y, 0),
    halfWidth: 7,
  },
  {
    name: 'rear',
    ortho: true,
    alpha: -HALF_PI,
    beta: HALF_PI,
    radius: 120,
    target: new Vector3(0, MID_Y, 0),
    halfWidth: 7,
  },
  {
    name: 'top',
    ortho: true,
    alpha: Math.PI,
    beta: 0.0001,
    radius: 120,
    target: new Vector3(0, 0, 0),
    halfWidth: 35,
  },
  {
    name: 'bow34',
    ortho: false,
    alpha: 0.55,
    beta: 1.28,
    radius: 52,
    target: new Vector3(0, 0.5, 10),
  },
  {
    name: 'stern34',
    ortho: false,
    alpha: -0.75,
    beta: 1.42,
    radius: 46,
    target: new Vector3(0, -0.6, -16),
  },
  {
    name: 'tower',
    ortho: false,
    alpha: 0.62,
    beta: 1.25,
    radius: 15,
    target: new Vector3(0, 3.2, 1.2),
  },
  {
    name: 'bow',
    ortho: false,
    alpha: 0.95,
    beta: 1.6,
    radius: 14,
    target: new Vector3(0, -0.8, 29.5),
  },
  {
    name: 'stern',
    ortho: false,
    alpha: -1.1,
    beta: 1.72,
    radius: 12,
    target: new Vector3(0, -2.2, -30.5),
  },
  {
    name: 'deck',
    ortho: false,
    alpha: 0.35,
    beta: 1.05,
    radius: 18,
    target: new Vector3(0, 1.6, 12),
  },
];

const LIGHTINGS: readonly LightingPreset[] = ['overcast', 'day', 'sunset', 'night'];

export function startUboatStudio(engine: AbstractEngine, params: URLSearchParams): () => void {
  const scene = new Scene(engine);
  scene.skipPointerMovePicking = true;
  const camera = new ArcRotateCamera('studioCam', 0, HALF_PI, 100, Vector3.Zero(), scene);
  camera.minZ = 0.1;
  camera.maxZ = 4000;
  camera.wheelPrecision = 8;
  camera.attachControl(true);

  let lightingIndex = Math.max(
    0,
    LIGHTINGS.indexOf((params.get('lighting') ?? 'overcast') as LightingPreset),
  );
  const environment = new Environment(
    scene,
    camera.maxZ * 0.8,
    getLightingConfig(LIGHTINGS[lightingIndex]!),
  );
  const profile = getQualityProfile('high');
  const boat = new Uboat(scene, profile, getLightingConfig(LIGHTINGS[lightingIndex]!), false);
  const livery = params.get('livery');
  const allies = PACK_BOAT_IDS.filter((id) => livery === 'pack' || livery === id).map(
    (id, i, { length }) => {
      const ally = new Uboat(
        scene,
        profile,
        getLightingConfig(LIGHTINGS[lightingIndex]!),
        false,
        undefined,
        undefined,
        undefined,
        { id, host: boat },
      );
      return { ally, x: (i - (length - 1) / 2) * 13 };
    },
  );
  if (allies.length > 0) boat.mesh.setEnabled(false);
  scene.fogMode = Scene.FOGMODE_NONE;
  scene.clearColor = new Color4(0.52, 0.56, 0.58, 1);
  scene.getMeshByName('skyDome')?.setEnabled(false);
  const lodProbe = new Vector3(0, 0, 0); // ortho review views always show LOD0

  const water = CreateGround('studioWaterline', { width: 90, height: 30 }, scene);
  const waterMat = new StandardMaterial('studioWaterlineMat', scene);
  waterMat.diffuseColor = new Color3(0.1, 0.2, 0.25);
  waterMat.alpha = 0.45;
  waterMat.specularColor = Color3.Black();
  water.material = waterMat;
  water.setEnabled(params.has('water'));

  const pose = createPose();
  pose.depthM = -KEEL_Y; // keel at the design draught: model waterline on y = 0
  pose.hasSimSeaMotion = true;

  const apply = (view: StudioView): void => {
    camera.alpha = view.alpha;
    camera.beta = view.beta;
    camera.radius = view.radius;
    camera.target.copyFrom(view.target);
    if (view.ortho) {
      const aspect = engine.getRenderWidth() / Math.max(1, engine.getRenderHeight());
      const hw = view.halfWidth ?? 35;
      camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
      camera.orthoLeft = -hw;
      camera.orthoRight = hw;
      camera.orthoTop = hw / aspect;
      camera.orthoBottom = -hw / aspect;
    } else {
      camera.mode = Camera.PERSPECTIVE_CAMERA;
      camera.fov = 0.6;
    }
  };
  const initial = STUDIO_VIEWS.find((v) => v.name === params.get('view')) ?? STUDIO_VIEWS[0]!;
  apply(initial);

  const onKey = (e: KeyboardEvent): void => {
    const idx = '1234567890-='.indexOf(e.key);
    if (idx >= 0 && STUDIO_VIEWS[idx]) apply(STUDIO_VIEWS[idx]);
    else if (e.key === 'w') water.setEnabled(!water.isEnabled());
    else if (e.key === 'p') pose.periscopeExtension = pose.periscopeExtension > 0 ? 0 : 1;
    else if (e.key === 't') pose.torpedoDoorProgress = pose.torpedoDoorProgress > 0 ? 0 : 1;
    else if (e.key === 'l') {
      lightingIndex = (lightingIndex + 1) % LIGHTINGS.length;
      const lighting = getLightingConfig(LIGHTINGS[lightingIndex]!);
      environment.applyLighting(lighting);
      boat.applyLighting(lighting);
      scene.fogMode = Scene.FOGMODE_NONE;
    }
  };
  window.addEventListener('keydown', onKey);
  // Exposed for automated review captures (dev builds only).
  (window as unknown as { uboatStudio: unknown }).uboatStudio = {
    view: (name: string) => {
      const v = STUDIO_VIEWS.find((s) => s.name === name);
      if (v) apply(v);
    },
    pose,
    camera,
  };

  let timeS = 0;
  engine.runRenderLoop(() => {
    const dt = engine.getDeltaTime() / 1000;
    timeS += dt;
    boat.update(
      pose,
      timeS,
      dt,
      camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? lodProbe : camera.position,
    );
    for (const { ally, x } of allies) {
      pose.x = x;
      ally.update(
        pose,
        timeS,
        dt,
        camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? lodProbe : camera.position,
      );
    }
    pose.x = 0;
    scene.render();
  });
  const onResize = (): void => engine.resize();
  window.addEventListener('resize', onResize);

  return () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    engine.stopRenderLoop();
    for (const { ally } of allies) ally.dispose();
    boat.dispose();
    scene.dispose();
  };
}
