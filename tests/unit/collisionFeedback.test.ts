import { describe, expect, it, vi } from 'vitest';
import {
  CollisionFeedback,
  type BoatShudder,
} from '../../src/rendering/naval/collisionFeedback.ts';
import type { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import type { CollisionSeverity } from '../../src/simulation/collisionDamage.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import type { CollisionEvent } from '../../src/simulation/navalCollisions.ts';
import { createMerchantShip } from '../../src/simulation/ships.ts';
import { setLocale } from '../../src/i18n/index.ts';
import { ReportGenerator, type Report } from '../../src/ui/reports.ts';
import { boat, collisionRun } from '../helpers/collisions.ts';

function contact(
  id: number,
  severity: CollisionSeverity,
  heightM = 0,
  other = 'submarine',
): CollisionEvent {
  const side = { zone: 'bow', localX: 0, localY: 0, localZ: 30, load: 0.1, severity } as const;
  return {
    id,
    timeS: 1,
    kind: 'impact',
    severity,
    a: { ...side, id: 'm' },
    b: { ...side, id: other },
    positionM: { x: 0, z: 0 },
    heightM,
    closingMps: 3,
    slipMps: 0,
    energyMJ: 1,
  };
}

function stage() {
  const naval = {
    cueContact: vi.fn<NavalEffects['cueContact']>(),
    spawnSplash: vi.fn<NavalEffects['spawnSplash']>(),
    spawnStructuralBurst: vi.fn<NavalEffects['spawnStructuralBurst']>(),
    spawnHullFragments: vi.fn<NavalEffects['spawnHullFragments']>(),
    spawnExplosion: vi.fn<NavalEffects['spawnExplosion']>(),
  };
  const shudder = vi.fn<BoatShudder>();
  const feedback = new CollisionFeedback();
  const play = (events: readonly CollisionEvent[], cameraX = 20): void =>
    feedback.update(events, naval as unknown as NavalEffects, cameraX, 5, 0, shudder);
  play([]);
  return { naval, shudder, play };
}

describe('collision feedback', () => {
  it('scales with severity, plays once and never uses an explosion', () => {
    const s = stage();
    s.play([contact(1, 'light')]);
    s.play([contact(1, 'light'), contact(2, 'critical')]);
    s.play([contact(1, 'light'), contact(2, 'critical')]);
    expect(s.shudder).toHaveBeenCalledTimes(2);
    expect(s.shudder.mock.calls[1]![0]).toBeGreaterThan(3 * s.shudder.mock.calls[0]![0]);
    expect(s.naval.spawnHullFragments).toHaveBeenCalledTimes(1);
    expect(s.naval.spawnExplosion).not.toHaveBeenCalled();
    expect(s.naval.cueContact.mock.calls.map((c) => c[0])).toEqual([
      'collisionImpact',
      'collisionImpact',
      'collisionGroan',
    ]);
  });

  it('splashes only near the surface and fades for distant ships', () => {
    const s = stage();
    s.play([contact(1, 'severe', -9)]);
    expect(s.naval.spawnSplash).not.toHaveBeenCalled();
    expect(s.naval.spawnHullFragments).not.toHaveBeenCalled();
    expect(s.naval.spawnStructuralBurst).toHaveBeenCalledWith(0, -9, 0, 'hullContact', 1.3);
    s.shudder.mockClear();
    s.play([contact(2, 'severe', 0, 'n')], 4000);
    expect(s.shudder).not.toHaveBeenCalled();
    expect(s.naval.spawnSplash).toHaveBeenCalledTimes(1);
  });
});

describe('collision reports', () => {
  it('warns before the blow and then reports its severity once', () => {
    setLocale('es');
    const run = collisionRun(boat({ speedMps: 5, targetSpeedMps: 5 }), [
      createMerchantShip({ id: 'm', positionM: { x: 0, z: 70 }, headingDeg: 90 }),
    ]);
    const generator = new ReportGenerator(DEFAULT_SUBMARINE_CONFIG);
    const reports: Report[] = [];
    generator.observe(run.sim.snapshot, () => undefined);
    for (let i = 0; i < 12 * 30; i++) {
      run.advance(1 / 30);
      generator.observe(run.sim.snapshot, (r) => reports.push(r));
    }
    const alerts = reports.filter((r) => r.message.includes('olisi')).map((r) => r.message);
    expect(alerts[0]).toContain('Rumbo de colisión');
    expect(alerts[1]).toContain('Colisión grave');
    expect(alerts).toHaveLength(2);
  });
});
