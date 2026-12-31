import { createBoatHarm, NO_BOATS, type Boat, type BoatHarm } from './boats.ts';
import { getSeabedDepthAt, type BathymetryConfig } from './bathymetry.ts';
import {
  DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
  type SubmarineCombatDamageConfig,
} from './config.ts';
import { DEG_TO_RAD, clamp } from './math.ts';
import { DEFAULT_DEPTH_CHARGE_CONFIG, type DepthChargeConfig } from './navalAiConfig.ts';
import { structuralWeaponLost } from './shipStructure.ts';
import {
  applySubmarineDepthChargeBlast,
  type SubmarineCombatDamageState,
  type SubmarineSubsystemId,
} from './submarineDamage.ts';
import { TARGET_SUBMARINE_ENTITY_ID, type WeaponFireBlockReason } from './targetingSystem.ts';
import type { NavalShipState, SubmarineState, Vec2 } from './types.ts';
import { getVesselClassConfig, type DepthChargeLayout } from './vesselClasses.ts';

/**
 * Deterministic Depth Charge anti-submarine weapon entity system (pure TypeScript).
 *
 * Each depth charge is an independent world entity with its own lifecycle:
 *   `DEPLOYED` (airborne off stern rails / K-gun throwers)
 *   -> `SUBMERGED` (splashed into the sea, decelerating horizontally, sinking)
 *   -> `ACTIVE` (hydrostatic pistol armed past `armingDepthM`, sinking toward preset depth)
 *   -> `DETONATED` (detonated at trigger depth or seabed, emitting shockwave & blast damage)
 *   -> `REMOVED` (cleanly purged from active entities)
 *
 * Connects directly to each warship's independent `TargetingSystem` — escorts only drop
 * patterns over validated submerged hostile tracks (`recommendedWeapon === 'depthCharges'`)
 * and never teleport charges to raw player coordinates.
 */

export const DEPTH_CHARGE_LIFECYCLE_STATES = [
  'DEPLOYED',
  'SUBMERGED',
  'ACTIVE',
  'DETONATED',
  'REMOVED',
] as const;

export type DepthChargeLifecycleState = (typeof DEPTH_CHARGE_LIFECYCLE_STATES)[number];

export type DepthChargeLaunchMode = 'sternRail' | 'throwerPort' | 'throwerStarboard' | 'aircraft';

export type DepthChargeRackStatus = 'READY' | 'DROPPING' | 'RELOADING' | 'EMPTY' | 'DISABLED';

export interface ShipDepthChargeRackState {
  readonly shipId: string;
  readonly spawnGeneration: number;
  readonly status: DepthChargeRackStatus;
  readonly ammoRemaining: number;
  readonly maxAmmo: number;
  /** Remaining charges to release in the current active attack-run stick. */
  readonly patternRemaining: number;
  readonly nextDropS: number;
  readonly salvoCooldownS: number;
  readonly activePresetDepthM: number;
  readonly totalDropped: number;
  readonly lastDropAtS: number | null;
  /** Diagnostic explanation when the rack cannot drop this tick. */
  readonly fireBlockReason: WeaponFireBlockReason;
}

export interface DepthChargeVelocity {
  readonly x: number;
  /** Positive = downward (increasing depthM), m/s. */
  readonly y: number;
  readonly z: number;
}

export interface DepthChargeState {
  readonly id: number;
  readonly shipId: string;
  readonly state: DepthChargeLifecycleState;
  readonly launchMode: DepthChargeLaunchMode;
  readonly positionM: Vec2;
  /**
   * Depth below mean sea level (positive downward, negative while airborne above water in `DEPLOYED`), m.
   */
  readonly depthM: number;
  readonly velocityMps: DepthChargeVelocity;
  /** Hydrostatic detonation depth setting, m. */
  readonly triggerDepthM: number;
  readonly sinkRateMps: number;
  readonly armingDepthM: number;
  /** Configurable fictional gameplay detonation intensity scalar (default 1.0). */
  readonly intensity?: number;
  /** Simulated time of water surface entry (undefined while still airborne). */
  readonly waterEntryAtS?: number;
  readonly droppedAtS: number;
  readonly ageS: number;
  readonly detonatedAtS?: number;
  /** Monotonic guard preventing duplicate blast damage application for the same charge. */
  readonly damageApplied?: boolean;
}

