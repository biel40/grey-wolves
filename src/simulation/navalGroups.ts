import { DEFAULT_NAVAL_GROUP_CONFIG, type NavalGroupConfig } from './config.ts';
import type { FormationGuidance, NavalGroupMemberRole } from './formationSteering.ts';
import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  moveToward,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import { createNavalVessel } from './ships.ts';
import type { NavalShipState, ShipClass, Vec2 } from './types.ts';
import { sanitizeWaypoints, type VesselPatrolRoute, type VesselWaypoint } from './vesselAi.ts';
import { getVesselClassConfig } from './vesselClasses.ts';
import type { VesselIntelEvent } from './vesselEvents.ts';

/**
 * Modular, data-driven convoy & escort group layer (pure TypeScript).
 *
 * Manages group membership, shared navigation objectives, moving formation slots,
 * abstract non-omniscient group alerts and clean dissolution when members are lost.
 * Individual vessels retain their own AI controller, perception, damage state and lifecycle;
 * station-keeping and collision avoidance live in `formationSteering.ts`.
 */

export type NavalGroupStatus = 'forming' | 'cruising' | 'alerted' | 'arrived' | 'dissolved';

export type NavalGroupEventKind =
  | 'groupFormed'
  | 'memberDamaged'
  | 'memberLost'
  | 'contactShared'
  | 'alertCleared'
  | 'groupArrived'
  | 'groupDissolved';

/** Station offset relative to group reference heading (+rightM starboard, +forwardM ahead), m. */
export interface FormationSlotOffset {
  readonly rightM: number;
  readonly forwardM: number;
}

export interface NavalGroupMember {
  /** Stable patrol phase even after a neighbour drops out. */
  readonly patrolIndex?: number;
  readonly recalled?: boolean;
  readonly shipId: string;
  readonly role: NavalGroupMemberRole;
  readonly slot: FormationSlotOffset;
  /** Last observed hit count on this member (detects fresh damage without omniscient polling). */
  readonly lastKnownHits: number;
  readonly foundering?: boolean;
}

export interface NavalGroupEvent {
  readonly id: number;
  readonly timeS: number;
  readonly kind: NavalGroupEventKind;
  readonly reportKind?: VesselIntelEvent['kind'];
  readonly shipId?: string;
  readonly datumM?: Vec2;
}

/** Immutable runtime state of one configurable naval group (convoy or escort formation). */
export interface NavalGroupState {
  readonly id: string;
  readonly name: string;
  readonly status: NavalGroupStatus;
  /** Moving virtual formation reference point, world XZ metres. */
  readonly referenceM: Vec2;
  /** Current formation reference heading, deg [0, 360). */
  readonly headingDeg: number;
  /** Current formation reference speed, m/s. */
  readonly speedMps: number;
  /** Requested convoy cruise speed ceiling (capped by slowest member margin), m/s. */
  readonly cruiseSpeedMps: number;
  /** Shared navigation objectives. */
  readonly route: VesselPatrolRoute;
  /** Active (non-sunk) vessels currently sailing in this group. */
  readonly members: readonly NavalGroupMember[];
  /** Elapsed time spent in `forming` status, s. */
  readonly formingTimeS: number;
  /** Remaining duration of the current abstract group alert, s. */
  readonly alertRemainingS: number;
  /** Active bounded uncertain datum associated with the current group alert. */
  readonly alertDatumM: Vec2 | null;
  /** Simulation time of the last shared group alert broadcast, s. */
  readonly lastBroadcastS: number;
  readonly pendingDamage?: boolean;
  /** Bounded chronological log of group lifecycle & alert events. */
  readonly events: readonly NavalGroupEvent[];
  readonly nextEventId: number;
}

/** Data-driven member slot specification for configurable convoy compositions. */
export interface GroupMemberSpec {
  readonly id?: string;
  readonly name?: string;
  readonly shipClass: ShipClass;
  readonly role: NavalGroupMemberRole;
  /** Optional explicit formation offset; computed automatically when omitted. */
  readonly slot?: FormationSlotOffset;
  readonly maxHits?: number;
  readonly founderS?: number;
  readonly tonnageGrt?: number;
  readonly variant?: NavalShipState['variant'];
  readonly convoyType?: NavalShipState['convoyType'];
}

