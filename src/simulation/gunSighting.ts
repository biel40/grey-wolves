import {
  computeMountMuzzleWorld,
  DEFAULT_DECK_GUN_CONFIG,
  type ArtilleryMountConfig,
  type Vec3Point,
} from './artilleryMount.ts';
import {
  DEFAULT_PROJECTILE_CONFIG,
  flatFireSuperelevationDeg,
  stepBallisticProjectiles,
  type BallisticProjectileConfig,
  type ProjectileImpact,
} from './artilleryProjectiles.ts';
import { DEG_TO_RAD, RAD_TO_DEG } from './math.ts';
import { createDeckGunShell, submarinePlatformPose } from './navalArtillery.ts';
import type { NavalShipState, SubmarineState } from './types.ts';
import { DEFAULT_WAVE_COMPONENTS, type WaveComponent } from './waves.ts';

/**
 * What the deck gun sight can tell the gunner: how far away the thing under the crosshair is, and
 * where a shell fired right now would fall. Read-only: nothing here steers the gun or a shell.
 */

export interface GunSightingConfig {
  /** Furthest open water that can be ranged, m. Beyond it the line of sight only grazes the sea. */
  readonly maxSeaRangeM: number;
  /** Furthest vessel that can be ranged in clear air, m. */
  readonly maxVesselRangeM: number;
  /** Air transmittance below which a vessel is lost in the haze, 0..1. */
  readonly minTransmittance: number;
  /**
   * How far above a vessel's waterline the crosshair may be and still range it, deg. Laying a range
   * mark on the target raises the crosshair well above it, and the reading must survive that.
   */
  readonly vesselHoldAboveDeg: number;
  /** Tolerance below the waterline before the reading passes to the water in front, deg. */
  readonly vesselHoldBelowDeg: number;
  /** Lines of sight flatter than this and past `maxSeaRangeM` read as the horizon, deg. */
  readonly horizonBandDeg: number;
}

export const DEFAULT_GUN_SIGHTING_CONFIG: GunSightingConfig = Object.freeze({
  maxSeaRangeM: 3000,
  maxVesselRangeM: 8000,
  minTransmittance: 0.1,
  vesselHoldAboveDeg: 12,
  vesselHoldBelowDeg: 0.3,
  horizonBandDeg: 1.5,
});

export type SightReference = 'vessel' | 'sea' | 'horizon' | 'none';

/** Reused result of `estimateSightRange`; `rangeM` is NaN when there is nothing to range. */
export interface SightRangeEstimate {
  reference: SightReference;
  rangeM: number;
  targetId: string | null;
}

/** Furthest range (m) at which a vessel can still be made out through the haze. */
export function vesselSightLimitM(
  fogDensityAir: number,
  config: GunSightingConfig = DEFAULT_GUN_SIGHTING_CONFIG,
): number {
  if (!(fogDensityAir > 0)) return config.maxVesselRangeM;
  return Math.min(config.maxVesselRangeM, -Math.log(config.minTransmittance) / fogDensityAir);
}

/**
 * Horizontal distance (m) from `(eyeX, eyeZ)` along the unit bearing `(ux, uz)` to a ship's
 * waterline rectangle, or NaN when the bearing misses it.
 */