/** Continuous radial outcome of a depth-charge detonation relative to the submarine. */
export interface DepthChargeRadialEvaluation {
  readonly distance3DM: number;
  readonly intensity: number;
  /** Continuous structural pressure-hull integrity damage in [0, maxHullDamage * 1.6]. */
  readonly structuralDamage: number;
  /** Continuous subsystem/component concussion shock in [0, 1]. */
  readonly componentShock: number;
  /** Physical hull impulse factor in [0, 1] (vibration, damped roll/pitch/heave). */
  readonly physicalImpulse: number;
  /** Audiovisual perception intensity in [0, 1] (audible boom/rattle even at zero damage). */
  readonly audiovisualIntensity: number;
}

export interface DepthChargeBlastImpulse {
  readonly physicalImpulse: number;
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
}

export type DepthChargeEventKind = 'drop' | 'waterEntry' | 'detonation';

export interface DepthChargeEvent {
  readonly id: number;
  readonly kind: DepthChargeEventKind;
  readonly timeS: number;
  readonly shipId: string;
  readonly chargeId: number;
  readonly positionM: Vec2;
  readonly depthM: number;
  readonly launchMode?: DepthChargeLaunchMode;
  /** Fictional gameplay blast intensity scalar for VFX/audio scaling. */
  readonly intensity?: number;
  /** 3D distance from detonation origin to the submarine at detonation time, m. */
  readonly distanceToSubM?: number;
  /** Hull integrity damage inflicted on the submarine (detonation only, > 0 when within structural curve). */
  readonly damage?: number;
  /** Normalized 3D concussion shock factor on the submarine in (0, 1] (detonation only). */
  readonly shockFactor?: number;
  /** Normalized physical hull impulse in (0, 1] (detonation only). */
  readonly physicalImpulse?: number;
  /** Normalized audiovisual shock intensity in (0, 1] (detonation only). */
  readonly audiovisualIntensity?: number;
  readonly affectedSubsystems?: readonly SubmarineSubsystemId[];
}

export interface DepthChargeStepInput {
  readonly racks: readonly ShipDepthChargeRackState[];
  readonly charges: readonly DepthChargeState[];
  readonly events: readonly DepthChargeEvent[];
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly allies?: readonly Boat[];
  readonly bathymetry: BathymetryConfig;
  readonly timeS: number;
  readonly dtS: number;
  readonly nextChargeId: number;
  readonly nextEventId: number;
  readonly damageConfig?: SubmarineCombatDamageConfig;
}

export interface DepthChargeStepResult {
  readonly racks: readonly ShipDepthChargeRackState[];
  readonly charges: readonly DepthChargeState[];
  readonly events: readonly DepthChargeEvent[];
  readonly submarineDamage: number;
  readonly submarineFloodingAdded: number;
  readonly submarineStressAdded: number;
  readonly submarineCombatDamage: SubmarineCombatDamageState | undefined;
  /** Accumulated physical blast impulses on the submarine this tick (for damped navigation disturbance). */
  readonly submarineBlastImpulses: readonly DepthChargeBlastImpulse[];
  readonly alliedHarm: ReadonlyMap<string, BoatHarm>;
  /** Ships that completed an attack-run stick this tick (signals AI reevaluation). */
  readonly stickCompletedShipIds: readonly string[];
  readonly nextChargeId: number;
  readonly nextEventId: number;
}

const GRAVITY_MPS2 = 9.81;

/** Smooth C1 radial falloff: 1 at d = 0, monotonically decreasing, smoothly 0 at d >= outerRadiusM. */
function smoothRadialFalloff(
  distM: number,
  halfRadiusM: number,
  outerRadiusM: number,
  exponent: number,
): number {
  if (distM >= outerRadiusM || outerRadiusM <= 0) return 0;
  if (distM <= 0) return 1;
  const h = Math.max(1, halfRadiusM);
  const ratio = distM / h;
  const base = 1 / (1 + Math.pow(ratio, Math.max(0.5, exponent)));
  // Smooth Hermite taper near outerRadiusM so there is zero step discontinuity at the boundary.
  const u = clamp(1 - distM / outerRadiusM, 0, 1);
  const edgeWindow = u * u * (3 - 2 * u);
  return clamp(base * edgeWindow, 0, 1);
}

