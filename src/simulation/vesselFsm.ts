import { clamp } from './math.ts';
import type { ShipDamageState, Vec2 } from './types.ts';
import {
  applyIntelEventToKnowledge,
  decayVesselKnowledge,
  defaultIntelConfidence,
  EMPTY_VESSEL_KNOWLEDGE,
  type VesselAiState,
  type VesselFsmLifecycleEvent,
  type VesselIntelEvent,
  type VesselIntelKind,
  type VesselKnowledge,
  type VesselStateTransitionEvent,
  type VesselTransitionReason,
} from './vesselEvents.ts';

/**
 * Configurable, deterministic finite state machine for autonomous enemy naval vessels.
 *
 * Pure decision-making layer: completely separated from vessel navigation kinematics,
 * rendering, and physics. Uses configurable thresholds, minimum state dwell times,
 * transition cooldowns, and explicit state-exit / state-entry events to prevent
 * erratic behavior or oscillation.
 */

export interface VesselFsmConfig {
  /** Confidence threshold in [0, 1] required to enter `ALERT` from patrol/idle/return. */
  readonly alertConfidenceThreshold: number;
  /** Confidence threshold in [0, 1] required to enter `ENCOUNTER` (confirmed contact). */
  readonly encounterConfidenceThreshold: number;
  /** Lower hysteresis threshold to retain `ENCOUNTER` once engaged (prevents flapping). */
  readonly encounterMaintainConfidence: number;
  /** Confidence decay rate per second when no fresh positive intel arrives, 1/s. */
  readonly knowledgeDecayPerS: number;
  /** Fallback projection range for bearing-only intel reports, m. */
  readonly defaultBearingRangeM: number;

  /** Minimum dwell time before non-emergency transitions out of each state, s. */
  readonly minDwellS: Readonly<Record<VesselAiState, number>>;
  /** Cooldown after leaving alert/search before weak tentative alerts re-trigger `ALERT`, s. */
  readonly reAlertCooldownS: number;
  /** Cooldown after losing contact before re-entering `ENCOUNTER`, s. */
  readonly reEncounterCooldownS: number;
  /** Grace period after fresh positive intel before time-based de-escalation, s. */
  readonly deescalationGraceS: number;
  /** Maximum seconds spent investigating an unconfirmed `ALERT` before shifting to `SEARCH`/return. */
  readonly alertDurationS: number;
  /**
   * Upper bound on `ALERT` while the vessel is still closing a distant datum: the
   * `alertDurationS` expiry waits until it is within `alertArrivalRadiusM` of the datum or this
   * many seconds have passed. `0` disables the hold (expiry after `alertDurationS` only).
   */
  readonly alertTransitMaxS: number;
  /** Distance to the datum at which an `ALERT` transit counts as arrived, m. */
  readonly alertArrivalRadiusM: number;
  /** Seconds without fresh positive contact in `ENCOUNTER` before transitioning to `SEARCH`. */
  readonly encounterLostS: number;
  /** Maximum seconds spent sweeping in `SEARCH` before returning to patrol. */
  readonly searchDurationS: number;
  /** Base half-size of the deterministic expanding-box search pattern around the datum, m. */
  readonly searchLegLengthM: number;
  /** Number of legs in one search sweep before returning to patrol. */
  readonly searchMaxLegs: number;
  /** Distance from the datum at which `ENCOUNTER` shifts from direct closure to standoff orbit, m. */
  readonly encounterStandoffM: number;
  /** Distance to the patrol resumption waypoint that completes `RETURN_TO_PATROL`, m. */
  readonly returnArrivalRadiusM: number;

  /** Speed multipliers relative to class `cruiseSpeedMps` (clamped to `maxSpeedMps`). */
  readonly alertSpeedFactor: number;
  readonly encounterSpeedFactor: number;
  readonly searchSpeedFactor: number;
  readonly returnSpeedFactor: number;

  /** Maximum number of historical transitions retained per vessel. */
  readonly maxTransitionHistory: number;
}

