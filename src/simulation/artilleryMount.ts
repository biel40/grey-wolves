import { DEG_TO_RAD, clamp, moveToward, shortestHeadingDeltaDeg } from './math.ts';

/**
 * Reusable naval artillery mount model (pure TypeScript, deterministic).
 *
 * Models a single articulated naval gun mount (e.g. Type VIIC 8.8 cm SK C/35 deck gun,
 * or future Royal Navy destroyer 4.7-in mounts) with:
 * - Full 9-state lifecycle FSM (`INACTIVE`, `DEPLOYING`, `READY`, `FIRING`, `RELOADING`,
 *   `STOWING`, `UNAVAILABLE`, `DAMAGED`, `DESTROYED`)
 * - Ammunition tracking, reload cycle timing, deploy/stow transitions
 * - Finite traverse & elevation slewing rates with mechanical stops
 * - Structural self-obstruction interlocks (conning tower blind arc, bow deck clearance)
 * - Surface-only operational restrictions for submarine mounts
 * - Exact 3D platform-to-world muzzle transform (matching Babylon YXZ left-handed Euler)
 */

export const ARTILLERY_MOUNT_STATES = [
  'INACTIVE',
  'DEPLOYING',
  'READY',
  'FIRING',
  'RELOADING',
  'STOWING',
  'UNAVAILABLE',
  'DAMAGED',
  'DESTROYED',
] as const;

export type ArtilleryMountStateId = (typeof ARTILLERY_MOUNT_STATES)[number];

/** Why a mount is unavailable or prevented from firing. */
export type ArtilleryBlockReason =
  | 'none'
  | 'submerged'
  | 'diving'
  | 'stowed'
  | 'deploying'
  | 'stowing'
  | 'reloading'
  | 'outOfAmmo'
  | 'obstructed'
  | 'damaged'
  | 'destroyed';

/** Structural self-obstruction sector in mount-local coordinates. */
export interface ObstructionZone {
  /** Minimum absolute relative azimuth (deg from forward), inclusive. */
  readonly minAbsAzimuthDeg: number;
  /** Maximum absolute relative azimuth (deg from forward), inclusive. */
  readonly maxAbsAzimuthDeg: number;
  /** Maximum elevation (deg) obstructed inside this azimuth band (e.g. 90 = all elevations). */
  readonly maxObstructedElevationDeg: number;
}

/** Static physical & tactical specification for one naval gun mount. */
export interface ArtilleryMountConfig {
  readonly id: string;
  readonly caliberMm: number;
  readonly magazine?: { readonly size: number; readonly changeS: number };
  readonly maxFlightS?: number;
  readonly boreHeightM?: number;
  /** Mount traverse pivot in platform-local space (model origin = design waterline), m. */
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  /** Vertical offset from traverse pivot to trunnion (elevation) pivot, m. */
  readonly trunnionHeightM: number;
  /** Barrel muzzle offset forward (+Z) from trunnion pivot, m. */
  readonly barrelLengthM: number;
  /** Rest facing relative to platform forward (+Z), deg. */
  readonly restFacingDeg: number;
  /** Mechanical traverse limits relative to rest facing, deg. */
  readonly minAzimuthDeg: number;
  readonly maxAzimuthDeg: number;
  /** Mechanical elevation limits relative to platform deck plane, deg. */
  readonly minElevationDeg: number;
  readonly maxElevationDeg: number;
  /** Finite traverse & elevation slew speeds, deg/s. */
  readonly trainRateDegPerS: number;
  readonly elevationRateDegPerS: number;
  /** Time to man/unsecure the gun from stowed/inactive state, s. */
  readonly deployDurationS: number;
  /** Time to secure/stow the gun (and seat muzzle tampion), s. */
  readonly stowDurationS: number;
  /** Brief mechanical recoil/firing state interval before reload cycle begins, s. */
  readonly firingStateDurationS: number;
  /** Base reload time between shots, s (scaled up when DAMAGED). */
  readonly reloadDurationS: number;
  /** Reload penalty multiplier while in DAMAGED state. */
  readonly damagedReloadMultiplier: number;
  /** Slew rate multiplier while in DAMAGED state. */
  readonly damagedSlewMultiplier: number;
  /** Condition threshold at or below which mount enters DAMAGED state (0..1). */
  readonly damagedThreshold: number;
  /** Initial / maximum ammunition capacity. */
  readonly maxAmmo: number;
  /** Muzzle velocity of projectile, m/s (8.8 cm SK C/35 ~700 m/s; tuned for light-sim visibility). */
  readonly muzzleVelocityMps: number;
  /** Projectile mass, kg. */
  readonly shellMassKg: number;
  /** Simplified quadratic aerodynamic drag factor (1/m): a_drag = -dragCoeff * |v| * v. */
  readonly dragCoeffPerM: number;
  /** Relative explosive / structural damage power (1.0 = standard 8.8 cm HE shell). */
  readonly shellPower: number;
  /** Whether the mount requires the platform to be surfaced (true for submarine deck guns). */
  readonly surfaceOnly: boolean;
  /** Maximum keel depth (m) at which a surface-only mount remains operable (slightly above draught). */
  readonly maxOperableKeelDepthM: number;
  /** Structural obstruction zones where firing is blocked to prevent self-hits. */
  readonly obstructions: readonly ObstructionZone[];
}

