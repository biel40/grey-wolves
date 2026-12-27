import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, expect, it, vi } from 'vitest';
import { UnderwaterAtmospherePass } from '../../src/rendering/underwaterAtmospherePass.ts';
import { CameraWetnessController } from '../../src/rendering/cameraWetness.ts';
import { CameraWetnessPass } from '../../src/rendering/cameraWetnessPass.ts';
import { PeriscopeOpticsPass } from '../../src/rendering/periscopeOpticsPass.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';

afterEach(() => {
  vi.restoreAllMocks();
});
it('keeps the previous image path until each full-screen shader is ready', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const cam = new FreeCamera('view', Vector3.Zero(), scene);
  vi.spyOn(engine, 'getRenderingCanvas').mockReturnValue({} as HTMLCanvasElement);
  const ready = vi.spyOn(PostProcess.prototype, 'isReady').mockReturnValue(false);
  const water = new UnderwaterAtmospherePass(false);
  const lens = new CameraWetnessPass(
    false,
    getQualityProfile('medium'),
    getLightingConfig('night'),
  );
  const scope = new PeriscopeOpticsPass(cam, { quality: 'high' });
  const ctrl = new CameraWetnessController();
  ctrl.update(2, 1 / 60, 'freeRoam');
  const wet = ctrl.update(-1, 0.05, 'freeRoam');
  const tick = () => {
    scope.setActive(true);
    water.update(cam, 1, 1);
    lens.update(cam, wet, 1, 1);
  };
  try {
    tick();
    expect(cam._postProcesses.filter(Boolean)).toHaveLength(0);
    ready.mockReturnValue(true);
    tick();
    tick();
    expect(cam._postProcesses.filter(Boolean).map((p) => p?.name)).toEqual([
      'underwaterAtmospherePass',
      'cameraWetnessPass',
      'periscopeOpticsPass',
    ]);
  } finally {
    water.dispose();
    lens.dispose();
    scope.dispose();
    vi.restoreAllMocks();
    scene.dispose();
    engine.dispose();
  }
});
