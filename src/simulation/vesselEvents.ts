import { DEG_TO_RAD, clamp, normalizeHeadingDeg } from './math.ts';
import type { Vec2 } from './types.ts';

/**
 * Dedicated non-omniscient gameplay intelligence and FSM lifecycle event contracts
 * (pure TypeScript). Enemy vessels never read global player state directly; all
 * external information must arrive through `VesselIntelEvent`.
 */

export const VESSEL_AI_STATES = [
  'IDLE',
  'PATROL',
  'SUSPICIOUS',
  'INVESTIGATING',
  'ENGAGING',
  'REEVALUATING',
  'SEARCHING',
  'RETURNING_TO_PATROL',
  'DISABLED',
  'SINKING',
  'DESTROYED',
] as const;
export type VesselAiState = (typeof VESSEL_AI_STATES)[number];

/**
 * Eight-state Anti-Submarine Warfare (ASW) tactical doctrine state derived with hysteresis
 * from perception, contact memory and vessel FSM state (never raw player coordinates).
 */
export const ASW_TACTICAL_STATES = [
  'PATROL',
  'SEARCH',
  'INVESTIGATE',
  'TRACKING',
  'ATTACK',
  'CONTACT_LOST',
  'REACQUIRE',
  'DISENGAGE',
  'DISABLED',
] as const;
export type AswTacticalState = (typeof ASW_TACTICAL_STATES)[number];

export const VESSEL_INTEL_KINDS = [
  'acousticContact',
  'sonarContact',
  'visualSighting',
  'smokeSighting',
  'explosionCue',
  'damagedVesselCue',
  'torpedoAlert',
  'contactLost',
  'allClear',
  'damageImpact',
  /** Abstract report that a ship was lost near a datum (radio distress / sighted sinking). */
  'distressReport',
  /** Tactical signal that an ASW depth-charge attack run stick has completed. */
  'attackRunCompleted',
] as const;
export type VesselIntelKind = (typeof VESSEL_INTEL_KINDS)[number];

export type VesselTransitionReason =
  | 'routeAssigned'
  | 'routeCompleted'
  | 'stimulusDetected'
  | 'stimulusCleared'
  | 'intelAlert'
  | 'investigatingContact'
  | 'intelConfirmed'
  | 'targetAcquired'
  | 'targetReacquired'
  | 'targetDestroyed'
  | 'contactLost'
  | 'attackRunCompleted'
  | 'reevaluationExpired'
  | 'alertExpired'
  | 'searchExpired'
  | 'patrolResumed'
  | 'damageDisabled'
  | 'damageWithdraw'
  | 'damageSinking'
  | 'vesselDestroyed'
  | 'allClear'
  | 'debugOverride';

/**
 * External information supplied to an enemy vessel through a dedicated gameplay interface
 * (sensors, encounters, convoy relays or synthetic sandbox injection). Never exposes raw player state.
 */
export interface VesselIntelEvent {
  readonly kind: VesselIntelKind;
  /** Optional estimated world position (datum) reported by the gameplay source, m. */
  readonly positionM?: Vec2;
  /** Optional reported compass bearing from the vessel, deg [0, 360). */
  readonly bearingDeg?: number;
  /** Optional estimated range along `bearingDeg` when `positionM` is not known, m. */
  readonly estimatedRangeM?: number;
  /** Optional report confidence in [0, 1]; defaults by `kind` when omitted. */
  readonly confidence?: number;
  /** Optional gameplay source label (e.g. 'hydrophone', 'lookout', 'synthetic'). */
  readonly source?: string;
}

/** Bounded non-omniscient tactical memory owned by a single vessel. */
export interface VesselKnowledge {
  /** Decaying confidence in [0, 1] that a contact is present near `datumPositionM`. */
  readonly confidence: number;
  readonly lastIntelKind: VesselIntelKind | null;
  readonly lastIntelTimeS: number | null;
  readonly lastKnownPositionM: Vec2 | null;
  readonly lastKnownBearingDeg: number | null;
  /** Active point of interest derived strictly from supplied intel events. */
  readonly datumPositionM: Vec2 | null;
}

/** Recorded FSM transition stored in per-vessel transition history. */
export interface VesselStateTransitionEvent {
  readonly id: number;
  readonly timeS: number;
  readonly from: VesselAiState;
  readonly to: VesselAiState;
  readonly reason: VesselTransitionReason;
  readonly triggerKind?: VesselIntelKind;
}

/** Explicit state-exit / state-entry lifecycle notification emitted on every FSM change. */
export interface VesselFsmLifecycleEvent {
  readonly phase: 'exit' | 'enter';
  readonly state: VesselAiState;
  readonly otherState: VesselAiState;
  readonly timeS: number;
  readonly reason: VesselTransitionReason;
  readonly triggerKind?: VesselIntelKind;
}

export const EMPTY_VESSEL_KNOWLEDGE: VesselKnowledge = Object.freeze({
  confidence: 0,
  lastIntelKind: null,
  lastIntelTimeS: null,
  lastKnownPositionM: null,
  lastKnownBearingDeg: null,
  datumPositionM: null,
});