/**
 * Type VIIC 8.8 cm SK C/35 L/45 deck gun configuration.
 * Coordinates match `DECK_GUN_Z` (8.2), `DECK_GUN_TRAVERSE_PIVOT` (y ≈ 1.85) and
 * `DECK_GUN_TRUNNION_HEIGHT` (0.62) in `src/rendering/uboat/fittingsGeometry.ts`
 * (asserted by `tests/unit/uboatGeometry.test.ts`).
 */
export const DEFAULT_DECK_GUN_CONFIG: ArtilleryMountConfig = Object.freeze({
  id: 'deckGun',
  caliberMm: 88,
  localX: 0,
  localY: 1.847,
  localZ: 8.2,
  trunnionHeightM: 0.62,
  barrelLengthM: 2.95,
  restFacingDeg: 0,
  minAzimuthDeg: -150,
  maxAzimuthDeg: 150,
  minElevationDeg: -8,
  maxElevationDeg: 30,
  trainRateDegPerS: 26,
  elevationRateDegPerS: 16,
  deployDurationS: 1.4,
  stowDurationS: 1.1,
  firingStateDurationS: 0.22,
  reloadDurationS: 3.8,
  damagedReloadMultiplier: 1.65,
  damagedSlewMultiplier: 0.55,
  damagedThreshold: 0.55,
  maxAmmo: 120,
  muzzleVelocityMps: 420,
  shellMassKg: 9.0,
  dragCoeffPerM: 0.00018,
  shellPower: 1.0,
  surfaceOnly: true,
  maxOperableKeelDepthM: 5.15,
  obstructions: Object.freeze([
    // Conning tower aft blind sector (tower front is ~5.35 m behind pedestal).
    Object.freeze({
      minAbsAzimuthDeg: 146,
      maxAbsAzimuthDeg: 180,
      maxObstructedElevationDeg: 90,
    }),
    // Forward bow deck clearance dead ahead when depressed below horizontal.
    Object.freeze({
      minAbsAzimuthDeg: 0,
      maxAbsAzimuthDeg: 5.5,
      maxObstructedElevationDeg: -1.2,
    }),
  ]),
});

