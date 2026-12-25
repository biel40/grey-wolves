import { DEG_TO_RAD, RAD_TO_DEG, clamp, normalizeHeadingDeg } from './math.ts';
import type { NavalGroupState } from './navalGroups.ts';
import type { NavalShipState, SubmarineState, Vec2 } from './types.ts';
import type { VesselPerceptionConfig } from './vesselPerception.ts';

/**
 * Player-side non-omniscient convoy contact registry (pure TypeScript).
 *
 * Tracks ONLY convoys the player has genuinely discovered through:
 * - BdU / mission radio contact reports (`source: 'radio'`), or
 * - Direct visual observation from the bridge (surfaced) or raised periscope (`source: 'visual'`).
 *
 * Undetected convoys are never included. When visual contact is broken (submerging below periscope
 * depth, lowering the scope, or opening beyond visual range), the record transitions to `lost`,
 * dead-reckons from the last known course/speed, and progressively grows its uncertainty radius
 * without peeking at real convoy manoeuvres.
 */

export type ConvoyContactStatus = 'detected' | 'radio' | 'lost';
export type ConvoyContactSource = 'visual' | 'radio';

export interface ConvoyContactConfig {
  /** Base visual sighting range for a convoy from the surfaced bridge in clear daylight, m. */
  readonly visualSightingRangeM: number;
  /** Visual range multiplier when observing through the raised attack periscope. */
  readonly periscopeSightingFactor: number;
  /** Minimum visibility factor floor applied at night/poor weather so convoy silhouettes remain sightable. */
  readonly minVisibilityFactor: number;
  /** Minimum periscope extension fraction required for optical sighting. */
  readonly minPeriscopeExtension: number;
  /** Base position uncertainty radius while actively observing a convoy visually, m. */
  readonly visualBaseUncertaintyM: number;
  /** Base position uncertainty radius of a fresh BdU radio report, m. */
  readonly radioBaseUncertaintyM: number;
  /** Initial uncertainty radius right when active visual contact is lost, m. */
  readonly lostBaseUncertaintyM: number;
  /** Rate at which position uncertainty expands while out of direct contact, m/s. */
  readonly uncertaintyGrowthMps: number;
  /** Upper cap on the estimated position uncertainty circle radius, m. */
  readonly maxUncertaintyRadiusM: number;
  /** Maximum elapsed time for dead-reckoning projection before holding last projected datum, s. */
  readonly maxDeadReckonAgeS: number;
  /** Maximum age a lost/radio contact remains plotted on the chart before expiring, s. */
  readonly contactRetentionAfterLostS: number;
}

export interface RadioConvoyReportInput {
  readonly contactId: string;
  readonly name: string;
  readonly positionM: Vec2;
  readonly courseDeg: number;
  readonly speedMps: number;
  readonly timeS: number;
}

export interface ConvoyContactRecord {
  /** Matches `NavalGroupState.id` (or report id). */
  readonly id: string;
  readonly name: string;
  readonly status: ConvoyContactStatus;
  readonly source: ConvoyContactSource;
  /** Last confirmed visual observation or radio datum (world XZ, m). Never updated while `lost`. */
  readonly lastKnownPositionM: Vec2;
  /** Estimated convoy course in degrees [0, 360), or null if unavailable. */
  readonly estimatedCourseDeg: number | null;
  /** Estimated convoy speed in m/s, or null if unavailable. */
  readonly estimatedSpeedMps: number | null;
  /** Simulated time of the last direct sighting or radio report, s. */
  readonly lastDetectedTimeS: number;
  /** Dead-reckoned estimated position at the snapshot's `timeS` (world XZ, m). */
  readonly estimatedPositionM: Vec2;
  /** Current position uncertainty radius in metres (grows over time while out of direct sight). */
  readonly uncertaintyRadiusM: number;
  /** Number of operational vessels currently in direct visual sight (null if radio-only or lost). */
  readonly sightedVesselCount: number | null;
  /** Whether armed escorts have been visually observed in this convoy (null if unknown). */
  readonly escortsSighted: boolean | null;
  /** Distance from the submarine to the closest currently sighted convoy vessel (m), or null if not visually sighted. */
  readonly nearestSightedShipDistanceM: number | null;
  /** Monotonic version incremented whenever fresh visual sighting or radio intelligence arrives. */
  readonly intelVersion: number;
}

