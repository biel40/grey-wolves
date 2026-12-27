import type { FormationSteeringConfig, VesselAvoidanceConfig } from './config.ts';
import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import type { NavalShipState, Vec2 } from './types.ts';
import {
  bearingToWaypointDeg,
  type VesselAiState,
  type VesselNavigationOrders,
} from './vesselAi.ts';
import type { VesselNavigationConfig } from './vesselClasses.ts';

/**
 * Pure helm helpers for vessels sailing in a naval group: station keeping on a moving
 * formation slot and game-oriented collision avoidance between surface hulls. Both only
 * adjust the orders a vessel's own AI controller produced; they never replace its FSM.
 */

/** Role a vessel plays inside its group (drives which AI states keep station). */
export type NavalGroupMemberRole = 'merchant' | 'escort';

/** Per-tick formation order for one group member, computed by the group layer. */
export interface FormationGuidance {
  readonly groupId: string;
  readonly role: NavalGroupMemberRole;
  readonly alerted?: boolean;
  readonly holdScreen?: boolean;
  /** World position of the member's station this tick, m. */
  readonly stationM: Vec2;
  /** Formation course, deg [0, 360). */
  readonly headingDeg: number;
  /** Formation speed, m/s (0 when the group has arrived). */
  readonly speedMps: number;
}

const STATION_KEEPING_ESCORT_STATES: ReadonlySet<VesselAiState> = new Set<VesselAiState>([
  'IDLE',
  'PATROL',
  'RETURNING_TO_PATROL',
]);

/** True when the member should follow its station instead of its own tactical orders. */
export function keepsStation(
  role: NavalGroupMemberRole,
  state: VesselAiState,
  holdScreen = false,
): boolean {
  if (state === 'DISABLED' || state === 'SINKING' || state === 'DESTROYED') return false;
  return holdScreen || role === 'merchant' || STATION_KEEPING_ESCORT_STATES.has(state);
}

/**
 * Station-keeping helm: steer at a point `stationLookaheadM` ahead of the station and
 * trim speed by the along-track error, so members hold slots smoothly through wheels.
 */
export function stationKeepingOrders(
  positionM: Vec2,
  guidance: FormationGuidance,
  nav: VesselNavigationConfig,
  steering: FormationSteeringConfig,
  speedCapMps: number,
  rejoining: boolean,
): VesselNavigationOrders {
  const rad = guidance.headingDeg * DEG_TO_RAD;
  const fx = Math.sin(rad);
  const fz = Math.cos(rad);
  const ex = guidance.stationM.x - positionM.x;
  const ez = guidance.stationM.z - positionM.z;
  const along = ex * fx + ez * fz;
  const distM = Math.hypot(ex, ez);
  const cap = clamp(speedCapMps, 0, nav.maxSpeedMps);

  // At a stopped formation, close the station directly and stop on it.
  if (guidance.speedMps <= 0) {
    const arrived = distM <= nav.waypointArrivalRadiusM;
    return {
      targetHeadingDeg: arrived
        ? guidance.headingDeg
        : bearingToWaypointDeg(positionM, guidance.stationM),
      targetSpeedMps: arrived ? 0 : Math.min(cap, steering.maxStationCorrectionMps),
      steeringEnabled: true,
    };
  }

  const leadX = guidance.stationM.x + fx * steering.stationLookaheadM;
  const leadZ = guidance.stationM.z + fz * steering.stationLookaheadM;
  const targetHeadingDeg = bearingToWaypointDeg(positionM, { x: leadX, z: leadZ });
  const correction = clamp(
    along * steering.stationSpeedGainPerS,
    -steering.maxStationCorrectionMps,
    steering.maxStationCorrectionMps,
  );
  const farBehind = rejoining || (distM > steering.rejoinDistanceM && along > 0);
  return {
    targetHeadingDeg,
    targetSpeedMps: farBehind ? cap : clamp(guidance.speedMps + correction, 0, cap),
    steeringEnabled: true,
  };
}