/** C/30 on the aft platform. Cycle and effectiveness are provisional gameplay settings. */
export const DEFAULT_FLAK_CONFIG = Object.freeze({
  ...DEFAULT_DECK_GUN_CONFIG,
  id: 'flak',
  caliberMm: 20,
  localY: 4.03,
  localZ: -0.78,
  trunnionHeightM: 0.22,
  barrelLengthM: 1.93,
  boreHeightM: 0.05,
  restFacingDeg: 180,
  minAzimuthDeg: -180,
  maxAzimuthDeg: 180,
  minElevationDeg: 0,
  maxElevationDeg: 85,
  trainRateDegPerS: 85,
  elevationRateDegPerS: 62,
  deployDurationS: 0.85,
  stowDurationS: 0.65,
  firingStateDurationS: 0.06,
  reloadDurationS: 0.16,
  magazine: Object.freeze({ size: 20, changeS: 3.5 }),
  maxAmmo: 600,
  muzzleVelocityMps: 830,
  shellMassKg: 0.12,
  dragCoeffPerM: 0.00032,
  shellPower: 0.47,
  maxFlightS: 5,
  obstructions: Object.freeze([
    { minAbsAzimuthDeg: 151, maxAbsAzimuthDeg: 180, maxObstructedElevationDeg: 25 },
    { minAbsAzimuthDeg: 173, maxAbsAzimuthDeg: 180, maxObstructedElevationDeg: 56 },
  ]),
}) satisfies ArtilleryMountConfig;

export function magazineRemaining(mount: ArtilleryMountState, config: ArtilleryMountConfig) {
  const size = config.magazine?.size;
  return size
    ? Math.min(mount.ammoRemaining, size - (mount.shotsFired % size))
    : mount.ammoRemaining;
}

export function mountAzimuth(deg: number, config: ArtilleryMountConfig) {
  return config.maxAzimuthDeg - config.minAzimuthDeg >= 360
    ? shortestHeadingDeltaDeg(0, deg)
    : clamp(deg, config.minAzimuthDeg, config.maxAzimuthDeg);
}

/** Immutable runtime snapshot of an articulated artillery mount. */
export interface ArtilleryMountState {
  readonly id: string;
  readonly state: ArtilleryMountStateId;
  /** Time spent in the current FSM state, s. */
  readonly stateTimeS: number;
  /** Current relative azimuth from rest facing, deg (positive = clockwise / starboard). */
  readonly azimuthDeg: number;
  /** Ordered target relative azimuth, deg. */
  readonly targetAzimuthDeg: number;
  /** Current barrel elevation relative to deck plane, deg (positive = up). */
  readonly elevationDeg: number;
  /** Ordered target barrel elevation, deg. */
  readonly targetElevationDeg: number;
  /** Current ammunition remaining in ready lockers. */
  readonly ammoRemaining: number;
  readonly maxAmmo: number;
  /** Remaining reload countdown, s (0 when loaded). */
  readonly reloadRemainingS: number;
  /** Total duration of the active reload cycle, s. */
  readonly reloadDurationS: number;
  /** Normalized reload progress in [0, 1] (1 = loaded / ready). */
  readonly reloadProgress: number;
  /** Normalized deploy/stow progress in [0, 1] (0 = stowed/tampion on, 1 = fully deployed). */
  readonly deployProgress: number;
  /** Structural condition / health in [0, 1] (1 = intact, 0 = destroyed). */
  readonly condition: number;
  /** Whether the mount is currently requested to be manned/deployed (e.g. player in station). */
  readonly manned: boolean;
  /** True when current barrel alignment intersects own hull/superstructure. */
  readonly obstructed: boolean;
  /** Primary reason firing or operation is currently blocked (`'none'` when clear). */
  readonly blockReason: ArtilleryBlockReason;
  /** Monotonic shot counter for this mount. */
  readonly shotsFired: number;
  /** Simulated timestamp of the last shot fired (null before first shot), s. */
  readonly lastFiredAtS: number | null;
}

/** 3D platform world pose used for exact muzzle transforms (Babylon left-handed YXZ). */
export interface PlatformWorldPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly headingRad: number;
  /** Total hull pitch (dive trim + wave pitch), rad (+ = bow down). */
  readonly pitchRad: number;
  /** Total hull roll (dive heel + wave roll), rad (+ = starboard up). */
  readonly rollRad: number;
}

export interface Vec3Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface MountMuzzleWorld {
  readonly position: Vec3Point;
  readonly direction: Vec3Point;
  readonly worldBearingDeg: number;
  readonly worldElevationDeg: number;
}

export interface MountOperationalEnv {
  /** Whether the platform is currently surfaced and safe to man the deck gun. */
  readonly isSurfaced: boolean;
  /** Whether a dive/submerge manoeuvre is underway or ordered. */
  readonly isDiving: boolean;
  /** Current submarine keel depth, m (0 for surface ships). */
  readonly keelDepthM: number;
}