export const EMPTY_CONVOY_CONTACTS: readonly ConvoyContactRecord[] = Object.freeze([]);

/** Dead-reckons a position along `courseDeg` at `speedMps` for clamped `elapsedS`. */
export function deadReckonConvoyPosition(
  originM: Vec2,
  courseDeg: number | null,
  speedMps: number | null,
  elapsedS: number,
  maxAgeS: number,
): Vec2 {
  if (courseDeg === null || speedMps === null || !Number.isFinite(speedMps) || speedMps <= 0.05) {
    return originM;
  }
  const dtS = clamp(elapsedS, 0, Math.max(0, maxAgeS));
  if (dtS <= 0) return originM;
  const rad = courseDeg * DEG_TO_RAD;
  const runM = speedMps * dtS;
  return Object.freeze({
    x: originM.x + Math.sin(rad) * runM,
    z: originM.z + Math.cos(rad) * runM,
  });
}

/** Computes progressive position uncertainty radius (m) from status and age since last fix. */
export function computeUncertaintyRadiusM(
  status: ConvoyContactStatus,
  ageS: number,
  cfg: ConvoyContactConfig,
): number {
  const safeAgeS = Math.max(0, ageS);
  if (status === 'detected') {
    return cfg.visualBaseUncertaintyM;
  }
  const base = status === 'radio' ? cfg.radioBaseUncertaintyM : cfg.lostBaseUncertaintyM;
  return Math.min(cfg.maxUncertaintyRadiusM, base + safeAgeS * cfg.uncertaintyGrowthMps);
}

/** Effective player visual sighting range for surface convoys (0 when submerged without raised scope). */
export function effectiveConvoySightingRangeM(
  submarine: SubmarineState,
  periscopeDepthMaxM: number,
  perception: VesselPerceptionConfig | undefined,
  cfg: ConvoyContactConfig,
): number {
  if (submarine.pressure?.imploded) return 0;
  const surfaced = submarine.dive.phase === 'surfaced';
  const periscopeUp =
    !surfaced &&
    submarine.periscopeRaised &&
    submarine.periscopeExtension >= cfg.minPeriscopeExtension &&
    submarine.depthM <= periscopeDepthMaxM;
  if (!surfaced && !periscopeUp) return 0;

  const rawVis = perception?.visibilityFactor ?? 1;
  const vis = clamp(rawVis, cfg.minVisibilityFactor, 1);
  const modeFactor = surfaced ? 1 : cfg.periscopeSightingFactor;
  return cfg.visualSightingRangeM * vis * modeFactor;
}

/**
 * Ingests a radio contact report (e.g. BdU transmission) into the player's convoy contact list.
 * If the convoy is already under active direct visual observation, the radio report does not
 * overwrite the higher-precision visual track.
 */
export function applyRadioConvoyReport(
  contacts: readonly ConvoyContactRecord[],
  report: RadioConvoyReportInput,
  currentTimeS: number,
  cfg: ConvoyContactConfig,
): readonly ConvoyContactRecord[] {
  if (
    !report.contactId ||
    !Number.isFinite(report.positionM.x) ||
    !Number.isFinite(report.positionM.z)
  ) {
    return contacts;
  }
  const pos: Vec2 = Object.freeze({ x: report.positionM.x, z: report.positionM.z });
  const courseDeg = Number.isFinite(report.courseDeg)
    ? normalizeHeadingDeg(report.courseDeg)
    : null;
  const speedMps = Number.isFinite(report.speedMps) ? Math.max(0, report.speedMps) : null;
  const reportTimeS = Number.isFinite(report.timeS) ? report.timeS : currentTimeS;
  const ageS = Math.max(0, currentTimeS - reportTimeS);
  const estimatedPositionM = deadReckonConvoyPosition(
    pos,
    courseDeg,
    speedMps,
    ageS,
    cfg.maxDeadReckonAgeS,
  );
  const uncertaintyRadiusM = computeUncertaintyRadiusM('radio', ageS, cfg);

  const idx = contacts.findIndex((c) => c.id === report.contactId);
  if (idx >= 0) {
    const prev = contacts[idx]!;
    if (prev.status === 'detected') {
      // Active visual track is superior to a rounded radio report; keep visual contact.
      return contacts;
    }
    const updated: ConvoyContactRecord = Object.freeze({
      ...prev,
      name: report.name || prev.name,
      status: 'radio',
      source: 'radio',
      lastKnownPositionM: pos,
      estimatedCourseDeg: courseDeg,
      estimatedSpeedMps: speedMps,
      lastDetectedTimeS: reportTimeS,
      estimatedPositionM,
      uncertaintyRadiusM,
      sightedVesselCount: null,
      nearestSightedShipDistanceM: null,
      intelVersion: prev.intelVersion + 1,
    });
    const next = [...contacts];
    next[idx] = updated;
    return Object.freeze(next);
  }

  const created: ConvoyContactRecord = Object.freeze({
    id: report.contactId,
    name: report.name,
    status: 'radio',
    source: 'radio',
    lastKnownPositionM: pos,
    estimatedCourseDeg: courseDeg,
    estimatedSpeedMps: speedMps,
    lastDetectedTimeS: reportTimeS,
    estimatedPositionM,
    uncertaintyRadiusM,
    sightedVesselCount: null,
    escortsSighted: null,
    nearestSightedShipDistanceM: null,
    intelVersion: 1,
  });
  return Object.freeze([...contacts, created]);
}

