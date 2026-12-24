import { RAD_TO_DEG, clamp, normalizeHeadingDeg, shortestHeadingDeltaDeg } from './math.ts';
import type { VesselDamageState } from './structuralDamage.ts';
import type { VesselTargetingState } from './targetingSystem.ts';
import type { ShipDamageState, Vec2 } from './types.ts';
import type { VesselClassConfig } from './vesselClasses.ts';
import {
  ASW_TACTICAL_STATES,
  EMPTY_VESSEL_KNOWLEDGE,
  isAswTacticalState,
  isVesselAiState,
  VESSEL_AI_STATES,
  type AswTacticalState,
  type VesselAiState,
  type VesselFsmLifecycleEvent,
  type VesselIntelEvent,
  type VesselKnowledge,
  type VesselStateTransitionEvent,
  type VesselTransitionReason,
} from './vesselEvents.ts';
import {
  buildSearchPattern,
  createInitialFsmSnapshot,
  resolveDamageOverrideState,
  stepVesselFsm,
  ZERO_VESSEL_COOLDOWNS,
  type VesselFsmCallbacks,
  type VesselFsmConfig,
  type VesselFsmCooldowns,
  type VesselSearchPattern,
} from './vesselFsm.ts';

export { ASW_TACTICAL_STATES, isAswTacticalState, isVesselAiState, VESSEL_AI_STATES };
export type {
  AswTacticalState,
  VesselAiState,
  VesselFsmLifecycleEvent,
  VesselIntelEvent,
  VesselKnowledge,
  VesselStateTransitionEvent,
  VesselTransitionReason,
};

/**
 * Autonomous naval AI controller facade (pure TypeScript).
 *
 * Strictly separates:
 * - Decision-making (`vesselFsm.ts` + non-omniscient `vesselEvents.ts`)
 * - Target acquisition (`targetingSystem.ts`, read-only input)
 * - High-level tactical course/speed generation (this module)
 * - Surface vessel kinematics (`vesselNavigation.ts`)
 *
 * The AI never reads global player state; it reacts exclusively to `VesselIntelEvent`s
 * and its own `TargetingSystem` output.
 */

/** Single navigational waypoint in world XZ metres, with optional leg speed override. */
export interface VesselWaypoint {
  readonly x: number;
  readonly z: number;
  readonly speedMps?: number;
}

/** Ordered patrol route followed while in the `PATROL` state. */
export interface VesselPatrolRoute {
  readonly waypoints: readonly VesselWaypoint[];
  /** When true, wraps back to waypoint 0 after the last waypoint; otherwise enters `IDLE`. */
  readonly loop: boolean;
  readonly currentIndex: number;
}

/** Persistent per-vessel AI + FSM state carried inside `NavalShipState`. */
export interface VesselAiStateData {
  readonly state: VesselAiState;
  /** Eight-state ASW tactical state (PATROL/SEARCH/INVESTIGATE/TRACKING/ATTACK/CONTACT_LOST/REACQUIRE/DISENGAGE/DISABLED). */
  readonly aswState?: AswTacticalState;
  /** Seconds spent in the current `aswState` (for hysteresis & contact-lost dwell). */
  readonly aswStateTimeS?: number;
  /** Locked compass heading during a committed depth-charge attack run (prevents 180° flip over datum). */
  readonly attackRunHeadingDeg?: number | null;
  /** Seconds spent in the current AI state. */
  readonly stateTimeS: number;
  readonly patrol?: VesselPatrolRoute;
  /** Desired compass heading issued to the navigation layer, deg [0, 360). */
  readonly targetHeadingDeg: number;
  /** Desired forward speed issued to the navigation layer, m/s. */
  readonly targetSpeedMps: number;
  /** Bounded non-omniscient memory populated only from supplied `VesselIntelEvent`s. */
  readonly knowledge: VesselKnowledge;
  /** Active anti-oscillation transition cooldowns, s. */
  readonly cooldowns: VesselFsmCooldowns;
  /** Active deterministic expanding-box search sweep (present only while in `SEARCHING`). */
  readonly search?: VesselSearchPattern;
  /** Bounded chronological history of FSM state transitions. */
  readonly transitionHistory: readonly VesselStateTransitionEvent[];
  /** Next monotonic transition id for this vessel. */
  readonly nextTransitionId: number;
  /** State-exit / state-entry events fired during the most recent simulation tick. */
  readonly lastLifecycleEvents: readonly VesselFsmLifecycleEvent[];
  /** Per-vessel behaviour profile replacing the class FSM tuning (scenario-assigned). */
  readonly fsmConfig?: VesselFsmConfig;
}