export interface MountStepInput {
  readonly mount: ArtilleryMountState;
  readonly env: MountOperationalEnv;
  readonly dtS: number;
  readonly timeS: number;
  /** True if a fire order was issued this tick. */
  readonly fireRequested: boolean;
  /** Optional incremental or absolute aim update already applied before step. */
  readonly config?: ArtilleryMountConfig;
}

export interface MountStepResult {
  readonly mount: ArtilleryMountState;
  /** True if a projectile should be spawned on this tick. */
  readonly fired: boolean;
  /** True if a fire request was rejected (for dry-click / HUD feedback). */
  readonly fireRejected: boolean;
  /** True on the tick a reload cycle begins (for breech-open audio cue). */
  readonly reloadStarted: boolean;
  /** True on the tick a reload cycle completes (for breech-lock ready cue). */
  readonly reloadCompleted: boolean;
  /** True on the tick deployment begins. */
  readonly deployStarted: boolean;
}

// ---------------------------------------------------------------------------------------------

export function createArtilleryMount(
  config: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
  overrides?: { readonly ammoRemaining?: number; readonly condition?: number },
): ArtilleryMountState {
  const maxAmmo = Math.max(0, Math.round(config.maxAmmo));
  const ammoRemaining = clamp(Math.round(overrides?.ammoRemaining ?? maxAmmo), 0, maxAmmo);
  const condition = clamp(overrides?.condition ?? 1, 0, 1);
  const state: ArtilleryMountStateId = condition <= 0 ? 'DESTROYED' : 'INACTIVE';
  return Object.freeze({
    id: config.id,
    state,
    stateTimeS: 0,
    azimuthDeg: 0,
    targetAzimuthDeg: 0,
    elevationDeg: 0,
    targetElevationDeg: 0,
    ammoRemaining,
    maxAmmo,
    reloadRemainingS: 0,
    reloadDurationS: config.reloadDurationS,
    reloadProgress: ammoRemaining > 0 ? 1 : 0,
    deployProgress: 0,
    condition,
    manned: false,
    obstructed: false,
    blockReason: condition <= 0 ? 'destroyed' : 'stowed',
    shotsFired: 0,
    lastFiredAtS: null,
  });
}