function isSightedOperationalShip(ship: NavalShipState): boolean {
  return ship.damageState !== 'sunk' && ship.ai?.state !== 'DESTROYED';
}

export interface StepConvoyContactsInput {
  readonly contacts: readonly ConvoyContactRecord[];
  readonly groups: readonly NavalGroupState[];
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly periscopeDepthMaxM: number;
  readonly perception: VesselPerceptionConfig | undefined;
  readonly timeS: number;
}

/**
 * Advances all player-known convoy contacts by one simulation step (pure).
 * - Acquires or refreshes visual contacts strictly from convoy vessels inside visual range.
 * - Transitions lost visual contacts to dead-reckoned `lost` tracks with growing uncertainty.
 * - Advances dead-reckoning & uncertainty for `radio` and `lost` tracks.
 * - Never reveals undetected convoys or unseen ship manoeuvres.
 */
export function stepConvoyContacts(
  input: StepConvoyContactsInput,
  cfg: ConvoyContactConfig,
): readonly ConvoyContactRecord[] {
  const { contacts, groups, ships, submarine, periscopeDepthMaxM, perception, timeS } = input;
  if (groups.length === 0 && contacts.length === 0) return contacts;

  const visualRangeM = effectiveConvoySightingRangeM(
    submarine,
    periscopeDepthMaxM,
    perception,
    cfg,
  );
  const subX = submarine.positionM.x;
  const subZ = submarine.positionM.z;

  const existingById = new Map<string, ConvoyContactRecord>();
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i]!;
    existingById.set(c.id, c);
  }

  // Index currently sighted operational ships per naval group (strictly within visual range).
  const sightedByGroup = new Map<
    string,
    {
      sumX: number;
      sumZ: number;
      sumSinH: number;
      sumCosH: number;
      sumSpeed: number;
      count: number;
      hasEscort: boolean;
      nearestDistM: number;
    }
  >();

  if (visualRangeM > 0) {
    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i]!;
      if (!ship.groupId || !isSightedOperationalShip(ship)) continue;
      const distM = Math.hypot(ship.positionM.x - subX, ship.positionM.z - subZ);
      if (distM > visualRangeM) continue;
      let agg = sightedByGroup.get(ship.groupId);
      if (!agg) {
        agg = {
          sumX: 0,
          sumZ: 0,
          sumSinH: 0,
          sumCosH: 0,
          sumSpeed: 0,
          count: 0,
          hasEscort: false,
          nearestDistM: Infinity,
        };
        sightedByGroup.set(ship.groupId, agg);
      }
      agg.sumX += ship.positionM.x;
      agg.sumZ += ship.positionM.z;
      const hRad = ship.headingDeg * DEG_TO_RAD;
      agg.sumSinH += Math.sin(hRad);
      agg.sumCosH += Math.cos(hRad);
      agg.sumSpeed += Math.max(0, ship.speedMps);
      agg.count++;
      if (ship.role && ship.role !== 'merchant') agg.hasEscort = true;
      if (distM < agg.nearestDistM) agg.nearestDistM = distM;
    }
  }

  const groupById = new Map<string, NavalGroupState>();
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    groupById.set(g.id, g);
  }

  const nextContacts: ConvoyContactRecord[] = [];
  const handledIds = new Set<string>();

  // 1. Update existing known contacts.
  for (let i = 0; i < contacts.length; i++) {
    const prev = contacts[i]!;
    handledIds.add(prev.id);
    const group = groupById.get(prev.id);
    const sighted = sightedByGroup.get(prev.id);

    if (sighted && sighted.count > 0 && group && group.status !== 'dissolved') {
      const pos: Vec2 = Object.freeze({
        x: sighted.sumX / sighted.count,
        z: sighted.sumZ / sighted.count,
      });
      const courseDeg =
        Math.hypot(sighted.sumSinH, sighted.sumCosH) > 1e-4
          ? normalizeHeadingDeg(Math.atan2(sighted.sumSinH, sighted.sumCosH) * RAD_TO_DEG)
          : prev.estimatedCourseDeg;
      const speedMps = sighted.sumSpeed / sighted.count;
      const wasNotVisual = prev.status !== 'detected';
      nextContacts.push(
        Object.freeze({
          id: prev.id,
          name: group.name,
          status: 'detected',
          source: 'visual',
          lastKnownPositionM: pos,
          estimatedCourseDeg: courseDeg,
          estimatedSpeedMps: speedMps,
          lastDetectedTimeS: timeS,
          estimatedPositionM: pos,
          uncertaintyRadiusM: cfg.visualBaseUncertaintyM,
          sightedVesselCount: sighted.count,
          escortsSighted: sighted.hasEscort || (prev.escortsSighted ?? false),
          nearestSightedShipDistanceM: sighted.nearestDistM,
          intelVersion: wasNotVisual ? prev.intelVersion + 1 : prev.intelVersion,
        }),
      );
      continue;
    }

    // If the convoy was visually observed right up to its dissolution, drop it cleanly.
    if (prev.status === 'detected' && (!group || group.status === 'dissolved')) {
      continue;
    }

    // Visual contact lost OR existing radio/lost track continues dead-reckoning.
    const nextStatus: ConvoyContactStatus = prev.status === 'detected' ? 'lost' : prev.status;
    const ageS = Math.max(0, timeS - prev.lastDetectedTimeS);
    if (ageS > cfg.contactRetentionAfterLostS) {
      continue;
    }

    const estimatedPositionM = deadReckonConvoyPosition(
      prev.lastKnownPositionM,
      prev.estimatedCourseDeg,
      prev.estimatedSpeedMps,
      ageS,
      cfg.maxDeadReckonAgeS,
    );
    const uncertaintyRadiusM = computeUncertaintyRadiusM(nextStatus, ageS, cfg);

    nextContacts.push(
      Object.freeze({
        ...prev,
        status: nextStatus,
        estimatedPositionM,
        uncertaintyRadiusM,
        sightedVesselCount: nextStatus === 'lost' ? prev.sightedVesselCount : null,
        nearestSightedShipDistanceM: null,
      }),
    );
  }

  // 2. Register newly sighted convoy groups not previously in `contacts`.
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!;
    if (handledIds.has(group.id) || group.status === 'dissolved') continue;
    const sighted = sightedByGroup.get(group.id);
    if (!sighted || sighted.count === 0) continue;

    const pos: Vec2 = Object.freeze({
      x: sighted.sumX / sighted.count,
      z: sighted.sumZ / sighted.count,
    });
    const courseDeg =
      Math.hypot(sighted.sumSinH, sighted.sumCosH) > 1e-4
        ? normalizeHeadingDeg(Math.atan2(sighted.sumSinH, sighted.sumCosH) * RAD_TO_DEG)
        : null;
    const speedMps = sighted.sumSpeed / sighted.count;

    nextContacts.push(
      Object.freeze({
        id: group.id,
        name: group.name,
        status: 'detected',
        source: 'visual',
        lastKnownPositionM: pos,
        estimatedCourseDeg: courseDeg,
        estimatedSpeedMps: speedMps,
        lastDetectedTimeS: timeS,
        estimatedPositionM: pos,
        uncertaintyRadiusM: cfg.visualBaseUncertaintyM,
        sightedVesselCount: sighted.count,
        escortsSighted: sighted.hasEscort,
        nearestSightedShipDistanceM: sighted.nearestDistM,
        intelVersion: 1,
      }),
    );
  }

  if (nextContacts.length === 0 && contacts.length === 0) return contacts;
  return Object.freeze(nextContacts);
}
