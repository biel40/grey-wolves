import { describe, expect, it } from 'vitest';
import { GameLoop } from '../../src/core/gameLoop.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import {
  createBallisticShell,
  DEFAULT_PROJECTILE_CONFIG,
  stepBallisticProjectiles,
  type BallisticProjectileConfig,
} from '../../src/simulation/artilleryProjectiles.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createMerchantShip } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command } from '../../src/simulation/types.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight } from '../../src/simulation/waves.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const SUB = TRAINING_SCENARIO.initialSubmarine;

describe('ArtilleryProjectileSystem ballistics and continuous collisions', () => {
  it('simulates gravity, aerodynamic drag and wind drift accurately', () => {
    const noWind: BallisticProjectileConfig = { ...DEFAULT_PROJECTILE_CONFIG, windX: 0, windZ: 0 };
    const vacuum: BallisticProjectileConfig = { ...noWind };
    const shellDrag = createBallisticShell({
      id: 1,
      ownerId: 'submarine',
      mountId: 'deckGun',
      caliberMm: 88,
      positionM: { x: 0, y: 3, z: 0 },
      direction: { x: 0, y: Math.sin(0.18), z: Math.cos(0.18) },
      muzzleVelocityMps: 420,
      dragCoeffPerM: 0.00025,
      shellPower: 1,
      firedAtS: 0,
    });
    const shellVacuum = createBallisticShell({
      id: 2,
      ownerId: 'submarine',
      mountId: 'deckGun',
      caliberMm: 88,
      positionM: { x: 0, y: 3, z: 0 },
      direction: { x: 0, y: Math.sin(0.18), z: Math.cos(0.18) },
      muzzleVelocityMps: 420,
      dragCoeffPerM: 0,
      shellPower: 1,
      firedAtS: 0,
    });

    const stepUntilSplash = (init: typeof shellDrag, cfg: BallisticProjectileConfig) => {
      let active = [init];
      let t = 0;
      const dt = 1 / 30;
      for (let i = 0; i < 600 && active.length > 0; i++) {
        const res = stepBallisticProjectiles(active, [], SUB, t, dt, cfg);
        t += dt;
        if (res.impacts.length > 0) return res.impacts[0]!;
        active = [...res.active];
      }
      return null;
    };

    const hitDrag = stepUntilSplash(shellDrag, noWind);
    const hitVac = stepUntilSplash(shellVacuum, vacuum);
    expect(hitDrag?.kind).toBe('water');
    expect(hitVac?.kind).toBe('water');
    // Drag shortens horizontal range noticeably compared to vacuum.
    expect(hitDrag!.positionM.z).toBeLessThan(hitVac!.positionM.z - 200);
    // Impact Y matches the exact dynamic ocean wave surface height at that instant and XZ.
    const expectedSeaY = sampleWaveHeight(
      hitDrag!.positionM.x,
      hitDrag!.positionM.z,
      hitDrag!.timeS,
      DEFAULT_WAVE_COMPONENTS,
    );
    expect(hitDrag!.positionM.y).toBeCloseTo(expectedSeaY, 1);

    // Crosswind pushes the shell laterally along +X.
    const crosswind: BallisticProjectileConfig = { ...noWind, windX: 14, windZ: 0 };
    const hitWind = stepUntilSplash(shellDrag, crosswind);
    expect(hitWind?.kind).toBe('water');
    expect(hitWind!.positionM.x).toBeGreaterThan(2);
  });

  it('detects fast shell collisions continuously against ships without tunnelling', () => {
    const cargo = createMerchantShip({
      id: 'target-cargo',
      positionM: { x: 0, z: 120 },
      headingDeg: 90, // beam-on (width 15.8 m along Z -> thin target!)
      speedMps: 0,
    });
    // High-speed 900 m/s shell crossing a 15.8 m beam in a single 1/30 s tick (30 m per tick!).
    const fastShell = createBallisticShell({
      id: 1,
      ownerId: 'submarine',
      mountId: 'deckGun',
      caliberMm: 88,
      positionM: { x: 0, y: 3.5, z: 105 },
      direction: { x: 0, y: 0, z: 1 },
      muzzleVelocityMps: 900,
      dragCoeffPerM: 0,
      shellPower: 1,
      firedAtS: 0,
    });
    const res = stepBallisticProjectiles([fastShell], [cargo], SUB, 0, 1 / 30);
    expect(res.active).toHaveLength(0);
    expect(res.impacts).toHaveLength(1);
    expect(res.impacts[0]!.kind).toBe('ship');
    expect(res.impacts[0]!.targetId).toBe('target-cargo');
    expect(res.impacts[0]!.structure).toBe('hull');

    // Shell aimed high at midships hits the superstructure volume.
    const highShell = createBallisticShell({
      id: 2,
      ownerId: 'submarine',
      mountId: 'deckGun',
      caliberMm: 88,
      positionM: { x: 0, y: cargo.hull.freeboardM + 4.5, z: 105 },
      direction: { x: 0, y: 0, z: 1 },
      muzzleVelocityMps: 900,
      dragCoeffPerM: 0,
      shellPower: 1,
      firedAtS: 0,
    });
    const highRes = stepBallisticProjectiles([highShell], [cargo], SUB, 0, 1 / 30);
    expect(highRes.impacts[0]!.kind).toBe('ship');
    expect(highRes.impacts[0]!.structure).toBe('superstructure');
  });

  it('produces identical trajectories across 30 FPS, 60 FPS and 120 FPS render framerates', () => {
    const runAtFps = (fps: number) => {
      const sim = new Simulation(
        TRAINING_SCENARIO.initialSubmarine,
        DEFAULT_SUBMARINE_CONFIG,
        TRAINING_SCENARIO.initialShips,
        { perception: { enabled: false } },
      );
      const scheduler = new FakeScheduler();
      let fired = false;
      let impact: { kind: string; x: number; y: number; z: number; timeS: number } | null = null;
      const loop = new GameLoop(
        {
          tick: (dtS) => {
            const cmds: Command[] = [];
            if (sim.snapshot.tick === 0) {
              cmds.push(
                { type: 'setDeckGunManned', manned: true },
                { type: 'setDeckGunAim', azimuthDeg: 35, elevationDeg: 8 },
              );
            }
            if (!fired && sim.snapshot.submarine.deckGun?.state === 'READY') {
              cmds.push({ type: 'fireDeckGun' });
              fired = true;
            }
            const snap = sim.step(dtS, cmds);
            const ev = (snap.artilleryEvents ?? []).find(
              (e) => e.kind === 'waterImpact' || e.kind === 'shipHit',
            );
            if (ev && !impact) {
              impact = {
                kind: ev.kind,
                x: ev.positionM.x,
                y: ev.heightM,
                z: ev.positionM.z,
                timeS: ev.timeS,
              };
            }
          },
          frame: () => {},
        },
        scheduler,
      );
      loop.start();
      scheduler.frame(0);
      const frameMs = 1000 / fps;
      // Simulate 16 seconds of wall time at the requested display framerate.
      scheduler.frames(Math.round(fps * 16), frameMs);
      loop.stop();
      return impact;
    };

    const r30 = runAtFps(30);
    const r60 = runAtFps(60);
    const r120 = runAtFps(120);
    expect(r30).not.toBeNull();
    expect(r60).toEqual(r30);
    expect(r120).toEqual(r30);
  });

  it('computes outward world-space surface normals and distinguishes submarine hull vs external fittings', () => {
    const sub = {
      ...SUB,
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      depthM: DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM,
    };
    // Shell approaching submarine starboard hull side (+X -> -X) at y = 0.8 m, z = 0 m
    const hullShell = createBallisticShell({
      id: 101,
      ownerId: 'dd-1',
      mountId: 'A',
      caliberMm: 120,
      positionM: { x: 25, y: 0.9, z: 0 },
      direction: { x: -1, y: 0, z: 0 },
      muzzleVelocityMps: 250,
      dragCoeffPerM: 0,
      shellPower: 1,
      firedAtS: 0,
    });
    const hullRes = stepBallisticProjectiles([hullShell], [], sub, 0, 0.2);
    expect(hullRes.impacts).toHaveLength(1);
    const hullImp = hullRes.impacts[0]!;
    expect(hullImp.kind).toBe('submarine');
    expect(hullImp.subPart).toBe('hull');
    expect(hullImp.normalX).toBeGreaterThan(0.9);
    expect(Math.abs(hullImp.normalY ?? 1)).toBeLessThan(0.1);

    // Shell approaching forward external deck-gun fittings (+X -> -X at y = 2.6 m, z = 11 m)
    const extShell = createBallisticShell({
      id: 102,
      ownerId: 'dd-1',
      mountId: 'A',
      caliberMm: 120,
      positionM: { x: 20, y: 2.6, z: 11 },
      direction: { x: -1, y: 0, z: 0 },
      muzzleVelocityMps: 250,
      dragCoeffPerM: 0,
      shellPower: 1,
      firedAtS: 0,
    });
    const extRes = stepBallisticProjectiles([extShell], [], sub, 0, 0.2);
    expect(extRes.impacts).toHaveLength(1);
    expect(extRes.impacts[0]!.subPart).toBe('external');
  });
});