/**
 * Evaluates continuous 3D radial depth-charge effects separated cleanly into structural hull damage,
 * component concussion shock, physical hull impulse, and audiovisual perception intensity.
 * Pure gameplay balance curve (no hard step jumps between zones).
 */
export function evaluateDepthChargeRadialEffects(
  input: {
    readonly distance3DM: number;
    readonly intensity?: number;
    readonly hullIntegrity?: number;
    readonly accumulatedCombatDamage?: number;
    /** Average wear in [0, 1] of pressure-sensitive/affected submarine systems. */
    readonly affectedSystemWear?: number;
  },
  config: DepthChargeConfig = DEFAULT_DEPTH_CHARGE_CONFIG,
): DepthChargeRadialEvaluation {
  const dist = Math.max(0, Number.isFinite(input.distance3DM) ? input.distance3DM : Infinity);
  const intensity = clamp(input.intensity ?? config.defaultIntensity ?? 1, 0.25, 2.5);
  const scaleR = Math.pow(intensity, 0.35);
  const hullIntegrity = clamp(input.hullIntegrity ?? 1, 0, 1);
  const accum = clamp(input.accumulatedCombatDamage ?? 0, 0, 1);
  const sysWear = clamp(input.affectedSystemWear ?? 0, 0, 1);

  const vulnerability =
    1 +
    (1 - hullIntegrity) * (config.damagedHullVulnerabilityFactor ?? 0.35) +
    accum * (config.accumulatedDamageVulnerabilityFactor ?? 0.22) +
    sysWear * (config.affectedSystemVulnerabilityFactor ?? 0.18);

  const structOuter = (config.structuralRadiusM ?? config.blastRadiusM) * scaleR;
  const structHalf = (config.structuralHalfRadiusM ?? 16) * scaleR;
  const structFactor = smoothRadialFalloff(
    dist,
    structHalf,
    structOuter,
    config.structuralFalloffExponent ?? 2.0,
  );
  const structuralDamage =
    structFactor > 0.002
      ? clamp(
          config.maxHullDamage * intensity * structFactor * vulnerability,
          0,
          config.maxHullDamage * 1.65,
        )
      : 0;

  const compOuter = (config.componentRadiusM ?? 58) * scaleR;
  const compHalf = (config.componentHalfRadiusM ?? 24) * scaleR;
  const componentShock = clamp(
    smoothRadialFalloff(dist, compHalf, compOuter, config.componentFalloffExponent ?? 1.75) *
      Math.pow(intensity, 0.75) *
      (1 + sysWear * 0.14),
    0,
    1,
  );

  const physOuter = (config.physicalRadiusM ?? 96) * scaleR;
  const physicalImpulse = clamp(
    smoothRadialFalloff(dist, physOuter * 0.36, physOuter, 1.55) * Math.pow(intensity, 0.7),
    0,
    1,
  );

  const audOuter = (config.audibleRadiusM ?? 240) * scaleR;
  const audiovisualIntensity = clamp(
    smoothRadialFalloff(dist, audOuter * 0.32, audOuter, 1.35) * Math.pow(intensity, 0.65),
    0,
    1,
  );

  return Object.freeze({
    distance3DM: dist,
    intensity,
    structuralDamage,
    componentShock,
    physicalImpulse,
    audiovisualIntensity,
  });
}

export function depthChargeLayoutFor(ship: NavalShipState): DepthChargeLayout | undefined {
  return getVesselClassConfig(ship.shipClass).depthCharges;
}

export function createDepthChargeRack(ship: NavalShipState): ShipDepthChargeRackState | null {
  const layout = depthChargeLayoutFor(ship);
  if (!layout) return null;
  return Object.freeze({
    shipId: ship.id,
    spawnGeneration: ship.spawnGeneration ?? 0,
    status: 'READY',
    ammoRemaining: layout.maxAmmo,
    maxAmmo: layout.maxAmmo,
    patternRemaining: 0,
    nextDropS: 0,
    salvoCooldownS: 0,
    activePresetDepthM: 35,
    totalDropped: 0,
    lastDropAtS: null,
    fireBlockReason: 'noValidTarget',
  });
}