/** Configurable convoy / naval group composition (zero scenarios hardcoded in simulation). */
export interface NavalGroupComposition {
  readonly id: string;
  readonly name: string;
  readonly originM: Vec2;
  readonly headingDeg: number;
  readonly cruiseSpeedMps?: number;
  readonly route: readonly VesselWaypoint[];
  readonly loop?: boolean;
  /** Start vessels already on their formation stations (`cruising`) or offset to form up (`forming`). */
  readonly startFormed?: boolean;
  readonly members: readonly GroupMemberSpec[];
}

export interface NavalGroupPlan {
  readonly groups: readonly NavalGroupState[];
  readonly ships: readonly NavalShipState[];
  readonly guidance: ReadonlyMap<string, FormationGuidance>;
  readonly intel: ReadonlyMap<string, readonly VesselIntelEvent[]>;
}

export interface NavalGroupResolution {
  readonly groups: readonly NavalGroupState[];
  readonly ships: readonly NavalShipState[];
}

/** Projects a formation slot offset (`+rightM`, `+forwardM`) from `referenceM` along `headingDeg`. */
export function stationWorldPosition(
  referenceM: Vec2,
  headingDeg: number,
  slot: FormationSlotOffset,
): Vec2 {
  const rad = headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  return Object.freeze({
    x: referenceM.x + sinH * slot.forwardM + cosH * slot.rightM,
    z: referenceM.z + cosH * slot.forwardM - sinH * slot.rightM,
  });
}

/** Computes balanced default column/row and escort-screen offsets for any arbitrary member list. */
function defaultSlotsForMembers(
  specs: readonly GroupMemberSpec[],
  config: NavalGroupConfig,
): FormationSlotOffset[] {
  const merchantIndices: number[] = [];
  const escortIndices: number[] = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    if (!spec) continue;
    if (spec.role === 'merchant') merchantIndices.push(i);
    else escortIndices.push(i);
  }

  const slots: FormationSlotOffset[] = specs.map((s) => s.slot ?? { rightM: 0, forwardM: 0 });

  // Place merchants in a balanced grid (up to 3 columns wide).
  const cols = Math.min(3, Math.max(1, merchantIndices.length));
  const rows = Math.ceil(merchantIndices.length / cols);
  for (let k = 0; k < merchantIndices.length; k++) {
    const idx = merchantIndices[k]!;
    if (specs[idx]?.slot) continue;
    const col = k % cols;
    const row = Math.floor(k / cols);
    const rightM = (col - (cols - 1) / 2) * config.columnSpacingM;
    const forwardM = ((rows - 1) / 2 - row) * config.rowSpacingM;
    slots[idx] = Object.freeze({ rightM, forwardM });
  }

  // Place escorts symmetrically around the merchant screen perimeter (bow-flanks, quarters, ahead).
  const blockHalfW = ((cols - 1) / 2) * config.columnSpacingM;
  const blockHalfL = ((rows - 1) / 2) * config.rowSpacingM;
  const screenW = blockHalfW + config.screenDistanceM;
  const screenL = blockHalfL + config.screenDistanceM * 0.75;
  const escortTemplate: ReadonlyArray<FormationSlotOffset> = [
    { rightM: screenW, forwardM: screenL * 0.65 },
    { rightM: -screenW, forwardM: screenL * 0.65 },
    { rightM: 0, forwardM: screenL * 1.15 },
    { rightM: screenW, forwardM: -screenL * 0.65 },
    { rightM: -screenW, forwardM: -screenL * 0.65 },
    { rightM: 0, forwardM: -screenL * 1.1 },
  ];
  for (let k = 0; k < escortIndices.length; k++) {
    const idx = escortIndices[k]!;
    if (specs[idx]?.slot) continue;
    const tpl = escortTemplate[k % escortTemplate.length]!;
    slots[idx] = Object.freeze({ rightM: tpl.rightM, forwardM: tpl.forwardM });
  }

  return slots;
}

/**
 * Spawns a configurable naval group and its independent member `NavalShipState` entities.
 * Works for any arbitrary combination of merchant ships, destroyers, or future classes.
 */
