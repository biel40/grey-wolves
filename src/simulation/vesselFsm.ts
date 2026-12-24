import { DEG_TO_RAD, clamp } from './math.ts';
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
 * rendering, and physics. Supports the full six-state tactical cycle:
 *   PATROL -> SUSPICIOUS -> INVESTIGATING -> ENGAGING -> SEARCHING -> RETURNING_TO_PATROL
 * plus `IDLE` and emergency damage interrupts (`DISABLED`, `SINKING`, `DESTROYED`).
 *
 * Uses configurable thresholds, minimum dwell hysteresis, transition cooldowns and
 * perception/targeting conditions to prevent oscillation or erratic flapping.
 */

export interface VesselFsmConfig {
  /** Confidence threshold in [0, 1] required to enter `SUSPICIOUS` from patrol/idle/return. */
  readonly suspiciousConfidenceThreshold: number;
  /** Confidence below which an unconfirmed `SUSPICIOUS` state clears cleanly. */
  readonly suspiciousClearThreshold: number;
  /** Confidence threshold in [0, 1] required to enter `INVESTIGATING` (actively closing a datum). */
  readonly alertConfidenceThreshold: number;
  /** Confidence threshold in [0, 1] required to enter `ENGAGING` (confirmed hostile contact). */
  readonly encounterConfidenceThreshold: number;
  /** Lower hysteresis threshold to retain `ENGAGING` once locked (prevents flapping). */
  readonly encounterMaintainConfidence: number;
  /** Confidence decay rate per second when no fresh positive intel arrives, 1/s. */
  readonly knowledgeDecayPerS: number;
  /** Fallback projection range for bearing-only intel reports, m. */
  readonly defaultBearingRangeM: number;

  /** Minimum dwell time before non-emergency transitions out of each state, s. */
  readonly minDwellS: Readonly<Record<VesselAiState, number>>;
  /** Cooldown after standing down before weak stimuli re-trigger `SUSPICIOUS`/`INVESTIGATING`, s. */
  readonly reAlertCooldownS: number;
  /** Cooldown after losing contact before re-entering `ENGAGING`, s. */
  readonly reEncounterCooldownS: number;
  /** Grace period after fresh positive intel before de-escalation, s. */
  readonly deescalationGraceS: number;
  /** Maximum seconds spent in `SUSPICIOUS` without escalation before standing down, s. */
  readonly suspiciousDurationS: number;
  /** Maximum seconds spent in `INVESTIGATING` after reaching datum before shifting to `SEARCHING`. */
  readonly alertDurationS: number;
  /**
   * Upper bound on `INVESTIGATING` while the vessel is still closing a distant datum: expiry
   * waits until within `alertArrivalRadiusM` or this many seconds have passed. `0` disables hold.
   */
  readonly alertTransitMaxS: number;
  /** Distance to the datum at which an `INVESTIGATING` transit counts as arrived, m. */
  readonly alertArrivalRadiusM: number;
  /** Seconds without fresh positive contact in `ENGAGING` before transitioning to `SEARCHING`. */
  readonly encounterLostS: number;
  /** Maximum seconds spent opening range & re-sweeping in `REEVALUATING` after an attack run. */
  readonly reevaluateDurationS?: number;
  /** Target stand-off clearance distance from churned detonation datum during `REEVALUATING`, m. */
  readonly reevaluateClearRangeM?: number;
  /** Maximum seconds spent sweeping in `SEARCHING` before returning to patrol. */
  readonly searchDurationS: number;
  /** Base half-size of the deterministic expanding-box search pattern around the datum, m. */
  readonly searchLegLengthM: number;
  /** Number of legs in one search sweep before returning to patrol. */
  readonly searchMaxLegs: number;
  /** Distance from surface datum at which `ENGAGING` shifts from direct closure to broadside orbit, m. */
  readonly encounterStandoffM: number;
  /** Preferred broadside orbit direction (+1 clockwise / starboard, -1 counter-clockwise / port). */
  readonly preferredOrbitSign?: 1 | -1;
  /** Distance to the patrol resumption waypoint that completes `RETURNING_TO_PATROL`, m. */
  readonly returnArrivalRadiusM: number;
  /** A withdrawing (badly damaged) ship steers away from threat intel at most this old, s. */
  readonly withdrawMemoryS: number;