/** Input context provided to an AI controller on each fixed simulation tick. */
export interface VesselAiContext {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly damageState: ShipDamageState;
  readonly integrity: number;
  /** Structural damage left the ship dead in the water (`DISABLED`). */
  readonly immobilized?: boolean;
  /** Structural damage made the crew break off and steam away from the last known threat. */
  readonly withdrawing?: boolean;
  /** 7-state operational damage classification conditioning tactics and speed orders. */
  readonly operationalState?: VesselDamageState;
  readonly ai: VesselAiStateData;
  readonly classConfig: VesselClassConfig;
  readonly timeS: number;
  readonly dtS: number;
  /** Independent `TargetingSystem` output (optional; never couples movement to combat physics). */
  readonly targeting?: VesselTargetingState;
  /** Non-omniscient gameplay intel events delivered to this vessel during this tick. */
  readonly events?: readonly VesselIntelEvent[];
  readonly convoyAlert?: boolean;
  /** Optional synchronous state-exit / state-entry hooks for diagnostics or future audio/comms. */
  readonly callbacks?: VesselFsmCallbacks;
}

/** Output orders emitted by the AI controller to the surface navigation layer. */
export interface VesselNavigationOrders {
  readonly targetHeadingDeg: number;
  readonly targetSpeedMps: number;
  /** False when propulsion/steering is knocked out (`DISABLED`, `SINKING`, `DESTROYED`). */
  readonly steeringEnabled: boolean;
}

export interface VesselAiStepResult {
  readonly ai: VesselAiStateData;
  readonly orders: VesselNavigationOrders;
}

/** Extensible controller contract. */
export interface VesselAiController {
  step(context: VesselAiContext): VesselAiStepResult;
}

/** Creates an initial AI + FSM state block from an optional patrol route and heading/speed. */
export function createVesselAiState(options: {
  readonly initialState?: VesselAiState;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly waypoints?: readonly VesselWaypoint[];
  readonly loop?: boolean;
  /** Optional per-vessel FSM profile (defaults to the vessel class tuning). */
  readonly fsmConfig?: VesselFsmConfig;
}): VesselAiStateData {
  const waypoints = sanitizeWaypoints(options.waypoints);
  const patrol: VesselPatrolRoute | undefined =
    waypoints.length > 0
      ? Object.freeze({
          waypoints,
          loop: options.loop ?? true,
          currentIndex: 0,
        })
      : undefined;
  const state: VesselAiState = options.initialState ?? (patrol !== undefined ? 'PATROL' : 'IDLE');
  const fsm = createInitialFsmSnapshot(state);
  const aswState: AswTacticalState =
    state === 'DISABLED' || state === 'SINKING' || state === 'DESTROYED'
      ? 'DISABLED'
      : state === 'RETURNING_TO_PATROL'
        ? 'DISENGAGE'
        : state === 'SEARCHING' || state === 'REEVALUATING'
          ? 'REACQUIRE'
          : state === 'ENGAGING'
            ? 'TRACKING'
            : state === 'INVESTIGATING'
              ? 'INVESTIGATE'
              : state === 'SUSPICIOUS'
                ? 'SEARCH'
                : 'PATROL';
  return Object.freeze({
    state: fsm.state,
    aswState,
    aswStateTimeS: 0,
    attackRunHeadingDeg: null,
    stateTimeS: fsm.stateTimeS,
    ...(patrol ? { patrol } : {}),
    targetHeadingDeg: normalizeHeadingDeg(options.headingDeg),
    targetSpeedMps: Math.max(0, options.speedMps),
    knowledge: fsm.knowledge,
    cooldowns: fsm.cooldowns,
    transitionHistory: fsm.transitionHistory,
    nextTransitionId: fsm.nextTransitionId,
    lastLifecycleEvents: Object.freeze([]),
    ...(options.fsmConfig ? { fsmConfig: options.fsmConfig } : {}),
  });
}

export function sanitizeWaypoints(
  waypoints: readonly VesselWaypoint[] | undefined,
): readonly VesselWaypoint[] {
  if (!waypoints || waypoints.length === 0) return [];
  const out: VesselWaypoint[] = [];
  for (let i = 0; i < waypoints.length; i++) {
    const wp = waypoints[i];
    if (!wp || !Number.isFinite(wp.x) || !Number.isFinite(wp.z)) continue;
    out.push(
      Object.freeze({
        x: wp.x,
        z: wp.z,
        ...(wp.speedMps !== undefined && Number.isFinite(wp.speedMps) && wp.speedMps >= 0
          ? { speedMps: wp.speedMps }
          : {}),
      }),
    );
  }
  return Object.freeze(out);
}

