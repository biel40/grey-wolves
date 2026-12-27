import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Particle } from '@babylonjs/core/Particles/particle';
import type { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUBMARINE_AUDIO } from '../../src/audio/audioConfig.ts';
import {
  DIESEL_EXHAUST_CONFIG as CFG,
  DieselExhaustModel,
  outletExposure,
  puffFade,
  type DieselDrive,
} from '../../src/rendering/dieselExhaust.ts';
import {
  DieselExhaustSystem,
  typeVIICExhaustOutlets,
  type DieselExhaustOptions,
} from '../../src/rendering/dieselExhaustSystem.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { EXHAUST_Z } from '../../src/rendering/uboat/typeVIIC.ts';
import { DEFAULT_PROPULSION_CONFIG } from '../../src/simulation/config.ts';

const MAX_RPM = DEFAULT_PROPULSION_CONFIG.dieselMaxRpm;
const diesel = (rpm: number, targetRpm = rpm): DieselDrive => ({ mode: 'diesel', rpm, targetRpm });
const STOPPED = diesel(0);

/** Runs the model and returns the puffs of each outlet. */
function run(model: DieselExhaustModel, drive: DieselDrive, seconds: number, dt = 1 / 60) {
  const puffs = model.outlets.map(() => 0);
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    model.step(drive, dt);
    model.outlets.forEach((o, k) => (puffs[k]! += o.puffs));
  }
  return puffs;
}
const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
const createModel = (): DieselExhaustModel => new DieselExhaustModel(2, DEFAULT_PROPULSION_CONFIG);

