import { clamp, normalizeHeadingDeg, RAD_TO_DEG } from '../simulation/math.ts';
import { shipSurvivalStateOf, structureMetricsOf } from '../simulation/shipStructure.ts';
import type { ShipSurvivalState } from '../simulation/structuralDamage.ts';
import type { NavalShipState, SubmarineState } from '../simulation/types.ts';
import { getVesselClassConfig } from '../simulation/vesselClasses.ts';
import type { StationId } from './stations.ts';

/** Reused camera eye and look direction (world space, metres & unit vector). */
export interface CameraLookPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly forwardX: number;
  readonly forwardY: number;
  readonly forwardZ: number;
}

/** Authoritative tactical observation of a single naval contact, derived strictly from simulation. */
export interface NavalContactStatus {
  readonly shipId: string;
  readonly name: string;
  readonly convoyType?: NavalShipState['convoyType'];
  readonly role: NonNullable<NavalShipState['role']>;
  readonly survivalState: ShipSurvivalState;
  /** True compass bearing from the player's submarine to the contact, degrees [0, 360). */
  readonly bearingDeg: number;
  /** Horizontal distance from the player's submarine to the contact, metres. */
  readonly rangeM: number;
  readonly speedMps: number;
  /** Current heel angle in degrees (+ starboard, - port). */
  readonly listDeg: number;
  /** Current longitudinal trim in degrees (+ bow down, - stern down). */
  readonly trimDeg: number;
  readonly immobilized: boolean;
  readonly floodingActive: boolean;
  readonly onFire: boolean;
  readonly broken: boolean;
  /** Number of surface contacts currently within visual observation range. */
  readonly visibleContacts: number;
}

export interface ContactObservationInput {
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly cameraPose?: Readonly<CameraLookPose> | undefined;
  readonly station: StationId;
  readonly opticsUp: boolean;
  readonly magnification: number;
  readonly pinnedShipId?: string | null;
  readonly maxRangeM?: number | undefined;
}

const MAX_OBSERVATION_RANGE_M = 6500;

/** Stations that have an outside visual sightline (not interior chart/crew/weapons/log screens). */
export function isVisualObservationStation(station: StationId): boolean {
  return (
    station === 'command' ||
    station === 'external' ||
    station === 'bridge' ||
    station === 'periscope' ||
    station === 'deckGun' ||
    station === 'flak'
  );
}

/** Builds the authoritative contact telemetry snapshot directly from simulation state. */
export function buildContactStatus(
  ship: NavalShipState,
  submarine: SubmarineState,
  visibleContacts: number,
): NavalContactStatus {
  const dx = ship.positionM.x - submarine.positionM.x;
  const dz = ship.positionM.z - submarine.positionM.z;
  const rangeM = Math.hypot(dx, dz);
  const bearingDeg = rangeM > 1e-3 ? normalizeHeadingDeg(Math.atan2(dx, dz) * RAD_TO_DEG) : 0;

  const survivalState = shipSurvivalStateOf(ship);
  const metrics = structureMetricsOf(ship);
  const aftPose = ship.hullMotion?.aft;
  const listDeg = aftPose !== undefined ? aftPose.rollRad * RAD_TO_DEG : ship.damageListDeg;
  const trimDeg =
    aftPose !== undefined
      ? aftPose.pitchRad * RAD_TO_DEG
      : (ship.damageTrimDeg ?? metrics?.trimDeg ?? 0);
  const immobilized =
    survivalState === 'DOOMED' ||
    survivalState === 'SUNK' ||
    (metrics?.immobilized ?? false) ||
    ship.ai?.state === 'DISABLED';
  const floodingActive =
    survivalState !== 'SUNK' &&
    ((metrics?.totalFloodRate ?? 0) > 0.0005 ||
      (ship.artilleryDamage?.floodingRateMps ?? 0) > 0.001 ||
      survivalState === 'DOOMED');
  const onFire =
    survivalState !== 'SUNK' &&
    ((metrics?.maxFire ?? 0) >= 0.15 || (ship.artilleryDamage?.fireIntensity ?? 0) >= 0.15);
  const broken = (ship.structure?.brokenJoint ?? -1) >= 0;

  return {
    shipId: ship.id,
    name: ship.name,
    convoyType: ship.convoyType,
    role: ship.role ?? getVesselClassConfig(ship.shipClass).role,
    survivalState,
    bearingDeg,
    rangeM,
    speedMps: ship.speedMps,
    listDeg,
    trimDeg,
    immobilized,
    floodingActive,
    onFire,
    broken,
    visibleContacts,
  };
}

