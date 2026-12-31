import { describe, expect, it } from 'vitest';
import { commandVoice, commandVoiceFiles } from '../../src/audio/commandVoice.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG as config } from '../../src/simulation/config.ts';
import { ENGINE_ORDER_IDS } from '../../src/simulation/propulsion.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command } from '../../src/simulation/types.ts';

function patrol() {
  const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, config);
  return (...commands: Command[]) => {
    const before = sim.snapshot;
    const after = sim.step(1 / 30, commands);
    return commandVoice(commands, before, after, config);
  };
}

describe('German command voices', () => {
  it('discovers local MP3s for the temporary pack', () => {
    expect(Object.keys(commandVoiceFiles)).toHaveLength(36);
    for (const [cue, file] of Object.entries(commandVoiceFiles)) {
      expect(file).toBe(`sfx/voices/de/${cue}.mp3`);
    }
  });

  it('distinguishes all ten telegraph positions and ignores duplicate orders', () => {
    const step = patrol();
    for (const order of ENGINE_ORDER_IDS) {
      expect(step({ type: 'setEngineOrder', order })).toBe(order);
      expect(step({ type: 'setEngineOrder', order })).toBeNull();
    }
  });

  it('uses the accepted helm orders, including reverse and amidships', () => {
    const step = patrol();
    expect(step({ type: 'setSpeed', speedMps: 1 })).toBe('faster');
    expect(step({ type: 'setSpeed', speedMps: 0.5 })).toBe('slower');
    expect(step({ type: 'setSpeed', speedMps: 0 })).toBe('allStop');
    expect(step({ type: 'setSpeed', speedMps: -1 })).toBe('astern');
    expect(step({ type: 'setSpeed', speedMps: 1 })).toBe('ahead');
    expect(step({ type: 'setHeading', headingDeg: 120 })).toBe('course');
    expect(step({ type: 'setRudder', rudderDeg: -5 })).toBe('port');
    expect(step({ type: 'setRudder', rudderDeg: 0 })).toBe('amidships');
    expect(step({ type: 'setRudder', rudderDeg: 10 })).toBe('starboard');
    expect(step()).toBeNull();
    expect(step({ type: 'followRoute', following: true })).toBeNull();
  });

  it('distinguishes depth orders from mast controls and prioritizes an alarm dive', () => {
    const step = patrol();
    expect(step({ type: 'setPeriscope', raised: true })).toBe('scopeUp');
    expect(step({ type: 'setPeriscope', raised: false })).toBe('scopeDown');
    expect(step({ type: 'setDepth', depthM: config.dive.minSubmergedDepthM })).toBe('scopeDepth');
    expect(step({ type: 'setDepth', depthM: 30 })).toBe('deeper');
    expect(step({ type: 'setDepth', depthM: 20 })).toBe('shallower');
    expect(
      step(
        { type: 'setDepth', depthM: 20, emergency: true },
        { type: 'setEngineOrder', order: 'aheadFull' },
      ),
    ).toBe('alarmDive');
    expect(step({ type: 'setDepth', depthM: 0 })).toBe('surface');
    expect(patrol()({ type: 'setDepth', depthM: 30 })).toBe('dive');
  });

  it('only confirms a chart course when a valid route or contact is selected', () => {
    const step = patrol();
    expect(step({ type: 'setRoute', waypoints: [{ x: 1200, z: 300 }] })).toBeNull();
    expect(step({ type: 'followRoute', following: true })).toBe('followRoute');
    expect(step()).toBeNull();
    expect(step({ type: 'followRoute', following: false })).toBe('holdCourse');
    expect(step({ type: 'engageConvoyAutopilot', contactId: 'unknown' })).toBeNull();
    expect(
      step({
        type: 'reportConvoyContact',
        contactId: 'c',
        name: 'ON 18',
        positionM: { x: 4000, z: 3000 },
        courseDeg: 90,
        speedMps: 3.5,
        timeS: 0,
      }),
    ).toBeNull();
    expect(step({ type: 'engageConvoyAutopilot', contactId: 'c' })).toBe('intercept');
    expect(step({ type: 'cancelConvoyAutopilot' })).toBe('holdCourse');
  });

  it('does not announce a blocked shot or a held trigger, and stays silent in pause', () => {
    const step = patrol();
    expect(step({ type: 'launchTorpedo' })).toBeNull();
    expect(step({ type: 'toggleTorpedoDoor' })).toBe('openDoors');
    for (let i = 0; i <= config.torpedoDoorOpenDurationS * 30; i++) step();
    expect(step({ type: 'launchTorpedo' })).toBe('bowLaunch');
    expect(step({ type: 'launchTorpedo' })).toBeNull();
    for (let i = 0; i <= config.torpedoLaunchCooldownS * 30; i++) step();
    expect(step({ type: 'launchSternTorpedo' })).toBe('sternLaunch');
    expect(step({ type: 'toggleTorpedoDoor' })).toBe('closeDoors');
    expect(step({ type: 'setDeckGunManned', manned: true })).toBe('deckGun');
    expect(step({ type: 'setFlakManned', manned: true })).toBe('flak');
    expect(step({ type: 'fireFlak' })).toBeNull();
    expect(step({ type: 'pause', paused: true }, { type: 'setDepth', depthM: 50 })).toBeNull();
  });
});
