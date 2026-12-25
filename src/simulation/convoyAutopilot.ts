import type {
  ConvoyContactConfig,
  ConvoyContactRecord,
  ConvoyContactStatus,
} from './convoyContacts.ts';
import { DEG_TO_RAD, clamp } from './math.ts';
import { bearingToDeg, etaS } from './route.ts';
import type { Vec2 } from './types.ts';

/**
 * Automatic navigation & convoy-interception autopilot service (pure TypeScript).
 *
 * Centralizes moving-convoy route calculation, periodic recalculation throttling,
 * safe arrival standoff and contact-loss handling independently of submarine steering
 * physics (`steering.ts` / `navigation.ts`) and chart rendering (`chartStation.ts`).
 *
 * Consumes ONLY player-discovered `ConvoyContactRecord`s — never reads raw `NavalShipState`
 * or `NavalGroupState` truth directly.
 */

export interface ConvoyAutopilotConfig {
  /** Convoy contact detection, dead-reckoning & uncertainty tuning. */
  readonly contacts: ConvoyContactConfig;
  /** Safe arrival distance from an actively detected convoy center at which autopilot disengages, m. */
  readonly arrivalDistanceM: number;
  /** Minimum safety clearance from any visually sighted vessel of the convoy, m. */
  readonly vesselSafetyClearanceM: number;
  /** Arrival distance from an unconfirmed/lost estimated datum before reporting no contact, m. */
  readonly estimatedArrivalDistanceM: number;
  /** Standoff margin applied to plotted destination outside a live/radio convoy track, m. */
  readonly standoffOffsetM: number;
  /** Minimum simulated seconds between periodic moving-convoy route recalculations, s. */
  readonly recalculateIntervalS: number;
  /** Minimum destination displacement before replacing the cached route on a periodic check, m. */
  readonly minRepathShiftM: number;
  /** Maximum lead-time horizon for moving-target intercept prediction, s. */
  readonly maxInterceptLeadS: number;
  /** Minimum submarine forward speed required for intercept lead & ETA calculation, m/s. */
  readonly minClosingSpeedMps: number;
}

export type ConvoyAutopilotStatus =
  'idle' | 'active' | 'arrived' | 'reachedEstimateNoContact' | 'cancelled' | 'targetDissolved';

export interface ConvoyAutopilotState {
  readonly status: ConvoyAutopilotStatus;
  readonly targetContactId: string | null;
  readonly targetName: string;
  readonly contactStatus: ConvoyContactStatus | null;
  /** Calculated safe approach / intercept destination point (world XZ, m). */
  readonly destinationM: Vec2 | null;
  /** Ordered compass course fed to the submarine's helmsman, deg [0, 360). */
  readonly orderedHeadingDeg: number | null;
  /** Distance remaining from the submarine to the destination point, m. */
  readonly remainingDistanceM: number;
  /** Estimated time of arrival at present speed, s (null when not making way). */
  readonly etaS: number | null;
  /** Simulated time of the last route recalculation, s. */
  readonly lastRecalcTimeS: number;
  /** Last `ConvoyContactRecord.intelVersion` incorporated into the route. */
  readonly lastIntelVersion: number;
  /** True if contact was lost at any point during the current engagement (for recovery notices). */
  readonly contactWasLost: boolean;
  /** Simulated time when contact was last recovered while active (0 if none). */
  readonly lastRecoveredTimeS: number;
}

export const IDLE_CONVOY_AUTOPILOT: ConvoyAutopilotState = Object.freeze({
  status: 'idle',
  targetContactId: null,
  targetName: '',
  contactStatus: null,
  destinationM: null,
  orderedHeadingDeg: null,
  remainingDistanceM: 0,
  etaS: null,
  lastRecalcTimeS: Number.NEGATIVE_INFINITY,
  lastIntelVersion: 0,
  contactWasLost: false,
  lastRecoveredTimeS: 0,
});

/**
 * Solves a moving-target intercept destination from player-known contact intel only.
 * Places the approach destination at a safe standoff outside a live convoy so the
 * autopilot never steers directly into the convoy's ships.
 */
