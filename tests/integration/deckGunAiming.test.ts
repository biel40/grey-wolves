// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { ZERO_SEA_MOTION } from '../../src/simulation/waves.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { createPose, interpolatePose } from '../../src/rendering/coordinates.ts';
import { DeckGunCamera } from '../../src/rendering/deckGunCamera.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { Uboat } from '../../src/rendering/uboat/uboat.ts';
import { createArtilleryMount } from '../../src/simulation/artilleryMount.ts';

describe('Deck gun aiming: ordered-lay camera, bore marker and click/drag input', () => {
  const disposables: Array<{ dispose(): void }> = [];
  afterEach(() => {
    while (disposables.length > 0) disposables.pop()?.dispose();
    document.body.innerHTML = '';
  });

  function setup(azimuthDeg: number, elevationDeg: number) {
    const engine = new NullEngine();
    disposables.push(engine);
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    engine.getRenderingCanvas = () => canvas;
    const scene = new Scene(engine);
    const uboat = new Uboat(scene, getQualityProfile('high'), getLightingConfig('day'), true);
    disposables.push(uboat);
    const sub = {
      ...TRAINING_SCENARIO.initialSubmarine,
      headingDeg: 127,
      seaMotion: { ...ZERO_SEA_MOTION, heaveM: 0.2, pitchRad: 0.03, rollRad: -0.05 },
    };
    const pose = createPose();
    interpolatePose(sub, sub, 1, 1 / 30, pose);
    uboat.update(pose, 10, 1 / 30);
    const mount = {
      ...createArtilleryMount(),
      state: 'READY' as const,
      deployProgress: 1,
      azimuthDeg,
      elevationDeg,
    };
    uboat.applyDeckGun(mount, 10);
    const gun = new DeckGunCamera(scene, uboat, true);
    disposables.push(gun);
    return { canvas, uboat, gun };
  }

  it('looks along the ordered lay while the bore stays on the real barrel', () => {
    const { uboat, gun } = setup(30, 4);
    const pos = new Vector3();
    const fwd = new Vector3();
    const up = new Vector3();
    const bore = new Vector3();
    expect(uboat.getDeckGunCameraPose(true, 30, 4, pos, fwd, up, bore)).toBe(true);
    expect(Vector3.Dot(fwd, bore)).toBeCloseTo(1, 6);

    // Order 6° further to starboard: view turns at once, barrel has not moved yet.
    gun.activate(36, 4);
    gun.update(1 / 60, undefined, false);
    expect(gun.boreNdcX).toBeLessThan(-0.05); // barrel shows left of centre (port of the order)
    expect(Math.abs(gun.boreNdcY)).toBeLessThan(0.05);

    gun.activate(30, 4);
    gun.update(1 / 60, undefined, false);
    expect(Math.abs(gun.boreNdcX)).toBeLessThan(1e-3);
    expect(Math.abs(gun.boreNdcY)).toBeLessThan(1e-3);
  });

  it('uses a far near-clip in the optical sight so the gun never blocks the glass', () => {
    const { gun } = setup(0, 2);
    gun.activate(0, 2);
    gun.update(1 / 60, undefined, false);
    const normalNear = gun.camera.minZ;
    gun.toggleOpticalView();
    gun.update(1 / 60, undefined, false);
    expect(gun.opticalView).toBe(true);
    expect(gun.camera.minZ).toBeGreaterThan(3.5);
    expect(normalNear).toBeLessThan(0.5);
  });

  it('never fires from a drag; without pointer lock a still click fires on release', () => {
    const { canvas, gun } = setup(0, 2);
    gun.activate(0, 2);
    const ev = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        clientX: x,
        clientY: y,
        bubbles: true,
      });

    // Drag 120 px right and 40 px up: aims, does not fire.
    canvas.dispatchEvent(ev('pointerdown', 100, 100));
    document.dispatchEvent(ev('pointermove', 220, 60));
    document.dispatchEvent(ev('pointerup', 220, 60));
    expect(gun.consumeFireRequested()).toBe(false);
    expect(gun.desiredAzimuthDeg).toBeCloseTo(12, 5);
    expect(gun.desiredElevationDeg).toBeCloseTo(6, 5);

    // Hovering without a press never moves the gun.
    document.dispatchEvent(ev('pointermove', 400, 300));
    expect(gun.desiredAzimuthDeg).toBeCloseTo(12, 5);

    // Still click (lock unavailable in this environment) fires once on release.
    canvas.dispatchEvent(ev('pointerdown', 50, 50));
    document.dispatchEvent(ev('pointerup', 51, 50));
    expect(gun.consumeFireRequested()).toBe(true);
    expect(gun.consumeFireRequested()).toBe(false);

    // A click queued while paused is discarded instead of firing on resume.
    canvas.dispatchEvent(ev('pointerdown', 50, 50));
    document.dispatchEvent(ev('pointerup', 50, 50));
    gun.update(1 / 60, undefined, true);
    expect(gun.consumeFireRequested()).toBe(false);
  });
});