/** Collision-avoidance adjustment for one vessel (heading offset and speed scale). */
export interface AvoidanceAdjustment {
  readonly headingOffsetDeg: number;
  readonly speedFactor: number;
  /** Id of the most threatening neighbour, if any (diagnostics and tests). */
  readonly threatId: string | null;
}

const NO_AVOIDANCE: AvoidanceAdjustment = Object.freeze({
  headingOffsetDeg: 0,
  speedFactor: 1,
  threatId: null,
});

/**
 * Predicts the closest point of approach to every other afloat vessel and turns away from
 * the most threatening one (head-on threats turn to starboard), slowing when it is ahead.
 * Uses the pre-tick positions of `fleet` only, so the result is order-independent.
 */
export function computeAvoidance(
  self: NavalShipState,
  fleet: readonly NavalShipState[],
  config: VesselAvoidanceConfig,
): AvoidanceAdjustment {
  if (self.damageState === 'sunk') return NO_AVOIDANCE;
  const selfRad = self.headingDeg * DEG_TO_RAD;
  const svx = Math.sin(selfRad) * self.speedMps;
  const svz = Math.cos(selfRad) * self.speedMps;

  let worstThreat = 0;
  let worstRelBearing = 0;
  let worstId: string | null = null;

  for (let i = 0; i < fleet.length; i++) {
    const other = fleet[i];
    if (!other || other.id === self.id || other.damageState === 'sunk') continue;
    const dx = other.positionM.x - self.positionM.x;
    const dz = other.positionM.z - self.positionM.z;
    const clearanceM = (self.hull.halfLengthM + other.hull.halfLengthM) * config.clearanceFactor;
    const reachM = clearanceM + (self.speedMps + other.speedMps) * config.lookaheadS;
    if (dx * dx + dz * dz > reachM * reachM) continue;

    const oRad = other.headingDeg * DEG_TO_RAD;
    // Relative velocity of the other vessel seen from this one.
    const rvx = Math.sin(oRad) * other.speedMps - svx;
    const rvz = Math.cos(oRad) * other.speedMps - svz;
    const rv2 = rvx * rvx + rvz * rvz;
    const tca = rv2 > 1e-6 ? clamp(-(dx * rvx + dz * rvz) / rv2, 0, config.lookaheadS) : 0;
    const cx = dx + rvx * tca,
      cz = dz + rvz * tca;
    const cpa2 = cx * cx + cz * cz;
    if (cpa2 >= clearanceM * clearanceM) continue;
    const cpaM = Math.sqrt(cpa2);

    const urgency = 1 - tca / config.lookaheadS;
    const threat = (1 - cpaM / clearanceM) * (0.35 + 0.65 * urgency);
    if (
      threat > worstThreat ||
      (threat === worstThreat && worstId !== null && other.id < worstId)
    ) {
      worstThreat = threat;
      worstId = other.id;
      worstRelBearing = shortestHeadingDeltaDeg(
        self.headingDeg,
        normalizeHeadingDeg(Math.atan2(dx, dz) * RAD_TO_DEG),
      );
    }
  }

  if (worstId === null) return NO_AVOIDANCE;
  const threat = clamp(worstThreat, 0, 1);
  // Turn away from the threat's side; a threat (nearly) dead ahead always turns to starboard.
  const turnSign = Math.abs(worstRelBearing) < 12 ? 1 : worstRelBearing > 0 ? -1 : 1;
  const ahead = Math.abs(worstRelBearing) < 90;
  return {
    headingOffsetDeg: turnSign * config.maxTurnDeg * threat,
    speedFactor: ahead ? 1 - (1 - config.minSpeedFactor) * threat : 1,
    threatId: worstId,
  };
}

/** Applies an avoidance adjustment to helm orders. */
export function applyAvoidance(
  orders: VesselNavigationOrders,
  adjustment: AvoidanceAdjustment,
): VesselNavigationOrders {
  if (adjustment.threatId === null || !orders.steeringEnabled) return orders;
  return {
    targetHeadingDeg: normalizeHeadingDeg(orders.targetHeadingDeg + adjustment.headingOffsetDeg),
    targetSpeedMps: orders.targetSpeedMps * adjustment.speedFactor,
    steeringEnabled: true,
  };
}