export function spawnNavalGroup(
  composition: NavalGroupComposition,
  config: NavalGroupConfig = DEFAULT_NAVAL_GROUP_CONFIG,
): { readonly group: NavalGroupState; readonly ships: readonly NavalShipState[] } {
  const headingDeg = normalizeHeadingDeg(composition.headingDeg);
  const waypoints = sanitizeWaypoints(composition.route);
  const route: VesselPatrolRoute = Object.freeze({
    waypoints,
    loop: composition.loop ?? true,
    currentIndex: 0,
  });
  const slots = defaultSlotsForMembers(composition.members, config);

  // Respect the slowest member's sustainable cruise speed margin.
  let minAllowedSpeed = Infinity;
  for (let i = 0; i < composition.members.length; i++) {
    const m = composition.members[i];
    if (!m) continue;
    const cls = getVesselClassConfig(m.shipClass);
    const maxCruise = Math.min(
      cls.navigation.cruiseSpeedMps,
      cls.navigation.maxSpeedMps * config.speedMarginFraction,
    );
    if (maxCruise < minAllowedSpeed) minAllowedSpeed = maxCruise;
  }
  const fallbackSpeed = Number.isFinite(minAllowedSpeed) ? minAllowedSpeed : 4.5;
  const cruiseSpeedMps = clamp(
    composition.cruiseSpeedMps ?? fallbackSpeed,
    0.5,
    Number.isFinite(minAllowedSpeed) ? minAllowedSpeed : 12,
  );

  const startFormed = composition.startFormed ?? true;
  const initialStatus: NavalGroupStatus =
    composition.members.length === 0
      ? 'dissolved'
      : waypoints.length === 0
        ? 'arrived'
        : startFormed
          ? 'cruising'
          : 'forming';
  const initSpeed =
    initialStatus === 'cruising'
      ? cruiseSpeedMps
      : initialStatus === 'forming'
        ? cruiseSpeedMps * config.formingSpeedFactor
        : 0;

  const members: NavalGroupMember[] = [];
  const ships: NavalShipState[] = [];
  let merchantNum = 0;
  let escortNum = 0;
  let patrolIndex = 0;

  for (let i = 0; i < composition.members.length; i++) {
    const spec = composition.members[i];
    if (!spec) continue;
    const slot = slots[i]!;
    const id =
      spec.id ??
      (spec.role === 'merchant'
        ? `${composition.id}-merchant-${++merchantNum}`
        : `${composition.id}-escort-${++escortNum}`);
    const station = stationWorldPosition(composition.originM, headingDeg, slot);
    const vessel = createNavalVessel({
      id,
      ...(spec.name ? { name: spec.name } : {}),
      shipClass: spec.shipClass,
      positionM: station,
      headingDeg,
      speedMps: initSpeed,
      ...(spec.maxHits !== undefined ? { maxHits: spec.maxHits } : {}),
      ...(spec.founderS !== undefined ? { founderS: spec.founderS } : {}),
      ...(spec.tonnageGrt !== undefined ? { tonnageGrt: spec.tonnageGrt } : {}),
      waypoints,
      loopPatrol: composition.loop ?? true,
      initialAiState: waypoints.length > 0 ? 'PATROL' : 'IDLE',
      autonomous: true,
    });
    ships.push(
      Object.freeze({
        ...vessel,
        groupId: composition.id,
        ...(spec.variant ? { variant: spec.variant } : {}),
        ...(spec.convoyType ? { convoyType: spec.convoyType } : {}),
      }),
    );
    members.push(
      Object.freeze({
        shipId: id,
        role: spec.role,
        ...(config.screenPatrol && spec.role === 'escort' ? { patrolIndex: patrolIndex++ } : {}),
        slot,
        lastKnownHits: 0,
      }),
    );
  }

  const group: NavalGroupState = Object.freeze({
    id: composition.id,
    name: composition.name,
    status: initialStatus,
    referenceM: Object.freeze({ x: composition.originM.x, z: composition.originM.z }),
    headingDeg,
    speedMps: initSpeed,
    cruiseSpeedMps,
    route,
    members: Object.freeze(members),
    formingTimeS: 0,
    alertRemainingS: 0,
    alertDatumM: null,
    lastBroadcastS: -Infinity,
    events: Object.freeze([]),
    nextEventId: 1,
  });

  return { group, ships: Object.freeze(ships) };
}

