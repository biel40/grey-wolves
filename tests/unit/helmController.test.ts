import { describe, expect, it } from 'vitest';
import { ActionState } from '../../src/core/input/actions.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG as CFG } from '../../src/simulation/config.ts';
import { currentMaxForwardSpeedMps } from '../../src/simulation/navigation.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command } from '../../src/simulation/types.ts';
import {
  HelmController,
  DEFAULT_HELM_SETTINGS,
  steppedDepthOrder,
} from '../../src/ui/helmController.ts';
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
  it('telegraph keys send engine orders, not speeds', () => {
    const { actions, sim, tick } = setup();
    actions.press('engineAheadHalf', 'k');
    actions.release('engineAheadHalf', 'k');
    expect(tick()).toEqual([{ type: 'setEngineOrder', order: 'aheadOneThird' }]);
    expect(sim.snapshot.submarine.propulsion?.engineOrder).toBe('aheadOneThird');
    expect(sim.snapshot.submarine.speedMps).toBeLessThan(0.01);
  });

  it('rudder keys step a direct rudder order; amidships centres it', () => {
    const { actions, sim, tick } = setup();
    const step = DEFAULT_HELM_SETTINGS.rudderStepDeg;
    for (let i = 0; i < 2; i++) {
      actions.press('rudderStarboard', 'k');
      actions.release('rudderStarboard', 'k');
      tick();
    }
    expect(sim.snapshot.submarine.steering?.mode).toBe('manual');
    expect(sim.snapshot.submarine.steering?.rudderOrderDeg).toBe(2 * step);
    for (let i = 0; i < 20; i++) {
      actions.press('rudderPort', 'k');
      actions.release('rudderPort', 'k');
      tick();
    }
    expect(sim.snapshot.submarine.steering?.rudderOrderDeg).toBe(-CFG.steering.maxRudderDeg);
    actions.press('rudderAmidships', 'k');
    actions.release('rudderAmidships', 'k');
    expect(tick()).toEqual([{ type: 'setRudder', rudderDeg: 0 }]);
    // A course order hands steering back to the helmsman.
    actions.press('turnStarboard', 'k');
    actions.release('turnStarboard', 'k');
    tick();
    expect(sim.snapshot.submarine.steering?.mode).toBe('heading');
  });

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
    const pressesToMax = Math.ceil(CFG.maxDepthM / 5) + 8;
    for (let i = 0; i < pressesToMax; i++) {
      actions.press('speedUp', 'k');
      actions.release('speedUp', 'k');
      actions.press('depthDown', 'k');
      actions.release('depthDown', 'k');
      tick();
    }
    // The ordered speed tops out at the limit of the drive in use (electric once diving).
    expect(sim.snapshot.submarine.targetSpeedMps).toBe(
      currentMaxForwardSpeedMps(sim.snapshot.diveState, CFG),
    );
    expect(sim.snapshot.submarine.targetDepthM).toBe(CFG.maxDepthM);
    for (let i = 0; i < pressesToMax + 20; i++) {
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
    actions.press('togglePeriscope', 'k');
    expect(tick()).toEqual([]);
    sim.step(DT, [{ type: 'pause', paused: false }]);
    actions.release('speedUp', 'k');
    actions.release('togglePeriscope', 'k');
    expect(tick()).toEqual([]); // the press made during pause was discarded
  });

  it('toggles the periscope once per press without repeating while held', () => {
    const { actions, sim, tick } = setup();
    actions.press('togglePeriscope', 'k');
    expect(tick()).toEqual([{ type: 'setPeriscope', raised: true }]);
    // Holding for 1 s must not oscillate the periscope.
    for (let i = 0; i < 30; i++) expect(tick()).toEqual([]);
    expect(sim.snapshot.submarine.periscopeRaised).toBe(true);
    actions.release('togglePeriscope', 'k');
    expect(tick()).toEqual([]);

    actions.press('togglePeriscope', 'k');
    actions.release('togglePeriscope', 'k');
    expect(tick()).toEqual([{ type: 'setPeriscope', raised: false }]);
    expect(sim.snapshot.submarine.periscopeRaised).toBe(false);
  });

  it('suppresses WASD/QE helm orders while Free Roam is active, yet allows torpedo and periscope controls', () => {
    const { actions, helm, sim } = setup();
    actions.press('speedUp', 'k');
    actions.press('turnStarboard', 'k');
    actions.press('depthDown', 'k');
    actions.press('toggleTorpedoDoor', 'k');
    actions.press('launchTorpedo', 'k');
    actions.press('launchSternTorpedo', 'k');

    const commands = [...helm.update(actions, sim.snapshot, DT, { suppressHelm: true })];
    expect(commands).toEqual([
      { type: 'toggleTorpedoDoor' },
      { type: 'launchTorpedo' },
      { type: 'launchSternTorpedo' },
    ]);

    // Releasing keys after exiting Free Roam must not leak queued helm orders.
    actions.release('speedUp', 'k');
    actions.release('turnStarboard', 'k');
    actions.release('depthDown', 'k');
    actions.release('toggleTorpedoDoor', 'k');
    actions.release('launchTorpedo', 'k');
    actions.release('launchSternTorpedo', 'k');
    expect([...helm.update(actions, sim.snapshot, DT, { suppressHelm: false })]).toEqual([]);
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

describe('steppedDepthOrder', () => {
  const step = (current: number, steps: number): number =>
    steppedDepthOrder(current, steps, 5, CFG.dive.minSubmergedDepthM, CFG.maxDepthM);

  it('stops at the surface and periscope depth before following the 5 m grid', () => {
    expect(step(0, 1)).toBe(13);
    expect(step(13, 1)).toBe(15);
    expect(step(15, 1)).toBe(20);
    expect(step(20, -1)).toBe(15);
    expect(step(15, -1)).toBe(13);
    expect(step(13, -1)).toBe(0);
    expect(step(0, 3)).toBe(20);
    expect(step(CFG.maxDepthM - 2, 2)).toBe(CFG.maxDepthM);
  });
});

describe('alarm dive', () => {
  it('orders an emergency dive to at least the configured alarm depth', () => {
    const { actions, tick, sim } = setup();
    actions.press('crashDive', 'k');
    actions.release('crashDive', 'k');
    expect(tick()).toEqual([
      { type: 'setDepth', depthM: CFG.dive.crashDiveDepthM, emergency: true },
    ]);
    expect(sim.snapshot.diveState).toBe('crashDiving');
  });
});
