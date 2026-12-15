// @vitest-environment happy-dom
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import type { PointLight } from '@babylonjs/core/Lights/pointLight';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import { NAVAL_FX_CONFIG } from '../../src/rendering/naval/navalFxConfig.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { MerchantShip } from '../../src/rendering/ships/merchantShip.ts';
import {
  applyShipHit,
  createGClassDestroyer,
  createMerchantShip,
  stepShips,
} from '../../src/simulation/ships.ts';

describe('naval destruction overhaul integration & performance', () => {
  it('benchmarks 5 damaged burning vessels + 3 simultaneous torpedo explosions within dynamic light & leak budgets', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const quality = getQualityProfile('high');
    const lighting = getLightingConfig('night');
    const ocean = new Ocean(scene, quality, lighting);
    const naval = new NavalEffects(scene, ocean, quality, lighting);
    const fleet = new NavalFleetRenderer(scene, quality, lighting, true, naval, ocean);
    const cam = new Vector3(0, 18, -180);
    const camFwd = new Vector3(0, -0.06, 1).normalize();
    const camera = new FreeCamera('benchCam', cam.clone(), scene);
    camera.setTarget(new Vector3(0, 4, 40));

    try {
      const ships = [
        applyShipHit(
          createMerchantShip({ id: 'm1', positionM: { x: -120, z: 40 } }),
          8,
          undefined,
          1,
          0,
          12,
          3.2,
        ),
        applyShipHit(
          createMerchantShip({ id: 'm2', positionM: { x: 0, z: 60 } }),
          -8,
          undefined,
          1,
          0,
          -5,
          3.2,
        ),
        applyShipHit(
          createMerchantShip({ id: 'm3', positionM: { x: 140, z: 80 } }),
          8,
          undefined,
          1,
          0,
          20,
          3.2,
        ),
        applyShipHit(
          createGClassDestroyer({ id: 'd1', positionM: { x: -70, z: -20 }, speedMps: 6 }),
          4.5,
          undefined,
          1,
          0,
          4,
          3.2,
        ),
        applyShipHit(
          createGClassDestroyer({ id: 'd2', positionM: { x: 85, z: -10 }, speedMps: 6 }),
          -4.5,
          undefined,
          1,
          0,
          -10,
          3.2,
        ),
      ];
      fleet.update(ships, 0, 0, undefined, 1, cam);

      // Trigger 3 simultaneous torpedo impacts.
      for (let i = 0; i < 3; i++) {
        const s = ships[i]!;
        fleet.notifyImpact({
          id: i + 1,
          timeS: 0,
          torpedoId: i + 1,
          targetId: s.id,
          positionM: { x: s.positionM.x + 8, z: s.positionM.z + 6 },
          depthM: 3.2,
          localX: 8,
          localZ: 6,
          powerFraction: 1,
        });
      }

      // Strict cap: at most `maxDynamicLights` (flash + persistent ship fire).
      expect(scene.lights.length).toBeLessThanOrEqual(NAVAL_FX_CONFIG.maxDynamicLights);

      // Warmup 10 frames.
      const dt = 1 / 60;
      for (let f = 0; f < 10; f++) {
        const t = f * dt;
        ocean.update(cam.x, cam.z, t, cam, -cam.y, 0);
        fleet.update(ships, t, dt, undefined, 1, cam);
        naval.update(t, dt, cam, camFwd, 1, false);
        scene.render();
      }

      const frames = 240;
      let peakParticles = 0;
      let peakMeshes = 0;
      let maxFrameMs = 0;
      let sawFireLight = false;
      const fireLight = scene.getLightByName('shipFireLight') as PointLight | null;
      const t0 = performance.now();
      for (let f = 0; f < frames; f++) {
        const t = (f + 10) * dt;
        const fs = performance.now();
        ocean.update(cam.x, cam.z, t, cam, -cam.y, 0);
        fleet.update(ships, t, dt, undefined, 1, cam);
        naval.update(t, dt, cam, camFwd, 1, false);
        scene.render();
        const fe = performance.now() - fs;
        if (fe > maxFrameMs) maxFrameMs = fe;
        if (naval.activeParticles > peakParticles) peakParticles = naval.activeParticles;
        if (fireLight && fireLight.intensity > 0.1) sawFireLight = true;
        const activeM = scene.getActiveMeshes().length;
        if (activeM > peakMeshes) peakMeshes = activeM;
      }
      const avgMs = (performance.now() - t0) / frames;
      console.log(
        `[PERF-AFTER] avg=${avgMs.toFixed(3)}ms max=${maxFrameMs.toFixed(3)}ms peakParticles=${peakParticles} peakMeshes=${peakMeshes} totalMeshes=${scene.meshes.length} lights=${scene.lights.length}`,
      );
      expect(avgMs).toBeGreaterThan(0);
      expect(sawFireLight).toBe(true);
      expect(naval.activeMetalFragments).toBeGreaterThanOrEqual(0);
    } finally {
      fleet.dispose();
      naval.dispose();
      ocean.dispose();
      expect(scene.particleSystems).toHaveLength(0);
      expect(scene.lights).toHaveLength(0);
      scene.dispose();
      engine.dispose();
    }
  });

  it('splits gameplay merchants into two independent halves ONLY on actual structural girder failure', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const quality = getQualityProfile('high');
    const lighting = getLightingConfig('day');
    const ocean = new Ocean(scene, quality, lighting);
    const naval = new NavalEffects(scene, ocean, quality, lighting);
    const fleet = new NavalFleetRenderer(scene, quality, lighting, true, naval, ocean);
    const cam = new Vector3(120, 22, -40);
    const camera = new FreeCamera('splitCam', cam.clone(), scene);
    camera.setTarget(Vector3.Zero());

    try {
      let ship = createMerchantShip({ id: 'm-break', positionM: { x: 0, z: 0 }, speedMps: 4 });
      fleet.update([ship], 0, 0, undefined, 1, cam);
      const view = fleet.viewOf('m-break') as MerchantShip;
      expect(view).toBeInstanceOf(MerchantShip);

      // Single moderate hit: damaged, but keel girder intact -> must NOT break in two.
      ship = applyShipHit(ship, 8, undefined, 0.7, 0, 12, 3.2);
      for (let i = 0; i < 60; i++) {
        ship = stepShips([ship], 0.1)[0]!;
        fleet.update([ship], i * 0.1, 0.1, undefined, 1, cam);
        naval.update(i * 0.1, 0.1, cam);
      }
      expect(ship.structure?.brokenJoint ?? -1).toBe(-1);
      expect(view.splitSeam).toBe('none');

      // Repeated concentrated heavy hits near forward midships bulkhead -> catastrophic girder failure!
      for (let h = 0; h < 6 && (ship.structure?.brokenJoint ?? -1) < 0; h++) {
        ship = applyShipHit(ship, 8, undefined, 1.35, 10 + h, 14, 3.5);
        for (let step = 0; step < 80 && (ship.structure?.brokenJoint ?? -1) < 0; step++) {
          ship = stepShips([ship], 0.25)[0]!;
          fleet.update([ship], 10 + h * 20 + step * 0.25, 0.25, undefined, 1, cam);
          naval.update(10 + h * 20 + step * 0.25, 0.25, cam);
        }
      }
      expect(ship.structure?.brokenJoint ?? -1).toBeGreaterThanOrEqual(0);
      // Advance a few frames after break so the two halves separate and tilt independently.
      for (let step = 0; step < 30; step++) {
        ship = stepShips([ship], 0.25)[0]!;
        fleet.update([ship], 200 + step * 0.25, 0.25, undefined, 1, cam);
        naval.update(200 + step * 0.25, 0.25, cam);
      }
      expect(view.splitSeam).not.toBe('none');
      expect(view.exposedInteriorCount).toBeGreaterThan(0);
      const foreBody = scene.getTransformNodeByName('merchantShip_foreBody')!;
      expect(foreBody.isEnabled()).toBe(true);
    } finally {
      fleet.dispose();
      naval.dispose();
      ocean.dispose();
      scene.dispose();
      engine.dispose();
    }
  });

  it('differentiates above-waterline vs under-keel torpedo detonations and quenches fires upon submersion', () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const quality = getQualityProfile('high');
    const lighting = getLightingConfig('night');
    const ocean = new Ocean(scene, quality, lighting);
    const naval = new NavalEffects(scene, ocean, quality, lighting);
    const fleet = new NavalFleetRenderer(scene, quality, lighting, true, naval, ocean);
    const cam = new Vector3(80, 12, 0);
    const camera = new FreeCamera('depthCam', cam.clone(), scene);
    camera.setTarget(Vector3.Zero());

    try {
      const ship = createMerchantShip({ id: 'm-depth', positionM: { x: 0, z: 0 } });
      fleet.update([ship], 0, 0, undefined, 1, cam);

      // Above-waterline strike: produces metal shards and zero underwater shock shell.
      naval.spawnExplosion({
        x: 8,
        z: 0,
        depthM: -2.2,
        draughtM: 7,
        outX: 1,
        outZ: 0,
        hullY: 2.2,
        worldY: 2.2,
        severity: 1.2,
        scale: 1,
        seed: 7,
        debris: 12,
        oily: false,
      });
      naval.update(0.05, 0.05, cam);
      expect(naval.activeMetalFragments).toBeGreaterThan(0);
      expect(naval.activeUnderwaterExplosions).toBe(0);

      // Under-keel magnetic detonation: spawns Fresnel underwater shock shell + vapor/water plumes.
      naval.spawnExplosion({
        x: 2,
        z: 10,
        depthM: 8.2,
        draughtM: 7,
        outX: 1,
        outZ: 0,
        hullY: 1,
        worldY: -8.2,
        severity: 1.3,
        scale: 1.15,
        seed: 19,
        debris: 8,
        oily: false,
      });
      naval.update(0.1, 0.05, cam);
      expect(naval.activeUnderwaterExplosions).toBeGreaterThan(0);
      expect(naval.plumeInstances).toBeGreaterThan(4);

      // Quenching check: burning point above water lights shipFireLight; once submerged -> 0.
      const emitter = naval.createShipEmitter(fleet.viewOf('m-depth')!.profile);
      emitter.addDamagePoint(0, 4, 0, 1, 0);
      emitter.fire = 1;
      emitter.smoke = 1;
      naval.update(0.2, 0.05, cam);
      const fireLight = scene.getLightByName('shipFireLight') as PointLight;
      expect(fireLight.intensity).toBeGreaterThan(0);

      // Submerge the burning emitter below the waves -> fire & fireLight extinguish smoothly to 0.
      emitter.world.setTranslationFromFloats(0, -14, 0);
      naval.update(0.3, 0.05, cam);
      expect(emitter.aboveCount).toBe(0);
      expect(fireLight.intensity).toBe(0);
      naval.releaseShipEmitter(emitter);
    } finally {
      fleet.dispose();
      naval.dispose();
      ocean.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});