/** Resolves authoritative lifecycle/damage overrides for the AI state machine. */
export function resolveDamageAiState(
  damageState: ShipDamageState,
  integrity: number,
  disabledThreshold: number,
  currentState: VesselAiState,
  immobilized = false,
): VesselAiState {
  const override = resolveDamageOverrideState(
    damageState,
    integrity,
    disabledThreshold,
    currentState,
    immobilized,
  );
  return override ? override.state : currentState;
}

/** Records a direct state transition (e.g. from immediate hit or debug override) onto AI state. */
export function recordDirectAiTransition(
  ai: VesselAiStateData,
  to: VesselAiState,
  timeS: number,
  reason: VesselTransitionReason,
  maxHistory = 24,
  triggerKind?: VesselIntelEvent['kind'],
): VesselAiStateData {
  if (ai.state === to) return ai;
  const exitEv: VesselFsmLifecycleEvent = Object.freeze({
    phase: 'exit',
    state: ai.state,
    otherState: to,
    timeS,
    reason,
    ...(triggerKind ? { triggerKind } : {}),
  });
  const enterEv: VesselFsmLifecycleEvent = Object.freeze({
    phase: 'enter',
    state: to,
    otherState: ai.state,
    timeS,
    reason,
    ...(triggerKind ? { triggerKind } : {}),
  });
  const tr: VesselStateTransitionEvent = Object.freeze({
    id: ai.nextTransitionId,
    timeS,
    from: ai.state,
    to,
    reason,
    ...(triggerKind ? { triggerKind } : {}),
  });
  const limit = Math.max(1, maxHistory);
  const history =
    ai.transitionHistory.length >= limit
      ? [...ai.transitionHistory.slice(ai.transitionHistory.length - limit + 1), tr]
      : [...ai.transitionHistory, tr];

  const stopped = to === 'DISABLED' || to === 'SINKING' || to === 'DESTROYED';
  const aswState: AswTacticalState = stopped
    ? 'DISABLED'
    : to === 'RETURNING_TO_PATROL'
      ? 'DISENGAGE'
      : to === 'SEARCHING'
        ? reason === 'contactLost'
          ? 'CONTACT_LOST'
          : 'REACQUIRE'
        : to === 'REEVALUATING'
          ? 'REACQUIRE'
          : to === 'ENGAGING'
            ? 'TRACKING'
            : to === 'INVESTIGATING'
              ? 'INVESTIGATE'
              : to === 'SUSPICIOUS'
                ? 'SEARCH'
                : 'PATROL';
  return Object.freeze({
    ...ai,
    state: to,
    aswState,
    aswStateTimeS: 0,
    attackRunHeadingDeg: null,
    stateTimeS: 0,
    ...(stopped ? { targetSpeedMps: 0 } : {}),
    ...(to === 'SEARCHING'
      ? {
          search:
            ai.search ?? buildSearchPattern(ai.knowledge.datumPositionM ?? { x: 0, z: 0 }, 180, 6),
        }
      : { search: undefined }),
    transitionHistory: Object.freeze(history),
    nextTransitionId: ai.nextTransitionId + 1,
    lastLifecycleEvents: Object.freeze([exitEv, enterEv]),
  });
}

/** Compass bearing in degrees [0, 360) from `from` to `to` (+Z = 0 deg, +X = 90 deg). */
export function bearingToWaypointDeg(from: Vec2, to: Vec2): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (dx === 0 && dz === 0) return 0;
  return normalizeHeadingDeg(Math.atan2(dx, dz) * RAD_TO_DEG);
}