export function syncDepthChargeRacks(
  racks: readonly ShipDepthChargeRackState[],
  ships: readonly NavalShipState[],
): readonly ShipDepthChargeRackState[] {
  let changed = false;
  const out: ShipDepthChargeRackState[] = [];
  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    if (!ship || !depthChargeLayoutFor(ship)) continue;
    const existing = racks.find((r) => r.shipId === ship.id);
    if (existing && existing.spawnGeneration === (ship.spawnGeneration ?? 0)) {
      out.push(existing);
    } else {
      const fresh = createDepthChargeRack(ship);
      if (fresh) out.push(fresh);
      changed = true;
    }
  }
  if (!changed && out.length === racks.length) return racks;
  return Object.freeze(out);
}

function shipOperational(ship: NavalShipState): boolean {
  if (ship.damageState === 'heavilyDamaged' || ship.damageState === 'sunk') return false;
  const s = ship.ai?.state;
  return s !== 'DISABLED' && s !== 'SINKING' && s !== 'DESTROYED';
}

function sternChuteWorld(ship: NavalShipState, chuteLocalZ: number, lateralM = 0): Vec2 {
  const rad = ship.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  return Object.freeze({
    x: ship.positionM.x + sinH * chuteLocalZ + cosH * lateralM,
    z: ship.positionM.z + cosH * chuteLocalZ - sinH * lateralM,
  });
}

function launchModeForStickIndex(stickIndex: number, patternCount: number): DepthChargeLaunchMode {
  if (patternCount >= 4) {
    if (stickIndex === 1) return 'throwerPort';
    if (stickIndex === 2) return 'throwerStarboard';
  }
  return 'sternRail';
}

/** Aerial releases inherit the complete flight velocity and may use a shallow hydrostatic fuse. */
export function createDeployedDepthCharge(options: {
  readonly id: number;
  readonly shipId: string;
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly shipSpeedMps: number;
  readonly triggerDepthM: number;
  readonly launchMode: DepthChargeLaunchMode;
  readonly aircraft?: { readonly altitudeM: number; readonly climb: number };
  readonly timeS: number;
  readonly intensity?: number;
  readonly config?: DepthChargeConfig;
}): DepthChargeState {
  const cfg = options.config ?? DEFAULT_DEPTH_CHARGE_CONFIG;
  const rad = options.headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  // Inherit partial forward ship velocity so charges trail naturally astern.
  const air = options.launchMode === 'aircraft' ? options.aircraft : undefined;
  const carry = options.shipSpeedMps * (air ? 1 : 0.55);
  let vx = sinH * carry;
  let vz = cosH * carry;
  let vy = 0.6; // downward positive

  if (air) vy = -air.climb;
  else if (options.launchMode === 'throwerPort' || options.launchMode === 'throwerStarboard') {
    const side = options.launchMode === 'throwerStarboard' ? 1 : -1;
    vx += cosH * side * cfg.throwerLateralSpeedMps;
    vz += -sinH * side * cfg.throwerLateralSpeedMps;
    vy = -cfg.throwerUpwardSpeedMps; // launches upward in a brief arc before falling into the sea
  } else {
    // Stern chute rolls slightly aft of the moving transom.
    vx -= sinH * 1.4;
    vz -= cosH * 1.4;
  }

  return Object.freeze({
    id: options.id,
    shipId: options.shipId,
    state: 'DEPLOYED',
    launchMode: options.launchMode,
    positionM: Object.freeze({ x: options.positionM.x, z: options.positionM.z }),
    depthM: -(air?.altitudeM ?? cfg.launchHeightM),
    velocityMps: Object.freeze({ x: vx, y: vy, z: vz }),
    triggerDepthM: clamp(
      options.triggerDepthM,
      air ? cfg.armingDepthM : cfg.minTriggerDepthM,
      cfg.maxTriggerDepthM,
    ),
    sinkRateMps: cfg.sinkRateMps,
    armingDepthM: cfg.armingDepthM,
    intensity: clamp(options.intensity ?? cfg.defaultIntensity ?? 1, 0.25, 2.5),
    droppedAtS: options.timeS,
    ageS: 0,
    damageApplied: false,
  });
}