function appendGroupEvent(
  events: readonly NavalGroupEvent[],
  nextId: number,
  maxLog: number,
  event: Omit<NavalGroupEvent, 'id'>,
): { readonly events: readonly NavalGroupEvent[]; readonly nextEventId: number } {
  const entry: NavalGroupEvent = Object.freeze({ id: nextId, ...event });
  const limit = Math.max(1, Math.round(maxLog));
  const next =
    events.length >= limit
      ? [...events.slice(events.length - limit + 1), entry]
      : [...events, entry];
  return { events: Object.freeze(next), nextEventId: nextId + 1 };
}

function deterministicShareJitter(groupId: string, eventId: number, radiusM: number): Vec2 {
  let h = 0x811c9dc5 ^ Math.imul(eventId, 0x9e3779b1);
  for (let i = 0; i < groupId.length; i++) {
    h ^= groupId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const angle = ((h & 0xffff) / 0xffff) * Math.PI * 2;
  const dist = (0.3 + 0.65 * (((h >>> 16) & 0xffff) / 0xffff)) * radiusM;
  return Object.freeze({ x: Math.sin(angle) * dist, z: Math.cos(angle) * dist });
}

function isOperationalMember(ship: NavalShipState): boolean {
  const st = ship.ai?.state;
  return (
    ship.damageState !== 'sunk' &&
    ship.damageState !== 'heavilyDamaged' &&
    st !== 'DISABLED' &&
    st !== 'SINKING' &&
    st !== 'DESTROYED'
  );
}

/**
 * Pre-step group planner (called before `stepShips`):
 * - Advances each active group's formation reference along its shared route.
 * - Computes per-member `FormationGuidance` (`stationM`, `headingDeg`, `speedMps`).
 * - Relays abstract, bounded uncertain group alerts to up to `respondersPerAlert` escorts.
 */
export function planNavalGroups(
  groups: readonly NavalGroupState[],
  ships: readonly NavalShipState[],
  timeS: number,
  dtS: number,
  config: NavalGroupConfig = DEFAULT_NAVAL_GROUP_CONFIG,
  observations?: ReadonlyMap<string, readonly VesselIntelEvent[]>,
): NavalGroupPlan {
  const guidance = new Map<string, FormationGuidance>();
  const intel = new Map<string, VesselIntelEvent[]>();
  if (groups.length === 0) {
    return { groups, ships, guidance, intel };
  }

  const shipById = new Map<string, NavalShipState>();
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (s) shipById.set(s.id, s);
  }

  const nextGroups: NavalGroupState[] = [];

  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];
    if (!group) continue;

    if (group.status === 'dissolved' || group.members.length === 0) {
      nextGroups.push(group);
      continue;
    }

    // Gather currently mobile members to compute pace & forming completion.
    const mobileMembers: Array<{ readonly mem: NavalGroupMember; readonly ship: NavalShipState }> =
      [];
    const mobileMerchants: NavalShipState[] = [];
    for (let m = 0; m < group.members.length; m++) {
      const mem = group.members[m];
      if (!mem) continue;
      const ship = shipById.get(mem.shipId);
      if (!ship || !isOperationalMember(ship)) continue;
      mobileMembers.push({ mem, ship });
      if (mem.role === 'merchant') mobileMerchants.push(ship);
    }

    // The last escorts on the roster guard the convoy even if their own sensors pick up
    // the target. They retain local targeting and weapons. Always leave a hunter if possible.
    const patrol = config.screenPatrol;
    let firstGuard = Infinity;
    if (patrol && mobileMerchants.length) {
      let reserve = Math.min(
        config.minScreenEscorts ?? 0,
        mobileMembers.length - mobileMerchants.length - 1,
      );
      for (let i = mobileMembers.length - 1; i >= 0 && reserve > 0; i--) {
        const index = mobileMembers[i]!.mem.patrolIndex;
        if (index !== undefined) {
          firstGuard = index;
          reserve--;
        }
      }
    }
    let status: NavalGroupStatus = group.status;
    let formingTimeS = group.formingTimeS;
    let alertRemainingS = Math.max(0, group.alertRemainingS - dtS);
    let alertDatumM = group.alertDatumM;
    let lastBroadcastS = group.lastBroadcastS;
    let events = group.events;
    let nextEventId = group.nextEventId;

    // 1. Check forming completion (all mobile members within tolerance or timeout reached).
    if (status === 'forming') {
      formingTimeS += dtS;
      let allInPlace = mobileMembers.length > 0;
      for (let i = 0; i < mobileMembers.length; i++) {
        const entry = mobileMembers[i]!;
        const stPos = stationWorldPosition(group.referenceM, group.headingDeg, entry.mem.slot);
        if (
          Math.hypot(stPos.x - entry.ship.positionM.x, stPos.z - entry.ship.positionM.z) >
          config.formingToleranceM
        ) {
          allInPlace = false;
          break;
        }
      }
      if (allInPlace || formingTimeS >= config.formingTimeoutS) {
        status = 'cruising';
        const logged = appendGroupEvent(events, nextEventId, config.maxEventLog, {
          timeS,
          kind: 'groupFormed',
        });
        events = logged.events;
        nextEventId = logged.nextEventId;
      }
    }

    // Damage is queued after navigation. Consume it once, even on a broadcast tick.
    // Only local sensor events may initiate a relay. Never echo another ship's report.
    let broadcastDatum = group.pendingDamage ? alertDatumM : null;
    let triggerShipId: string | null = null;
    let reportKind: VesselIntelEvent['kind'] | undefined;
    if (
      !broadcastDatum &&
      observations?.size &&
      (status !== 'alerted' || timeS - lastBroadcastS >= config.reportCooldownS)
    ) {
      for (const { ship } of mobileMembers) {
        const reports = observations.get(ship.id);
        if (!reports) continue;
        for (const report of reports) {
          if (
            !report.positionM ||
            report.kind === 'smokeSighting' ||
            report.source === 'detection:clue' ||
            report.kind === 'damagedVesselCue'
          )
            continue;
          broadcastDatum = report.positionM;
          triggerShipId = ship.id;
          reportKind = report.kind;
          break;
        }
        if (broadcastDatum) break;
      }
    }
    if (broadcastDatum) {
      status = 'alerted';
      alertRemainingS = Math.max(alertRemainingS, config.alertDurationS);
      alertDatumM = broadcastDatum;
      lastBroadcastS = timeS;

      // Pick available escorts while keeping `minScreenEscorts` on convoy screen when merchants remain.
      const minScreen = config.minScreenEscorts ?? 0;
      let totalOperationalEscorts = 0;
      let alreadyDetachedEscorts = 0;
      const onScreenCandidates: Array<{ readonly ship: NavalShipState; readonly dist: number }> =
        [];
      const detachedCandidates: Array<{ readonly ship: NavalShipState; readonly dist: number }> =
        [];
      for (let i = 0; i < mobileMembers.length; i++) {
        const entry = mobileMembers[i]!;
        if (entry.mem.role !== 'escort') continue;
        totalOperationalEscorts++;
        if ((entry.mem.patrolIndex ?? -1) >= firstGuard || entry.mem.recalled) continue;
        const est = entry.ship.ai?.state ?? 'PATROL';
        const onStation = est === 'IDLE' || est === 'PATROL' || est === 'RETURNING_TO_PATROL';
        if (!onStation || entry.ship.id === triggerShipId) alreadyDetachedEscorts++;
        if (entry.ship.id === triggerShipId) continue;
        if (est === 'ENGAGING' || entry.ship.targeting?.selectedTarget) continue;
        const dist = Math.hypot(
          broadcastDatum.x - entry.ship.positionM.x,
          broadcastDatum.z - entry.ship.positionM.z,
        );
        if (onStation) onScreenCandidates.push({ ship: entry.ship, dist });
        else detachedCandidates.push({ ship: entry.ship, dist });
      }
      const sortByDist = (
        a: { readonly ship: NavalShipState; readonly dist: number },
        b: { readonly ship: NavalShipState; readonly dist: number },
      ) => a.dist - b.dist || (a.ship.id < b.ship.id ? -1 : 1);
      onScreenCandidates.sort(sortByDist);
      detachedCandidates.sort(sortByDist);

      const reserveActive = mobileMerchants.length > 0 && totalOperationalEscorts > minScreen;
      const maxNewFromScreen = reserveActive
        ? Math.max(
            0,
            Math.min(
              config.respondersPerAlert,
              totalOperationalEscorts - minScreen - alreadyDetachedEscorts,
            ),
          )
        : config.respondersPerAlert;

      const selectedResponders: NavalShipState[] = [];
      for (let r = 0; r < Math.min(maxNewFromScreen, onScreenCandidates.length); r++) {
        selectedResponders.push(onScreenCandidates[r]!.ship);
      }
      // Refresh an already-detached investigator when the screen reserve keeps other escorts on station.
      if (selectedResponders.length === 0 && detachedCandidates.length > 0) {
        selectedResponders.push(detachedCandidates[0]!.ship);
      }

      const jitter = deterministicShareJitter(group.id, nextEventId, config.reportErrorM);
      const sharedPos: Vec2 = Object.freeze({
        x: broadcastDatum.x + jitter.x,
        z: broadcastDatum.z + jitter.z,
      });
      for (let r = 0; r < selectedResponders.length; r++) {
        const escort = selectedResponders[r]!;
        let list = intel.get(escort.id);
        if (!list) {
          list = [];
          intel.set(escort.id, list);
        }
        list.push({
          kind: 'distressReport',
          positionM: sharedPos,
          confidence: config.sharedIntelConfidence,
          source: `groupAlert:${group.id}`,
        });
      }
      const logged = appendGroupEvent(events, nextEventId, config.maxEventLog, {
        timeS,
        kind: 'contactShared',
        ...(triggerShipId ? { shipId: triggerShipId } : {}),
        ...(reportKind ? { reportKind } : {}),
        datumM: sharedPos,
      });
      events = logged.events;
      nextEventId = logged.nextEventId;
    } else if (status === 'alerted' && alertRemainingS <= 0) {
      status = 'cruising';
      alertDatumM = null;
      const logged = appendGroupEvent(events, nextEventId, config.maxEventLog, {
        timeS,
        kind: 'alertCleared',
      });
      events = logged.events;
      nextEventId = logged.nextEventId;
    }

    // 3. Compute sustainable group speed (paced to slowest mobile merchant/member with margin).
    const paceGroup =
      mobileMerchants.length > 0 ? mobileMerchants : mobileMembers.map((e) => e.ship);
    let maxSustainableSpeed = group.cruiseSpeedMps;
    if (paceGroup.length === 0) {
      maxSustainableSpeed = 0;
    } else {
      for (let i = 0; i < paceGroup.length; i++) {
        const s = paceGroup[i]!;
        const cls = getVesselClassConfig(s.shipClass);
        const dmgScale =
          !config.leaveStragglers && s.damageState === 'damaged' ? config.damagedSpeedFactor : 1;
        const limit = cls.navigation.maxSpeedMps * config.speedMarginFraction * dmgScale;
        if (limit < maxSustainableSpeed) maxSustainableSpeed = limit;
      }
    }

    let desiredSpeed = maxSustainableSpeed;
    if (status === 'forming') {
      desiredSpeed = Math.min(
        maxSustainableSpeed,
        group.cruiseSpeedMps * config.formingSpeedFactor,
      );
    } else if (status === 'alerted') {
      desiredSpeed = Math.min(maxSustainableSpeed, group.cruiseSpeedMps * config.alertSpeedFactor);
    } else if (status === 'arrived') {
      desiredSpeed = 0;
    }

    // 4. Advance virtual formation reference smoothly along shared route objectives.
    let refX = group.referenceM.x;
    let refZ = group.referenceM.z;
    let headingDeg = group.headingDeg;
    let route = group.route;

    if (route.waypoints.length > 0 && status !== 'arrived' && paceGroup.length > 0) {
      const count = route.waypoints.length;
      let idx = clamp(Math.floor(route.currentIndex), 0, count - 1);
      let wp = route.waypoints[idx]!;
      let dist = Math.hypot(wp.x - refX, wp.z - refZ);
      let advanced = 0;

      while (dist <= config.objectiveArrivalRadiusM && advanced < count) {
        if (idx + 1 >= count) {
          if (!route.loop) {
            status = 'arrived';
            desiredSpeed = 0;
            const logged = appendGroupEvent(events, nextEventId, config.maxEventLog, {
              timeS,
              kind: 'groupArrived',
            });
            events = logged.events;
            nextEventId = logged.nextEventId;
            break;
          }
          idx = 0;
        } else {
          idx++;
        }
        wp = route.waypoints[idx]!;
        dist = Math.hypot(wp.x - refX, wp.z - refZ);
        advanced++;
      }

      if (idx !== route.currentIndex) {
        route = Object.freeze({ ...route, currentIndex: idx });
      }

      if (status !== 'arrived') {
        if (wp.speedMps !== undefined) {
          desiredSpeed = Math.min(desiredSpeed, wp.speedMps);
        }
        const desiredHeading = normalizeHeadingDeg(
          Math.atan2(wp.x - refX, wp.z - refZ) * RAD_TO_DEG,
        );
        const err = shortestHeadingDeltaDeg(headingDeg, desiredHeading);
        const maxStep = config.referenceTurnRateDegPerS * dtS;
        if (Math.abs(err) <= maxStep) {
          headingDeg = desiredHeading;
        } else {
          headingDeg = normalizeHeadingDeg(headingDeg + Math.sign(err) * maxStep);
        }
      }
    }

    const speedMps = moveToward(group.speedMps, desiredSpeed, 0.14 * dtS);
    const rad = headingDeg * DEG_TO_RAD;
    refX += Math.sin(rad) * speedMps * dtS;
    refZ += Math.cos(rad) * speedMps * dtS;
    const nextRef: Vec2 = Object.freeze({ x: refX, z: refZ });

    // 5. Emit per-member FormationGuidance for station-keeping in `ships.ts`.
    for (let m = 0; m < group.members.length; m++) {
      const mem = group.members[m]!;
      const ship = shipById.get(mem.shipId);
      if (!ship || !isOperationalMember(ship)) continue;
      // Spread columns outwards while preserving the order of ships in each column.
      const scatter =
        status === 'alerted' && mem.role === 'merchant' && ship.damageState === 'intact';
      const side = Math.sign(mem.slot.rightM) || (mem.slot.forwardM < 0 ? -1 : 1);
      let slot =
        scatter && mem.slot.rightM !== 0
          ? { ...mem.slot, rightM: mem.slot.rightM + side * config.scatterM }
          : mem.slot;
      const index = mem.patrolIndex;
      if (patrol && index !== undefined && speedMps > 0) {
        const phase =
          (2 * Math.PI * timeS) / (patrol.periodS + index * patrol.periodSpreadS) + index * 2.4;
        slot = {
          rightM: slot.rightM + patrol.amplitudeM * Math.sin(phase),
          forwardM: slot.forwardM + patrol.amplitudeM * Math.cos(phase),
        };
      }
      guidance.set(mem.shipId, {
        ...(index !== undefined && (index >= firstGuard || mem.recalled)
          ? { holdScreen: true }
          : {}),
        alerted: status === 'alerted',
        groupId: group.id,
        role: mem.role,
        stationM: stationWorldPosition(nextRef, headingDeg, slot),
        headingDeg,
        speedMps: scatter ? speedMps * (1 + side * config.speedVariation) : speedMps,
      });
    }

    nextGroups.push(
      Object.freeze({
        ...group,
        status,
        referenceM: nextRef,
        headingDeg,
        speedMps,
        route,
        formingTimeS,
        alertRemainingS,
        alertDatumM,
        pendingDamage: false,
        lastBroadcastS,
        events,
        nextEventId,
      }),
    );
  }

  return {
    groups: Object.freeze(nextGroups),
    ships,
    guidance,
    intel,
  };
}