export function computeConvoyInterceptDestination(
  submarinePosM: Vec2,
  submarineSpeedMps: number,
  contact: ConvoyContactRecord,
  cfg: ConvoyAutopilotConfig,
): Vec2 {
  const est = contact.estimatedPositionM;
  const rx = est.x - submarinePosM.x;
  const rz = est.z - submarinePosM.z;
  const distM = Math.hypot(rx, rz);
  if (distM < 1) return est;

  const targetSpeed =
    contact.estimatedSpeedMps !== null && Number.isFinite(contact.estimatedSpeedMps)
      ? Math.max(0, contact.estimatedSpeedMps)
      : 0;
  const hasCourse =
    contact.estimatedCourseDeg !== null &&
    Number.isFinite(contact.estimatedCourseDeg) &&
    targetSpeed > 0.1;

  let interceptX = est.x;
  let interceptZ = est.z;

  if (hasCourse) {
    const courseRad = contact.estimatedCourseDeg! * DEG_TO_RAD;
    const vx = Math.sin(courseRad) * targetSpeed;
    const vz = Math.cos(courseRad) * targetSpeed;

    let leadS = 0;
    const ownSpeed = Math.max(0, submarineSpeedMps);
    if (ownSpeed >= cfg.minClosingSpeedMps) {
      const a = targetSpeed * targetSpeed - ownSpeed * ownSpeed;
      const b = 2 * (rx * vx + rz * vz);
      const c = distM * distM;
      if (Math.abs(a) < 1e-4) {
        leadS = b < -1e-4 ? -c / b : distM / Math.max(ownSpeed, 2);
      } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const sqrtDisc = Math.sqrt(disc);
          const t1 = (-b - sqrtDisc) / (2 * a);
          const t2 = (-b + sqrtDisc) / (2 * a);
          const candidates: number[] = [];
          if (t1 > 0) candidates.push(t1);
          if (t2 > 0) candidates.push(t2);
          leadS =
            candidates.length > 0
              ? Math.min(...candidates)
              : Math.min(distM / Math.max(ownSpeed, 2), cfg.maxInterceptLeadS * 0.35);
        } else {
          // Convoy faster and pulling away: bounded lead pursuit.
          leadS = Math.min(distM / Math.max(ownSpeed, 2), cfg.maxInterceptLeadS * 0.35);
        }
      }
    } else {
      // Boat nearly stopped: show a short preview lead based on nominal closing speed.
      leadS = Math.min(distM / 4, cfg.maxInterceptLeadS * 0.25);
    }

    // Smoothly taper intercept lead as the submarine approaches the arrival perimeter.
    const taperStartM = cfg.arrivalDistanceM * 1.8;
    const taperEndM = cfg.arrivalDistanceM * 1.05;
    const leadTaper = clamp((distM - taperEndM) / Math.max(1, taperStartM - taperEndM), 0, 1);
    const clampedLeadS = clamp(leadS, 0, cfg.maxInterceptLeadS) * leadTaper;

    interceptX = est.x + vx * clampedLeadS;
    interceptZ = est.z + vz * clampedLeadS;
  }

  // Apply safe standoff offset for detected/radio convoys so destination stays outside the formation.
  const standoffM = contact.status === 'lost' ? 0 : cfg.standoffOffsetM;
  if (standoffM > 0) {
    const dx = submarinePosM.x - interceptX;
    const dz = submarinePosM.z - interceptZ;
    const approachDistM = Math.hypot(dx, dz);
    if (approachDistM > standoffM) {
      const scale = standoffM / approachDistM;
      interceptX += dx * scale;
      interceptZ += dz * scale;
    } else if (distM > 1) {
      // Already close to predicted intercept: hold a point at standoff on current bearing.
      const scale = Math.min(standoffM, distM) / distM;
      interceptX = est.x - rx * scale;
      interceptZ = est.z - rz * scale;
    }
  }

  return Object.freeze({ x: interceptX, z: interceptZ });
}