/** Resolves one detonation against one boat. Returns what the event reports about it. */
function blastBoat(
  submarine: SubmarineState,
  taken: BoatHarm,
  charge: {
    readonly x: number;
    readonly z: number;
    readonly depthM: number;
    readonly intensity: number;
  },
  timeS: number,
  config: DepthChargeConfig,
  dmgCfg: SubmarineCombatDamageConfig,
) {
  const dx = charge.x - submarine.positionM.x;
  const dz = charge.z - submarine.positionM.z;
  const dy = charge.depthM - submarine.depthM;
  const distanceToSubM = Math.hypot(dx, dz, dy);
  const subs = taken.combat?.subsystems;
  const affectedSystemWear = subs
    ? clamp(
        (1 -
          subs.watertightness.health +
          (1 - subs.electricalSystems.health) +
          (1 - subs.pressureHull.health)) /
          3,
        0,
        1,
      )
    : 0;
  const radial = evaluateDepthChargeRadialEffects(
    {
      distance3DM: distanceToSubM,
      intensity: charge.intensity,
      hullIntegrity: clamp((submarine.pressure?.hullIntegrity ?? 1) - taken.hull, 0, 1),
      accumulatedCombatDamage: taken.combat?.totalCombatDamage ?? 0,
      affectedSystemWear,
    },
    config,
  );
  const { physicalImpulse, audiovisualIntensity } = radial;
  let damage = 0;
  let shockFactor = 0;
  let affectedSubsystems: readonly SubmarineSubsystemId[] | undefined;
  if (!submarine.pressure?.imploded) {
    // Project blast origin into submarine-local coordinates (+X stbd, +Y up, +Z bow).
    const subRad = submarine.headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(subRad);
    const cosH = Math.cos(subRad);
    const localX = dx * cosH - dz * sinH;
    const localZ = dx * sinH + dz * cosH;
    const localY = -dy; // positive when blast is shallower (above) than submarine
    if (physicalImpulse > 0.02) {
      taken.impulses.push(Object.freeze({ physicalImpulse, localX, localY, localZ }));
    }
    if (radial.structuralDamage > 0 || radial.componentShock > 0.06) {
      shockFactor = radial.componentShock;
      damage = radial.structuralDamage;
      const outcome = applySubmarineDepthChargeBlast(
        {
          damage: taken.combat,
          pressure: submarine.pressure,
          shockFactor: radial.componentShock,
          hullDamage: radial.structuralDamage,
          localX,
          localY,
          localZ,
          timeS,
        },
        dmgCfg,
      );
      taken.combat = outcome.damage;
      taken.hull += outcome.hullDamage;
      taken.flooding += outcome.floodingAdded;
      taken.stress += outcome.stressAdded;
      if (outcome.affectedSubsystems.length > 0) affectedSubsystems = outcome.affectedSubsystems;
    }
  }
  return {
    distanceToSubM,
    ...(damage > 0 ? { damage } : {}),
    ...(shockFactor > 0 ? { shockFactor } : {}),
    ...(physicalImpulse > 0 ? { physicalImpulse } : {}),
    ...(audiovisualIntensity > 0 ? { audiovisualIntensity } : {}),
    ...(affectedSubsystems ? { affectedSubsystems } : {}),
  };
}

/**
 * Advances all live depth-charge entities through their physical lifecycle
 * (`DEPLOYED` -> `SUBMERGED` -> `ACTIVE` -> `DETONATED` -> `REMOVED`), resolves 3D blast
 * damage and subsystem concussion on the submarine, and releases new patterns from escorts
 * over validated submerged hostile tracks.
 */