/**
 * Post-torpedo group resolver (called after `stepTorpedoes`):
 * - Detects newly struck members -> logs `memberDamaged` and raises group alert at the hit site.
 * - Detects newly sunk/removed members -> logs `memberLost`, removes them from active membership,
 *   and dissolves the group cleanly once zero active members remain.
 */
export function resolveNavalGroups(
  groups: readonly NavalGroupState[],
  ships: readonly NavalShipState[],
  timeS: number,
  config: NavalGroupConfig = DEFAULT_NAVAL_GROUP_CONFIG,
): NavalGroupResolution {
  if (groups.length === 0) return { groups, ships };

  const shipById = new Map<string, NavalShipState>();
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (s) shipById.set(s.id, s);
  }

  const detachedShipIds = new Set<string>();
  const nextGroups: NavalGroupState[] = [];
  let groupsChanged = false;

  for (let g = 0; g < groups.length; g++) {
    const group = groups[g];
    if (!group) continue;
    if (group.status === 'dissolved') {
      nextGroups.push(group);
      continue;
    }

    let status: NavalGroupStatus = group.status;
    let alertRemainingS = group.alertRemainingS;
    let alertDatumM = group.alertDatumM;
    let events = group.events;
    let nextEventId = group.nextEventId;
    const keptMembers: NavalGroupMember[] = [];
    let memberChanged = false;
    let pendingDamage = group.pendingDamage ?? false;
    function raiseAlert(position: Vec2) {
      status = 'alerted';
      pendingDamage = true;
      alertRemainingS =
        alertRemainingS > 0
          ? Math.max(
              config.alertDurationS,
              Math.min(config.maxAlertS, alertRemainingS + config.repeatIncidentS),
            )
          : config.alertDurationS;
      alertDatumM = position;
    }

    for (let m = 0; m < group.members.length; m++) {
      const mem = group.members[m]!;
      const ship = shipById.get(mem.shipId);

      // Sunk, destroyed, or removed vessel leaves active group membership cleanly.
      if (!ship || ship.damageState === 'sunk' || ship.ai?.state === 'DESTROYED') {
        memberChanged = true;
        if (ship) detachedShipIds.add(ship.id);
        const logged = appendGroupEvent(events, nextEventId, config.maxEventLog, {
          timeS,
          kind: 'memberLost',
          shipId: mem.shipId,
          ...(ship ? { datumM: ship.positionM } : {}),
        });
        events = logged.events;
        nextEventId = logged.nextEventId;
        if (ship) raiseAlert(ship.positionM);
        continue;
      }

      // Limit pursuit by the escort's distance from the convoy, never by the player's position.
      let recalled = mem.recalled ?? false;
      const patrol = config.screenPatrol;
      if (patrol && mem.role === 'escort') {
        const centre = recalled
          ? stationWorldPosition(group.referenceM, group.headingDeg, mem.slot)
          : group.referenceM;
        recalled =
          Math.hypot(ship.positionM.x - centre.x, ship.positionM.z - centre.z) >
          (recalled ? patrol.rejoinM : patrol.pursuitRadiusM);
      }
      // Detect fresh hull hits -> log `memberDamaged` and raise abstract group alert.
      const foundering = ship.damageState === 'heavilyDamaged';
      if (ship.hitCount > mem.lastKnownHits || (foundering && !mem.foundering)) {
        memberChanged = true;
        raiseAlert(ship.positionM);
        const logged = appendGroupEvent(events, nextEventId, config.maxEventLog, {
          timeS,
          kind: 'memberDamaged',
          shipId: ship.id,
          datumM: ship.positionM,
        });
        events = logged.events;
        nextEventId = logged.nextEventId;
        keptMembers.push(
          Object.freeze({ ...mem, recalled, foundering, lastKnownHits: ship.hitCount }),
        );
      } else if (recalled !== (mem.recalled ?? false)) {
        keptMembers.push(Object.freeze({ ...mem, recalled }));
        memberChanged = true;
      } else {
        keptMembers.push(mem);
      }
    }

    if (keptMembers.length === 0) {
      memberChanged = true;
      status = 'dissolved';
      alertRemainingS = 0;
      alertDatumM = null;
      const logged = appendGroupEvent(events, nextEventId, config.maxEventLog, {
        timeS,
        kind: 'groupDissolved',
      });
      events = logged.events;
      nextEventId = logged.nextEventId;
    }

    if (memberChanged) {
      groupsChanged = true;
      nextGroups.push(
        Object.freeze({
          ...group,
          status,
          speedMps: status === 'dissolved' ? 0 : group.speedMps,
          pendingDamage,
          members: Object.freeze(keptMembers),
          alertRemainingS,
          alertDatumM,
          events,
          nextEventId,
        }),
      );
    } else {
      nextGroups.push(group);
    }
  }

  let nextShips = ships;
  if (detachedShipIds.size > 0) {
    nextShips = ships.map((s) =>
      detachedShipIds.has(s.id) && s.groupId !== undefined ? { ...s, groupId: undefined } : s,
    );
  }

  return {
    groups: groupsChanged ? Object.freeze(nextGroups) : groups,
    ships: nextShips,
  };
}