export const DEFAULT_VESSEL_FSM_CONFIG: VesselFsmConfig = Object.freeze({
  alertConfidenceThreshold: 0.35,
  encounterConfidenceThreshold: 0.75,
  encounterMaintainConfidence: 0.45,
  knowledgeDecayPerS: 0.025,
  defaultBearingRangeM: 420,
  minDwellS: Object.freeze({
    IDLE: 0,
    PATROL: 2,
    ALERT: 6,
    ENCOUNTER: 8,
    SEARCH: 10,
    RETURN_TO_PATROL: 4,
    DISABLED: 0,
    SINKING: 0,
    DESTROYED: 0,
  }),
  reAlertCooldownS: 8,
  reEncounterCooldownS: 6,
  deescalationGraceS: 4,
  alertDurationS: 22,
  alertTransitMaxS: 0,
  alertArrivalRadiusM: 150,
  encounterLostS: 14,
  searchDurationS: 45,
  searchLegLengthM: 180,
  searchMaxLegs: 6,
  encounterStandoffM: 150,
  returnArrivalRadiusM: 65,
  alertSpeedFactor: 1.15,
  encounterSpeedFactor: 1.45,
  searchSpeedFactor: 0.95,
  returnSpeedFactor: 1.0,
  maxTransitionHistory: 24,
});

/** Active transition cooldown timers (all >= 0, decremented on simulated time). */
export interface VesselFsmCooldowns {
  readonly reAlertS: number;
  readonly reEncounterS: number;
  readonly deescalationS: number;
}

export const ZERO_VESSEL_COOLDOWNS: VesselFsmCooldowns = Object.freeze({
  reAlertS: 0,
  reEncounterS: 0,
  deescalationS: 0,
});

/** Deterministic expanding-box search sweep generated on entering `SEARCH`. */
export interface VesselSearchPattern {
  readonly centerM: Vec2;
  readonly legIndex: number;
  readonly waypoints: readonly Vec2[];
}

/** Optional deterministic lifecycle hooks fired synchronously during an FSM transition. */
export interface VesselFsmCallbacks {
  readonly onExit?: (event: VesselFsmLifecycleEvent) => void;
  readonly onEnter?: (event: VesselFsmLifecycleEvent) => void;
  readonly onTransition?: (event: VesselStateTransitionEvent) => void;
}

export interface VesselFsmStateSnapshot {
  readonly state: VesselAiState;
  readonly stateTimeS: number;
  readonly knowledge: VesselKnowledge;
  readonly cooldowns: VesselFsmCooldowns;
  readonly search?: VesselSearchPattern;
  readonly transitionHistory: readonly VesselStateTransitionEvent[];
  readonly nextTransitionId: number;
}

export interface VesselFsmStepInput {
  readonly current: VesselFsmStateSnapshot;
  readonly positionM: Vec2;
  readonly damageState: ShipDamageState;
  readonly integrity: number;
  readonly disabledIntegrityThreshold: number;
  readonly hasPatrolRoute: boolean;
  readonly patrolCompleted: boolean;
  readonly searchCompleted: boolean;
  readonly returnPointReached: boolean;
  readonly timeS: number;
  readonly dtS: number;
  readonly events: readonly VesselIntelEvent[];
  readonly config: VesselFsmConfig;
  readonly callbacks?: VesselFsmCallbacks;
}

export interface VesselFsmStepOutput {
  readonly next: VesselFsmStateSnapshot;
  readonly transitioned: boolean;
  readonly transition?: VesselStateTransitionEvent;
  readonly lifecycleEvents: readonly VesselFsmLifecycleEvent[];
  /** When entering `RETURN_TO_PATROL`, signals the caller to select the nearest patrol leg. */
  readonly selectNearestPatrolWaypoint: boolean;
}

/** Builds a deterministic expanding square/spiral search sweep centered on `centerM`. */
export function buildSearchPattern(
  centerM: Vec2,
  legLengthM: number,
  maxLegs: number,
): VesselSearchPattern {
  const count = Math.max(1, Math.round(maxLegs));
  const step = Math.max(40, legLengthM);
  const waypoints: Vec2[] = [];
  // Deterministic 4-direction expanding spiral (N -> E -> S -> W -> N -> E ...)
  const dirs: ReadonlyArray<readonly [number, number]> = [
    [0, 1],
    [1, 0],
    [0, -1],
    [-1, 0],
  ];
  let cx = centerM.x;
  let cz = centerM.z;
  for (let i = 0; i < count; i++) {
    const dir = dirs[i % dirs.length]!;
    const mult = Math.floor(i / 2) + 1;
    cx += dir[0] * step * mult;
    cz += dir[1] * step * mult;
    waypoints.push(Object.freeze({ x: cx, z: cz }));
  }
  return Object.freeze({
    centerM: Object.freeze({ x: centerM.x, z: centerM.z }),
    legIndex: 0,
    waypoints: Object.freeze(waypoints),
  });
}

