import { getSeabedDepthAt, type BathymetryConfig } from './bathymetry.ts';
import { DEG_TO_RAD, clamp } from './math.ts';
import { DEFAULT_DEPTH_CHARGE_CONFIG, type DepthChargeConfig } from './navalAiConfig.ts';
import { structuralWeaponLost } from './shipStructure.ts';
import { TARGET_SUBMARINE_ENTITY_ID, type WeaponFireBlockReason } from './targetingSystem.ts';
import type { NavalShipState, SubmarineState, Vec2 } from './types.ts';
import { getVesselClassConfig, type DepthChargeLayout } from './vesselClasses.ts';

/**
 * Deterministic Depth Charge anti-submarine weapon system (pure TypeScript).
 *
 * Connects directly to each warship's independent `TargetingSystem`:
 * - Only drops charges on validated hostile submerged tracks (`recommendedWeapon === 'depthCharges'`).
 * - Releases realistic multi-charge sticks from the stern chutes as the escort passes within
 *   `dropRangeM` of the estimated submerged datum (never omniscient raw player coordinates).
 * - Charges sink at finite speed, detonate at preset depth (clamped above seabed), emit
 *   `DepthChargeEvent`s for existing `NavalEffects` underwater explosions & audio, and apply
 *   3D blast damage through the existing pressure-hull damage contract.
 */

export type DepthChargeRackStatus = 'READY' | 'DROPPING' | 'RELOADING' | 'EMPTY' | 'DISABLED';

export interface ShipDepthChargeRackState {
  readonly shipId: string;
  readonly spawnGeneration: number;
  readonly status: DepthChargeRackStatus;
  readonly ammoRemaining: number;
  readonly maxAmmo: number;
  /** Remaining charges to release in the current active attack-run stick. */
  readonly patternRemaining: number;
  /** Seconds until the next charge in an active stick drops. */
  readonly nextDropS: number;
  /** Cooldown between complete sticks, s. */
  readonly salvoCooldownS: number;
  /** Base target depth preset for the active stick, m. */
  readonly activePresetDepthM: number;
  readonly totalDropped: number;
  readonly lastDropAtS: number | null;
  /** Diagnostic explanation when the rack cannot drop this tick. */
  readonly fireBlockReason: WeaponFireBlockReason;
}

export interface DepthChargeState {
  readonly id: number;
  readonly shipId: string;
  readonly positionM: Vec2;
  /** Current underwater depth (positive downward), m. */
  readonly depthM: number;
  /** Hydrostatic detonation depth setting, m. */
  readonly triggerDepthM: number;
  readonly sinkRateMps: number;
  readonly droppedAtS: number;
}

export type DepthChargeEventKind = 'drop' | 'detonation';

export interface DepthChargeEvent {
  readonly id: number;
  readonly kind: DepthChargeEventKind;
  readonly timeS: number;
  readonly shipId: string;
  readonly chargeId: number;
  readonly positionM: Vec2;
  readonly depthM: number;
  /** Hull integrity damage inflicted on the submarine (detonation only, > 0 when within blast). */
  readonly damage?: number;
}

export interface DepthChargeStepInput {
  readonly racks: readonly ShipDepthChargeRackState[];
  readonly charges: readonly DepthChargeState[];
  readonly events: readonly DepthChargeEvent[];
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly bathymetry: BathymetryConfig;
  readonly timeS: number;
  readonly dtS: number;
  readonly nextChargeId: number;
  readonly nextEventId: number;
}