/** Selects the patrol waypoint index closest to `positionM` for smooth patrol resumption. */
function findNearestWaypointIndex(positionM: Vec2, waypoints: readonly VesselWaypoint[]): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < waypoints.length; i++) {
    const wp = waypoints[i];
    if (!wp) continue;
    const d = Math.hypot(wp.x - positionM.x, wp.z - positionM.z);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** ASW tactical sub-state thresholds (pure, deterministic hysteresis). */
const ASW_ATTACK_COMMIT_RANGE_M = 120;
const ASW_ATTACK_RELEASE_RANGE_M = 175;
const ASW_ATTACK_MIN_DWELL_S = 5.0;
const ASW_CONTACT_LOST_DWELL_S = 5.5;

/**
 * Resolves the 8-state ASW tactical doctrine state with hysteresis so warships cleanly
 * distinguish `TRACKING` vs committed `ATTACK`, and initial `CONTACT_LOST` vs `REACQUIRE` sweep.
 */
function resolveAswTacticalState(input: {
  readonly fsmState: VesselAiState;
  readonly prevAswState: AswTacticalState;
  readonly prevAswStateTimeS: number;
  readonly transitionReason?: VesselTransitionReason;
  readonly withdrawing: boolean;
  readonly distToDatumM: number | null;
  readonly submergedRun: boolean;
  readonly hasSurfaceLock: boolean;
  readonly dtS: number;
}): { readonly state: AswTacticalState; readonly timeS: number } {
  const { fsmState, prevAswState, prevAswStateTimeS, withdrawing, distToDatumM, submergedRun } =
    input;
  let next: AswTacticalState;

  if (fsmState === 'DISABLED' || fsmState === 'SINKING' || fsmState === 'DESTROYED') {
    next = 'DISABLED';
  } else if (withdrawing || fsmState === 'RETURNING_TO_PATROL') {
    next = 'DISENGAGE';
  } else if (fsmState === 'PATROL' || fsmState === 'IDLE') {
    next = 'PATROL';
  } else if (fsmState === 'SUSPICIOUS') {
    next = 'SEARCH';
  } else if (fsmState === 'INVESTIGATING') {
    next = 'INVESTIGATE';
  } else if (fsmState === 'REEVALUATING') {
    next = 'REACQUIRE';
  } else if (fsmState === 'SEARCHING') {
    // Enter CONTACT_LOST first when losing an active track, dwell smoothly, then expand into REACQUIRE.
    if (
      prevAswState === 'TRACKING' ||
      prevAswState === 'ATTACK' ||
      input.transitionReason === 'contactLost'
    ) {
      next = 'CONTACT_LOST';
    } else if (prevAswState === 'CONTACT_LOST') {
      next = prevAswStateTimeS >= ASW_CONTACT_LOST_DWELL_S ? 'REACQUIRE' : 'CONTACT_LOST';
    } else if (prevAswState === 'REACQUIRE') {
      next = 'REACQUIRE';
    } else {
      next = 'SEARCH';
    }
  } else {
    // fsmState === 'ENGAGING': distinguish TRACKING (closing/positioning) vs ATTACK (committed strike).
    if (submergedRun) {
      if (prevAswState === 'ATTACK') {
        const stillHolding =
          prevAswStateTimeS < ASW_ATTACK_MIN_DWELL_S ||
          (distToDatumM !== null && distToDatumM <= ASW_ATTACK_RELEASE_RANGE_M);
        next = stillHolding ? 'ATTACK' : 'TRACKING';
      } else {
        next =
          distToDatumM !== null && distToDatumM <= ASW_ATTACK_COMMIT_RANGE_M
            ? 'ATTACK'
            : 'TRACKING';
      }
    } else if (input.hasSurfaceLock) {
      next = 'ATTACK';
    } else {
      next = 'TRACKING';
    }
  }

  return {
    state: next,
    timeS: next === prevAswState ? prevAswStateTimeS + input.dtS : 0,
  };
}

/** Default modular deterministic naval AI controller (six-state FSM + 8-state ASW tactics + smooth helm orders). */
export const DEFAULT_VESSEL_AI_CONTROLLER: VesselAiController = Object.freeze({
  step(ctx: VesselAiContext): VesselAiStepResult {
    const { ai, classConfig, dtS, timeS, targeting } = ctx;
    const nav = classConfig.navigation;
    const dmg = classConfig.damage;
    const fsmCfg = ai.fsmConfig ?? classConfig.fsm;

    let patrol = ai.patrol;
    const hasPatrolRoute = Boolean(patrol && patrol.waypoints.length > 0);

    // Pre-check geometric completion flags for patrol, search, and return-to-patrol.
    let patrolCompleted = false;
    if (ai.state === 'PATROL' && patrol && patrol.waypoints.length > 0) {
      const count = patrol.waypoints.length;
      let idx = clamp(Math.floor(patrol.currentIndex), 0, count - 1);
      let wp = patrol.waypoints[idx];
      let dist = wp ? Math.hypot(wp.x - ctx.positionM.x, wp.z - ctx.positionM.z) : Infinity;
      let advanced = 0;
      while (dist <= nav.waypointArrivalRadiusM && advanced < count) {
        const nextIdx = idx + 1;
        if (nextIdx >= count) {
          if (!patrol.loop) {
            patrolCompleted = true;
            break;
          }
          idx = 0;
        } else {
          idx = nextIdx;
        }
        wp = patrol.waypoints[idx];
        dist = wp ? Math.hypot(wp.x - ctx.positionM.x, wp.z - ctx.positionM.z) : Infinity;
        advanced++;
      }
      if (idx !== patrol.currentIndex) {
        patrol = { ...patrol, currentIndex: idx };
      }
    } else if (ai.state === 'PATROL' && !hasPatrolRoute) {
      patrolCompleted = true;
    }

    let search = ai.search;
    let searchCompleted = false;
    if (ai.state === 'SEARCHING' && search && search.waypoints.length > 0) {
      let legIdx = clamp(Math.floor(search.legIndex), 0, search.waypoints.length - 1);
      let swp = search.waypoints[legIdx];
      let sDist = swp ? Math.hypot(swp.x - ctx.positionM.x, swp.z - ctx.positionM.z) : Infinity;
      while (sDist <= nav.waypointArrivalRadiusM) {
        if (legIdx + 1 >= search.waypoints.length) {
          searchCompleted = true;
          break;
        }
        legIdx++;
        swp = search.waypoints[legIdx];
        sDist = swp ? Math.hypot(swp.x - ctx.positionM.x, swp.z - ctx.positionM.z) : Infinity;
      }
      if (legIdx !== search.legIndex) {
        search = Object.freeze({ ...search, legIndex: legIdx });
      }
    }

    let returnPointReached = false;
    if (ai.state === 'RETURNING_TO_PATROL' && patrol && patrol.waypoints.length > 0) {
      const idx = clamp(Math.floor(patrol.currentIndex), 0, patrol.waypoints.length - 1);
      const wp = patrol.waypoints[idx];
      const dist = wp ? Math.hypot(wp.x - ctx.positionM.x, wp.z - ctx.positionM.z) : Infinity;
      returnPointReached = dist <= fsmCfg.returnArrivalRadiusM;
    }

    // 1. Run pure deterministic FSM evaluation.
    const hasValidHostileTarget = targeting ? targeting.selectedTarget !== null : undefined;
    const targetDestroyed = targeting ? targeting.invalidReason === 'targetDestroyed' : undefined;
    const fsmResult = stepVesselFsm({
      current: {
        state: ai.state,
        stateTimeS: ai.stateTimeS,
        knowledge: ai.knowledge ?? EMPTY_VESSEL_KNOWLEDGE,
        cooldowns: ai.cooldowns ?? ZERO_VESSEL_COOLDOWNS,
        ...(search ? { search } : {}),
        transitionHistory: ai.transitionHistory ?? [],
        nextTransitionId: ai.nextTransitionId ?? 1,
      },
      positionM: ctx.positionM,
      headingDeg: ctx.headingDeg,
      damageState: ctx.damageState,
      integrity: ctx.integrity,
      disabledIntegrityThreshold: dmg.disabledIntegrityThreshold,
      ...(ctx.immobilized ? { immobilized: true } : {}),
      ...(ctx.withdrawing || ctx.operationalState === 'CRITICAL' ? { withdrawing: true } : {}),
      hasPatrolRoute,
      patrolCompleted,
      searchCompleted,
      returnPointReached,
      ...(hasValidHostileTarget !== undefined ? { hasValidHostileTarget } : {}),
      ...(targetDestroyed !== undefined ? { targetDestroyed } : {}),
      timeS,
      dtS,
      events: ctx.events ?? [],
      convoyAlert: ctx.convoyAlert ?? false,
      config: fsmCfg,
      ...(ctx.callbacks ? { callbacks: ctx.callbacks } : {}),
    });

    const nextFsm = fsmResult.next;
    if (fsmResult.selectNearestPatrolWaypoint && patrol && patrol.waypoints.length > 0) {
      const nearest = findNearestWaypointIndex(ctx.positionM, patrol.waypoints);
      patrol = { ...patrol, currentIndex: nearest };
    }

    // 2. Translate active FSM state into pure high-level navigation orders.
    const opState = ctx.operationalState;
    const damageSpeedScale =
      opState === 'CRITICAL'
        ? 0.55
        : opState === 'HEAVILY_DAMAGED'
          ? 0.7
          : opState === 'DAMAGED' || ctx.damageState === 'damaged'
            ? 0.84
            : 1;
    let targetHeadingDeg = ctx.headingDeg;
    let targetSpeedMps = 0;
    let steeringEnabled = true;
    let attackRunHeadingDeg: number | null = ai.attackRunHeadingDeg ?? null;

    const sel = targeting?.selectedTarget ?? null;
    const engageDatum = sel?.aimPositionM ?? nextFsm.knowledge.datumPositionM;
    const submergedRun = sel?.recommendedWeapon === 'depthCharges';
    const distToEngageDatum =
      engageDatum !== null
        ? Math.hypot(engageDatum.x - ctx.positionM.x, engageDatum.z - ctx.positionM.z)
        : null;

    const prevAswState: AswTacticalState = ai.aswState ?? 'PATROL';
    const aswResolved = resolveAswTacticalState({
      fsmState: nextFsm.state,
      prevAswState,
      prevAswStateTimeS: ai.aswStateTimeS ?? 0,
      ...(fsmResult.transition?.reason ? { transitionReason: fsmResult.transition.reason } : {}),
      withdrawing: Boolean(ctx.withdrawing || opState === 'CRITICAL'),
      distToDatumM: distToEngageDatum,
      submergedRun,
      hasSurfaceLock: Boolean(sel?.hasVisualLock && sel.recommendedWeapon === 'guns'),
      dtS,
    });
    const aswState = aswResolved.state;
    const aswStateTimeS = aswResolved.timeS;

    if (aswState !== 'ATTACK' || !submergedRun) {
      attackRunHeadingDeg = null;
    }

    const smooth01 = (v: number): number => {
      const t = clamp(v, 0, 1);
      return t * t * (3 - 2 * t);
    };

    const steerTowardPoint = (point: Vec2, baseSpeedMps: number): void => {
      targetHeadingDeg = bearingToWaypointDeg(ctx.positionM, point);
      const err = Math.abs(shortestHeadingDeltaDeg(ctx.headingDeg, targetHeadingDeg));
      // Smooth continuous turn-slowdown ramp instead of a jarring step threshold.
      const slowBlend = smooth01((err - 18) / Math.max(12, nav.turnSlowdownThresholdDeg - 10));
      const turnScale = 1 - (1 - nav.turnSpeedFactor) * slowBlend;
      targetSpeedMps = clamp(baseSpeedMps, 0, nav.maxSpeedMps) * turnScale * damageSpeedScale;
    };

    switch (nextFsm.state) {
      case 'DISABLED':
      case 'SINKING':
      case 'DESTROYED': {
        steeringEnabled = false;
        targetHeadingDeg = ctx.headingDeg;
        targetSpeedMps = 0;
        break;
      }

      case 'IDLE': {
        steeringEnabled = true;
        targetHeadingDeg =
          fsmResult.transitioned && nextFsm.state === 'IDLE'
            ? ctx.headingDeg
            : normalizeHeadingDeg(ai.targetHeadingDeg);
        targetSpeedMps =
          fsmResult.transitioned && nextFsm.state === 'IDLE'
            ? 0
            : clamp(ai.targetSpeedMps, 0, nav.maxSpeedMps);
        break;
      }

      case 'PATROL': {
        if (patrol && patrol.waypoints.length > 0) {
          const idx = clamp(Math.floor(patrol.currentIndex), 0, patrol.waypoints.length - 1);
          const wp = patrol.waypoints[idx];
          if (wp) steerTowardPoint(wp, wp.speedMps ?? nav.cruiseSpeedMps);
        }
        break;
      }

      case 'SUSPICIOUS': {
        // Cautious bearing check: turn gently toward the stimulus at moderate cruise speed.
        const suspSpeed = Math.min(
          nav.maxSpeedMps,
          nav.cruiseSpeedMps * fsmCfg.suspiciousSpeedFactor,
        );
        if (nextFsm.knowledge.datumPositionM) {
          steerTowardPoint(nextFsm.knowledge.datumPositionM, suspSpeed);
        } else if (nextFsm.knowledge.lastKnownBearingDeg !== null) {
          targetHeadingDeg = nextFsm.knowledge.lastKnownBearingDeg;
          targetSpeedMps = suspSpeed * damageSpeedScale;
        } else {
          targetHeadingDeg = ctx.headingDeg;
          targetSpeedMps = suspSpeed * 0.85 * damageSpeedScale;
        }
        break;
      }

      case 'INVESTIGATING': {
        const alertSpeed = Math.min(nav.maxSpeedMps, nav.cruiseSpeedMps * fsmCfg.alertSpeedFactor);
        if (nextFsm.knowledge.datumPositionM) {
          steerTowardPoint(nextFsm.knowledge.datumPositionM, alertSpeed);
        } else if (nextFsm.knowledge.lastKnownBearingDeg !== null) {
          targetHeadingDeg = nextFsm.knowledge.lastKnownBearingDeg;
          targetSpeedMps = alertSpeed * damageSpeedScale;
        } else {
          targetHeadingDeg = ctx.headingDeg;
          targetSpeedMps = nav.cruiseSpeedMps * 0.75 * damageSpeedScale;
        }
        break;
      }

      case 'ENGAGING': {
        const engageSpeed = Math.min(
          nav.maxSpeedMps,
          nav.cruiseSpeedMps * fsmCfg.encounterSpeedFactor,
        );
        const datum = engageDatum;
        if (datum) {
          const dist =
            distToEngageDatum ?? Math.hypot(datum.x - ctx.positionM.x, datum.z - ctx.positionM.z);
          const bearingToDatum = bearingToWaypointDeg(ctx.positionM, datum);
          if (submergedRun) {
            // ASW submerged pursuit:
            // - TRACKING: close smoothly onto the estimated datum at ASDIC-friendly speed.
            // - ATTACK: lock a steady final attack-run heading once aligned inside the drop
            //   corridor (<= 95 m within 40 deg of bow, or <= 60 m close overpass) and hold
            //   it straight through the drop zone so passing over the datum NEVER triggers a
            //   180° flip or erratic rudder oscillation.
            const relBearingAbs = Math.abs(shortestHeadingDeltaDeg(ctx.headingDeg, bearingToDatum));
            const shouldLockRun =
              aswState === 'ATTACK' &&
              (attackRunHeadingDeg !== null || dist <= 60 || (dist <= 95 && relBearingAbs <= 40));
            if (shouldLockRun) {
              if (attackRunHeadingDeg === null) {
                attackRunHeadingDeg = dist > 28 ? bearingToDatum : ctx.headingDeg;
              }
              targetHeadingDeg = attackRunHeadingDeg;
              targetSpeedMps = Math.min(engageSpeed, nav.cruiseSpeedMps * 1.4) * damageSpeedScale;
            } else {
              attackRunHeadingDeg = null;
              steerTowardPoint(datum, Math.min(engageSpeed, nav.cruiseSpeedMps * 1.4));
            }
          } else {
            // Heavily damaged destroyers keep a wider cautious standoff instead of charging in.
            const standoffM =
              opState === 'HEAVILY_DAMAGED'
                ? fsmCfg.encounterStandoffM * 1.35
                : fsmCfg.encounterStandoffM;
            // Smooth continuous blend from direct closure to broadside orbit (no 85 deg snap).
            const orbitSign = fsmCfg.preferredOrbitSign ?? 1;
            const orbitBlend = smooth01((standoffM * 1.65 - dist) / Math.max(80, standoffM * 0.65));
            const radialBias = clamp((standoffM - dist) / Math.max(60, standoffM), -0.45, 0.45);
            const orbitOffsetDeg = orbitSign * (85 + radialBias * 38) * orbitBlend;
            targetHeadingDeg = normalizeHeadingDeg(bearingToDatum + orbitOffsetDeg);
            const speedBlend = 1 - 0.15 * orbitBlend;
            targetSpeedMps = engageSpeed * speedBlend * damageSpeedScale;
          }
        } else {
          targetHeadingDeg = nextFsm.knowledge.lastKnownBearingDeg ?? ctx.headingDeg;
          targetSpeedMps = engageSpeed * 0.8 * damageSpeedScale;
        }
        break;
      }

      case 'REEVALUATING': {
        // Post-attack ASW reevaluation: open clear of depth-charge wake turbulence, then sweep back.
        const reevalSpeed = Math.min(
          nav.maxSpeedMps,
          nav.cruiseSpeedMps * (fsmCfg.reevaluateSpeedFactor ?? 1.08),
        );
        const clearRangeM = fsmCfg.reevaluateClearRangeM ?? 280;
        const datum =
          targeting?.selectedTarget?.aimPositionM ??
          nextFsm.knowledge.datumPositionM ??
          nextFsm.knowledge.lastKnownPositionM;
        if (datum) {
          const dist = Math.hypot(datum.x - ctx.positionM.x, datum.z - ctx.positionM.z);
          const bearingToDatum = bearingToWaypointDeg(ctx.positionM, datum);
          // Smoothly transition from opening clear of blast zone (+155 deg) to listening arc (+42 deg).
          const arcBlend = smooth01((dist - clearRangeM * 0.65) / Math.max(60, clearRangeM * 0.6));
          const offsetDeg = 155 + (42 - 155) * arcBlend;
          targetHeadingDeg = normalizeHeadingDeg(bearingToDatum + offsetDeg);
          targetSpeedMps = reevalSpeed * damageSpeedScale;
        } else {
          targetHeadingDeg = ctx.headingDeg;
          targetSpeedMps = reevalSpeed * 0.85 * damageSpeedScale;
        }
        break;
      }

      case 'SEARCHING': {
        const searchSpeed = Math.min(
          nav.maxSpeedMps,
          nav.cruiseSpeedMps * fsmCfg.searchSpeedFactor,
        );
        if (aswState === 'CONTACT_LOST') {
          // Hold calm listening speed toward/across the frozen last known datum during the
          // CONTACT_LOST dwell before opening into the expanding REACQUIRE box sweep.
          const lastDatum =
            nextFsm.knowledge.lastKnownPositionM ?? nextFsm.knowledge.datumPositionM;
          if (lastDatum) {
            const dLast = Math.hypot(lastDatum.x - ctx.positionM.x, lastDatum.z - ctx.positionM.z);
            if (dLast > 45) {
              steerTowardPoint(lastDatum, searchSpeed * 0.92);
            } else {
              targetHeadingDeg = ctx.headingDeg;
              targetSpeedMps = searchSpeed * 0.85 * damageSpeedScale;
            }
          } else {
            targetHeadingDeg = ctx.headingDeg;
            targetSpeedMps = searchSpeed * 0.85 * damageSpeedScale;
          }
          break;
        }
        const activeSearch = nextFsm.search;
        if (activeSearch && activeSearch.waypoints.length > 0) {
          const leg = clamp(
            Math.floor(activeSearch.legIndex),
            0,
            activeSearch.waypoints.length - 1,
          );
          const targetWp = activeSearch.waypoints[leg];
          if (targetWp) steerTowardPoint(targetWp, searchSpeed);
        } else {
          targetHeadingDeg = ctx.headingDeg;
          targetSpeedMps = searchSpeed * damageSpeedScale;
        }
        break;
      }

      case 'RETURNING_TO_PATROL': {
        const returnSpeed = Math.min(
          nav.maxSpeedMps,
          nav.cruiseSpeedMps * fsmCfg.returnSpeedFactor,
        );
        if (patrol && patrol.waypoints.length > 0) {
          const idx = clamp(Math.floor(patrol.currentIndex), 0, patrol.waypoints.length - 1);
          const wp = patrol.waypoints[idx];
          if (wp) steerTowardPoint(wp, returnSpeed);
        } else {
          targetHeadingDeg = ctx.headingDeg;
          targetSpeedMps = 0;
        }
        break;
      }
    }

    // Withdrawing: steam away from the last known threat while it is still fresh.
    if (ctx.withdrawing && steeringEnabled && nextFsm.state !== 'IDLE') {
      const threat = nextFsm.knowledge.lastKnownPositionM ?? nextFsm.knowledge.datumPositionM;
      const fresh =
        nextFsm.knowledge.lastIntelTimeS !== null &&
        timeS - nextFsm.knowledge.lastIntelTimeS <= fsmCfg.withdrawMemoryS;
      if (threat && fresh) {
        targetHeadingDeg = normalizeHeadingDeg(bearingToWaypointDeg(threat, ctx.positionM));
        targetSpeedMps = nav.maxSpeedMps;
      }
    }

    // Smoothly damp small uncertain-datum jitter heading oscillations across active ASW pursuit
    // & search states using a C1 blend (zero discontinuity) while preserving surface orbit curves
    // and deliberate tactical turns (yaw inertia lives in vesselNavigation).
    if (
      steeringEnabled &&
      dtS > 0 &&
      !fsmResult.transitioned &&
      (nextFsm.state === 'INVESTIGATING' ||
        (nextFsm.state === 'ENGAGING' && submergedRun) ||
        nextFsm.state === 'REEVALUATING' ||
        nextFsm.state === 'SEARCHING') &&
      attackRunHeadingDeg === null
    ) {
      const prevOrder = normalizeHeadingDeg(ai.targetHeadingDeg);
      const delta = shortestHeadingDeltaDeg(prevOrder, targetHeadingDeg);
      const absDelta = Math.abs(delta);
      const smallJitterBlend = 1 - smooth01((absDelta - 16) / 28);
      if (smallJitterBlend > 0.001) {
        const dampedGain = clamp(dtS * 2.6, 0, 1);
        const factor = 1 + (dampedGain - 1) * smallJitterBlend;
        targetHeadingDeg = normalizeHeadingDeg(prevOrder + delta * factor);
      }
    }

    const nextAi: VesselAiStateData = Object.freeze({
      state: nextFsm.state,
      aswState,
      aswStateTimeS,
      attackRunHeadingDeg,
      stateTimeS: nextFsm.stateTimeS,
      ...(patrol ? { patrol } : {}),
      targetHeadingDeg,
      targetSpeedMps,
      knowledge: nextFsm.knowledge,
      cooldowns: nextFsm.cooldowns,
      ...(nextFsm.search ? { search: nextFsm.search } : {}),
      transitionHistory: nextFsm.transitionHistory,
      nextTransitionId: nextFsm.nextTransitionId,
      lastLifecycleEvents: fsmResult.lifecycleEvents,
      ...(ai.fsmConfig ? { fsmConfig: ai.fsmConfig } : {}),
    });

    return {
      ai: nextAi,
      orders: {
        targetHeadingDeg,
        targetSpeedMps,
        steeringEnabled,
      },
    };
  },
});

export function stepVesselAi(
  context: VesselAiContext,
  controller: VesselAiController = DEFAULT_VESSEL_AI_CONTROLLER,
): VesselAiStepResult {
  return controller.step(context);
}