export function stepDepthCharges(
  input: DepthChargeStepInput,
  config: DepthChargeConfig = DEFAULT_DEPTH_CHARGE_CONFIG,
): DepthChargeStepResult {
  const { ships, submarine, bathymetry, timeS, dtS } = input;
  const dmgCfg = input.damageConfig ?? DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG;
  const events: DepthChargeEvent[] = input.events.filter(
    (e) => timeS - e.timeS <= config.eventRetentionS,
  );
  let nextChargeId = input.nextChargeId;
  let nextEventId = input.nextEventId;
  const own = createBoatHarm(submarine);
  const allies = input.allies ?? NO_BOATS;
  const alliedHarm = new Map<string, BoatHarm>();
  const stickCompletedShipIds: string[] = [];
  const processedDetonationIds = new Set<number>();

  // 1. Advance active depth charges through airborne drop -> water entry -> sinking -> detonation -> removal.
  const remainingCharges: DepthChargeState[] = [];
  for (let i = 0; i < input.charges.length; i++) {
    const charge = input.charges[i];
    if (!charge) continue;
    // Purge already-detonated or removed charges cleanly (zero entity accumulation).
    if (charge.state === 'DETONATED' || charge.state === 'REMOVED' || charge.damageApplied) {
      continue;
    }

    let state: DepthChargeLifecycleState = charge.state ?? 'ACTIVE';
    let px = charge.positionM.x;
    let pz = charge.positionM.z;
    let depthM = charge.depthM;
    let vx = charge.velocityMps?.x ?? 0;
    let vy = charge.velocityMps?.y ?? charge.sinkRateMps;
    let vz = charge.velocityMps?.z ?? 0;
    let waterEntryAtS = charge.waterEntryAtS;
    const ageS = (charge.ageS ?? 0) + dtS;
    const armingDepthM = charge.armingDepthM ?? config.armingDepthM;
    const intensity = clamp(charge.intensity ?? config.defaultIntensity ?? 1, 0.25, 2.5);

    if (state === 'DEPLOYED') {
      // Airborne gravity arc from stern rail / K-gun thrower down to the sea surface (depthM = 0).
      vy += GRAVITY_MPS2 * dtS;
      px += vx * dtS;
      pz += vz * dtS;
      depthM += vy * dtS;

      if (depthM >= 0) {
        depthM = Math.max(0.05, depthM);
        state = 'SUBMERGED';
        waterEntryAtS = timeS;
        // Water impact absorbs most horizontal momentum & damps vertical entry speed toward sink rate.
        vx *= 0.42;
        vz *= 0.42;
        vy = clamp(vy * 0.55, config.sinkRateMps * 0.75, config.sinkRateMps * 1.45);
        events.push(
          Object.freeze({
            id: nextEventId++,
            kind: 'waterEntry',
            timeS,
            shipId: charge.shipId,
            chargeId: charge.id,
            positionM: Object.freeze({ x: px, z: pz }),
            depthM: 0,
            launchMode: charge.launchMode ?? 'sternRail',
            intensity,
          }),
        );
      }
    } else {
      // Underwater hydrodynamic drag on horizontal drift + smooth terminal sink velocity.
      const drag = Math.exp(-config.waterDragPerS * dtS);
      vx *= drag;
      vz *= drag;
      const sinkBlend = 1 - Math.exp(-3.2 * dtS);
      vy += (charge.sinkRateMps - vy) * sinkBlend;
      px += vx * dtS;
      pz += vz * dtS;
      depthM += vy * dtS;

      if (state === 'SUBMERGED' && depthM >= armingDepthM) {
        state = 'ACTIVE';
      }
    }

    const seabedM = getSeabedDepthAt(px, pz, bathymetry);
    const detonateAtM = Math.min(charge.triggerDepthM, Math.max(8, seabedM - 1));

    if (state !== 'DEPLOYED' && depthM >= detonateAtM) {
      let blast: ReturnType<typeof blastBoat> | undefined;
      if (!processedDetonationIds.has(charge.id)) {
        processedDetonationIds.add(charge.id);
        blast = blastBoat(
          submarine,
          own,
          { x: px, z: pz, depthM: detonateAtM, intensity },
          timeS,
          config,
          dmgCfg,
        );
        for (let k = 0; k < allies.length; k++) {
          const ally = allies[k]!;
          let taken = alliedHarm.get(ally.id);
          if (!taken) alliedHarm.set(ally.id, (taken = createBoatHarm(ally.submarine)));
          blastBoat(
            ally.submarine,
            taken,
            { x: px, z: pz, depthM: detonateAtM, intensity },
            timeS,
            config,
            dmgCfg,
          );
        }
      }

      events.push(
        Object.freeze({
          id: nextEventId++,
          kind: 'detonation',
          timeS,
          shipId: charge.shipId,
          chargeId: charge.id,
          positionM: Object.freeze({ x: px, z: pz }),
          depthM: detonateAtM,
          launchMode: charge.launchMode ?? 'sternRail',
          intensity,
          ...blast,
        }),
      );
      // Lifecycle transitions to DETONATED briefly (with damageApplied latch) and is removed on the next tick.
      remainingCharges.push(
        Object.freeze({
          ...charge,
          state: 'DETONATED',
          positionM: Object.freeze({ x: px, z: pz }),
          depthM: detonateAtM,
          velocityMps: Object.freeze({ x: 0, y: 0, z: 0 }),
          ...(waterEntryAtS !== undefined ? { waterEntryAtS } : {}),
          ageS,
          detonatedAtS: timeS,
          damageApplied: true,
        }),
      );
    } else {
      remainingCharges.push(
        Object.freeze({
          ...charge,
          state,
          positionM: Object.freeze({ x: px, z: pz }),
          depthM,
          velocityMps: Object.freeze({ x: vx, y: vy, z: vz }),
          ...(waterEntryAtS !== undefined ? { waterEntryAtS } : {}),
          ageS,
        }),
      );
    }
  }

  // 2. Step each escort's stern depth-charge rack against its independent TargetingSystem.
  const synced = syncDepthChargeRacks(input.racks, ships);
  const nextRacks: ShipDepthChargeRackState[] = [];

  for (let i = 0; i < synced.length; i++) {
    const rack = synced[i];
    if (!rack) continue;
    const ship = ships.find((s) => s.id === rack.shipId);
    const layout = ship ? depthChargeLayoutFor(ship) : undefined;
    if (!ship || !layout) {
      nextRacks.push(rack);
      continue;
    }

    if (!shipOperational(ship) || structuralWeaponLost(ship, layout.chuteLocalZ, 'asw')) {
      nextRacks.push(
        Object.freeze({
          ...rack,
          status: 'DISABLED',
          patternRemaining: 0,
          fireBlockReason: 'observerIncapacitated',
        }),
      );
      continue;
    }

    let ammoRemaining = rack.ammoRemaining;
    let patternRemaining = rack.patternRemaining;
    let nextDropS = Math.max(0, rack.nextDropS - dtS);
    let salvoCooldownS = Math.max(0, rack.salvoCooldownS - dtS);
    let activePresetDepthM = rack.activePresetDepthM;
    let totalDropped = rack.totalDropped;
    let lastDropAtS = rack.lastDropAtS;
    let fireBlockReason: WeaponFireBlockReason = 'none';

    const sel = ship.targeting?.selectedTarget ?? null;
    const engagingSubmerged =
      ship.ai?.state === 'ENGAGING' &&
      sel !== null &&
      (sel.entityId === TARGET_SUBMARINE_ENTITY_ID ||
        allies.some((ally) => ally.id === sel.entityId)) &&
      sel.recommendedWeapon === 'depthCharges' &&
      sel.hasSubmergedTrack;

    const deployOneCharge = (stickIndex: number, stickCount: number): void => {
      const launchMode = launchModeForStickIndex(stickIndex, stickCount);
      const throwerLat = layout.throwerLateralM ?? ship.hull.halfBeamM * 0.85;
      const lateralM =
        launchMode === 'throwerStarboard'
          ? throwerLat
          : launchMode === 'throwerPort'
            ? -throwerLat
            : 0;
      const localZ =
        launchMode === 'sternRail'
          ? layout.chuteLocalZ
          : (layout.throwerLocalZ ?? layout.chuteLocalZ + 8);
      const dropPos = sternChuteWorld(ship, localZ, lateralM);
      const depthOffset = (stickIndex - (stickCount - 1) * 0.5) * config.depthSpreadM;
      const triggerDepthM = clamp(
        activePresetDepthM + depthOffset,
        config.minTriggerDepthM,
        config.maxTriggerDepthM,
      );
      const chargeId = nextChargeId++;
      remainingCharges.push(
        createDeployedDepthCharge({
          id: chargeId,
          shipId: ship.id,
          positionM: dropPos,
          headingDeg: ship.headingDeg,
          shipSpeedMps: ship.speedMps,
          triggerDepthM,
          launchMode,
          timeS,
          config,
        }),
      );
      events.push(
        Object.freeze({
          id: nextEventId++,
          kind: 'drop',
          timeS,
          shipId: ship.id,
          chargeId,
          positionM: dropPos,
          depthM: -config.launchHeightM,
          launchMode,
        }),
      );
      ammoRemaining--;
      totalDropped++;
      lastDropAtS = timeS;
    };

    if (ammoRemaining <= 0) {
      patternRemaining = 0;
      fireBlockReason = 'depthChargeOutOfAmmo';
    } else if (patternRemaining > 0) {
      if (nextDropS <= 0 && remainingCharges.length < config.maxActiveCharges) {
        const stickCount = Math.min(
          config.patternCount,
          ammoRemaining + (config.patternCount - patternRemaining),
        );
        const stickIndex = Math.max(0, config.patternCount - patternRemaining);
        deployOneCharge(stickIndex, Math.max(1, Math.min(config.patternCount, stickCount)));
        patternRemaining = ammoRemaining > 0 ? patternRemaining - 1 : 0;
        nextDropS = patternRemaining > 0 ? config.dropIntervalS : 0;
        if (patternRemaining === 0) {
          salvoCooldownS = config.salvoCooldownS;
          stickCompletedShipIds.push(ship.id);
        }
      }
      fireBlockReason = 'none';
    } else if (!sel) {
      fireBlockReason = 'noValidTarget';
    } else if (!engagingSubmerged) {
      fireBlockReason = 'noDepthChargeTrack';
    } else if (salvoCooldownS > 0) {
      fireBlockReason = 'depthChargeCooldown';
    } else {
      const chutePos = sternChuteWorld(ship, layout.chuteLocalZ);
      const distToDatum = Math.hypot(
        sel.aimPositionM.x - chutePos.x,
        sel.aimPositionM.z - chutePos.z,
      );
      // Avoid artificial attack duplication: yield if a friendly escort just dropped on this datum.
      const anotherDroppingNearby = synced.some((other) => {
        if (other.shipId === ship.id) return false;
        const activeStick =
          other.patternRemaining > 0 ||
          (other.lastDropAtS !== null && timeS - other.lastDropAtS < 6.0);
        if (!activeStick) return false;
        const otherShip = ships.find((s) => s.id === other.shipId);
        if (!otherShip) return false;
        return (
          Math.hypot(
            otherShip.positionM.x - sel.aimPositionM.x,
            otherShip.positionM.z - sel.aimPositionM.z,
          ) <=
          config.dropRangeM * 1.8
        );
      });
      if (distToDatum > config.dropRangeM) {
        fireBlockReason = 'depthChargeOutOfDropRange';
      } else if (anotherDroppingNearby) {
        fireBlockReason = 'depthChargeCooldown';
      } else if (remainingCharges.length < config.maxActiveCharges) {
        // Initiate a new stick over the estimated submerged datum!
        const stickCount = Math.min(config.patternCount, ammoRemaining);
        activePresetDepthM = clamp(
          sel.estimatedDepthM,
          config.minTriggerDepthM,
          config.maxTriggerDepthM,
        );
        deployOneCharge(0, stickCount);
        patternRemaining = stickCount - 1;
        nextDropS = patternRemaining > 0 ? config.dropIntervalS : 0;
        if (patternRemaining === 0) {
          salvoCooldownS = config.salvoCooldownS;
          stickCompletedShipIds.push(ship.id);
        }
        fireBlockReason = 'none';
      }
    }

    const status: DepthChargeRackStatus =
      ammoRemaining <= 0
        ? 'EMPTY'
        : patternRemaining > 0
          ? 'DROPPING'
          : salvoCooldownS > 0
            ? 'RELOADING'
            : 'READY';

    nextRacks.push(
      Object.freeze({
        shipId: rack.shipId,
        spawnGeneration: rack.spawnGeneration,
        status,
        ammoRemaining,
        maxAmmo: rack.maxAmmo,
        patternRemaining,
        nextDropS,
        salvoCooldownS,
        activePresetDepthM,
        totalDropped,
        lastDropAtS,
        fireBlockReason,
      }),
    );
  }

  return {
    racks: Object.freeze(nextRacks),
    charges: Object.freeze(remainingCharges),
    events: Object.freeze(events),
    submarineDamage: own.hull,
    submarineFloodingAdded: own.flooding,
    submarineStressAdded: own.stress,
    submarineCombatDamage: own.combat,
    submarineBlastImpulses: Object.freeze(own.impulses),
    alliedHarm,
    stickCompletedShipIds: Object.freeze(stickCompletedShipIds),
    nextChargeId,
    nextEventId,
  };
}