const DEFAULT_CONFIDENCE_BY_KIND: Readonly<Record<VesselIntelKind, number>> = Object.freeze({
  acousticContact: 0.55,
  sonarContact: 0.82,
  visualSighting: 0.92,
  smokeSighting: 0.32,
  explosionCue: 0.62,
  damagedVesselCue: 0.58,
  torpedoAlert: 0.85,
  contactLost: 0,
  allClear: 0,
  damageImpact: 0.72,
  distressReport: 0.6,
  attackRunCompleted: 0,
});

export function isVesselAiState(value: string): value is VesselAiState {
  return (VESSEL_AI_STATES as readonly string[]).includes(value);
}

export function isAswTacticalState(value: string): value is AswTacticalState {
  return (ASW_TACTICAL_STATES as readonly string[]).includes(value);
}

export function isVesselIntelKind(value: string): value is VesselIntelKind {
  return (VESSEL_INTEL_KINDS as readonly string[]).includes(value);
}

export function defaultIntelConfidence(kind: VesselIntelKind): number {
  return DEFAULT_CONFIDENCE_BY_KIND[kind];
}

/** Projects a bearing-only report into an estimated world datum relative to the vessel. */
export function projectBearingDatum(vesselPos: Vec2, bearingDeg: number, rangeM: number): Vec2 {
  const rad = normalizeHeadingDeg(bearingDeg) * DEG_TO_RAD;
  const dist = Math.max(0, Number.isFinite(rangeM) ? rangeM : 0);
  return Object.freeze({
    x: vesselPos.x + Math.sin(rad) * dist,
    z: vesselPos.z + Math.cos(rad) * dist,
  });
}

/** Updates a vessel's non-omniscient memory strictly from one supplied gameplay event. */
export function applyIntelEventToKnowledge(
  current: VesselKnowledge,
  event: VesselIntelEvent,
  vesselPos: Vec2,
  timeS: number,
  defaultBearingRangeM: number,
): VesselKnowledge {
  if (event.kind === 'allClear') {
    return Object.freeze({
      confidence: 0,
      lastIntelKind: 'allClear',
      lastIntelTimeS: timeS,
      lastKnownPositionM: null,
      lastKnownBearingDeg: null,
      datumPositionM: null,
    });
  }

  if (event.kind === 'attackRunCompleted') {
    return Object.freeze({
      ...current,
      lastIntelKind: 'attackRunCompleted',
      lastIntelTimeS: timeS,
    });
  }

  if (event.kind === 'contactLost') {
    return Object.freeze({
      ...current,
      confidence: Math.min(current.confidence, 0.25),
      lastIntelKind: 'contactLost',
      lastIntelTimeS: timeS,
    });
  }

  const rawConfidence =
    event.confidence !== undefined && Number.isFinite(event.confidence)
      ? clamp(event.confidence, 0, 1)
      : defaultIntelConfidence(event.kind);

  const hasValidPos =
    event.positionM !== undefined &&
    Number.isFinite(event.positionM.x) &&
    Number.isFinite(event.positionM.z);
  const bearingDeg =
    event.bearingDeg !== undefined && Number.isFinite(event.bearingDeg)
      ? normalizeHeadingDeg(event.bearingDeg)
      : current.lastKnownBearingDeg;

  let datumPositionM: Vec2 | null = current.datumPositionM;
  let lastKnownPositionM: Vec2 | null = current.lastKnownPositionM;
  if (hasValidPos && event.positionM) {
    const pos = Object.freeze({ x: event.positionM.x, z: event.positionM.z });
    if (
      event.kind !== 'distressReport' &&
      event.kind !== 'torpedoAlert' &&
      event.kind !== 'smokeSighting' &&
      event.kind !== 'damagedVesselCue' &&
      event.kind !== 'explosionCue'
    )
      lastKnownPositionM = pos;
    datumPositionM = pos;
  } else if (bearingDeg !== null) {
    const range =
      event.estimatedRangeM !== undefined &&
      Number.isFinite(event.estimatedRangeM) &&
      event.estimatedRangeM > 0
        ? event.estimatedRangeM
        : defaultBearingRangeM;
    datumPositionM = projectBearingDatum(vesselPos, bearingDeg, range);
  }

  return Object.freeze({
    confidence: Math.max(current.confidence, rawConfidence),
    lastIntelKind: event.kind,
    lastIntelTimeS: timeS,
    lastKnownPositionM,
    lastKnownBearingDeg: bearingDeg,
    datumPositionM,
  });
}

/** Decays contact confidence deterministically over simulated time when no fresh intel arrives. */
export function decayVesselKnowledge(
  current: VesselKnowledge,
  dtS: number,
  decayRatePerS: number,
): VesselKnowledge {
  if (current.confidence <= 0 || dtS <= 0 || decayRatePerS <= 0) return current;
  const nextConf = Math.max(0, current.confidence - decayRatePerS * dtS);
  if (nextConf === current.confidence) return current;
  return Object.freeze({
    ...current,
    confidence: nextConf,
  });
}