describe('diesel exhaust emission', () => {
  it('smokes only while the diesels turn, in step with the engine sound', () => {
    expect(CFG.runningRpm).toBe(SUBMARINE_AUDIO.runningRpm);
    const model = createModel();
    expect(sum(run(model, STOPPED, 3))).toBe(0);
    expect(sum(run(model, { mode: 'electric', rpm: 200, targetRpm: 200 }, 3))).toBe(0);
    expect(sum(run(model, diesel(150), 3))).toBeGreaterThan(10);
    expect(sum(run(model, STOPPED, 1))).toBe(0);
  });

  it('coughs darker smoke on starting, out of step between outlets, then settles', () => {
    const model = createModel();
    model.step(STOPPED, 1 / 60);
    let firstPuff: number[] = [NaN, NaN];
    for (let i = 0; i < 60; i++) {
      model.step(diesel(60), 1 / 60);
      firstPuff = firstPuff.map((t, k) =>
        Number.isNaN(t) && model.outlets[k]!.puffs > 0 ? i / 60 : t,
      );
    }
    expect(firstPuff[0]).not.toBe(firstPuff[1]);
    expect(Math.max(...firstPuff)).toBeLessThanOrEqual(CFG.startMaxLagS + 0.02);
    const start = { ...model.outlets[0]! };
    run(model, diesel(60), CFG.startDurationS + 1);
    const settled = model.outlets[0]!;
    expect(start.soot).toBeGreaterThan(settled.soot + 0.3);
    expect(start.opacity).toBeGreaterThan(settled.opacity * 1.5);
    expect(start.opacity).toBeLessThanOrEqual(CFG.opacityMax);
  });

  it('does not restart engines that were already running when first seen', () => {
    const model = createModel();
    run(model, diesel(150), 0.5);
    expect(model.outlets[0]!.soot).toBeLessThan(CFG.sootFull);
  });

  it('starts the diesels again when they take over from the motors', () => {
    const model = createModel();
    run(model, { mode: 'electric', rpm: 120, targetRpm: 120 }, 2);
    run(model, diesel(120), 0.8);
    expect(model.outlets[0]!.soot).toBeGreaterThan(CFG.sootFull);
  });

  it('smokes more at full power than when idling, but never opaque', () => {
    const slow = createModel();
    const full = createModel();
    const slowPuffs = sum(run(slow, diesel(120), 20));
    const fullPuffs = sum(run(full, diesel(MAX_RPM), 20));
    expect(fullPuffs).toBeGreaterThan(slowPuffs * 1.5);
    expect(full.outlets[0]!.opacity).toBeGreaterThan(slow.outlets[0]!.opacity);
    expect(full.outlets[0]!.opacity).toBeLessThanOrEqual(CFG.opacityMax);
  });

  it('thickens smoothly while the shafts chase a higher order and clears afterwards', () => {
    const model = createModel();
    run(model, diesel(150), 3);
    let previous = 0;
    let jump = 0;
    for (let i = 0; i < 180; i++) {
      model.step(diesel(150, 400), 1 / 60);
      jump = Math.max(jump, model.surge - previous);
      previous = model.surge;
    }
    expect(model.surge).toBeGreaterThan(0.8);
    expect(jump).toBeLessThan(0.05);
    run(model, diesel(400), 1);
    expect(model.surge).toBeGreaterThan(0.3);
    run(model, diesel(400), 12);
    expect(model.surge).toBeLessThan(0.02);
    run(model, diesel(400, 100), 2);
    expect(model.surge).toBeLessThan(0.02);
  });

  it('emits the same at any frame rate and nothing while paused', () => {
    const totals = [1 / 30, 1 / 60, 1 / 144, 0.5].map((dt) => {
      const model = createModel();
      model.step(STOPPED, dt);
      return sum(run(model, diesel(200, 300), 12, dt));
    });
    for (const total of totals) expect(Math.abs(total / totals[0]! - 1)).toBeLessThan(0.01);
    const model = createModel();
    run(model, diesel(200), 1);
    model.step(diesel(200), 0);
    expect(sum(model.outlets.map((o) => o.puffs))).toBe(0);
  });

  it('pulses irregularly', () => {
    const model = createModel();
    const peaks: number[] = [];
    let before = 0;
    for (let i = 0; i < 60 * 20; i++) {
      model.step(diesel(150), 1 / 60);
      const now = model.outlets[0]!.puffs;
      if (now > before + 1e-6 && i > 0) peaks.push(i);
      before = now;
    }
    const gaps = peaks.slice(1).map((p, i) => p - peaks[i]!);
    expect(new Set(gaps).size).toBeGreaterThan(8);
  });

  it('blows into the air only when the outlet clears the local sea', () => {
    expect(outletExposure(-1, 0)).toBe(0);
    expect(outletExposure(0, 0)).toBe(0);
    expect(outletExposure(0.15, 0)).toBeGreaterThan(0);
    expect(outletExposure(1, 0)).toBe(1);
    expect(outletExposure(1, 1.2)).toBe(0);
  });

  it('fades every puff in and out', () => {
    expect(puffFade(0)).toBe(0);
    expect(puffFade(1)).toBe(0);
    expect(puffFade(0.12)).toBeGreaterThan(puffFade(0.6));
  });
});

