import {
  createSeabedSample,
  getSeabedDepthAt,
  sampleSeabedAtToRef,
  type BathymetryConfig,
} from './bathymetry.ts';
import { DEG_TO_RAD, RAD_TO_DEG, clamp } from './math.ts';
import type { DiveDynamics, Vec2 } from './types.ts';

/** Hull zone currently touching the ocean floor. */
export type SeabedContactZone = 'bow' | 'keel' | 'stern' | 'bilge';

/** Authoritative seabed contact state published on `SubmarineState` for rendering, audio and HUD. */
export interface SeabedContactState {
  readonly grounded: boolean;
  /** Which hull regions are currently in contact with the ocean floor. */
  readonly zones: readonly SeabedContactZone[];
  /** Ocean floor depth directly beneath midship keel, metres. */
  readonly waterDepthM: number;
  /** Minimum clearance from lowest hull contact point to seabed, metres (0 when grounded). */
  readonly underKeelClearanceM: number;
  /** Contact impact intensity in [0, 1] on the current step (0 when gently resting or clear). */
  readonly impactIntensity: number;
  /** Sediment disturbance intensity in [0, 1] for soft-terrain sediment clouds. */
  readonly sedimentIntensity: number;
  /** World-space position of the primary contact point (for localized sediment & audio). */
  readonly contactPointM: Vec2;
  readonly contactDepthM: number;
  /** Terrain softness [0, 1] at the contact point (0 = rock, 1 = soft sand/mud). */
  readonly terrainSoftness: number;
}

export interface SeabedCollisionConfig {
  /** Maximum normal contact velocity (m/s) that qualifies as gentle seabed resting (no damage). */
  readonly gentleContactMaxSpeedMps: number;
  /** Impact damage fraction per (m/s)^2 above the gentle threshold on average terrain. */
  readonly impactDamageCoeff: number;
  /** Maximum single-impact hull integrity loss fraction per impact event. */
  readonly maxSingleImpactDamage: number;
  /** Forward speed (m/s) above which dragging the keel along the floor causes scrape damage. */
  readonly scrapeDamageSpeedMps: number;
  /** Hull integrity loss per second per m/s of scrape speed above threshold. */
  readonly scrapeDamageRatePerS: number;
  /** Horizontal deceleration (m/s^2) from seabed friction while grounded. */
  readonly groundingDragMps2: number;
  /** Rate (1/s) at which hull pitch/roll settles to match the local seabed slope while grounded. */
  readonly slopeAlignRatePerS: number;
  /** Maximum pitch and roll alignment angles while resting on a seabed slope, degrees. */
  readonly maxGroundPitchDeg: number;
  readonly maxGroundRollDeg: number;
  /** Proximity band (m) above soft terrain where prop wash / hull motion stirs light sediment. */
  readonly sedimentProximityM: number;
}

export const DEFAULT_SEABED_COLLISION_CONFIG: SeabedCollisionConfig = Object.freeze({
  gentleContactMaxSpeedMps: 0.45,
  impactDamageCoeff: 0.085,
  maxSingleImpactDamage: 0.42,
  scrapeDamageSpeedMps: 1.4,
  scrapeDamageRatePerS: 0.008,
  groundingDragMps2: 0.35,
  slopeAlignRatePerS: 2.2,
  maxGroundPitchDeg: 18,
  maxGroundRollDeg: 14,
  sedimentProximityM: 3.5,
});

interface HullContactProbe {
  readonly zone: SeabedContactZone;
  /** Local coordinates relative to midship keel (0, 0, 0): +x stbd, +y up, +z bow. */
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
}

/**
 * Simplified Type VIIC collision envelope relative to the midship keel (length ~67.1 m,
 * beam ~6.2 m). Bow and stern keel probes sit slightly above y = 0 matching the hull rise.
 */
const HULL_CONTACT_PROBES: readonly HullContactProbe[] = Object.freeze([
  { zone: 'bow', lx: 0, ly: 0.45, lz: 28.5 },
  { zone: 'keel', lx: 0, ly: 0, lz: 14.0 },
  { zone: 'keel', lx: 0, ly: 0, lz: 0 },
  { zone: 'keel', lx: 0, ly: 0, lz: -14.0 },
  { zone: 'stern', lx: 0, ly: 0.72, lz: -29.5 },
  { zone: 'bilge', lx: -2.35, ly: 0.62, lz: 0 },
  { zone: 'bilge', lx: 2.35, ly: 0.62, lz: 0 },
]);

export interface SeabedResolutionInput {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly depthM: number;
  readonly dive: DiveDynamics;
  readonly wasGrounded: boolean;
  readonly dtS: number;
}