/**
 * Resolves which naval contact the player is currently observing or has selected.
 * Returns null when no contact is in view (or when inside an interior station / lowered scope).
 */
export function resolveObservedContact(input: ContactObservationInput): NavalContactStatus | null {
  const { ships, submarine, cameraPose, station, opticsUp, magnification, pinnedShipId } = input;
  const maxRangeM = input.maxRangeM ?? MAX_OBSERVATION_RANGE_M;
  if (ships.length === 0) return null;
  if (!isVisualObservationStation(station)) return null;
  if (station === 'periscope' && !opticsUp) return null;

  let visibleContacts = 0;
  let pinnedShip: NavalShipState | null = null;
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i]!;
    const dist = Math.hypot(
      s.positionM.x - submarine.positionM.x,
      s.positionM.z - submarine.positionM.z,
    );
    if (dist <= maxRangeM) {
      visibleContacts++;
      if (pinnedShipId && s.id === pinnedShipId) pinnedShip = s;
    }
  }
  if (visibleContacts === 0) return null;

  const isOptical =
    station === 'periscope' || station === 'bridge' || station === 'deckGun' || station === 'flak';
  const baseConeDeg = isOptical ? clamp(12 / Math.max(1, magnification * 0.55), 3.8, 12) : 15;

  let observed: NavalShipState | null = null;
  let bestScore = Infinity;

  if (cameraPose) {
    const fwdLen = Math.hypot(cameraPose.forwardX, cameraPose.forwardY, cameraPose.forwardZ);
    if (fwdLen > 1e-6) {
      const fx = cameraPose.forwardX / fwdLen;
      const fy = cameraPose.forwardY / fwdLen;
      const fz = cameraPose.forwardZ / fwdLen;

      for (let i = 0; i < ships.length; i++) {
        const s = ships[i]!;
        const subDist = Math.hypot(
          s.positionM.x - submarine.positionM.x,
          s.positionM.z - submarine.positionM.z,
        );
        if (subDist > maxRangeM) continue;

        const sinkOffset = s.hullMotion?.aft.sinkM ?? s.damageSinkM;
        const targetY = Math.max(-45, s.hull.freeboardM * 0.5 - sinkOffset);
        const vx = s.positionM.x - cameraPose.x;
        const vy = targetY - cameraPose.y;
        const vz = s.positionM.z - cameraPose.z;
        const camDist = Math.hypot(vx, vy, vz);
        if (camDist < 1e-3 || camDist > maxRangeM + 500) continue;

        const dot = clamp((vx * fx + vy * fy + vz * fz) / camDist, -1, 1);
        if (dot <= 0) continue;
        const angleDeg = Math.acos(dot) * RAD_TO_DEG;
        // Account for the ship's angular size so looking at bow or stern at close range still registers.
        const angularRadiusDeg = clamp(
          Math.atan2(s.hull.halfLengthM * 0.85, camDist) * RAD_TO_DEG,
          0.5,
          18,
        );
        const effectiveError = Math.max(0, angleDeg - angularRadiusDeg);
        if (effectiveError <= baseConeDeg && effectiveError < bestScore) {
          bestScore = effectiveError;
          observed = s;
        }
      }
    }
  }

  const chosen = observed ?? pinnedShip;
  return chosen ? buildContactStatus(chosen, submarine, visibleContacts) : null;
}

/** Cycles pinned selection to the next contact within visual observation range. */
export function cycleContactSelection(
  ships: readonly NavalShipState[],
  submarine: SubmarineState,
  currentShipId: string | null,
  maxRangeM = MAX_OBSERVATION_RANGE_M,
): string | null {
  const inRange: NavalShipState[] = [];
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i]!;
    const dist = Math.hypot(
      s.positionM.x - submarine.positionM.x,
      s.positionM.z - submarine.positionM.z,
    );
    if (dist <= maxRangeM) inRange.push(s);
  }
  if (inRange.length === 0) return null;
  if (!currentShipId) return inRange[0]!.id;
  const idx = inRange.findIndex((s) => s.id === currentShipId);
  return inRange[(idx + 1) % inRange.length]!.id;
}