/** True when the gun's current relative azimuth & elevation would strike own structure. */
export function isMountObstructed(
  azimuthDeg: number,
  elevationDeg: number,
  config: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
): boolean {
  const absAz = Math.abs(mountAzimuth(azimuthDeg, config));
  for (let i = 0; i < config.obstructions.length; i++) {
    const z = config.obstructions[i];
    if (!z) continue;
    if (
      absAz >= z.minAbsAzimuthDeg &&
      absAz <= z.maxAbsAzimuthDeg &&
      elevationDeg <= z.maxObstructedElevationDeg
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks platform-level operability (surface-only restriction & keel depth).
 * Centralized in simulation so HUD, station access and firing all share one source of truth.
 */
export function evaluateMountOperability(
  mount: ArtilleryMountState,
  env: MountOperationalEnv,
  config: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
): ArtilleryBlockReason {
  if (mount.condition <= 0 || mount.state === 'DESTROYED') return 'destroyed';
  if (config.surfaceOnly) {
    if (env.isDiving) return 'diving';
    if (!env.isSurfaced || env.keelDepthM > config.maxOperableKeelDepthM) return 'submerged';
  }
  return 'none';
}

/** True when the Deck Gun station may be entered or remained in. */
export function canManArtilleryMount(
  mount: ArtilleryMountState,
  env: MountOperationalEnv,
  config: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
): boolean {
  return evaluateMountOperability(mount, env, config) === 'none';
}

/** Updates target azimuth & elevation (clamped to mechanical mount limits). */
export function setMountAim(
  mount: ArtilleryMountState,
  targetAzimuthDeg: number,
  targetElevationDeg: number,
  config: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
): ArtilleryMountState {
  if (!Number.isFinite(targetAzimuthDeg) || !Number.isFinite(targetElevationDeg)) return mount;
  const az = mountAzimuth(targetAzimuthDeg, config);
  const el = clamp(targetElevationDeg, config.minElevationDeg, config.maxElevationDeg);
  if (az === mount.targetAzimuthDeg && el === mount.targetElevationDeg) return mount;
  return Object.freeze({ ...mount, targetAzimuthDeg: az, targetElevationDeg: el });
}

/** Orders the mount to be manned (deploy) or vacated (stow). */
export function setMountManned(mount: ArtilleryMountState, manned: boolean): ArtilleryMountState {
  if (mount.manned === manned) return mount;
  return Object.freeze({ ...mount, manned });
}

/** Applies external damage (e.g. enemy shell hit) to the mount's condition in [0, 1]. */
export function applyMountDamage(
  mount: ArtilleryMountState,
  damageFraction: number,
  config: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
): ArtilleryMountState {
  if (!Number.isFinite(damageFraction) || damageFraction <= 0 || mount.condition <= 0) {
    return mount;
  }
  const condition = clamp(mount.condition - damageFraction, 0, 1);
  if (condition <= 0) {
    return Object.freeze({
      ...mount,
      condition: 0,
      state: 'DESTROYED',
      stateTimeS: 0,
      manned: false,
      blockReason: 'destroyed',
    });
  }
  const damaged = condition <= config.damagedThreshold;
  const state: ArtilleryMountStateId =
    damaged && (mount.state === 'READY' || mount.state === 'DAMAGED') ? 'DAMAGED' : mount.state;
  return Object.freeze({
    ...mount,
    condition,
    state,
  });
}

/** Advances the mount FSM, slewing, deployment, firing and reload timers by `dtS`. */
export function stepArtilleryMount(input: MountStepInput): MountStepResult {
  const cfg = input.config ?? DEFAULT_DECK_GUN_CONFIG;
  const prev = input.mount;
  const dt = Math.max(0, input.dtS);

  let state: ArtilleryMountStateId = prev.state;
  let stateTimeS = prev.stateTimeS + dt;
  let azimuthDeg = prev.azimuthDeg;
  let targetAzimuthDeg = prev.targetAzimuthDeg;
  if (cfg.maxAzimuthDeg - cfg.minAzimuthDeg >= 360 && prev.manned) {
    azimuthDeg = targetAzimuthDeg - shortestHeadingDeltaDeg(azimuthDeg, targetAzimuthDeg);
  }
  let elevationDeg = prev.elevationDeg;
  let targetElevationDeg = prev.targetElevationDeg;
  let ammoRemaining = prev.ammoRemaining;
  let reloadRemainingS = prev.reloadRemainingS;
  let reloadDurationS = prev.reloadDurationS;
  let deployProgress = prev.deployProgress;
  let manned = prev.manned;
  let shotsFired = prev.shotsFired;
  let lastFiredAtS = prev.lastFiredAtS;

  let fired = false;
  let fireRejected = false;
  let reloadStarted = false;
  let reloadCompleted = false;
  let deployStarted = false;

  const setState = (next: ArtilleryMountStateId): void => {
    if (state !== next) {
      state = next;
      stateTimeS = 0;
    }
  };

  // 1. Permanent destroyed state.
  if (prev.condition <= 0 || state === 'DESTROYED') {
    state = 'DESTROYED';
    manned = false;
    fireRejected = input.fireRequested;
    return {
      mount: Object.freeze({
        ...prev,
        state: 'DESTROYED',
        stateTimeS,
        manned: false,
        obstructed: isMountObstructed(azimuthDeg, elevationDeg, cfg),
        blockReason: 'destroyed',
      }),
      fired: false,
      fireRejected,
      reloadStarted: false,
      reloadCompleted: false,
      deployStarted: false,
    };
  }

  // 2. Check surface-only / operational availability.
  const opBlock = evaluateMountOperability(prev, input.env, cfg);
  if (opBlock !== 'none') azimuthDeg = prev.azimuthDeg;
  const operable = opBlock === 'none';
  const isDamaged = prev.condition <= cfg.damagedThreshold;
  const slewMult = isDamaged ? cfg.damagedSlewMultiplier : 1;
  const reloadScale = isDamaged ? cfg.damagedReloadMultiplier : 1;
  const activeReloadDuration = cfg.reloadDurationS * reloadScale;

  if (!operable) {
    // Diving or submerged: force crew off deck gun and stow back toward centerline.
    manned = false;
    targetAzimuthDeg = 0;
    targetElevationDeg = 0;
    if (deployProgress > 0) {
      deployProgress = moveToward(deployProgress, 0, dt / Math.max(0.05, cfg.stowDurationS));
      azimuthDeg = moveToward(azimuthDeg, 0, cfg.trainRateDegPerS * slewMult * dt);
      elevationDeg = moveToward(elevationDeg, 0, cfg.elevationRateDegPerS * slewMult * dt);
      setState(deployProgress > 0 ? 'STOWING' : 'UNAVAILABLE');
    } else {
      azimuthDeg = moveToward(azimuthDeg, 0, cfg.trainRateDegPerS * slewMult * dt);
      elevationDeg = moveToward(elevationDeg, 0, cfg.elevationRateDegPerS * slewMult * dt);
      setState('UNAVAILABLE');
    }
    fireRejected = input.fireRequested;
  } else {
    // Platform is surfaced and mount is intact/damaged (operable).
    if (state === 'UNAVAILABLE') {
      setState('INACTIVE');
    }

    // Handle deploy / stow transitions.
    if (manned) {
      if (state === 'INACTIVE' || state === 'STOWING') {
        setState('DEPLOYING');
        deployStarted = true;
      }
    } else {
      if (
        state === 'DEPLOYING' ||
        state === 'READY' ||
        state === 'DAMAGED' ||
        state === 'RELOADING' ||
        state === 'FIRING'
      ) {
        // Finish firing interval before stowing; otherwise begin stowing toward rest.
        if (state !== 'FIRING') {
          setState('STOWING');
        }
      }
    }

    // Advance state machine.
    if (state === 'DEPLOYING') {
      deployProgress = moveToward(deployProgress, 1, dt / Math.max(0.05, cfg.deployDurationS));
      azimuthDeg = moveToward(azimuthDeg, targetAzimuthDeg, cfg.trainRateDegPerS * slewMult * dt);
      elevationDeg = moveToward(
        elevationDeg,
        targetElevationDeg,
        cfg.elevationRateDegPerS * slewMult * dt,
      );
      if (deployProgress >= 1) {
        if (reloadRemainingS > 0 && ammoRemaining > 0) {
          setState('RELOADING');
        } else {
          setState(isDamaged ? 'DAMAGED' : 'READY');
        }
      }
      if (input.fireRequested) fireRejected = true;
    } else if (state === 'STOWING') {
      deployProgress = moveToward(deployProgress, 0, dt / Math.max(0.05, cfg.stowDurationS));
      azimuthDeg = moveToward(azimuthDeg, 0, cfg.trainRateDegPerS * slewMult * dt);
      elevationDeg = moveToward(elevationDeg, 0, cfg.elevationRateDegPerS * slewMult * dt);
      // Pause reload while unmanned/stowing? Keep remaining reload timer frozen until re-manned.
      if (deployProgress <= 0 && Math.abs(azimuthDeg) < 0.01 && Math.abs(elevationDeg) < 0.01) {
        azimuthDeg = 0;
        elevationDeg = 0;
        setState('INACTIVE');
      }
      if (input.fireRequested) fireRejected = true;
    } else if (state === 'INACTIVE') {
      deployProgress = 0;
      if (input.fireRequested) fireRejected = true;
    } else if (state === 'FIRING') {
      azimuthDeg = moveToward(azimuthDeg, targetAzimuthDeg, cfg.trainRateDegPerS * slewMult * dt);
      elevationDeg = moveToward(
        elevationDeg,
        targetElevationDeg,
        cfg.elevationRateDegPerS * slewMult * dt,
      );
      if (input.fireRequested) fireRejected = true;
      if (stateTimeS >= cfg.firingStateDurationS) {
        if (!manned) {
          setState('STOWING');
        } else if (ammoRemaining > 0) {
          reloadRemainingS = reloadDurationS;
          reloadStarted = true;
          setState('RELOADING');
        } else {
          setState(isDamaged ? 'DAMAGED' : 'READY');
        }
      }
    } else if (state === 'RELOADING') {
      azimuthDeg = moveToward(azimuthDeg, targetAzimuthDeg, cfg.trainRateDegPerS * slewMult * dt);
      elevationDeg = moveToward(
        elevationDeg,
        targetElevationDeg,
        cfg.elevationRateDegPerS * slewMult * dt,
      );
      if (input.fireRequested) fireRejected = true;
      if (ammoRemaining <= 0) {
        reloadRemainingS = 0;
        setState(isDamaged ? 'DAMAGED' : 'READY');
      } else {
        reloadRemainingS = Math.max(0, reloadRemainingS - dt);
        if (reloadRemainingS <= 0) {
          reloadCompleted = true;
          setState(isDamaged ? 'DAMAGED' : 'READY');
        }
      }
    } else if (state === 'READY' || state === 'DAMAGED') {
      if (isDamaged && state === 'READY') setState('DAMAGED');
      azimuthDeg = moveToward(azimuthDeg, targetAzimuthDeg, cfg.trainRateDegPerS * slewMult * dt);
      elevationDeg = moveToward(
        elevationDeg,
        targetElevationDeg,
        cfg.elevationRateDegPerS * slewMult * dt,
      );
      const obstructedNow = isMountObstructed(azimuthDeg, elevationDeg, cfg);
      if (input.fireRequested) {
        if (ammoRemaining > 0 && !obstructedNow && reloadRemainingS <= 0) {
          ammoRemaining--;
          shotsFired++;
          lastFiredAtS = input.timeS;
          reloadDurationS =
            cfg.magazine && shotsFired % cfg.magazine.size === 0
              ? cfg.magazine.changeS * reloadScale
              : activeReloadDuration;
          reloadRemainingS = ammoRemaining > 0 ? reloadDurationS : 0;
          fired = true;
          setState('FIRING');
        } else {
          fireRejected = true;
        }
      }
    }
  }

  azimuthDeg = mountAzimuth(azimuthDeg, cfg);
  const obstructed = isMountObstructed(azimuthDeg, elevationDeg, cfg);

  // Determine canonical block reason for HUD & crew reports.
  let blockReason: ArtilleryBlockReason = 'none';
  if (!operable) {
    blockReason = opBlock;
  } else if (state === 'INACTIVE') {
    blockReason = 'stowed';
  } else if (state === 'DEPLOYING') {
    blockReason = 'deploying';
  } else if (state === 'STOWING') {
    blockReason = 'stowing';
  } else if (state === 'FIRING' || state === 'RELOADING') {
    blockReason = 'reloading';
  } else if (ammoRemaining <= 0) {
    blockReason = 'outOfAmmo';
  } else if (obstructed) {
    blockReason = 'obstructed';
  }

  const reloadProgress =
    ammoRemaining <= 0
      ? 0
      : state === 'FIRING'
        ? 0
        : reloadRemainingS <= 0
          ? 1
          : clamp(1 - reloadRemainingS / Math.max(0.05, reloadDurationS), 0, 1);

  return {
    mount: Object.freeze({
      id: prev.id,
      state,
      stateTimeS,
      azimuthDeg,
      targetAzimuthDeg,
      elevationDeg,
      targetElevationDeg,
      ammoRemaining,
      maxAmmo: prev.maxAmmo,
      reloadRemainingS,
      reloadDurationS,
      reloadProgress,
      deployProgress,
      condition: prev.condition,
      manned,
      obstructed,
      blockReason,
      shotsFired,
      lastFiredAtS,
    }),
    fired,
    fireRejected,
    reloadStarted,
    reloadCompleted,
    deployStarted,
  };
}

// ---------------------------------------------------------------------------------------------
// Exact 3D platform-to-world transform (matching Babylon YXZ left-handed Euler)
// ---------------------------------------------------------------------------------------------

/**
 * Rotates local vector `(lx, ly, lz)` by Babylon left-handed Euler `R = Ry(ry) * Rx(rx) * Rz(rz)`.
 * Allocation-free helper writing into `out`.
 */
export function rotateYXZToRef(
  lx: number,
  ly: number,
  lz: number,
  rx: number,
  ry: number,
  rz: number,
  out: { x: number; y: number; z: number },
): void {
  // 1. Rz(rz): positive rz lifts +X toward +Y
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const x1 = lx * cz - ly * sz;
  const y1 = lx * sz + ly * cz;
  const z1 = lz;

  // 2. Rx(rx): positive rx pitches +Z toward -Y
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const x2 = x1;
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;

  // 3. Ry(ry): positive ry turns +Z toward +X
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  out.x = x2 * cy + z2 * sy;
  out.y = y2;
  out.z = -x2 * sy + z2 * cy;
}

const TMP_POS = { x: 0, y: 0, z: 0 };
const TMP_DIR = { x: 0, y: 0, z: 0 };

/**
 * Computes the exact 3D world muzzle position and unit firing direction of an articulated
 * mount riding a pitching, rolling, heaving platform (e.g. Type VIIC on ocean waves).
 *
 * Hierarchy matches the 3D scene graph identically:
 *   Platform(pos, Ry(heading) * Rx(pitch) * Rz(roll))
 *     -> Traverse(localX, localY, localZ, Ry(restFacing + azimuth))
 *       -> Elevation(0, trunnionHeightM, 0, Rx(-elevation))
 *         -> Muzzle(0, 0, barrelLengthM), BoreDir(0, 0, 1)
 */
export function computeMountMuzzleWorld(
  platform: PlatformWorldPose,
  azimuthDeg: number,
  elevationDeg: number,
  config: ArtilleryMountConfig = DEFAULT_DECK_GUN_CONFIG,
): MountMuzzleWorld {
  const trainRad = (config.restFacingDeg + azimuthDeg) * DEG_TO_RAD;
  const elevRad = elevationDeg * DEG_TO_RAD;
  const cosE = Math.cos(elevRad);
  const sinE = Math.sin(elevRad);
  const sinT = Math.sin(trainRad);
  const cosT = Math.cos(trainRad);

  // Bore unit direction in platform-local space (elevated upward -> +Y, trained clockwise -> +X).
  const dirLocalX = sinT * cosE;
  const dirLocalY = sinE;
  const dirLocalZ = cosT * cosE;

  // Muzzle point in platform-local space.
  const rise = config.boreHeightM ?? 0;
  const muzLocalX = config.localX + dirLocalX * config.barrelLengthM - sinT * sinE * rise;
  const muzLocalY =
    config.localY + config.trunnionHeightM + dirLocalY * config.barrelLengthM + cosE * rise;
  const muzLocalZ = config.localZ + dirLocalZ * config.barrelLengthM - cosT * sinE * rise;

  rotateYXZToRef(
    muzLocalX,
    muzLocalY,
    muzLocalZ,
    platform.pitchRad,
    platform.headingRad,
    platform.rollRad,
    TMP_POS,
  );
  rotateYXZToRef(
    dirLocalX,
    dirLocalY,
    dirLocalZ,
    platform.pitchRad,
    platform.headingRad,
    platform.rollRad,
    TMP_DIR,
  );

  const len = Math.hypot(TMP_DIR.x, TMP_DIR.y, TMP_DIR.z) || 1;
  const dx = TMP_DIR.x / len;
  const dy = TMP_DIR.y / len;
  const dz = TMP_DIR.z / len;

  const worldBearingDeg = ((Math.atan2(dx, dz) * 180) / Math.PI + 360) % 360;
  const worldElevationDeg = (Math.asin(clamp(dy, -1, 1)) * 180) / Math.PI;

  return {
    position: Object.freeze({
      x: platform.x + TMP_POS.x,
      y: platform.y + TMP_POS.y,
      z: platform.z + TMP_POS.z,
    }),
    direction: Object.freeze({ x: dx, y: dy, z: dz }),
    worldBearingDeg,
    worldElevationDeg,
  };
}
