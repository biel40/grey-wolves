import { describe, expect, it } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { formatNavalAiDebugLines } from '../../src/ui/navalAiDebug.ts';

describe('Naval Combat & Submarine Damage Overhaul integration', () => {
  it('supports reproducible direct hits, external hits, near-misses, flooding and repair via sandbox commands', () => {
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );

    const s1 = sim.step(0.1, [
      { type: 'debugSubmarineDamage', action: 'shellHit', zone: 'bow' },
      { type: 'debugSubmarineDamage', action: 'shellHit', zone: 'stern' },
      {
        type: 'debugSubmarineDamage',
        action: 'shellHit',
        zone: 'midships',
        surfaceKind: 'external',
      },
      { type: 'debugSubmarineDamage', action: 'nearMiss' },
    ]);

    expect(s1.submarine.damage?.hitCount).toBe(3);
    expect(s1.submarine.damage?.nearMissCount).toBe(1);
    expect(s1.submarine.damage?.subsystems.torpedoTubes.health).toBeLessThan(1);
    expect(s1.submarine.damage?.subsystems.dieselEngines.health).toBeLessThan(1);
    expect(s1.submarine.damage?.subsystems.rudders.health).toBeLessThan(1);
    expect(s1.submarine.pressure?.hullIntegrity).toBeLessThan(0.8);

    const lines = formatNavalAiDebugLines(s1).join('\n');
    expect(lines).toContain('subsys1');
    expect(lines).toContain('subsys2');
    expect(lines).toContain('Entities');

    const repaired = sim.step(0.1, [{ type: 'debugSubmarineDamage', action: 'repairAll' }]);
    expect(repaired.submarine.pressure?.hullIntegrity).toBe(1);
    expect(repaired.submarine.damage?.subsystems.dieselEngines.health).toBe(1);
  });

  it('runs a full depth-charge stick lifecycle and purges detonated entities cleanly', () => {
    const sim = new Simulation(
      {
        ...TRAINING_SCENARIO.initialSubmarine,
        depthM: 28,
        targetDepthM: 28,
      },
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );

    const dropped = sim.step(0.1, [
      { type: 'debugDepthCharge', action: 'dropStick', triggerDepthM: 28 },
    ]);
    expect(dropped.depthCharges?.length).toBe(4);
    expect(dropped.depthCharges?.every((c) => c.state === 'DEPLOYED')).toBe(true);

    let sawWaterEntry = false;
    let sawDetonation = false;
    let snap = dropped;
    for (let i = 0; i < 220; i++) {
      snap = sim.step(0.1);
      for (const ev of snap.depthChargeEvents ?? []) {
        if (ev.kind === 'waterEntry') sawWaterEntry = true;
        if (ev.kind === 'detonation') sawDetonation = true;
      }
      if ((snap.depthCharges?.length ?? 0) === 0 && sawDetonation) break;
    }

    expect(sawWaterEntry).toBe(true);
    expect(sawDetonation).toBe(true);
    expect(snap.depthCharges).toHaveLength(0);
    expect(snap.submarine.damage?.depthChargeHitCount ?? 0).toBeGreaterThan(0);
    expect(snap.submarine.pressure?.hullIntegrity).toBeLessThan(1);
  });

  it('spawns additional escorts and handles submarine destruction cleanly', () => {
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );
    const initialShips = sim.snapshot.ships.length;
    const withEscort = sim.step(0.1, [{ type: 'debugSpawnEscort' }]);
    expect(withEscort.ships.length).toBe(initialShips + 1);

    const lost = sim.step(0.1, [{ type: 'debugSubmarineDamage', action: 'destroy' }]);
    expect(lost.submarine.pressure?.imploded).toBe(true);
    expect(lost.submarine.pressure?.hullIntegrity).toBe(0);
  });
});
