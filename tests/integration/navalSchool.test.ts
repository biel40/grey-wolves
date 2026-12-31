import { it, expect } from 'vitest';
import { lessons, schoolScenario } from '../../src/gameplay/navalSchool.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command } from '../../src/simulation/types.ts';
it('can satisfy every exercise in sequence without skipping, using live simulation snapshots', () => {
  let index = 0;
  let sim = new Simulation(schoolScenario(0).initialSubmarine);
  function pass(id: string, station = 'command', commands: Command[] = [], signal?: string) {
    const step = lessons[index++]!;
    expect(step.id).toBe(id);
    if (lessons[index - 2]?.phase !== step.phase) {
      const scenario = schoolScenario(step.phase);
      sim = new Simulation(scenario.initialSubmarine, undefined, scenario.initialShips, {
        perception: scenario.perception!,
      });
    }
    const before = sim.snapshot;
    sim.step(1 / 30, commands);
    for (let i = 0; i < 3600; i++) {
      if (step.complete(sim.snapshot, before, station, signal)) return;
      sim.step(1 / 30);
    }
    throw Error('Unreachable exercise ' + id);
  }
  pass('orbit', 'command', [], 'orbit');
  pass('zoom', 'command', [], 'zoom');
  pass('chase', 'command', [], 'chase');
  pass('free', 'external');
  pass('bridge', 'bridge');
  pass('command');
  pass('dial', 'command', [], 'dial');
  pass('pause', 'command', [], 'menu');
  pass('ahead', 'command', [{ type: 'setSpeed', speedMps: 2 }]);
  pass('slow', 'command', [{ type: 'setSpeed', speedMps: 1 }]);
  pass('course', 'command', [{ type: 'setHeading', headingDeg: 80 }]);
  pass('rudder', 'command', [{ type: 'setRudder', rudderDeg: 5 }]);
  pass('chart', 'chart');
  pass('plot', 'chart', [{ type: 'setRoute', waypoints: [{ x: 5000, z: 30 }] }]);
  pass('pilot', 'chart', [{ type: 'followRoute', following: true }]);
  pass('dive', 'command', [{ type: 'setDepth', depthM: 30 }]);
  pass('trim', 'command', [{ type: 'setDepth', depthM: 25 }]);
  pass('band', 'command', [{ type: 'setDepth', depthM: sim.config.dive.minSubmergedDepthM }]);
  pass('scope', 'periscope', [{ type: 'setPeriscope', raised: true }]);
  pass('surface', 'command', [{ type: 'setDepth', depthM: 0 }]);
  pass('spot', 'bridge', [], 'binoculars');
  pass('tubes', 'weapons');
  pass('doors', 'weapons', [{ type: 'toggleTorpedoDoor' }]);
  pass('fire', 'weapons', [{ type: 'launchTorpedo' }]);
  pass('reload', 'weapons');
  pass('gun', 'deckGun', [{ type: 'setDeckGunManned', manned: true }]);
  for (let i = 0; i < 300; i++) sim.step(1 / 30);
  pass('shot', 'deckGun', [{ type: 'fireDeckGun' }]);
  pass('evade', 'command', [{ type: 'setDepth', depthM: 60, emergency: true }]);
  pass('ping', 'hydrophone');
  pass('turn', 'command', [{ type: 'setHeading', headingDeg: 120 }]);
  pass('damage', 'damage');
  pass('inspect');
  expect(index).toBe(lessons.length);
});
