// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { ArtilleryEffects } from '../../src/rendering/naval/artilleryFx.ts';
import {
  ARTILLERY_FX_CONFIG,
  muzzleFlashEnvelope,
  recoilOffsetM,
} from '../../src/rendering/naval/artilleryFxConfig.ts';
import { NavalEffects, type NavalSoundKind } from '../../src/rendering/naval/navalEffects.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { buildDestroyerModel } from '../../src/rendering/ships/destroyerGeometry.ts';
import type { DestroyerShip } from '../../src/rendering/ships/destroyerShip.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createGClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { G_CLASS_DESTROYER_ARTILLERY } from '../../src/simulation/vesselClasses.ts';

const DT = 1 / 30;

describe('naval artillery presentation', () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  function setup() {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('medium');
    const lighting = getLightingConfig('overcast');
    const ocean = new Ocean(scene, profile, lighting);
    const naval = new NavalEffects(scene, ocean, profile, lighting);
    const fleet = new NavalFleetRenderer(scene, profile, lighting, true, naval, ocean);
    const fx = new ArtilleryEffects(scene, naval, profile, lighting);
    const dd = createGClassDestroyer({
      id: 'dd',
      positionM: { x: 0, z: 900 },
      headingDeg: 90,
      speedMps: 0,
      initialAiState: 'IDLE',
    });
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, [dd], {
      perception: { enabled: false },
    });
    const cam = new Vector3(0, 6, -40);
    const sounds: NavalSoundKind[] = [];
    const frame = (commands = [] as Parameters<Simulation['step']>[1]) => {
      const prev = sim.snapshot;
      const snap = sim.step(DT, commands);
      const dt = snap.paused ? 0 : DT;
      fleet.update(snap.ships, snap.timeS, dt, prev.ships, 1, cam);
      fleet.updateArtillery(snap.artillery, snap.timeS);
      fx.update(snap.artilleryEvents, snap.shells, snap.timeS, dt, cam, fleet.muzzleOf);
      naval.update(snap.timeS, dt, cam);
      fx.drainSounds((kind) => sounds.push(kind));
      return snap;
    };
    return { scene, naval, fleet, fx, sim, frame, sounds };
  }

  it('builds four trainable mounts from the class layout, separate from the static pedestals', () => {
    const model = buildDestroyerModel();
    expect(model.gunMounts.map((g) => g.id)).toEqual(['A', 'B', 'X', 'Y']);
    for (const gun of model.gunMounts) {
      expect(gun.shield.positions.length).toBeGreaterThan(0);
      expect(gun.barrel.positions.length).toBeGreaterThan(0);
      expect(gun.muzzleZ).toBe(G_CLASS_DESTROYER_ARTILLERY.barrelLengthM);
    }
  });

  it('recoil and flash envelopes kick instantly and settle back', () => {
    expect(recoilOffsetM(-1)).toBe(0);
    expect(recoilOffsetM(ARTILLERY_FX_CONFIG.recoilKickS)).toBeCloseTo(ARTILLERY_FX_CONFIG.recoilM);
    expect(recoilOffsetM(ARTILLERY_FX_CONFIG.recoilKickS + 0.3)).toBeLessThan(
      ARTILLERY_FX_CONFIG.recoilM,
    );
    expect(recoilOffsetM(5)).toBe(0);
    expect(muzzleFlashEnvelope(0)).toBe(1);
    expect(muzzleFlashEnvelope(ARTILLERY_FX_CONFIG.flashLifeS)).toBe(0);
  });

  it('trains and elevates the barrel, firing a flash at the real muzzle and a streak to impact', () => {
    const { fleet, fx, frame, sounds } = setup();
    frame();
    const view = fleet.viewOf('dd') as DestroyerShip;
    const pos = new Vector3();
    const dir = new Vector3();
    expect(view.getMuzzleWorld('A', pos, dir)).toBe(true);
    // Stowed: A points along the bow (heading 90 = +X), barrel level.
    expect(dir.x).toBeGreaterThan(0.99);

    frame([{ type: 'debugArtillery', shipId: 'dd', action: 'engage' }]);
    let fired = false;
    let snapIn = frame();
    for (let i = 0; i < 30 * 12 && !fired; i++) {
      snapIn = frame();
      fired = (snapIn.artilleryEvents ?? []).some((e) => e.kind === 'fire');
    }
    expect(fired).toBe(true);
    expect(fx.activeFlashes).toBeGreaterThan(0);
    expect(sounds).toContain('gunFire');
    // The boat lies to the south (beam): trained guns point toward -Z and elevate upward.
    const firedMount = snapIn.artilleryEvents!.find((e) => e.kind === 'fire')!.mountId;
    view.getMuzzleWorld(firedMount, pos, dir);
    expect(dir.z).toBeLessThan(-0.8);
    expect(dir.y).toBeGreaterThan(0);
    // Flash spawned at the barrel tip (within the recoil travel).
    const ev = snapIn.artilleryEvents!.find((e) => e.kind === 'fire')!;
    expect(Math.hypot(pos.x - ev.positionM.x, pos.z - ev.positionM.z)).toBeLessThan(1.5);

    frame();
    expect(fx.activeTracers).toBeGreaterThan(0);
    for (let i = 0; i < 30 * 6; i++) frame();
    expect(sounds.some((k) => k === 'shellSplash' || k === 'shellHit')).toBe(true);
  });

  it('a hull hit plays casing sparks and a hit cue; pause freezes the shell; disposal is leak-free', () => {
    const { scene, fleet, fx, naval, frame, sounds } = setup();
    frame();
    const meshesBefore = scene.meshes.length;
    const systemsBefore = scene.particleSystems.length;
    const lightsBefore = scene.lights.length;
    frame([{ type: 'debugArtillery', shipId: 'dd', action: 'fire', mountId: 'B', exact: true }]);
    frame();
    expect(fx.activeTracers).toBe(1);
    // Pause: shell stays in the air for many frames.
    for (let i = 0; i < 60; i++) frame([{ type: 'pause', paused: i === 0 }]);
    expect(fx.activeTracers).toBe(1);
    expect(sounds).not.toContain('shellHit');
    frame([{ type: 'pause', paused: false }]);
    for (let i = 0; i < 30 * 4; i++) frame();
    expect(fx.activeTracers).toBe(0);
    expect(sounds).toContain('shellHit');
    expect(fx.consumeShockImpulse()).toBeGreaterThanOrEqual(0);

    // Pools never grow at runtime.
    expect(scene.meshes.length).toBe(meshesBefore);
    expect(scene.particleSystems.length).toBe(systemsBefore);
    expect(scene.lights.length).toBe(lightsBefore);

    fx.dispose();
    fleet.dispose();
    naval.dispose();
    expect(scene.meshes.filter((m) => m.name.startsWith('artillery'))).toHaveLength(0);
    expect(scene.meshes.filter((m) => m.name.includes('_gun'))).toHaveLength(0);
    expect(scene.particleSystems.filter((p) => p.name.startsWith('artillery'))).toHaveLength(0);
    expect(scene.lights.filter((l) => l.name.startsWith('artillery'))).toHaveLength(0);
  });

  it('a renderer built after a restart does not replay old shots', () => {
    const { scene, naval, frame, sim } = setup();
    frame([{ type: 'debugArtillery', shipId: 'dd', action: 'fire', mountId: 'A' }]);
    const late = new ArtilleryEffects(
      scene,
      naval,
      getQualityProfile('medium'),
      getLightingConfig('overcast'),
    );
    const cues: string[] = [];
    late.update(
      sim.snapshot.artilleryEvents,
      sim.snapshot.shells,
      sim.snapshot.timeS,
      DT,
      new Vector3(),
      () => false,
    );
    late.drainSounds((k) => cues.push(k));
    expect(late.activeFlashes).toBe(0);
    expect(cues).toHaveLength(0);
    late.dispose();
  });
});
