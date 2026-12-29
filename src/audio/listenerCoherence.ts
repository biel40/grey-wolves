import { clamp, DEG_TO_RAD } from '../simulation/math.ts';
import type { AudioPerspective } from './audioConfig.ts';

export interface CameraListenerPoseInput {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly forwardX: number;
  readonly forwardY: number;
  readonly forwardZ: number;
}

export interface SubmarineListenerStateInput {
  readonly x: number;
  readonly z: number;
  readonly depthM: number;
  readonly headingDeg: number;
  readonly surfacedDraughtM: number;
  /** Submarine physical immersion fraction in [0, 1] (`reserveImmersion`). */
  readonly immersion: number;
}

export interface CrewCoherentListenerInput {
  readonly station: string;
  readonly isFreeRoam: boolean;
  readonly cameraPose: CameraListenerPoseInput;
  readonly cameraWaterBlend: number;
  readonly submarine: SubmarineListenerStateInput;
}

export interface ResolvedAudioListener {
  x: number;
  y: number;
  z: number;
  forwardX: number;
  forwardY: number;
  forwardZ: number;
  waterBlend: number;
  perspective: AudioPerspective;
  periscope: boolean;
}

export function createResolvedAudioListener(): ResolvedAudioListener {
  return {
    x: 0,
    y: 0,
    z: 0,
    forwardX: 0,
    forwardY: 0,
    forwardZ: 1,
    waterBlend: 0,
    perspective: 'aboveWater',
    periscope: false,
  };
}

const INTERIOR_STATIONS = new Set(['weapons', 'crew', 'damage', 'chart', 'hydrophone', 'log']);

/**
 * Resolves the coherent 3D listener pose, water immersion blend and listening perspective across
 * every camera mode and station (pure, allocation-free when `out` is provided).
 *
 * Key invariant: toggling or flying the independent Free Roam camera never arbitrarily overrides
 * the crew's acoustic immersion, distance attenuation or speed-of-sound delay — those remain
 * anchored to the player's submarine state.
 */
export function resolveCrewCoherentListener(
  input: CrewCoherentListenerInput,
  out: ResolvedAudioListener = createResolvedAudioListener(),
): ResolvedAudioListener {
  const { station, isFreeRoam, cameraPose, submarine } = input;
  const camWater = clamp(input.cameraWaterBlend, 0, 1);
  const subImm = clamp(submarine.immersion, 0, 1);
  const subOriginY = -submarine.depthM + submarine.surfacedDraughtM;

  if (isFreeRoam || station === 'external') {
    // Free Roam keeps acoustic perception anchored to the submarine's real position & immersion,
    // while aligning horizontal stereo direction with the viewer's look vector.
    out.x = submarine.x;
    out.y = subOriginY + 2.2;
    out.z = submarine.z;
    const hLen = Math.hypot(cameraPose.forwardX, cameraPose.forwardZ);
    if (hLen > 1e-4) {
      out.forwardX = cameraPose.forwardX / hLen;
      out.forwardY = 0;
      out.forwardZ = cameraPose.forwardZ / hLen;
    } else {
      const hdg = submarine.headingDeg * DEG_TO_RAD;
      out.forwardX = Math.sin(hdg);
      out.forwardY = 0;
      out.forwardZ = Math.cos(hdg);
    }
    out.waterBlend = subImm;
    out.perspective = subImm >= 0.5 ? 'underwater' : 'aboveWater';
    out.periscope = false;
    return out;
  }

  if (station === 'periscope') {
    // Periscope head: directional orientation follows optic bearing; air/water blend follows
    // actual optic head wave exposure so dipping beneath waves smoothly transitions underwater.
    out.x = cameraPose.x;
    out.y = cameraPose.y;
    out.z = cameraPose.z;
    out.forwardX = cameraPose.forwardX;
    out.forwardY = cameraPose.forwardY;
    out.forwardZ = cameraPose.forwardZ;
    out.waterBlend = camWater;
    out.perspective = 'interior';
    out.periscope = true;
    return out;
  }

  if (INTERIOR_STATIONS.has(station)) {
    // Interior stations hear hull-damped audio strictly reflecting the submarine's true depth.
    const hdg = submarine.headingDeg * DEG_TO_RAD;
    out.x = submarine.x;
    out.y = subOriginY;
    out.z = submarine.z;
    out.forwardX = Math.sin(hdg);
    out.forwardY = 0;
    out.forwardZ = Math.cos(hdg);
    out.waterBlend = subImm;
    out.perspective = 'interior';
    out.periscope = false;
    return out;
  }

  if (station === 'bridge' || station === 'deckGun' || station === 'flak') {
    // Open topside stations on a surfaced boat.
    out.x = cameraPose.x;
    out.y = cameraPose.y;
    out.z = cameraPose.z;
    out.forwardX = cameraPose.forwardX;
    out.forwardY = cameraPose.forwardY;
    out.forwardZ = cameraPose.forwardZ;
    out.waterBlend = camWater;
    out.perspective = camWater >= 0.5 ? 'underwater' : 'aboveWater';
    out.periscope = false;
    return out;
  }

  // External follow (orbit / chase): tethered to the submarine. Surfaced boats follow camera
  // water crossing smoothly; deeply submerged boats keep submerged acoustic perception coherent.
  const followWater = subImm >= 0.95 ? 1 : Math.max(camWater, subImm * 0.85);
  out.x = cameraPose.x;
  out.y = cameraPose.y;
  out.z = cameraPose.z;
  out.forwardX = cameraPose.forwardX;
  out.forwardY = cameraPose.forwardY;
  out.forwardZ = cameraPose.forwardZ;
  out.waterBlend = followWater;
  out.perspective = followWater >= 0.5 ? 'underwater' : 'aboveWater';
  out.periscope = false;
  return out;
}