/** True once an `ALERT` transit toward the datum no longer holds the alert timer open. */
function alertTransitDone(
  datum: Vec2 | null,
  positionM: Vec2,
  stateTimeS: number,
  config: VesselFsmConfig,
): boolean {
  if (config.alertTransitMaxS <= 0 || datum === null || stateTimeS >= config.alertTransitMaxS) {
    return true;
  }
  return Math.hypot(datum.x - positionM.x, datum.z - positionM.z) <= config.alertArrivalRadiusM;
}

/** Creates an initial clean FSM state snapshot. */
export function createInitialFsmSnapshot(initialState: VesselAiState): VesselFsmStateSnapshot {
  return Object.freeze({
    state: initialState,
    stateTimeS: 0,
    knowledge: EMPTY_VESSEL_KNOWLEDGE,
    cooldowns: ZERO_VESSEL_COOLDOWNS,
    transitionHistory: Object.freeze([]),
    nextTransitionId: 1,
  });
}

/** Authoritative damage & lifecycle priority override (always bypasses dwell & cooldowns). */
export function resolveDamageOverrideState(
  damageState: ShipDamageState,
  integrity: number,
  disabledThreshold: number,
  currentState: VesselAiState,
): { readonly state: VesselAiState; readonly reason: VesselTransitionReason } | null {
  if (damageState === 'sunk' || currentState === 'DESTROYED') {
    return currentState === 'DESTROYED' ? null : { state: 'DESTROYED', reason: 'vesselDestroyed' };
  }
  if (damageState === 'heavilyDamaged' || integrity <= 0 || currentState === 'SINKING') {
    return currentState === 'SINKING' ? null : { state: 'SINKING', reason: 'damageSinking' };
  }
  if (disabledThreshold > 0 && integrity <= disabledThreshold) {
    return currentState === 'DISABLED' ? null : { state: 'DISABLED', reason: 'damageDisabled' };
  }
  return null;
}

/**
 * Advances the naval vessel FSM by one deterministic simulation step.
 * Handles event ingestion, confidence decay, cooldowns, minimum dwell hysteresis,
 * emergency damage interrupts, and explicit state-exit/state-entry lifecycle events.
 */
