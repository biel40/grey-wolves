// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Particle } from '@babylonjs/core/Particles/particle';
import type { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { CameraCollisionSolver } from '../../src/rendering/cameraCollision/solver.ts';
import { VesselColliderSync } from '../../src/rendering/cameraCollision/vesselSync.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import {
  DESTROYER_FUNNELS,
  destroyerFunnelMouth,
} from '../../src/rendering/ships/destroyerGeometry.ts';
import { DestroyerShip } from '../../src/rendering/ships/destroyerShip.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { TRIBAL_FUNNELS } from '../../src/rendering/ships/tribalGeometry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createGClassDestroyer, createTribalClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';

const DT = 1 / 30;

describe('Tribal-class destroyer rendering, effects, breakup, camera collision & resource disposal', () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  function setupTwoDestroyers(speedMps = 10) {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('high');
    const lighting = getLightingConfig('overcast');
    const ocean = new Ocean(scene, profile, lighting);
    const naval = new NavalEffects(scene, ocean, profile, lighting);
    const fleet = new NavalFleetRenderer(scene, profile, lighting, true, naval, ocean);
    const solver = new CameraCollisionSolver();
    const colliderSync = new VesselColliderSync(solver);

    const tribal = createTribalClassDestroyer({
      id: 'cossack',
      name: 'HMS Cossack (G03)',
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps,
      founderS: 25,
      waypoints: [{ x: 0, z: 4000, speedMps }],
    });
    const gClass = createGClassDestroyer({
      id: 'griffin',
      name: 'HMS Griffin (H31)',
      positionM: { x: 180, z: 0 },
      headingDeg: 0,
      speedMps,
      founderS: 25,
      waypoints: [{ x: 180, z: 4000, speedMps }],
    });

    const sim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, positionM: { x: 0, z: 750 }, depthM: 0 },
      DEFAULT_SUBMARINE_CONFIG,
      [tribal, gClass],
      {
        bathymetry: { preset: 'shallow', worldSeed: 1, overrideDepthM: 120, reliefScale: 0 },
        perception: { enabled: false },
        wreckRetentionS: 2,
      },
    );
    const cam = new Vector3(90, 20, -60);
    const frame = () => {
      const prev = sim.snapshot;
      sim.step(DT);
      fleet.update(sim.snapshot.ships, sim.snapshot.timeS, DT, prev.ships, 1, cam);
      fleet.updateArtillery(sim.snapshot.artillery, sim.snapshot.timeS);
      colliderSync.syncFleet(fleet);
      naval.update(sim.snapshot.timeS, DT, cam);
    };
    const funnelSystem = () =>
      scene.particleSystems.find((p) => p.name === 'navalFunnelSmoke') as ParticleSystem;
    return { scene, naval, fleet, solver, colliderSync, sim, cam, frame, funnelSystem };
  }

  it('instances like weapons with independent recoil pivots and a separate high-angle twin', () => {
    const { scene, frame } = setupTwoDestroyers();
    frame();
    const barrel = (name: string) => scene.meshes.find((m) => m.name.endsWith(name))!;
    const a = barrel('_gunA_barrel_0');
    const twin = barrel('_gunA_barrel_1');
    expect(twin.isAnInstance).toBe(true);
    expect(twin.parent).not.toBe(a.parent);
    expect(barrel('_gunB_shield').isAnInstance).toBe(true);
    expect(barrel('_gunX_barrel_0').isAnInstance).toBe(false);
    expect(barrel('_gunY_barrel').isAnInstance).toBe(true);
  });

  it('renders G-class and Tribal-class simultaneously with distinct funnels, muzzles and colliders', () => {
    const { scene, fleet, solver, sim, frame, funnelSystem } = setupTwoDestroyers(12);
    frame();

    const cossackView = fleet.viewOf('cossack') as DestroyerShip;
    const griffinView = fleet.viewOf('griffin') as DestroyerShip;
    expect(cossackView).toBeInstanceOf(DestroyerShip);
    expect(griffinView).toBeInstanceOf(DestroyerShip);

    // Distinct per-class GPU material sets (tribalHullMat vs destroyerHullMat).
    expect(scene.getMaterialByName('tribalHullMat')).not.toBeNull();
    expect(scene.getMaterialByName('destroyerHullMat')).not.toBeNull();

    // Distinct camera collision layouts fitted to each hull's own dimensions.
    const cossackTarget = cossackView.getCameraCollisionTarget();
    const griffinTarget = griffinView.getCameraCollisionTarget();
    expect(cossackTarget.kind).toBe('destroyer');
    expect(griffinTarget.kind).toBe('destroyer');
    const cossackColliders = cossackTarget.kind === 'destroyer' ? cossackTarget.colliders : [];
    const griffinColliders = griffinTarget.kind === 'destroyer' ? griffinTarget.colliders : [];
    expect(cossackColliders).not.toBe(griffinColliders);
    expect(cossackColliders?.some((c) => c.spec.label === 'tribal_foreFunnel')).toBe(true);
    expect(griffinColliders?.some((c) => c.spec.label === 'dest_foreFunnel')).toBe(true);
    expect(solver.groups.some((g) => g.id === 'cossack' && g.boundRadiusM > 56)).toBe(true);

    // Twin-barrel muzzle world position for Tribal A-turret matches Tribal geometry (+42.2 + 5.38), NOT G-class (+35.6 + 5.35).
    const cossackPos = new Vector3();
    const cossackDir = new Vector3();
    const griffinPos = new Vector3();
    const griffinDir = new Vector3();
    expect(fleet.muzzleOf('cossack', 'A', cossackPos, cossackDir)).toBe(true);
    expect(fleet.muzzleOf('griffin', 'A', griffinPos, griffinDir)).toBe(true);
    const cossackShip = sim.snapshot.ships.find((s) => s.id === 'cossack')!;
    const griffinShip = sim.snapshot.ships.find((s) => s.id === 'griffin')!;
    const cossackMuzzleLocalZ = cossackPos.z - cossackShip.positionM.z;
    const griffinMuzzleLocalZ = griffinPos.z - griffinShip.positionM.z;
    expect(cossackMuzzleLocalZ).toBeGreaterThan(griffinMuzzleLocalZ + 5);

    // Firing two shots from Tribal A-turret alternates left and right twin barrel muzzle positions (~0.72 m apart)!
    sim.step(DT, [
      { type: 'debugArtillery', shipId: 'cossack', action: 'fire', mountId: 'A', exact: true },
    ]);
    fleet.update(sim.snapshot.ships, sim.snapshot.timeS, DT);
    fleet.updateArtillery(sim.snapshot.artillery, sim.snapshot.timeS);
    const shot1Pos = new Vector3();
    fleet.muzzleOf('cossack', 'A', shot1Pos, cossackDir);

    sim.step(DT, [
      { type: 'debugArtillery', shipId: 'cossack', action: 'fire', mountId: 'A', exact: true },
    ]);
    fleet.update(sim.snapshot.ships, sim.snapshot.timeS, DT);
    fleet.updateArtillery(sim.snapshot.artillery, sim.snapshot.timeS);
    const shot2Pos = new Vector3();
    fleet.muzzleOf('cossack', 'A', shot2Pos, cossackDir);
    const barrelSepM = Math.hypot(
      shot2Pos.x - shot1Pos.x,
      shot2Pos.y - shot1Pos.y,
      shot2Pos.z - shot1Pos.z,
    );
    expect(barrelSepM).toBeGreaterThan(0.55);
    expect(barrelSepM).toBeLessThan(1.3);

    // Verify funnel smoke spawns strictly at Tribal & G-class funnel mouths in world space.
    const system = funnelSystem();
    let count = 0;
    for (let i = 0; i < 60 && count === 0; i++) {
      frame();
      count = system.manualEmitCount;
    }
    expect(count).toBeGreaterThan(0);
    const validMouths = [
      ...TRIBAL_FUNNELS.map((f) => {
        const m = destroyerFunnelMouth(f);
        return Vector3.TransformCoordinates(
          new Vector3(m[0], m[1], m[2]),
          cossackView.root.getWorldMatrix(),
        );
      }),
      ...DESTROYER_FUNNELS.map((f) => {
        const m = destroyerFunnelMouth(f);
        return Vector3.TransformCoordinates(
          new Vector3(m[0], m[1], m[2]),
          griffinView.root.getWorldMatrix(),
        );
      }),
    ];
    const out = new Vector3();
    for (let k = 0; k < count; k++) {
      const p = new Particle(system);
      system.startPositionFunction!(Matrix.Identity(), out, p, false);
      const nearestDist = Math.min(...validMouths.map((m) => Math.hypot(out.x - m.x, out.z - m.z)));
      expect(nearestDist).toBeLessThan(1.5);
    }
  });

  it('handles Tribal-class breaches, interior exposure, break-in-two, sinking and zero-leak disposal', () => {
    const { scene, fleet, colliderSync, naval, sim, cam, frame } = setupTwoDestroyers(0);
    // Remove G-class so we can assert exact zero-leak disposal for the Tribal lifecycle alone.
    sim.step(DT, [{ type: 'debugRemoveVessel', shipId: 'griffin' }]);
    frame();
    const view = fleet.viewOf('cossack') as DestroyerShip;
    expect(view.exposedInteriorCount).toBe(0);

    // Torpedo breach near Tribal stern (-51 m) opens interior and rebuilds damaged Tribal meshes.
    sim.step(DT, [
      { type: 'debugDamageVessel', shipId: 'cossack', localX: 4.5, localZ: -51, depthM: 2.0 },
    ]);
    frame();
    expect(view.exposedInteriorCount).toBeGreaterThan(0);

    // Girder collapse breaks the Tribal hull into two independent bodies with fracture faces & split colliders.
    sim.step(DT, [
      { type: 'debugStructureVessel', shipId: 'cossack', action: 'collapse', index: 1 },
    ]);
    for (let i = 0; i < 45; i++) frame();
    expect(scene.meshes.some((m) => m.name.includes('cossack_split'))).toBe(true);
    const target = view.getCameraCollisionTarget();
    expect(target.kind === 'destroyer' && target.broken).toBe(true);

    // Let both halves submerge, settle on seabed, and retire cleanly from the scene.
    for (let i = 0; i < 30 * 120 && sim.snapshot.ships.length > 0; i++) {
      if (i % 60 === 0) cam.y = -20;
      frame();
    }
    expect(sim.snapshot.ships).toHaveLength(0);
    expect(sim.snapshot.wrecks).toHaveLength(1);
    expect(sim.snapshot.wrecks![0]?.shipClass).toBe('tribalClassDestroyer');
    expect(fleet.viewOf('cossack')).toBeNull();
    expect(scene.meshes.filter((m) => m.name.includes('_split'))).toHaveLength(0);

    colliderSync.dispose();
    fleet.dispose();
    naval.dispose();
    scene.dispose();
  }, 30_000);
});