export interface SeabedResolutionResult {
  readonly depthM: number;
  readonly speedMps: number;
  readonly dive: DiveDynamics;
  /** Structural hull integrity damage fraction in [0, 1] caused by impact or scraping this tick. */
  readonly hullDamage: number;
  readonly contact: SeabedContactState;
}

const SCRATCH_SAMPLE = createSeabedSample();

/**
 * Computes initial non-grounded seabed contact telemetry for a submarine pose.
 */
export function createSeabedContactState(
  positionM: Vec2,
  depthM: number,
  bathymetry: BathymetryConfig,
): SeabedContactState {
  const waterDepthM = getSeabedDepthAt(positionM.x, positionM.z, bathymetry);
  const ukc = Math.max(0, waterDepthM - depthM);
  return {
    grounded: false,
    zones: [],
    waterDepthM,
    underKeelClearanceM: ukc,
    impactIntensity: 0,
    sedimentIntensity: 0,
    contactPointM: { x: positionM.x, z: positionM.z },
    contactDepthM: waterDepthM,
    terrainSoftness: 0.7,
  };
}

function evalProbeWorld(
  probe: HullContactProbe,
  posX: number,
  posZ: number,
  depthM: number,
  sinH: number,
  cosH: number,
  sinP: number,
  cosP: number,
  sinR: number,
  cosR: number,
): { readonly wx: number; readonly wz: number; readonly pointDepthM: number } {
  // Pitch around X (+pitchDeg = bow down -> +lz goes deeper / -y).
  const y1 = probe.ly * cosP - probe.lz * sinP;
  const z1 = probe.ly * sinP + probe.lz * cosP;
  // Roll around Z (+rollDeg = starboard down -> +lx goes deeper / -y).
  const x2 = probe.lx * cosR + y1 * sinR;
  const y2 = -probe.lx * sinR + y1 * cosR;
  // Heading around Y (0 deg = +Z, 90 deg = +X).
  const wx = posX + x2 * cosH + z1 * sinH;
  const wz = posZ - x2 * sinH + z1 * cosH;
  return { wx, wz, pointDepthM: depthM - y2 };
}

/**
 * Resolves physical interaction between the submarine hull and the procedural seabed.
 * Accounts for boat length, beam, pitch and roll; supports bow, stern, keel and bilge contact,
 * gentle resting, impact damage, bottom friction and soft-sediment disturbance without
 * bouncing, jittering or artificial upward impulses.
 */