export function stepVesselFsm(input: VesselFsmStepInput): VesselFsmStepOutput {
  const { current, config, dtS, timeS, events, callbacks } = input;

  // 1. Tick active cooldowns strictly on simulated dtS.
  let reAlertS = Math.max(0, current.cooldowns.reAlertS - dtS);
  let reEncounterS = Math.max(0, current.cooldowns.reEncounterS - dtS);
  let deescalationS = Math.max(0, current.cooldowns.deescalationS - dtS);

  // 2. Process incoming non-omniscient gameplay intel events.
  let knowledge = current.knowledge;
  let hasPositiveIntel = false;
  let hasAlertIntel = false;
  let hasConfirmedIntel = false;
  let hasContactLost = false;
  let hasAllClear = false;
  let primaryTrigger: VesselIntelKind | undefined;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev) continue;
    knowledge = applyIntelEventToKnowledge(
      knowledge,
      ev,
      input.positionM,
      timeS,
      config.defaultBearingRangeM,
    );
    if (ev.kind === 'allClear') {
      hasAllClear = true;
      primaryTrigger = ev.kind;
    } else if (ev.kind === 'contactLost') {
      hasContactLost = true;
      primaryTrigger ??= ev.kind;
    } else {
      hasPositiveIntel = true;
      const conf =
        ev.confidence !== undefined && Number.isFinite(ev.confidence)
          ? clamp(ev.confidence, 0, 1)
          : defaultIntelConfidence(ev.kind);
      if (conf >= config.alertConfidenceThreshold) hasAlertIntel = true;
      if (conf >= config.encounterConfidenceThreshold) {
        hasConfirmedIntel = true;
        primaryTrigger = ev.kind;
      } else {
        primaryTrigger ??= ev.kind;
      }
    }
  }

  if (hasPositiveIntel) {
    deescalationS = Math.max(deescalationS, config.deescalationGraceS);
  } else {
    knowledge = decayVesselKnowledge(knowledge, dtS, config.knowledgeDecayPerS);
  }

  const nextStateTimeS = current.stateTimeS + dtS;
  const from = current.state;
  const dwellMet = nextStateTimeS >= (config.minDwellS[from] ?? 0);

  // 3. Evaluate transition rules in strict deterministic priority order.
  let targetState: VesselAiState = from;
  let reason: VesselTransitionReason | null = null;
  let triggerKind: VesselIntelKind | undefined = primaryTrigger;

  const damageOverride = resolveDamageOverrideState(
    input.damageState,
    input.integrity,
    input.disabledIntegrityThreshold,
    from,
  );

  if (damageOverride) {
    // Priority 0: Damage/destruction interrupts bypass dwell and tactical cooldowns immediately.
    targetState = damageOverride.state;
    reason = damageOverride.reason;
  } else if (from === 'DISABLED' || from === 'SINKING' || from === 'DESTROYED') {
    // Terminal / incapacitated states ignore tactical events until repaired/respawned.
    targetState = from;
  } else if (hasAllClear && (from === 'ALERT' || from === 'ENCOUNTER' || from === 'SEARCH')) {
    // Priority 1: Explicit all-clear stands the vessel down smoothly.
    targetState = input.hasPatrolRoute ? 'RETURN_TO_PATROL' : 'IDLE';
    reason = 'allClear';
    triggerKind = 'allClear';
  } else {
    // Priority 2: Tactical FSM rules with dwell hysteresis & cooldowns.
    const intelAgeS =
      knowledge.lastIntelTimeS !== null ? Math.max(0, timeS - knowledge.lastIntelTimeS) : Infinity;

    switch (from) {
      case 'IDLE':
      case 'PATROL': {
        if (hasConfirmedIntel && knowledge.confidence >= config.encounterConfidenceThreshold) {
          targetState = 'ENCOUNTER';
          reason = 'intelConfirmed';
        } else if (
          hasAlertIntel &&
          knowledge.confidence >= config.alertConfidenceThreshold &&
          dwellMet &&
          reAlertS <= 0
        ) {
          targetState = 'ALERT';
          reason = 'intelAlert';
        } else if (from === 'PATROL' && input.patrolCompleted) {
          targetState = 'IDLE';
          reason = 'routeCompleted';
          triggerKind = undefined;
        }
        break;
      }

      case 'ALERT': {
        if (hasConfirmedIntel && knowledge.confidence >= config.encounterConfidenceThreshold) {
          targetState = 'ENCOUNTER';
          reason = 'intelConfirmed';
        } else if (
          dwellMet &&
          ((hasContactLost && deescalationS <= 0) ||
            (nextStateTimeS >= config.alertDurationS &&
              deescalationS <= 0 &&
              alertTransitDone(knowledge.datumPositionM, input.positionM, nextStateTimeS, config)))
        ) {
          if (knowledge.datumPositionM !== null) {
            targetState = 'SEARCH';
            reason = hasContactLost ? 'contactLost' : 'alertExpired';
          } else {
            targetState = input.hasPatrolRoute ? 'RETURN_TO_PATROL' : 'IDLE';
            reason = 'alertExpired';
          }
        }
        break;
      }

      case 'ENCOUNTER': {
        const lostByEvent = hasContactLost && dwellMet;
        const lostByExpiry =
          dwellMet &&
          deescalationS <= 0 &&
          intelAgeS >= config.encounterLostS &&
          knowledge.confidence < config.encounterMaintainConfidence;
        if (lostByEvent || lostByExpiry) {
          targetState = 'SEARCH';
          reason = 'contactLost';
          triggerKind = hasContactLost ? 'contactLost' : undefined;
        }
        break;
      }

      case 'SEARCH': {
        if (
          hasConfirmedIntel &&
          knowledge.confidence >= config.encounterConfidenceThreshold &&
          reEncounterS <= 0
        ) {
          targetState = 'ENCOUNTER';
          reason = 'intelConfirmed';
        } else if (
          dwellMet &&
          deescalationS <= 0 &&
          (input.searchCompleted || nextStateTimeS >= config.searchDurationS)
        ) {
          targetState = input.hasPatrolRoute ? 'RETURN_TO_PATROL' : 'IDLE';
          reason = 'searchExpired';
          triggerKind = undefined;
        }
        break;
      }

      case 'RETURN_TO_PATROL': {
        if (hasConfirmedIntel && knowledge.confidence >= config.encounterConfidenceThreshold) {
          targetState = 'ENCOUNTER';
          reason = 'intelConfirmed';
        } else if (
          hasAlertIntel &&
          knowledge.confidence >= config.alertConfidenceThreshold &&
          dwellMet &&
          reAlertS <= 0
        ) {
          targetState = 'ALERT';
          reason = 'intelAlert';
        } else if (dwellMet && (input.returnPointReached || !input.hasPatrolRoute)) {
          targetState = input.hasPatrolRoute ? 'PATROL' : 'IDLE';
          reason = 'patrolResumed';
          triggerKind = undefined;
        }
        break;
      }
    }
  }

  // 4. Execute state-exit / state-entry actions & emit lifecycle events when transitioning.
  if (targetState !== from && reason !== null) {
    // Exit actions (cooldowns & cleanup).
    if (from === 'ENCOUNTER' && targetState === 'SEARCH') {
      reEncounterS = Math.max(reEncounterS, config.reEncounterCooldownS);
    }
    if (
      (from === 'ALERT' || from === 'SEARCH' || from === 'ENCOUNTER') &&
      (targetState === 'RETURN_TO_PATROL' || targetState === 'IDLE')
    ) {
      reAlertS = Math.max(reAlertS, config.reAlertCooldownS);
    }

    // Entry actions.
    let search: VesselSearchPattern | undefined;
    if (targetState === 'SEARCH') {
      const center = knowledge.datumPositionM ?? input.positionM;
      search = buildSearchPattern(center, config.searchLegLengthM, config.searchMaxLegs);
    }
    if (
      targetState === 'RETURN_TO_PATROL' ||
      targetState === 'PATROL' ||
      targetState === 'IDLE' ||
      targetState === 'DISABLED' ||
      targetState === 'SINKING' ||
      targetState === 'DESTROYED'
    ) {
      search = undefined;
    }

    const exitEvent: VesselFsmLifecycleEvent = Object.freeze({
      phase: 'exit',
      state: from,
      otherState: targetState,
      timeS,
      reason,
      ...(triggerKind ? { triggerKind } : {}),
    });
    const enterEvent: VesselFsmLifecycleEvent = Object.freeze({
      phase: 'enter',
      state: targetState,
      otherState: from,
      timeS,
      reason,
      ...(triggerKind ? { triggerKind } : {}),
    });
    const transition: VesselStateTransitionEvent = Object.freeze({
      id: current.nextTransitionId,
      timeS,
      from,
      to: targetState,
      reason,
      ...(triggerKind ? { triggerKind } : {}),
    });

    callbacks?.onExit?.(exitEvent);
    callbacks?.onEnter?.(enterEvent);
    callbacks?.onTransition?.(transition);

    const maxHist = Math.max(1, Math.round(config.maxTransitionHistory));
    const history =
      current.transitionHistory.length >= maxHist
        ? [
            ...current.transitionHistory.slice(current.transitionHistory.length - maxHist + 1),
            transition,
          ]
        : [...current.transitionHistory, transition];

    const next: VesselFsmStateSnapshot = Object.freeze({
      state: targetState,
      stateTimeS: 0,
      knowledge,
      cooldowns: Object.freeze({ reAlertS, reEncounterS, deescalationS }),
      ...(search ? { search } : {}),
      transitionHistory: Object.freeze(history),
      nextTransitionId: current.nextTransitionId + 1,
    });

    return {
      next,
      transitioned: true,
      transition,
      lifecycleEvents: Object.freeze([exitEvent, enterEvent]),
      selectNearestPatrolWaypoint: targetState === 'RETURN_TO_PATROL',
    };
  }

  // No transition: if fresh alert intel arrives while already in SEARCH, refresh search pattern datum.
  let search = current.search;
  if (from === 'SEARCH' && hasAlertIntel && knowledge.datumPositionM) {
    const prevCenter = search?.centerM;
    if (
      !prevCenter ||
      Math.hypot(
        knowledge.datumPositionM.x - prevCenter.x,
        knowledge.datumPositionM.z - prevCenter.z,
      ) > 35
    ) {
      search = buildSearchPattern(
        knowledge.datumPositionM,
        config.searchLegLengthM,
        config.searchMaxLegs,
      );
    }
  }

  return {
    next: Object.freeze({
      ...current,
      stateTimeS: nextStateTimeS,
      knowledge,
      cooldowns: Object.freeze({ reAlertS, reEncounterS, deescalationS }),
      ...(search ? { search } : {}),
    }),
    transitioned: false,
    lifecycleEvents: Object.freeze([]),
    selectNearestPatrolWaypoint: false,
  };
}