  /** Speed multipliers relative to class `cruiseSpeedMps` (clamped to `maxSpeedMps`). */
  readonly suspiciousSpeedFactor: number;
  readonly alertSpeedFactor: number;
  readonly encounterSpeedFactor: number;
  readonly reevaluateSpeedFactor?: number;
  readonly searchSpeedFactor: number;
  readonly returnSpeedFactor: number;

  /** Maximum number of historical transitions retained per vessel. */
  readonly maxTransitionHistory: number;
}

export const DEFAULT_VESSEL_FSM_CONFIG: VesselFsmConfig = Object.freeze({
  suspiciousConfidenceThreshold: 0.2,
  suspiciousClearThreshold: 0.12,
  alertConfidenceThreshold: 0.38,
  encounterConfidenceThreshold: 0.75,
  encounterMaintainConfidence: 0.45,
  knowledgeDecayPerS: 0.025,
  defaultBearingRangeM: 420,
  minDwellS: Object.freeze({
    IDLE: 0,
    PATROL: 2,
    SUSPICIOUS: 4,
    INVESTIGATING: 6,
    ENGAGING: 8,
    REEVALUATING: 8,
    SEARCHING: 10,
    RETURNING_TO_PATROL: 4,
    DISABLED: 0,
    SINKING: 0,
    DESTROYED: 0,
  }),
  reAlertCooldownS: 8,
  reEncounterCooldownS: 6,
  deescalationGraceS: 4,
  suspiciousDurationS: 16,
  alertDurationS: 22,
  alertTransitMaxS: 0,
  alertArrivalRadiusM: 150,
  encounterLostS: 14,
  reevaluateDurationS: 16,
  reevaluateClearRangeM: 280,
  searchDurationS: 45,
  searchLegLengthM: 180,
  searchMaxLegs: 6,
  encounterStandoffM: 420,
  returnArrivalRadiusM: 65,
  withdrawMemoryS: 180,
  suspiciousSpeedFactor: 0.96,
  alertSpeedFactor: 1.25,
  encounterSpeedFactor: 1.5,
  reevaluateSpeedFactor: 1.08,
  searchSpeedFactor: 0.92,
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

/** Deterministic expanding-box search sweep generated on entering `SEARCHING`. */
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
  readonly convoyAlert?: boolean;
  readonly current: VesselFsmStateSnapshot;
  readonly positionM: Vec2;
  /** Current ship compass heading (deg) to orient search sweeps smoothly without 180-deg snaps. */
  readonly headingDeg?: number;
  readonly damageState: ShipDamageState;
  readonly integrity: number;
  readonly disabledIntegrityThreshold: number;
  /** Structural damage left the ship dead in the water (forces `DISABLED`). */
  readonly immobilized?: boolean;
  /** Structural damage made the crew break off: no escalation, tactical states stand down. */
  readonly withdrawing?: boolean;
  readonly hasPatrolRoute: boolean;
  readonly patrolCompleted: boolean;
  readonly searchCompleted: boolean;
  readonly returnPointReached: boolean;
  /** Optional targeting-system confirmation (true when a valid hostile target is locked). */
  readonly hasValidHostileTarget?: boolean;
  /** Optional signal that the previously locked target was destroyed. */
  readonly targetDestroyed?: boolean;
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
  /** When entering `RETURNING_TO_PATROL`, signals the caller to select the nearest patrol leg. */
  readonly selectNearestPatrolWaypoint: boolean;
}

/**
 * Builds a deterministic expanding square/spiral search sweep centered on `centerM`.
 * When `initialHeadingDeg` is provided, rotates the box axes to match the ship's approach
 * heading so entering `SEARCHING` / `REACQUIRE` never forces an abrupt 180-degree reversal.
 */
export function buildSearchPattern(
  centerM: Vec2,
  legLengthM: number,
  maxLegs: number,
  initialHeadingDeg = 0,
): VesselSearchPattern {
  const count = Math.max(1, Math.round(maxLegs));
  const step = Math.max(40, legLengthM);
  const rad = initialHeadingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  // 4-direction expanding spiral in ship-aligned frame: forward -> starboard -> aft -> port.
  const dirs: ReadonlyArray<readonly [number, number]> = [
    [sinH, cosH],
    [cosH, -sinH],
    [-sinH, -cosH],
    [-cosH, sinH],
  ];
  const waypoints: Vec2[] = [];
  let cx = centerM.x;
  let cz = centerM.z;
  for (let i = 0; i < count; i++) {
    const dir = dirs[i % dirs.length];
    if (!dir) continue;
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

/** True once an `INVESTIGATING` transit toward the datum no longer holds the expiry open. */
function investigationTransitDone(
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
  immobilized = false,
): { readonly state: VesselAiState; readonly reason: VesselTransitionReason } | null {
  if (damageState === 'sunk' || currentState === 'DESTROYED') {
    return currentState === 'DESTROYED' ? null : { state: 'DESTROYED', reason: 'vesselDestroyed' };
  }
  if (damageState === 'heavilyDamaged' || integrity <= 0 || currentState === 'SINKING') {
    return currentState === 'SINKING' ? null : { state: 'SINKING', reason: 'damageSinking' };
  }
  if (immobilized || (disabledThreshold > 0 && integrity <= disabledThreshold)) {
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
  let hasSuspiciousIntel = false;
  let hasAlertIntel = false;
  let hasConfirmedIntel = false;
  let convoyReport = false;
  let hasContactLost = false;
  let hasAllClear = false;
  let hasAttackRunCompleted = false;
  let primaryTrigger: VesselIntelKind | undefined;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev) continue;
    if (input.convoyAlert && ev.kind === 'allClear') continue;
    if (ev.kind === 'distressReport' && input.convoyAlert) convoyReport = true;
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
    } else if (ev.kind === 'attackRunCompleted') {
      hasAttackRunCompleted = true;
      primaryTrigger ??= ev.kind;
    } else if (ev.kind === 'contactLost') {
      hasContactLost = true;
      primaryTrigger ??= ev.kind;
    } else {
      hasPositiveIntel = true;
      const conf =
        ev.confidence !== undefined && Number.isFinite(ev.confidence)
          ? clamp(ev.confidence, 0, 1)
          : defaultIntelConfidence(ev.kind);
      if (conf >= config.suspiciousConfidenceThreshold) hasSuspiciousIntel = true;
      if (conf >= config.alertConfidenceThreshold) hasAlertIntel = true;
      // Smoke sightings alone NEVER confirm hostile engagement!
      if (
        !(ev.kind === 'distressReport' && input.convoyAlert) &&
        ev.kind !== 'smokeSighting' &&
        conf >= config.encounterConfidenceThreshold
      ) {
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
    input.immobilized ?? false,
  );

  const canEngageNow =
    (hasConfirmedIntel && knowledge.confidence >= config.encounterConfidenceThreshold) ||
    Boolean(input.hasValidHostileTarget);

  if (damageOverride) {
    // Priority 0: Damage/destruction interrupts bypass dwell and tactical cooldowns immediately.
    targetState = damageOverride.state;
    reason = damageOverride.reason;
  } else if (from === 'DISABLED' || from === 'SINKING' || from === 'DESTROYED') {
    // Terminal / incapacitated states ignore tactical events until repaired/respawned.
    targetState = from;
  } else if (input.withdrawing) {
    // A badly damaged crew breaks off the action and never escalates again.
    if (
      from === 'SUSPICIOUS' ||
      from === 'INVESTIGATING' ||
      from === 'ENGAGING' ||
      from === 'REEVALUATING' ||
      from === 'SEARCHING'
    ) {
      targetState = input.hasPatrolRoute ? 'RETURNING_TO_PATROL' : 'IDLE';
      reason = 'damageWithdraw';
      triggerKind = undefined;
    }
  } else if (
    convoyReport &&
    !canEngageNow &&
    (from === 'IDLE' ||
      from === 'PATROL' ||
      from === 'SUSPICIOUS' ||
      from === 'RETURNING_TO_PATROL')
  ) {
    targetState = 'INVESTIGATING';
    reason = 'intelAlert';
    triggerKind = 'distressReport';
  } else if (
    hasAllClear &&
    (from === 'SUSPICIOUS' ||
      from === 'INVESTIGATING' ||
      from === 'ENGAGING' ||
      from === 'REEVALUATING' ||
      from === 'SEARCHING')
  ) {
    // Priority 1: Explicit all-clear stands the vessel down smoothly.
    targetState = input.hasPatrolRoute ? 'RETURNING_TO_PATROL' : 'IDLE';
    reason = input.targetDestroyed ? 'targetDestroyed' : 'allClear';
    triggerKind = 'allClear';
  } else {
    // Priority 2: Perception-driven six-state FSM rules with dwell hysteresis & cooldowns.
    const intelAgeS =
      knowledge.lastIntelTimeS !== null ? Math.max(0, timeS - knowledge.lastIntelTimeS) : Infinity;
    const hasFreshPositiveMemory =
      knowledge.lastIntelKind !== null &&
      knowledge.lastIntelKind !== 'contactLost' &&
      knowledge.lastIntelKind !== 'allClear' &&
      intelAgeS <= config.deescalationGraceS;

    switch (from) {
      case 'IDLE':
      case 'PATROL': {
        if (canEngageNow) {
          targetState = 'ENGAGING';
          reason = input.hasValidHostileTarget ? 'targetAcquired' : 'intelConfirmed';
        } else if (
          (hasAlertIntel || hasFreshPositiveMemory) &&
          knowledge.confidence >= config.alertConfidenceThreshold &&
          dwellMet &&
          reAlertS <= 0
        ) {
          targetState = 'INVESTIGATING';
          reason = 'intelAlert';
          triggerKind ??= knowledge.lastIntelKind ?? undefined;
        } else if (
          (hasSuspiciousIntel || hasFreshPositiveMemory) &&
          knowledge.confidence >= config.suspiciousConfidenceThreshold &&
          dwellMet &&
          reAlertS <= 0
        ) {
          targetState = 'SUSPICIOUS';
          reason = 'stimulusDetected';
          triggerKind ??= knowledge.lastIntelKind ?? undefined;
        } else if (from === 'PATROL' && input.patrolCompleted) {
          targetState = 'IDLE';
          reason = 'routeCompleted';
          triggerKind = undefined;
        }
        break;
      }

      case 'SUSPICIOUS': {
        if (canEngageNow) {
          targetState = 'ENGAGING';
          reason = input.hasValidHostileTarget ? 'targetAcquired' : 'intelConfirmed';
        } else if (
          hasAlertIntel &&
          knowledge.confidence >= config.alertConfidenceThreshold &&
          dwellMet
        ) {
          targetState = 'INVESTIGATING';
          reason = 'investigatingContact';
        } else if (
          dwellMet &&
          deescalationS <= 0 &&
          (hasContactLost ||
            knowledge.confidence <= config.suspiciousClearThreshold ||
            nextStateTimeS >= config.suspiciousDurationS)
        ) {
          targetState = input.hasPatrolRoute ? 'RETURNING_TO_PATROL' : 'IDLE';
          reason = 'stimulusCleared';
          triggerKind = hasContactLost ? 'contactLost' : undefined;
        }
        break;
      }

      case 'INVESTIGATING': {
        const arrivedAtDatum =
          knowledge.datumPositionM !== null &&
          Math.hypot(
            knowledge.datumPositionM.x - input.positionM.x,
            knowledge.datumPositionM.z - input.positionM.z,
          ) <= config.alertArrivalRadiusM;

        if (canEngageNow) {
          targetState = 'ENGAGING';
          reason = input.hasValidHostileTarget ? 'targetAcquired' : 'intelConfirmed';
        } else if (
          dwellMet &&
          ((hasContactLost && deescalationS <= 0) ||
            (arrivedAtDatum && deescalationS <= 0) ||
            (nextStateTimeS >= config.alertDurationS &&
              deescalationS <= 0 &&
              investigationTransitDone(
                knowledge.datumPositionM,
                input.positionM,
                nextStateTimeS,
                config,
              )))
        ) {
          if (knowledge.datumPositionM !== null) {
            targetState = 'SEARCHING';
            reason = hasContactLost ? 'contactLost' : 'alertExpired';
          } else {
            targetState = input.hasPatrolRoute ? 'RETURNING_TO_PATROL' : 'IDLE';
            reason = 'alertExpired';
          }
        }
        break;
      }

      case 'ENGAGING': {
        if (input.targetDestroyed) {
          targetState = input.hasPatrolRoute ? 'RETURNING_TO_PATROL' : 'IDLE';
          reason = 'targetDestroyed';
          triggerKind = undefined;
        } else if (hasAttackRunCompleted) {
          targetState = 'REEVALUATING';
          reason = 'attackRunCompleted';
          triggerKind = 'attackRunCompleted';
        } else {
          const lostByEvent = hasContactLost && dwellMet && !input.hasValidHostileTarget;
          const lostByExpiry =
            dwellMet &&
            !input.hasValidHostileTarget &&
            deescalationS <= 0 &&
            intelAgeS >= config.encounterLostS &&
            knowledge.confidence < config.encounterMaintainConfidence;
          if (lostByEvent || lostByExpiry) {
            targetState = 'SEARCHING';
            reason = 'contactLost';
            triggerKind = hasContactLost ? 'contactLost' : undefined;
          }
        }
        break;
      }

      case 'REEVALUATING': {
        const reevalMaxS = config.reevaluateDurationS ?? 16;
        if (input.targetDestroyed) {
          targetState = input.hasPatrolRoute ? 'RETURNING_TO_PATROL' : 'IDLE';
          reason = 'targetDestroyed';
          triggerKind = undefined;
        } else if (dwellMet && reEncounterS <= 0 && canEngageNow) {
          targetState = 'ENGAGING';
          reason = input.hasValidHostileTarget ? 'targetReacquired' : 'intelConfirmed';
        } else if (
          dwellMet &&
          (nextStateTimeS >= reevalMaxS || (hasContactLost && deescalationS <= 0))
        ) {
          targetState = 'SEARCHING';
          reason = hasContactLost ? 'contactLost' : 'reevaluationExpired';
          triggerKind = hasContactLost ? 'contactLost' : undefined;
        }
        break;
      }

      case 'SEARCHING': {
        if (canEngageNow && reEncounterS <= 0) {
          targetState = 'ENGAGING';
          reason = input.hasValidHostileTarget ? 'targetReacquired' : 'intelConfirmed';
        } else if (
          dwellMet &&
          deescalationS <= 0 &&
          !input.convoyAlert &&
          (input.searchCompleted || nextStateTimeS >= config.searchDurationS)
        ) {
          targetState = input.hasPatrolRoute ? 'RETURNING_TO_PATROL' : 'IDLE';
          reason = 'searchExpired';
          triggerKind = undefined;
        }
        break;
      }

      case 'RETURNING_TO_PATROL': {
        if (canEngageNow) {
          targetState = 'ENGAGING';
          reason = input.hasValidHostileTarget ? 'targetAcquired' : 'intelConfirmed';
        } else if (
          hasAlertIntel &&
          knowledge.confidence >= config.alertConfidenceThreshold &&
          dwellMet &&
          reAlertS <= 0
        ) {
          targetState = 'INVESTIGATING';
          reason = 'intelAlert';
        } else if (
          hasSuspiciousIntel &&
          knowledge.confidence >= config.suspiciousConfidenceThreshold &&
          dwellMet &&
          reAlertS <= 0
        ) {
          targetState = 'SUSPICIOUS';
          reason = 'stimulusDetected';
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
    if (from === 'ENGAGING' && (targetState === 'SEARCHING' || targetState === 'REEVALUATING')) {
      reEncounterS = Math.max(reEncounterS, config.reEncounterCooldownS);
    }
    if (
      (from === 'SUSPICIOUS' ||
        from === 'INVESTIGATING' ||
        from === 'SEARCHING' ||
        from === 'REEVALUATING' ||
        from === 'ENGAGING') &&
      (targetState === 'RETURNING_TO_PATROL' || targetState === 'IDLE')
    ) {
      reAlertS = Math.max(reAlertS, config.reAlertCooldownS);
    }

    // Entry actions.
    let search: VesselSearchPattern | undefined;
    if (targetState === 'SEARCHING') {
      const center = knowledge.lastKnownPositionM ?? knowledge.datumPositionM ?? input.positionM;
      search = buildSearchPattern(
        center,
        config.searchLegLengthM,
        config.searchMaxLegs,
        input.headingDeg ?? 0,
      );
    }
    if (
      targetState === 'RETURNING_TO_PATROL' ||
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
      selectNearestPatrolWaypoint: targetState === 'RETURNING_TO_PATROL',
    };
  }

  // No transition: if fresh alert intel arrives while already in SEARCHING, refresh search datum.
  let search = current.search;
  if (from === 'SEARCHING' && hasAlertIntel && knowledge.datumPositionM) {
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
        input.headingDeg ?? 0,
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