/** Engages automatic navigation toward a player-discovered convoy contact. */
export function engageConvoyAutopilot(
  contact: ConvoyContactRecord,
  submarinePosM: Vec2,
  submarineSpeedMps: number,
  timeS: number,
  cfg: ConvoyAutopilotConfig,
): ConvoyAutopilotState {
  const destinationM = computeConvoyInterceptDestination(
    submarinePosM,
    submarineSpeedMps,
    contact,
    cfg,
  );
  const remainingDistanceM = Math.hypot(
    destinationM.x - submarinePosM.x,
    destinationM.z - submarinePosM.z,
  );
  const orderedHeadingDeg =
    remainingDistanceM > 1
      ? bearingToDeg(submarinePosM, destinationM)
      : bearingToDeg(submarinePosM, contact.estimatedPositionM);

  return Object.freeze({
    status: 'active',
    targetContactId: contact.id,
    targetName: contact.name,
    contactStatus: contact.status,
    destinationM,
    orderedHeadingDeg,
    remainingDistanceM,
    etaS: etaS(remainingDistanceM, submarineSpeedMps, cfg.minClosingSpeedMps),
    lastRecalcTimeS: timeS,
    lastIntelVersion: contact.intelVersion,
    contactWasLost: contact.status === 'lost',
    lastRecoveredTimeS: 0,
  });
}

/** Cancels active convoy autopilot (manual override or explicit cancel button). */
export function cancelConvoyAutopilot(state: ConvoyAutopilotState): ConvoyAutopilotState {
  if (state.status !== 'active') return state;
  return Object.freeze({
    ...state,
    status: 'cancelled',
    orderedHeadingDeg: null,
    etaS: null,
  });
}

export interface StepConvoyAutopilotInput {
  readonly state: ConvoyAutopilotState;
  readonly contacts: readonly ConvoyContactRecord[];
  readonly submarinePosM: Vec2;
  readonly submarineSpeedMps: number;
  readonly submarineImploded: boolean;
  readonly timeS: number;
}

export interface StepConvoyAutopilotResult {
  readonly state: ConvoyAutopilotState;
  /** Course order to feed into submarine steering this tick, or null if not steering. */
  readonly headingDeg: number | null;
}

/**
 * Advances the convoy autopilot by one simulation tick (pure).
 * - Recalculates route only on cadence, intel update, or status transition (never needlessly every frame).
 * - Detects safe arrival at live contact zone (preventing convoy collision) or arrival at lost datum.
 * - Never modifies speed or depth; returns only an ordered compass heading for the helmsman.
 */
