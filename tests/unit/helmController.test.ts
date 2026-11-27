import { describe, expect, it } from 'vitest';
import { ActionState } from '../../src/core/input/actions.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command } from '../../src/simulation/types.ts';
import { HelmController, DEFAULT_HELM_SETTINGS } from '../../src/ui/helmController.ts';
import { knotsToMps } from '../../src/ui/units.ts';

const DT = 1 / 30;

function setup() {
  const actions = new ActionState();
  const helm = new HelmController(CFG);
  const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, CFG);
  const tick = (): readonly Command[] => {
    const commands = [...helm.update(actions, sim.snapshot, DT)];
    sim.step(DT, commands);
    return commands;
  };
  return { actions, helm, sim, tick };
}

describe('HelmController', () => {
  it('a tap orders exactly one step', () => {
    const { actions, sim, tick } = setup();
    actions.press('speedUp', 'k');
    actions.release('speedUp', 'k');
    expect(tick()).toEqual([{ type: 'setSpeed', speedMps: knotsToMps(1) }]);
    expect(tick()).toEqual([]);
    expect(sim.snapshot.submarine.targetSpeedMps).toBeCloseTo(knotsToMps(1), 12);
  });

  it('holding repeats after the delay at the repeat interval', () => {
    const { actions, sim, tick } = setup();
    const startHeading = sim.snapshot.submarine.targetHeadingDeg;
    actions.press('turnStarboard', 'k');
    const seconds = 1.35; // 1 press + repeats every 0.1 s after 0.35 s
    for (let i = 0; i < Math.round(seconds / DT); i++) tick();
    actions.release('turnStarboard', 'k');
    tick();
    const steps =
      1 +
      Math.floor(
        (seconds - DEFAULT_HELM_SETTINGS.repeatDelayS) / DEFAULT_HELM_SETTINGS.repeatIntervalS +
          1e-9,
      );
    expect(sim.snapshot.submarine.targetHeadingDeg).toBe(
      (startHeading + steps * DEFAULT_HELM_SETTINGS.headingStepDeg) % 360,
    );
  });

  it('wraps heading orders around north', () => {
    const { actions, sim, tick } = setup();
    sim.step(DT, [{ type: 'setHeading', headingDeg: 0 }]);
    actions.press('turnPort', 'k');
    actions.release('turnPort', 'k');
    tick();
    expect(sim.snapshot.submarine.targetHeadingDeg).toBe(355);
  });

  it('respects the configured limits for speed and depth', () => {
    const { actions, sim, tick } = setup();
    for (let i = 0; i < 40; i++) {
      actions.press('speedUp', 'k');
      actions.release('speedUp', 'k');
      actions.press('depthDown', 'k');
      actions.release('depthDown', 'k');
      tick();
    }
    expect(sim.snapshot.submarine.targetSpeedMps).toBe(CFG.maxSpeedSurfacedMps);
    expect(sim.snapshot.submarine.targetDepthM).toBe(CFG.maxDepthM);
    for (let i = 0; i < 80; i++) {
      actions.press('speedDown', 'k');
      actions.release('speedDown', 'k');
      actions.press('depthUp', 'k');
      actions.release('depthUp', 'k');
      tick();
    }
    expect(sim.snapshot.submarine.targetSpeedMps).toBe(-CFG.maxReverseSpeedMps);
    expect(sim.snapshot.submarine.targetDepthM).toBe(0);
    // At a limit, further presses produce no redundant orders.
    actions.press('depthUp', 'k');
    actions.release('depthUp', 'k');
    expect(tick()).toEqual([]);
  });

  it('ignores and discards helm input while paused', () => {
    const { actions, sim, tick } = setup();
    sim.step(DT, [{ type: 'pause', paused: true }]);
    actions.press('speedUp', 'k');
    expect(tick()).toEqual([]);
    sim.step(DT, [{ type: 'pause', paused: false }]);
    actions.release('speedUp', 'k');
    expect(tick()).toEqual([]); // the press made during pause was discarded
  });
});

describe('ActionState', () => {
  it('tracks holders per device and counts presses once per physical press', () => {
    const state = new ActionState();
    state.press('speedUp', 'key:KeyW');
    state.press('speedUp', 'key:KeyW'); // repeat from same device
    state.press('speedUp', 'touch');
    expect(state.consumePresses('speedUp')).toBe(2);
    expect(state.consumePresses('speedUp')).toBe(0);
    state.release('speedUp', 'key:KeyW');
    expect(state.isHeld('speedUp')).toBe(true);
    state.release('speedUp', 'touch');
    expect(state.isHeld('speedUp')).toBe(false);
  });

  it('releaseAll keeps pending presses, reset drops them', () => {
    const state = new ActionState();
    state.press('cycleCamera', 'a');
    state.releaseAll();
    expect(state.isHeld('cycleCamera')).toBe(false);
    expect(state.consumePresses('cycleCamera')).toBe(1);
    state.press('cycleCamera', 'a');
    state.reset();
    expect(state.consumePresses('cycleCamera')).toBe(0);
  });
});
