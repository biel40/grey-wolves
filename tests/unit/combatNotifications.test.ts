import { describe, expect, it } from 'vitest';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { createDiveDynamics } from '../../src/simulation/diving.ts';
import { createPressureState } from '../../src/simulation/pressure.ts';
import {
  INTACT_SUBMARINE_DAMAGE,
  applyDirectSubsystemDamage,
} from '../../src/simulation/submarineDamage.ts';
import type { SimulationSnapshot, SubmarineState } from '../../src/simulation/types.ts';
import { CombatNotificationQueue } from '../../src/ui/combatNotifications.ts';

function makeSnapshot(
  tick: number,
  timeS: number,
  overrides: Partial<SimulationSnapshot> = {},
  subOverrides: Partial<SubmarineState> = {},
): SimulationSnapshot {
  const depthM = subOverrides.depthM ?? 4.74;
  const submarine: SubmarineState = {
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 0,
    depthM,
    targetHeadingDeg: 0,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: 8,
    sternTorpedoesRemaining: 2,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(depthM, DEFAULT_SUBMARINE_CONFIG.dive),
    pressure: createPressureState({ depthM }),
    ...subOverrides,
  };
  return {
    tick,
    timeS,
    paused: false,
    submarine,
    diveState: submarine.dive.phase,
    ships: [],
    torpedoes: [],
    impacts: [],
    ...overrides,
  };
}

describe('CombatNotificationQueue', () => {
  it('groups duplicate alerts, prioritizes critical over lower severity and enforces maxVisible cap', () => {
    const queue = new CombatNotificationQueue({
      maxVisible: 3,
      durationS: 5,
      groupWindowS: 6,
      cooldownS: 8,
      criticalHullThreshold: 0.35,
    });

    queue.push('nearMiss', 'alert.nearMiss', 'low', 1);
    queue.push('hullDamage', 'alert.hullDamage', 'high', 1.2);
    queue.push('hullDamage', 'alert.hullDamage', 'high', 1.5);
    queue.push('waterIngress', 'alert.waterIngress', 'high', 1.6);
    queue.push('criticalHull', 'alert.criticalHull', 'critical', 1.8);

    expect(queue.visible).toHaveLength(3);
    expect(queue.visible[0]!.key).toBe('criticalHull');
    const hull = queue.visible.find((a) => a.key === 'hullDamage');
    expect(hull?.count).toBe(2);
    // Low-priority nearMiss evicted by higher-priority alerts when capped at 3.
    expect(queue.visible.some((a) => a.key === 'nearMiss')).toBe(false);
  });

  it('throttles repeated non-critical alerts within cooldown after expiry', () => {
    const queue = new CombatNotificationQueue({
      maxVisible: 3,
      durationS: 2,
      groupWindowS: 4,
      cooldownS: 10,
      criticalHullThreshold: 0.35,
    });

    expect(queue.push('nearMiss', 'alert.nearMiss', 'low', 1)).toBe(true);
    // Expire at t = 4
    queue.observe(makeSnapshot(1, 4));
    expect(queue.visible).toHaveLength(0);
    // Still inside 10s cooldown (t = 5 < 11) -> suppressed
    expect(queue.push('nearMiss', 'alert.nearMiss', 'low', 5)).toBe(false);
    // Past cooldown (t = 12 >= 11) -> allowed again
    expect(queue.push('nearMiss', 'alert.nearMiss', 'low', 12)).toBe(true);
  });

  it('emits localized subsystem and critical hull notifications from snapshot transitions', () => {
    const queue = new CombatNotificationQueue();
    queue.observe(makeSnapshot(0, 0));

    const damagedElectric = applyDirectSubsystemDamage(
      INTACT_SUBMARINE_DAMAGE,
      'electricMotors',
      0.4,
      2,
    );
    queue.observe(
      makeSnapshot(
        1,
        2,
        {
          depthChargeEvents: [
            {
              id: 1,
              kind: 'detonation',
              timeS: 2,
              shipId: 'dd-1',
              chargeId: 1,
              positionM: { x: 10, z: 10 },
              depthM: 20,
              damage: 0.2,
            },
          ],
        },
        {
          damage: damagedElectric,
          pressure: createPressureState({ depthM: 20, initialHullIntegrity: 0.3 }),
        },
      ),
    );

    const keys = queue.visible.map((v) => v.messageKey);
    expect(keys).toContain('alert.criticalHull');
    expect(keys).toContain('alert.depthChargeDetonation');
    expect(keys).toContain('alert.subsystem.electricMotors.damaged');
  });
});
