import type { SubmarineConfig } from '../simulation/config.ts';
import { ENGINE_ORDER_IDS } from '../simulation/propulsion.ts';
import type { Command, SimulationSnapshot, SubmarineState } from '../simulation/types.ts';

const cues = [
  ...ENGINE_ORDER_IDS,
  'faster',
  'slower',
  'astern',
  'ahead',
  'course',
  'port',
  'starboard',
  'amidships',
  'dive',
  'alarmDive',
  'scopeDepth',
  'deeper',
  'shallower',
  'holdDepth',
  'surface',
  'scopeUp',
  'scopeDown',
  'openDoors',
  'closeDoors',
  'bowLaunch',
  'sternLaunch',
  'deckGun',
  'flak',
  'followRoute',
  'holdCourse',
  'intercept',
] as const;
export type CommandVoice = (typeof cues)[number];

const files = Object.keys(import.meta.glob('../../public/assets/audio/sfx/voices/de/*.mp3'));
export const commandVoiceFiles: Partial<Record<CommandVoice, string>> = {};
for (const cue of cues) {
  const file = `sfx/voices/de/${cue}.mp3`;
  if (files.includes(`../../public/assets/audio/${file}`)) commandVoiceFiles[cue] = file;
}

function acceptedOrder(
  command: Command,
  prev: SubmarineState,
  sub: SubmarineState,
  config: SubmarineConfig,
): CommandVoice | null {
  switch (command.type) {
    case 'setEngineOrder':
      return sub.propulsion?.engineOrder === command.order &&
        prev.propulsion?.engineOrder !== command.order
        ? command.order
        : null;
    case 'setSpeed': {
      const speed = sub.targetSpeedMps;
      if (sub.propulsion?.engineOrder !== null || speed === prev.targetSpeedMps) return null;
      if (speed === 0) return 'allStop';
      if (speed < 0 && prev.targetSpeedMps >= 0) return 'astern';
      if (speed > 0 && prev.targetSpeedMps < 0) return 'ahead';
      return Math.abs(speed) > Math.abs(prev.targetSpeedMps) ? 'faster' : 'slower';
    }
    case 'setHeading':
      return sub.steering?.mode === 'heading' && sub.targetHeadingDeg !== prev.targetHeadingDeg
        ? 'course'
        : null;
    case 'setRudder': {
      if (sub.steering?.mode !== 'manual') return null;
      const rudder = sub.steering.rudderOrderDeg;
      if (prev.steering?.mode === 'manual' && rudder === prev.steering.rudderOrderDeg) return null;
      return rudder === 0 ? 'amidships' : rudder < 0 ? 'port' : 'starboard';
    }
    case 'setDepth': {
      const depth = sub.targetDepthM;
      if (command.emergency && sub.dive.emergency && !prev.dive.emergency) return 'alarmDive';
      if (depth === prev.targetDepthM) return null;
      if (depth === 0) return 'surface';
      if (depth === config.dive.minSubmergedDepthM) return 'scopeDepth';
      if (depth === Math.round(prev.depthM)) return 'holdDepth';
      if (prev.dive.phase === 'surfaced') return 'dive';
      return depth > prev.targetDepthM ? 'deeper' : 'shallower';
    }
    case 'setPeriscope':
      if (sub.periscopeRaised === prev.periscopeRaised) return null;
      return sub.periscopeRaised ? 'scopeUp' : 'scopeDown';
    case 'toggleTorpedoDoor':
      if (sub.torpedoDoorState === prev.torpedoDoorState) return null;
      if (sub.torpedoDoorState === 'OPENING') return 'openDoors';
      return sub.torpedoDoorState === 'CLOSING' ? 'closeDoors' : null;
    case 'launchTorpedo':
      return sub.torpedoesRemaining < prev.torpedoesRemaining ? 'bowLaunch' : null;
    case 'launchSternTorpedo':
      return sub.sternTorpedoesRemaining < prev.sternTorpedoesRemaining ? 'sternLaunch' : null;
    case 'setDeckGunManned':
      return sub.deckGun?.manned && !prev.deckGun?.manned ? 'deckGun' : null;
    case 'setFlakManned':
      return sub.flak?.manned && !prev.flak?.manned ? 'flak' : null;
    case 'followRoute':
      if (sub.route?.engaged === prev.route?.engaged) return null;
      return sub.route?.engaged ? 'followRoute' : 'holdCourse';
    case 'engageConvoyAutopilot':
      return sub.convoyAutopilot?.status === 'active' &&
        (prev.convoyAutopilot?.status !== 'active' ||
          sub.convoyAutopilot.targetContactId !== prev.convoyAutopilot.targetContactId)
        ? 'intercept'
        : null;
    case 'cancelConvoyAutopilot':
      return prev.convoyAutopilot?.status === 'active' &&
        sub.convoyAutopilot?.status === 'cancelled'
        ? 'holdCourse'
        : null;
    default:
      return null;
  }
}

export function commandVoice(
  commands: readonly Command[],
  before: SimulationSnapshot,
  after: SimulationSnapshot,
  config: SubmarineConfig,
): CommandVoice | null {
  if (after.paused || after.submarine.pressure?.imploded) return null;
  let selected: CommandVoice | null = null;
  for (const command of commands) {
    const cue = acceptedOrder(command, before.submarine, after.submarine, config);
    if (cue === 'alarmDive') return cue;
    if (cue && selected !== 'bowLaunch' && selected !== 'sternLaunch') selected = cue;
  }
  return selected;
}
