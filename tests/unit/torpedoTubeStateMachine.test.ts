import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TORPEDO_TUBE_ANIM_CONFIG,
  innerMuzzleDoorProfile,
  shutterMechanicalProfile,
  TorpedoTubeController,
  type TorpedoTubeEvent,
} from '../../src/rendering/uboat/torpedoTubeStateMachine.ts';

function stepFor(
  ctrl: TorpedoTubeController,
  totalS: number,
  hz: number,
  events: TorpedoTubeEvent[],
): void {
  const dt = 1 / hz;
  const steps = Math.round(totalS * hz);
  for (let i = 0; i < steps; i++) {
    ctrl.step(dt);
    ctrl.drainEvents((ev) => events.push({ kind: ev.kind, tube: ev.tube }));
  }
}

describe('TorpedoTubeController deterministic visual state machine', () => {
  it('runs a full six-state lifecycle per tube with synchronized, deduplicated events', () => {
    const ctrl = new TorpedoTubeController();
    const events: TorpedoTubeEvent[] = [];

    expect(ctrl.getTube(1).state).toBe('CLOSED');
    expect(ctrl.getTube(1).outerShutterAngleRad).toBe(0);
    expect(ctrl.getTube(1).innerDoorAngleRad).toBe(0);
    expect(ctrl.getTube(1).loaded).toBe(true);

    // CLOSED -> OPENING -> OPEN
    expect(ctrl.openTube(1)).toBe(true);
    expect(ctrl.getTube(1).state).toBe('OPENING');
    stepFor(ctrl, DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.openDurationS + 0.1, 60, events);
    expect(ctrl.getTube(1).state).toBe('OPEN');
    expect(ctrl.getTube(1).progress).toBe(1);
    expect(ctrl.getTube(1).outerUnseatFraction).toBeCloseTo(1, 6);
    expect(ctrl.getTube(1).outerSlideFraction).toBeCloseTo(1, 6);
    expect(ctrl.getTube(1).outerShutterAngleRad).toBeCloseTo(
      DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.bowRetractCantRad,
      6,
    );
    expect(ctrl.getTube(1).innerDoorAngleRad).toBeCloseTo(
      DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.innerTravelRadBow,
      6,
    );
    expect(events.map((e) => e.kind)).toEqual([
      'unlock',
      'doorOpeningStart',
      'doorOpeningStop',
      'openComplete',
    ]);
    events.length = 0;

    // OPEN -> FIRING -> EMPTY_OPEN
    expect(ctrl.fireTube(1)).toBe(true);
    expect(ctrl.getTube(1).state).toBe('FIRING');
    expect(ctrl.getTube(1).loaded).toBe(false);
    stepFor(ctrl, DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.firingDurationS + 0.1, 60, events);
    expect(ctrl.getTube(1).state).toBe('EMPTY_OPEN');
    expect(events.map((e) => e.kind)).toEqual(['launchImpact', 'underwaterTurbulence']);
    events.length = 0;

    // EMPTY_OPEN -> CLOSING -> CLOSED
    expect(ctrl.closeTube(1)).toBe(true);
    expect(ctrl.getTube(1).state).toBe('CLOSING');
    stepFor(ctrl, DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.closeDurationS + 0.1, 60, events);
    expect(ctrl.getTube(1).state).toBe('CLOSED');
    expect(ctrl.getTube(1).progress).toBe(0);
    expect(ctrl.getTube(1).outerShutterAngleRad).toBe(0);
    expect(ctrl.getTube(1).innerDoorAngleRad).toBe(0);
    expect(events.map((e) => e.kind)).toEqual([
      'doorClosingStart',
      'doorClosingStop',
      'closeComplete',
    ]);
    events.length = 0;

    // Re-opening an empty tube lands in EMPTY_OPEN (not OPEN).
    expect(ctrl.openTube(1)).toBe(true);
    stepFor(ctrl, DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.openDurationS + 0.1, 60, events);
    expect(ctrl.getTube(1).state).toBe('EMPTY_OPEN');
    expect(ctrl.fireTube(1)).toBe(false);
  });

  it('rejects invalid transitions and prevents race conditions or duplicated events', () => {
    const ctrl = new TorpedoTubeController();
    const events: TorpedoTubeEvent[] = [];

    // Cannot fire or close while CLOSED.
    expect(ctrl.fireTube(2)).toBe(false);
    expect(ctrl.closeTube(2)).toBe(false);

    // Start opening: repeated open/close/fire requests while OPENING are rejected.
    expect(ctrl.openTube(2)).toBe(true);
    stepFor(ctrl, 0.5, 60, events);
    expect(ctrl.openTube(2)).toBe(false);
    expect(ctrl.closeTube(2)).toBe(false);
    expect(ctrl.fireTube(2)).toBe(false);

    // Finish opening.
    stepFor(ctrl, 2.5, 60, events);
    expect(ctrl.getTube(2).state).toBe('OPEN');
    expect(ctrl.openTube(2)).toBe(false);

    // Fire: cannot close, re-fire, or reload mid-FIRING.
    expect(ctrl.fireTube(2)).toBe(true);
    expect(ctrl.fireTube(2)).toBe(false);
    expect(ctrl.closeTube(2)).toBe(false);
    expect(ctrl.reloadTube(2)).toBe(false);

    stepFor(ctrl, 1.1, 60, events);
    expect(ctrl.getTube(2).state).toBe('EMPTY_OPEN');
    // Cannot fire empty tube until explicitly reloaded.
    expect(ctrl.fireTube(2)).toBe(false);
    expect(ctrl.reloadTube(2)).toBe(true);
    expect(ctrl.getTube(2).state).toBe('OPEN');
  });

  it('forceCloseTube reverses mid-OPENING smoothly without snapping and queues closing after FIRING', () => {
    const ctrl = new TorpedoTubeController();
    const events: TorpedoTubeEvent[] = [];

    // Open tube 1 halfway (~1.2 s into opening).
    expect(ctrl.openTube(1)).toBe(true);
    stepFor(ctrl, 1.2, 60, events);
    expect(ctrl.getTube(1).state).toBe('OPENING');
    const progressBefore = ctrl.getTube(1).progress;
    expect(progressBefore).toBeGreaterThan(0.2);
    expect(progressBefore).toBeLessThan(0.9);
    events.length = 0;

    // Force-close (e.g. diving past maxTorpedoOperationalDepth): reverses smoothly from progressBefore.
    expect(ctrl.forceCloseTube(1)).toBe(true);
    expect(ctrl.getTube(1).state).toBe('CLOSING');
    expect(ctrl.getTube(1).progress).toBeCloseTo(progressBefore, 6);

    stepFor(ctrl, DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.closeDurationS + 0.1, 60, events);
    expect(ctrl.getTube(1).state).toBe('CLOSED');
    expect(ctrl.getTube(1).progress).toBe(0);
    expect(events.map((e) => e.kind)).toEqual([
      'doorOpeningStop',
      'doorClosingStart',
      'doorClosingStop',
      'closeComplete',
    ]);

    // Tube 3 mid-FIRING: forceCloseTube queues closing so it closes cleanly once firing ends.
    ctrl.snapToState(3, true, true);
    expect(ctrl.fireTube(3)).toBe(true);
    expect(ctrl.forceCloseTube(3)).toBe(true);
    expect(ctrl.getTube(3).state).toBe('FIRING');
    stepFor(
      ctrl,
      DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.firingDurationS +
        DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.closeDurationS +
        0.2,
      60,
      events,
    );
    expect(ctrl.getTube(3).state).toBe('CLOSED');
  });

  it('animates all five bow and stern tubes independently without cross-talk', () => {
    const ctrl = new TorpedoTubeController();
    const events: TorpedoTubeEvent[] = [];

    // Open only Tube 1 (upper starboard) and Tube 5 (stern).
    expect(ctrl.openTube(1)).toBe(true);
    expect(ctrl.openTube(5)).toBe(true);
    stepFor(ctrl, 1.2, 60, events);

    expect(ctrl.getTube(1).state).toBe('OPENING');
    expect(ctrl.getTube(5).state).toBe('OPENING');
    expect(ctrl.getTube(1).outerSlideFraction).toBeGreaterThan(0.2);
    expect(ctrl.getTube(1).outerShutterAngleRad).toBeLessThan(0.1); // compact hull-hugging cant, never a wide wing
    expect(ctrl.getTube(5).outerShutterAngleRad).toBeGreaterThan(0.3);
    expect(ctrl.getTube(5).innerDoorAngleRad).toBe(0); // stern has single circular pressure shutter

    // Tubes 2, 3, 4 remain completely untouched and closed.
    for (const id of [2, 3, 4] as const) {
      expect(ctrl.getTube(id).state).toBe('CLOSED');
      expect(ctrl.getTube(id).outerShutterAngleRad).toBe(0);
      expect(ctrl.getTube(id).innerDoorAngleRad).toBe(0);
    }

    // Finish opening and fire only Tube 5; Tube 1 stays OPEN.
    stepFor(ctrl, 1.5, 60, events);
    expect(ctrl.fireTube(5)).toBe(true);
    expect(ctrl.getTube(5).state).toBe('FIRING');
    expect(ctrl.getTube(1).state).toBe('OPEN');
  });

  it('honours configurable animation durations and behaves consistently at 30, 60 and 120 Hz', () => {
    const customConfig = { openDurationS: 2.8, closeDurationS: 2.2, firingDurationS: 0.8 };
    const results: Array<{ events: string[]; midOuter: number; midInner: number }> = [];

    for (const hz of [30, 60, 120]) {
      const ctrl = new TorpedoTubeController(customConfig);
      const events: TorpedoTubeEvent[] = [];
      ctrl.openTube(3);
      stepFor(ctrl, 1.4, hz, events);
      const midOuter = ctrl.getTube(3).outerShutterAngleRad;
      const midInner = ctrl.getTube(3).innerDoorAngleRad;
      stepFor(ctrl, 1.6, hz, events);
      expect(ctrl.getTube(3).state).toBe('OPEN');
      ctrl.fireTube(3);
      stepFor(ctrl, 1.0, hz, events);
      expect(ctrl.getTube(3).state).toBe('EMPTY_OPEN');
      ctrl.closeTube(3);
      stepFor(ctrl, 2.4, hz, events);
      expect(ctrl.getTube(3).state).toBe('CLOSED');
      results.push({ events: events.map((e) => e.kind), midOuter, midInner });
    }

    // Identical event ordering and near-identical mid-animation angles across all frame rates.
    expect(results[0]!.events).toEqual(results[1]!.events);
    expect(results[1]!.events).toEqual(results[2]!.events);
    expect(results[0]!.midOuter).toBeCloseTo(results[1]!.midOuter, 2);
    expect(results[1]!.midOuter).toBeCloseTo(results[2]!.midOuter, 2);
    expect(results[0]!.midInner).toBeCloseTo(results[2]!.midInner, 2);
  });

  it('uses smooth acceleration/deceleration profiles with coordinated inner/outer door clearance', () => {
    expect(shutterMechanicalProfile(0, false)).toBe(0);
    expect(shutterMechanicalProfile(1, false)).toBe(1);
    expect(shutterMechanicalProfile(0, true)).toBe(0);
    expect(shutterMechanicalProfile(1, true)).toBe(1);

    // Slow initial unlatch acceleration compared to mid-swing speed.
    const earlyDelta = shutterMechanicalProfile(0.1, false) - shutterMechanicalProfile(0.0, false);
    const midDelta = shutterMechanicalProfile(0.55, false) - shutterMechanicalProfile(0.45, false);
    expect(midDelta).toBeGreaterThan(earlyDelta * 4);

    // Inner circular door stays shut while outer hull fairing breaks seal, then catches up before 1.0.
    expect(innerMuzzleDoorProfile(0.1)).toBe(0);
    expect(innerMuzzleDoorProfile(0.5)).toBeGreaterThan(0.2);
    expect(innerMuzzleDoorProfile(0.95)).toBe(1);
  });
});