export function resolveSeabedInteraction(
  input: SeabedResolutionInput,
  bathymetry: BathymetryConfig,
  cfg: SeabedCollisionConfig = DEFAULT_SEABED_COLLISION_CONFIG,
): SeabedResolutionResult {
  const { positionM, headingDeg, dtS } = input;
  let depthM = input.depthM;
  let speedMps = input.speedMps;
  let verticalSpeedMps = input.dive.verticalSpeedMps;
  let pitchDeg = input.dive.pitchDeg;
  let pitchRateDegPerS = input.dive.pitchRateDegPerS;
  let rollDeg = input.dive.rollDeg;
  let rollRateDegPerS = input.dive.rollRateDegPerS;

  const headingRad = headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(headingRad);
  const cosH = Math.cos(headingRad);
  const pitchRad = pitchDeg * DEG_TO_RAD;
  const sinP = Math.sin(pitchRad);
  const cosP = Math.cos(pitchRad);
  const rollRad = rollDeg * DEG_TO_RAD;
  const sinR = Math.sin(rollRad);
  const cosR = Math.cos(rollRad);

  const waterDepthM = getSeabedDepthAt(positionM.x, positionM.z, bathymetry);

  let maxPenetrationM = 0;
  let minClearanceM = Number.POSITIVE_INFINITY;
  let deepestX = positionM.x;
  let deepestZ = positionM.z;
  let deepestFloorM = waterDepthM;
  let bowTouch = false;
  let sternTouch = false;
  let keelTouch = false;
  let bilgeTouch = false;

  for (let i = 0; i < HULL_CONTACT_PROBES.length; i++) {
    const probe = HULL_CONTACT_PROBES[i];
    if (!probe) continue;
    const { wx, wz, pointDepthM } = evalProbeWorld(
      probe,
      positionM.x,
      positionM.z,
      depthM,
      sinH,
      cosH,
      sinP,
      cosP,
      sinR,
      cosR,
    );
    const floorM = getSeabedDepthAt(wx, wz, bathymetry);
    const clearance = floorM - pointDepthM;
    if (clearance < minClearanceM) {
      minClearanceM = clearance;
      deepestX = wx;
      deepestZ = wz;
      deepestFloorM = floorM;
    }
    const penetration = -clearance;
    if (penetration > 0) {
      if (penetration > maxPenetrationM) {
        maxPenetrationM = penetration;
      }
      if (probe.zone === 'bow') bowTouch = true;
      else if (probe.zone === 'stern') sternTouch = true;
      else if (probe.zone === 'keel') keelTouch = true;
      else bilgeTouch = true;
    }
  }

  const GROUNDED_EPS_M = 0.05;
  const restingTouch =
    maxPenetrationM <= 0 &&
    input.wasGrounded &&
    minClearanceM <= GROUNDED_EPS_M &&
    verticalSpeedMps >= -0.02;

  // Not touching the seabed: return clear state (still check proximity for faint prop-wash silt).
  if (maxPenetrationM <= 0 && !restingTouch) {
    let sedimentIntensity = 0;
    let softness = 0;
    if (minClearanceM < cfg.sedimentProximityM && Math.abs(speedMps) > 0.4) {
      sampleSeabedAtToRef(deepestX, deepestZ, bathymetry, SCRATCH_SAMPLE);
      softness = SCRATCH_SAMPLE.softness;
      const prox = 1 - minClearanceM / cfg.sedimentProximityM;
      sedimentIntensity = clamp(prox * prox * (Math.abs(speedMps) / 4) * softness * 0.45, 0, 0.5);
    }
    return {
      depthM,
      speedMps,
      dive: input.dive,
      hullDamage: 0,
      contact: {
        grounded: false,
        zones: [],
        waterDepthM,
        underKeelClearanceM: Math.max(0, minClearanceM),
        impactIntensity: 0,
        sedimentIntensity,
        contactPointM: { x: deepestX, z: deepestZ },
        contactDepthM: deepestFloorM,
        terrainSoftness: softness,
      },
    };
  }

  // Sample terrain normal and softness at the deepest contact point.
  const sample = sampleSeabedAtToRef(deepestX, deepestZ, bathymetry, SCRATCH_SAMPLE);

  // 1. Lift hull out of penetration so no contact point clips through terrain.
  if (maxPenetrationM > 0) {
    depthM = Math.max(0, depthM - maxPenetrationM);
  }
  if (!bowTouch && !sternTouch && !keelTouch && !bilgeTouch) {
    keelTouch = true;
  }

  // 2. Compute closing impact speed (vertical descent + horizontal collision into upslope).
  const vx = Math.sin(headingRad) * speedMps;
  const vz = Math.cos(headingRad) * speedMps;
  // Terrain normal points upward (+ny) and downslope (+nx, +nz), so velocity INTO terrain is -dot(v, n).
  const slopeClosingMps = Math.max(0, -(vx * sample.normalX + vz * sample.normalZ));
  const verticalClosingMps = Math.max(0, verticalSpeedMps);
  const closingSpeedMps = verticalClosingMps + slopeClosingMps;

  // 3. Impact & scraping damage: gentle touchdown produces zero damage.
  let hullDamage = 0;
  let impactIntensity = 0;
  const hardness = 0.65 + 0.75 * sample.rockiness;

  if (closingSpeedMps > cfg.gentleContactMaxSpeedMps) {
    const excess = closingSpeedMps - cfg.gentleContactMaxSpeedMps;
    // Fresh impact applies full impact energy; if already grounded, only strong slope collision hurts.
    const impactScale = input.wasGrounded ? 0.35 : 1.0;
    const rawDamage = excess * excess * cfg.impactDamageCoeff * hardness * impactScale;
    hullDamage += clamp(rawDamage, 0, cfg.maxSingleImpactDamage);
    impactIntensity = clamp(excess / 2.2, 0.12, 1);
  }

  const absSpeed = Math.abs(speedMps);
  if (absSpeed > cfg.scrapeDamageSpeedMps) {
    const scrapeExcess = absSpeed - cfg.scrapeDamageSpeedMps;
    hullDamage += scrapeExcess * cfg.scrapeDamageRatePerS * hardness * dtS;
    impactIntensity = Math.max(impactIntensity, clamp(scrapeExcess / 5, 0.08, 0.45));
  }

  // 4. Zero downward velocity (no bounce, no artificial upward impulse); allow upward liftoff.
  if (verticalSpeedMps > 0) {
    verticalSpeedMps = 0;
  }

  // 5. Bottom friction drag on horizontal motion (heavier on rock/mud when sliding).
  if (absSpeed > 0) {
    const drag = cfg.groundingDragMps2 * (0.8 + 0.4 * sample.rockiness) * dtS;
    speedMps = Math.abs(speedMps) <= drag ? 0 : speedMps - Math.sign(speedMps) * drag;
  }

  // 6. Smoothly settle pitch and roll toward local seabed slope along the hull axes (prevents jitter/clipping).
  const bowSampleX = positionM.x + sinH * 24;
  const bowSampleZ = positionM.z + cosH * 24;
  const sternSampleX = positionM.x - sinH * 24;
  const sternSampleZ = positionM.z - cosH * 24;
  const bowFloor = getSeabedDepthAt(bowSampleX, bowSampleZ, bathymetry);
  const sternFloor = getSeabedDepthAt(sternSampleX, sternSampleZ, bathymetry);
  // Positive pitchDeg = bow down -> bow floor deeper than stern floor gives positive slope pitch.
  const slopePitchDeg = clamp(
    Math.atan2(bowFloor - sternFloor, 48) * RAD_TO_DEG,
    -cfg.maxGroundPitchDeg,
    cfg.maxGroundPitchDeg,
  );

  const stbdSampleX = positionM.x + cosH * 3;
  const stbdSampleZ = positionM.z - sinH * 3;
  const portSampleX = positionM.x - cosH * 3;
  const portSampleZ = positionM.z + sinH * 3;
  const stbdFloor = getSeabedDepthAt(stbdSampleX, stbdSampleZ, bathymetry);
  const portFloor = getSeabedDepthAt(portSampleX, portSampleZ, bathymetry);
  // Positive rollDeg = starboard down -> starboard floor deeper than port floor gives positive roll.
  const slopeRollDeg = clamp(
    Math.atan2(stbdFloor - portFloor, 6) * RAD_TO_DEG,
    -cfg.maxGroundRollDeg,
    cfg.maxGroundRollDeg,
  );

  const alignBlend = 1 - Math.exp(-cfg.slopeAlignRatePerS * dtS);
  // Bow/stern contact resists pitching deeper into the floor immediately without snapping.
  if (bowTouch && pitchDeg > slopePitchDeg) {
    pitchDeg += (slopePitchDeg - pitchDeg) * Math.min(1, alignBlend * 1.6);
    pitchRateDegPerS *= Math.exp(-6 * dtS);
  } else if (sternTouch && pitchDeg < slopePitchDeg) {
    pitchDeg += (slopePitchDeg - pitchDeg) * Math.min(1, alignBlend * 1.6);
    pitchRateDegPerS *= Math.exp(-6 * dtS);
  } else {
    pitchDeg += (slopePitchDeg - pitchDeg) * alignBlend;
    pitchRateDegPerS *= Math.exp(-4 * dtS);
  }
  rollDeg += (slopeRollDeg - rollDeg) * alignBlend;
  rollRateDegPerS *= Math.exp(-4 * dtS);

  // 7. Second pass: re-verify zero penetration after attitude alignment.
  const p2 = pitchDeg * DEG_TO_RAD;
  const r2 = rollDeg * DEG_TO_RAD;
  const sinP2 = Math.sin(p2);
  const cosP2 = Math.cos(p2);
  const sinR2 = Math.sin(r2);
  const cosR2 = Math.cos(r2);
  let residualPenetration = 0;
  for (let i = 0; i < HULL_CONTACT_PROBES.length; i++) {
    const probe = HULL_CONTACT_PROBES[i];
    if (!probe) continue;
    const { wx, wz, pointDepthM } = evalProbeWorld(
      probe,
      positionM.x,
      positionM.z,
      depthM,
      sinH,
      cosH,
      sinP2,
      cosP2,
      sinR2,
      cosR2,
    );
    const pen = pointDepthM - getSeabedDepthAt(wx, wz, bathymetry);
    if (pen > residualPenetration) residualPenetration = pen;
  }
  if (residualPenetration > 0) {
    depthM = Math.max(0, depthM - residualPenetration);
  }

  // 8. Sediment disturbance on soft terrain.
  const motionEnergy = clamp(
    closingSpeedMps * 0.8 + absSpeed * 0.35 + (input.wasGrounded ? 0 : 0.25),
    0,
    1,
  );
  const sedimentIntensity =
    sample.softness > 0.15 ? clamp(motionEnergy * sample.softness, 0, 1) : 0;

  const zones: SeabedContactZone[] = [];
  if (bowTouch) zones.push('bow');
  if (keelTouch) zones.push('keel');
  if (sternTouch) zones.push('stern');
  if (bilgeTouch) zones.push('bilge');

  return {
    depthM,
    speedMps,
    dive: {
      ...input.dive,
      verticalSpeedMps,
      pitchDeg,
      pitchRateDegPerS,
      rollDeg,
      rollRateDegPerS,
    },
    hullDamage,
    contact: {
      grounded: true,
      zones,
      waterDepthM,
      underKeelClearanceM: 0,
      impactIntensity,
      sedimentIntensity,
      contactPointM: { x: deepestX, z: deepestZ },
      contactDepthM: deepestFloorM,
      terrainSoftness: sample.softness,
    },
  };
}