describe('diesel exhaust particles (NullEngine)', () => {
  let engine: NullEngine;
  let scene: Scene;
  let hull: TransformNode;
  let t: number;
  const camera = new Vector3(0, 10, -60);

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    hull = new TransformNode('hull', scene);
    t = 0;
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  const create = (
    quality: 'low' | 'high' = 'high',
    options: DieselExhaustOptions = {},
  ): DieselExhaustSystem =>
    new DieselExhaustSystem(scene, hull, getQualityProfile(quality), getLightingConfig('day'), {
      waves: [],
      ...options,
    });
  const particles = (): readonly Particle[] =>
    (scene.particleSystems.find((s) => s.name === 'dieselExhaust') as ParticleSystem).particles;
  /** NullEngine never readies particle shaders, so drive Babylon's own update step directly. */
  const frames = (
    fx: DieselExhaustSystem,
    drive: DieselDrive,
    seconds: number,
    view = camera,
    dt = 1 / 30,
  ): void => {
    const system = scene.particleSystems.find((s) => s.name === 'dieselExhaust')! as unknown as {
      manualEmitCount: number;
      _update(count: number): void;
    };
    for (let i = 0; i < Math.round(seconds / dt); i++) {
      t += dt;
      fx.update(drive, t, dt, view);
      const count = system.manualEmitCount;
      system.manualEmitCount = 0;
      system._update(count);
    }
  };

  it('has one outlet per side on the after casing, blowing outwards', () => {
    const [starboard, port] = typeVIICExhaustOutlets();
    expect(starboard!.x).toBeGreaterThan(0.3);
    expect(port!.x).toBeCloseTo(-starboard!.x);
    for (const o of [starboard!, port!]) {
      expect(Math.abs(o.z - EXHAUST_Z)).toBeLessThan(0.3);
      expect(o.y).toBeGreaterThan(CFG.clearanceFullM);
      expect(o.nx * o.x).toBeGreaterThan(0);
    }
  });

  it('smokes on both sides, drifts downwind and stays within the pool', () => {
    const fx = create('high', { windXMps: 0, windZMps: -6 });
    frames(fx, diesel(MAX_RPM), 12);
    const xs = particles().map((p) => p.position.x);
    expect(Math.min(...xs)).toBeLessThan(-0.5);
    expect(Math.max(...xs)).toBeGreaterThan(0.5);
    expect(Math.min(...particles().map((p) => p.position.z))).toBeLessThan(EXHAUST_Z - 10);
    expect(fx.activeParticles).toBeGreaterThan(40);
    expect(fx.activeParticles).toBeLessThan(CFG.maxParticles);
    for (const p of particles()) {
      expect(p.color.a).toBeLessThan(0.8);
      expect(Number.isFinite(p.position.x + p.size + p.color.r)).toBe(true);
    }
  });

  it('leaves smoke behind when the hull turns', () => {
    const fx = create('high', { windXMps: 0, windZMps: 0 });
    frames(fx, diesel(MAX_RPM), 4);
    const old = particles().filter((p) => p.age > 1 && p.lifeTime - p.age > 0.5);
    const before = old.map((p) => p.position.clone());
    hull.rotation.y = Math.PI / 2;
    frames(fx, STOPPED, 1 / 30);
    old.forEach((p, i) => expect(Vector3.Distance(p.position, before[i]!)).toBeLessThan(0.3));
  });

  it('stops emitting when dived or stopped and lets the remaining smoke disperse', () => {
    const fx = create();
    frames(fx, diesel(MAX_RPM), 5);
    const alive = fx.activeParticles;
    hull.position.y = -8;
    frames(fx, diesel(MAX_RPM), 0.5);
    expect(fx.activeParticles).toBeGreaterThan(0);
    expect(fx.activeParticles).toBeLessThanOrEqual(alive);
    frames(fx, diesel(MAX_RPM), CFG.lifeS[1]);
    expect(fx.activeParticles).toBe(0);
    hull.position.y = 0;
    frames(fx, diesel(MAX_RPM), 2);
    expect(fx.activeParticles).toBeGreaterThan(0);
  });

  it('thins out with distance and on low quality without restarting on a camera change', () => {
    const near = create();
    frames(near, diesel(MAX_RPM), 10);
    const nearCount = near.activeParticles;
    frames(near, diesel(MAX_RPM), 1 / 30, new Vector3(5, 3, 0));
    expect(Math.abs(near.activeParticles - nearCount)).toBeLessThan(6);
    expect(near.model.outlets[0]!.soot).toBeLessThan(0.6);
    frames(near, diesel(MAX_RPM), 10, new Vector3(0, 10, -4000));
    expect(near.activeParticles).toBeLessThan(nearCount * 0.5);
    near.dispose();
    const low = create('low');
    frames(low, diesel(MAX_RPM), 10);
    expect(low.activeParticles).toBeLessThan(nearCount * 0.6);
  });

  it('releases its particle system and texture', () => {
    const textures = scene.textures.length;
    const systems = scene.particleSystems.length;
    const fx = create();
    expect(scene.particleSystems.length).toBe(systems + 1);
    fx.dispose();
    expect(scene.particleSystems.length).toBe(systems);
    expect(scene.textures.length).toBe(textures);
  });
});