function bearingRangeToShipM(
  eyeX: number,
  eyeZ: number,
  ux: number,
  uz: number,
  ship: NavalShipState,
): number {
  const h = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(h);
  const cosH = Math.cos(h);
  const rx = eyeX - ship.positionM.x;
  const rz = eyeZ - ship.positionM.z;
  // Ship-local frame: x to starboard, z towards the bow.
  const ox = rx * cosH - rz * sinH;
  const oz = rx * sinH + rz * cosH;
  const dx = ux * cosH - uz * sinH;
  const dz = ux * sinH + uz * cosH;
  let near = Number.NEGATIVE_INFINITY;
  let far = Number.POSITIVE_INFINITY;
  for (let axis = 0; axis < 2; axis++) {
    const o = axis === 0 ? ox : oz;
    const d = axis === 0 ? dx : dz;
    const half = axis === 0 ? ship.hull.halfBeamM : ship.hull.halfLengthM;
    if (Math.abs(d) < 1e-9) {
      if (Math.abs(o) > half) return Number.NaN;
      continue;
    }
    const a = (-half - o) / d;
    const b = (half - o) / d;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far && near > 0 ? near : Number.NaN;
}

/**
 * Ranges whatever lies under the crosshair. `slope` is the rise of the line of sight per metre of
 * horizontal travel. The sea is taken as its mean level: waves would only make the reading jump.
 */
export function estimateSightRange(
  eye: Vec3Point,
  bearingX: number,
  bearingZ: number,
  slope: number,
  ships: readonly NavalShipState[],
  vesselLimitM: number,
  out: SightRangeEstimate,
  config: GunSightingConfig = DEFAULT_GUN_SIGHTING_CONFIG,
): void {
  out.reference = 'none';
  out.rangeM = Number.NaN;
  out.targetId = null;
  const len = Math.hypot(bearingX, bearingZ);
  if (!(len > 1e-6) || !Number.isFinite(slope)) return;
  const ux = bearingX / len;
  const uz = bearingZ / len;
  const eyeHeightM = Math.max(0, eye.y);
  const elevationDeg = Math.atan(slope) * RAD_TO_DEG;

  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    if (!ship || ship.damageState === 'sunk') continue;
    const range = bearingRangeToShipM(eye.x, eye.z, ux, uz, ship);
    if (!(range < best) || range > vesselLimitM) continue;
    const waterlineDeg = -Math.atan2(eyeHeightM, range) * RAD_TO_DEG;
    if (elevationDeg < waterlineDeg - config.vesselHoldBelowDeg) continue;
    if (elevationDeg > waterlineDeg + config.vesselHoldAboveDeg) continue;
    best = range;
    out.targetId = ship.id;
  }
  if (out.targetId !== null) {
    out.reference = 'vessel';
    out.rangeM = best;
    return;
  }

  const seaRange = slope < 0 ? eyeHeightM / -slope : Number.POSITIVE_INFINITY;
  if (seaRange <= config.maxSeaRangeM) {
    out.reference = 'sea';
    out.rangeM = seaRange;
  } else if (Math.abs(elevationDeg) <= config.horizonBandDeg) {
    out.reference = 'horizon';
  }
}

/**
 * Flies a shell from the gun's present lay through the real projectile step and returns where it
 * lands, or null when the gun is missing or the shell outlives its flight time. Ships are taken
 * where they are now, so a moving target still has to be led.
 */
export function predictDeckGunImpact(
  sub: SubmarineState,
  ships: readonly NavalShipState[],
  timeS: number,
  surfacedDraughtM: number,
  gunConfig: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
  projectileConfig: BallisticProjectileConfig = DEFAULT_PROJECTILE_CONFIG,
  waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
): ProjectileImpact | null {
  const gun = sub.deckGun;
  if (!gun) return null;
  const muzzle = computeMountMuzzleWorld(
    submarinePlatformPose(sub, surfacedDraughtM),
    gun.azimuthDeg,
    gun.elevationDeg,
    gunConfig,
  );
  const shell = createDeckGunShell(sub, muzzle, 0, timeS, gunConfig, projectileConfig);
  const flight = stepBallisticProjectiles(
    [shell],
    ships,
    sub,
    timeS,
    projectileConfig.maxFlightS,
    projectileConfig,
    waves,
  );
  return flight.impacts[0] ?? null;
}

/** Superelevation (deg) by range, tabulated once so the sight can look it up every frame. */
export class SuperelevationTable {
  readonly #stepM: number;
  readonly #degs: readonly number[];

  constructor(gunConfig: ArtilleryMountConfig, maxRangeM: number, stepM = 250) {
    this.#stepM = stepM;
    const degs = [0];
    for (let range = stepM; range <= maxRangeM; range += stepM) {
      const deg = flatFireSuperelevationDeg(
        range,
        gunConfig.muzzleVelocityMps,
        gunConfig.dragCoeffPerM,
      );
      if (!Number.isFinite(deg)) break;
      degs.push(deg);
    }
    this.#degs = degs;
  }

  /** Interpolated superelevation, or NaN outside the table. */
  at(rangeM: number): number {
    const f = rangeM / this.#stepM;
    const i = Math.floor(f);
    const a = this.#degs[i];
    if (a === undefined || !(rangeM >= 0)) return Number.NaN;
    const b = this.#degs[i + 1];
    if (b === undefined) return f === i ? a : Number.NaN;
    return a + (b - a) * (f - i);
  }
}