export function stepConvoyAutopilot(
  input: StepConvoyAutopilotInput,
  cfg: ConvoyAutopilotConfig,
): StepConvoyAutopilotResult {
  const { state, contacts, submarinePosM, submarineSpeedMps, submarineImploded, timeS } = input;
  if (state.status !== 'active' || !state.targetContactId) {
    return { state, headingDeg: null };
  }
  if (submarineImploded) {
    return { state: cancelConvoyAutopilot(state), headingDeg: null };
  }

  const contact = contacts.find((c) => c.id === state.targetContactId);
  if (!contact) {
    return {
      state: Object.freeze({
        ...state,
        status: 'targetDissolved',
        orderedHeadingDeg: null,
        etaS: null,
      }),
      headingDeg: null,
    };
  }

  const distToEstimatedM = Math.hypot(
    contact.estimatedPositionM.x - submarinePosM.x,
    contact.estimatedPositionM.z - submarinePosM.z,
  );

  // 1. Live visual contact arrival check: stop safely outside the convoy and never collide with ships.
  if (contact.status === 'detected') {
    const tooCloseToShip =
      contact.nearestSightedShipDistanceM !== null &&
      contact.nearestSightedShipDistanceM <= cfg.vesselSafetyClearanceM;
    if (distToEstimatedM <= cfg.arrivalDistanceM || tooCloseToShip) {
      return {
        state: Object.freeze({
          ...state,
          targetName: contact.name,
          contactStatus: contact.status,
          status: 'arrived',
          orderedHeadingDeg: null,
          remainingDistanceM: 0,
          etaS: null,
        }),
        headingDeg: null,
      };
    }
  }

  // 2. Unconfirmed / lost datum arrival check: notify player if reached without regaining contact.
  if (contact.status === 'lost' || contact.status === 'radio') {
    const distToDestM = state.destinationM
      ? Math.hypot(state.destinationM.x - submarinePosM.x, state.destinationM.z - submarinePosM.z)
      : distToEstimatedM;
    if (
      distToEstimatedM <= cfg.estimatedArrivalDistanceM ||
      (contact.status === 'lost' && distToDestM <= cfg.estimatedArrivalDistanceM)
    ) {
      return {
        state: Object.freeze({
          ...state,
          targetName: contact.name,
          contactStatus: contact.status,
          status: 'reachedEstimateNoContact',
          orderedHeadingDeg: null,
          remainingDistanceM: 0,
          etaS: null,
        }),
        headingDeg: null,
      };
    }
  }

  // 3. Detect contact loss / recovery transitions for immediate route refresh & player notices.
  const statusChanged = contact.status !== state.contactStatus;
  const intelUpdated = contact.intelVersion !== state.lastIntelVersion;
  const contactWasLost = state.contactWasLost || contact.status === 'lost';
  const recoveredNow =
    contact.status === 'detected' &&
    (state.contactStatus === 'lost' || (state.contactStatus === 'radio' && state.contactWasLost));
  const lastRecoveredTimeS = recoveredNow ? timeS : state.lastRecoveredTimeS;

  // 4. Throttled route recalculation (periodic cadence OR immediate on intel/status change).
  let destinationM = state.destinationM;
  let lastRecalcTimeS = state.lastRecalcTimeS;
  const periodicDue = timeS - state.lastRecalcTimeS >= cfg.recalculateIntervalS;
  if (!destinationM || statusChanged || intelUpdated || periodicDue) {
    const candidate = computeConvoyInterceptDestination(
      submarinePosM,
      submarineSpeedMps,
      contact,
      cfg,
    );
    const shiftM = destinationM
      ? Math.hypot(candidate.x - destinationM.x, candidate.z - destinationM.z)
      : Infinity;
    if (!destinationM || statusChanged || intelUpdated || shiftM >= cfg.minRepathShiftM) {
      destinationM = candidate;
    }
    lastRecalcTimeS = timeS;
  }

  const remainingDistanceM = Math.hypot(
    destinationM.x - submarinePosM.x,
    destinationM.z - submarinePosM.z,
  );

  // If the submarine is already on the standoff destination while contact is still unconfirmed radio,
  // shift directly toward the estimated datum so it either acquires visual sight or reaches the datum.
  let activeDestination = destinationM;
  if (
    contact.status === 'radio' &&
    remainingDistanceM <= cfg.estimatedArrivalDistanceM &&
    distToEstimatedM > cfg.estimatedArrivalDistanceM
  ) {
    activeDestination = contact.estimatedPositionM;
  }

  const finalRemainingM = Math.hypot(
    activeDestination.x - submarinePosM.x,
    activeDestination.z - submarinePosM.z,
  );
  const headingDeg =
    finalRemainingM > 1
      ? bearingToDeg(submarinePosM, activeDestination)
      : bearingToDeg(submarinePosM, contact.estimatedPositionM);

  const nextState: ConvoyAutopilotState = Object.freeze({
    status: 'active',
    targetContactId: contact.id,
    targetName: contact.name,
    contactStatus: contact.status,
    destinationM: activeDestination,
    orderedHeadingDeg: headingDeg,
    remainingDistanceM: finalRemainingM,
    etaS: etaS(finalRemainingM, submarineSpeedMps, cfg.minClosingSpeedMps),
    lastRecalcTimeS,
    lastIntelVersion: contact.intelVersion,
    contactWasLost: contact.status === 'detected' ? false : contactWasLost,
    lastRecoveredTimeS,
  });

  return { state: nextState, headingDeg };
}