export interface DepthChargeStepResult {
  readonly racks: readonly ShipDepthChargeRackState[];
  readonly charges: readonly DepthChargeState[];
  readonly events: readonly DepthChargeEvent[];
  readonly submarineDamage: number;
  readonly nextChargeId: number;
  readonly nextEventId: number;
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

function sternChuteWorld(ship: NavalShipState, chuteLocalZ: number): Vec2 {
  const rad = ship.headingDeg * DEG_TO_RAD;
  return Object.freeze({
    x: ship.positionM.x + Math.sin(rad) * chuteLocalZ,
    z: ship.positionM.z + Math.cos(rad) * chuteLocalZ,
  });
}

/**
 * Steps all active sinking depth charges, detonates those reaching trigger depth or seabed,
 * applies 3D blast damage to the submarine, and releases new charges from escorts over
 * validated submerged hostile targets.
 */
export function stepDepthCharges(
  input: DepthChargeStepInput,
  config: DepthChargeConfig = DEFAULT_DEPTH_CHARGE_CONFIG,
): DepthChargeStepResult {
  const { ships, submarine, bathymetry, timeS, dtS } = input;
  const events: DepthChargeEvent[] = input.events.filter(
    (e) => timeS - e.timeS <= config.eventRetentionS,
  );
  let nextChargeId = input.nextChargeId;
  let nextEventId = input.nextEventId;
  let submarineDamage = 0;

  // 1. Advance sinking depth charges and detonate those reaching trigger depth or seabed.
  const remainingCharges: DepthChargeState[] = [];
  for (let i = 0; i < input.charges.length; i++) {
    const charge = input.charges[i];
    if (!charge) continue;
    const nextDepthM = charge.depthM + charge.sinkRateMps * dtS;
    const seabedM = getSeabedDepthAt(charge.positionM.x, charge.positionM.z, bathymetry);
    const detonateAtM = Math.min(charge.triggerDepthM, Math.max(8, seabedM - 1));

    if (nextDepthM >= detonateAtM) {
      let dmg = 0;
      if (!submarine.pressure?.imploded) {
        const dx = submarine.positionM.x - charge.positionM.x;
        const dz = submarine.positionM.z - charge.positionM.z;
        const dy = submarine.depthM - detonateAtM;
        const dist3D = Math.hypot(dx, dz, dy);
        if (dist3D <= config.blastRadiusM) {
          const factor =
            dist3D <= config.lethalRadiusM
              ? 1
              : Math.pow(
                  1 -
                    (dist3D - config.lethalRadiusM) /
                      Math.max(1, config.blastRadiusM - config.lethalRadiusM),
                  1.6,
                );
          dmg = clamp(config.maxHullDamage * factor, 0, config.maxHullDamage);
          submarineDamage += dmg;
        }
      }
      events.push(
        Object.freeze({
          id: nextEventId++,
          kind: 'detonation',
          timeS,
          shipId: charge.shipId,
          chargeId: charge.id,
          positionM: charge.positionM,
          depthM: detonateAtM,
          ...(dmg > 0 ? { damage: dmg } : {}),
        }),
      );
    } else {
      remainingCharges.push(Object.freeze({ ...charge, depthM: nextDepthM }));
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
      sel.entityId === TARGET_SUBMARINE_ENTITY_ID &&
      sel.recommendedWeapon === 'depthCharges' &&
      sel.hasSubmergedTrack;

    if (ammoRemaining <= 0) {
      patternRemaining = 0;
      fireBlockReason = 'depthChargeOutOfAmmo';
    } else if (patternRemaining > 0) {
      // Continue releasing charges in the active drop stick.
      if (nextDropS <= 0 && remainingCharges.length < config.maxActiveCharges) {
        const dropPos = sternChuteWorld(ship, layout.chuteLocalZ);
        const stickIndex = Math.max(0, config.patternCount - patternRemaining);
        const depthOffset = (stickIndex - (config.patternCount - 1) * 0.5) * config.depthSpreadM;
        const triggerDepthM = clamp(
          activePresetDepthM + depthOffset,
          config.minTriggerDepthM,
          config.maxTriggerDepthM,
        );
        const chargeId = nextChargeId++;
        remainingCharges.push(
          Object.freeze({
            id: chargeId,
            shipId: ship.id,
            positionM: dropPos,
            depthM: 2,
            triggerDepthM,
            sinkRateMps: config.sinkRateMps,
            droppedAtS: timeS,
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
            depthM: 2,
          }),
        );
        ammoRemaining--;
        totalDropped++;
        lastDropAtS = timeS;
        patternRemaining = ammoRemaining > 0 ? patternRemaining - 1 : 0;
        nextDropS = patternRemaining > 0 ? config.dropIntervalS : 0;
        if (patternRemaining === 0) {
          salvoCooldownS = config.salvoCooldownS;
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
      if (distToDatum > config.dropRangeM) {
        fireBlockReason = 'depthChargeOutOfDropRange';
      } else if (remainingCharges.length < config.maxActiveCharges) {
        // Initiate a new stick over the estimated submerged datum!
        const stickCount = Math.min(config.patternCount, ammoRemaining);
        activePresetDepthM = clamp(
          sel.estimatedDepthM,
          config.minTriggerDepthM,
          config.maxTriggerDepthM,
        );
        const depthOffset = -(stickCount - 1) * 0.5 * config.depthSpreadM;
        const triggerDepthM = clamp(
          activePresetDepthM + depthOffset,
          config.minTriggerDepthM,
          config.maxTriggerDepthM,
        );
        const chargeId = nextChargeId++;
        remainingCharges.push(
          Object.freeze({
            id: chargeId,
            shipId: ship.id,
            positionM: chutePos,
            depthM: 2,
            triggerDepthM,
            sinkRateMps: config.sinkRateMps,
            droppedAtS: timeS,
          }),
        );
        events.push(
          Object.freeze({
            id: nextEventId++,
            kind: 'drop',
            timeS,
            shipId: ship.id,
            chargeId,
            positionM: chutePos,
            depthM: 2,
          }),
        );
        ammoRemaining--;
        totalDropped++;
        lastDropAtS = timeS;
        patternRemaining = stickCount - 1;
        nextDropS = patternRemaining > 0 ? config.dropIntervalS : 0;
        if (patternRemaining === 0) {
          salvoCooldownS = config.salvoCooldownS;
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
    submarineDamage,
    nextChargeId,
    nextEventId,
  };
}
