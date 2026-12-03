import { DEFAULT_ENCOUNTER_TUNING, type EncounterTuning } from './config.ts';
import { DEG_TO_RAD } from './math.ts';
import type { GameplayEvent } from './gameplayEvents.ts';
import type { NavalShipState, Vec2 } from './types.ts';
import type { VesselIntelEvent } from './vesselEvents.ts';

/**
 * Enemy encounter director (pure TypeScript).
 *
 * An encounter listens for a gameplay domain event (e.g. a named ship starting to founder),
 * activates exactly once, and after a simulated response delay hands its responders one
 * abstract `distressReport` about the incident datum. Responders never learn where the
 * submarine is: the report carries the (deliberately imprecise) incident position only, and
 * any later contact must come from the vessels' own perception.
 */

export const ENCOUNTER_PHASES = ['DORMANT', 'TRIGGERED', 'ACTIVE'] as const;
export type EncounterPhase = (typeof ENCOUNTER_PHASES)[number];

/** `pending`: still being told; `acknowledged`: took the report up (left its routine). */
export type EncounterResponderStatus = 'pending' | 'acknowledged' | 'unavailable' | 'timedOut';

export interface EncounterTrigger {
  readonly kind: 'shipFoundering';
  /** Ships whose loss activates the encounter. */
  readonly shipIds: readonly string[];
}

/** Scenario-authored encounter: what activates it and which vessels respond. */
export interface EncounterDefinition {
  readonly id: string;
  readonly trigger: EncounterTrigger;
  readonly responderIds: readonly string[];
  /** Per-encounter overrides of `DEFAULT_ENCOUNTER_TUNING`. */
  readonly tuning?: Partial<EncounterTuning>;
}

export interface EncounterResponderState {
  readonly shipId: string;
  readonly status: EncounterResponderStatus;
  /** Simulated time the responder took the report up (or was found unable to), s. */
  readonly resolvedAtS: number | null;
}

export interface EncounterState {
  readonly id: string;
  readonly definition: EncounterDefinition;
  readonly tuning: EncounterTuning;
  readonly phase: EncounterPhase;
  readonly source: 'gameplayEvent' | 'manual' | null;
  /** Gameplay event that activated the encounter (null for a manual trigger). */
  readonly triggerEventId: number | null;
  readonly activatedAtS: number | null;
  /** Simulated time at which responders receive the report, s. */
  readonly dispatchAtS: number | null;
  /** True position of the incident, m (debug only; never sent to responders). */
  readonly incidentM: Vec2 | null;
  /** Imprecise datum sent to responders, m. */
  readonly reportedDatumM: Vec2 | null;
  readonly responders: readonly EncounterResponderState[];
  /** Matching triggers received after activation and ignored (single-activation proof). */
  readonly ignoredTriggers: number;
}

export function createEncounterState(definition: EncounterDefinition): EncounterState {
  return Object.freeze({
    id: definition.id,
    definition,
    tuning: Object.freeze({ ...DEFAULT_ENCOUNTER_TUNING, ...definition.tuning }),
    phase: 'DORMANT',
    source: null,
    triggerEventId: null,
    activatedAtS: null,
    dispatchAtS: null,
    incidentM: null,
    reportedDatumM: null,
    responders: Object.freeze(
      definition.responderIds.map((shipId) =>
        Object.freeze({ shipId, status: 'pending' as const, resolvedAtS: null }),
      ),
    ),
    ignoredTriggers: 0,
  });
}

/** Deterministic 32-bit FNV-1a hash used to place the datum error. */
function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function activate(
  encounter: EncounterState,
  incidentM: Vec2,
  timeS: number,
  source: 'gameplayEvent' | 'manual',
  triggerEventId: number | null,
): EncounterState {
  const h = hashString(`${encounter.id}:${triggerEventId ?? 'manual'}`);
  const angle = ((h % 3600) / 10) * DEG_TO_RAD;
  const dist = encounter.tuning.datumErrorM * (0.5 + ((h >>> 12) % 1000) / 2000);
  return Object.freeze({
    ...encounter,
    phase: 'TRIGGERED',
    source,
    triggerEventId,
    activatedAtS: timeS,
    dispatchAtS: timeS + Math.max(0, encounter.tuning.responseDelayS),
    incidentM: Object.freeze({ x: incidentM.x, z: incidentM.z }),
    reportedDatumM: Object.freeze({
      x: incidentM.x + Math.sin(angle) * dist,
      z: incidentM.z + Math.cos(angle) * dist,
    }),
  });
}

/**
 * Feeds gameplay events to the encounters. A dormant encounter activates on its first
 * matching event; later matches are only counted. Returns the input array when nothing
 * matched.
 */
export function receiveGameplayEvents(
  encounters: readonly EncounterState[],
  events: readonly GameplayEvent[],
  timeS: number,
): readonly EncounterState[] {
  let out: EncounterState[] | null = null;
  for (let i = 0; i < encounters.length; i++) {
    const original = encounters[i];
    if (!original) continue;
    let enc = original;
    for (const ev of events) {
      if (ev.kind !== enc.definition.trigger.kind) continue;
      if (!enc.definition.trigger.shipIds.includes(ev.shipId)) continue;
      enc =
        enc.phase === 'DORMANT'
          ? activate(enc, ev.positionM, timeS, 'gameplayEvent', ev.id)
          : Object.freeze({ ...enc, ignoredTriggers: enc.ignoredTriggers + 1 });
    }
    if (enc !== original) {
      out ??= [...encounters];
      out[i] = enc;
    }
  }
  return out ? Object.freeze(out) : encounters;
}

/**
 * Development/manual activation. The incident datum is `datumM` or the first trigger ship
 * still present. Counted as ignored when already active; a no-op when unknown or without datum.
 */
export function triggerEncounterManually(
  encounters: readonly EncounterState[],
  encounterId: string,
  ships: readonly NavalShipState[],
  timeS: number,
  datumM?: Vec2,
): readonly EncounterState[] {
  const idx = encounters.findIndex((e) => e.id === encounterId);
  const enc = encounters[idx];
  if (!enc) return encounters;
  const out = [...encounters];
  if (enc.phase !== 'DORMANT') {
    out[idx] = Object.freeze({ ...enc, ignoredTriggers: enc.ignoredTriggers + 1 });
    return Object.freeze(out);
  }
  const triggerShip = ships.find((s) => enc.definition.trigger.shipIds.includes(s.id));
  const incident = datumM ?? triggerShip?.positionM;
  if (!incident || !Number.isFinite(incident.x) || !Number.isFinite(incident.z)) {
    return encounters;
  }
  out[idx] = activate(enc, incident, timeS, 'manual', null);
  return Object.freeze(out);
}

export interface EncounterDispatchResult {
  readonly encounters: readonly EncounterState[];
  /** Intel to deliver this tick, keyed by responder id (null when none). */
  readonly intel: Map<string, VesselIntelEvent[]> | null;
  /** True when an encounter reached its dispatch time this tick and asks for perception. */
  readonly enablePerception: boolean;
}

function responderUnable(ship: NavalShipState | undefined): boolean {
  if (!ship?.ai) return true;
  if (ship.damageState === 'sunk' || ship.damageState === 'heavilyDamaged') return true;
  const s = ship.ai.state;
  return s === 'DISABLED' || s === 'SINKING' || s === 'DESTROYED';
}

function responderEngaged(ship: NavalShipState): boolean {
  const s = ship.ai?.state;
  return s === 'SUSPICIOUS' || s === 'INVESTIGATING' || s === 'ENGAGING' || s === 'SEARCHING';
}

/**
 * Advances triggered/active encounters on simulated time: once `dispatchAtS` is reached each
 * pending responder receives the report every tick until it takes it up (leaves its routine),
 * becomes unable to respond, or `acknowledgeTimeoutS` passes. The re-offer only covers FSM
 * dwell/cooldown windows; it adds no new information.
 */
export function dispatchEncounterIntel(
  encounters: readonly EncounterState[],
  ships: readonly NavalShipState[],
  timeS: number,
): EncounterDispatchResult {
  let out: EncounterState[] | null = null;
  let intel: Map<string, VesselIntelEvent[]> | null = null;
  let enablePerception = false;
  for (let i = 0; i < encounters.length; i++) {
    const enc = encounters[i];
    if (!enc || enc.phase === 'DORMANT' || enc.dispatchAtS === null || timeS < enc.dispatchAtS)
      continue;
    let phase = enc.phase;
    if (phase === 'TRIGGERED') {
      phase = 'ACTIVE';
      if (enc.tuning.enablePerceptionOnActivation) enablePerception = true;
    }
    let responders: EncounterResponderState[] | null = null;
    for (let r = 0; r < enc.responders.length; r++) {
      const resp = enc.responders[r];
      if (!resp || resp.status !== 'pending') continue;
      const ship = ships.find((s) => s.id === resp.shipId);
      let status: EncounterResponderStatus = 'pending';
      if (responderUnable(ship)) status = 'unavailable';
      else if (ship && responderEngaged(ship)) status = 'acknowledged';
      else if (timeS - enc.dispatchAtS >= enc.tuning.acknowledgeTimeoutS) status = 'timedOut';
      if (status !== 'pending') {
        responders ??= [...enc.responders];
        responders[r] = Object.freeze({ shipId: resp.shipId, status, resolvedAtS: timeS });
        continue;
      }
      if (!enc.reportedDatumM) continue;
      intel ??= new Map();
      let list = intel.get(resp.shipId);
      if (!list) {
        list = [];
        intel.set(resp.shipId, list);
      }
      list.push({
        kind: 'distressReport',
        positionM: enc.reportedDatumM,
        confidence: enc.tuning.reportConfidence,
        source: `encounter:${enc.id}`,
      });
    }
    if (phase !== enc.phase || responders) {
      out ??= [...encounters];
      out[i] = Object.freeze({
        ...enc,
        phase,
        ...(responders ? { responders: Object.freeze(responders) } : {}),
      });
    }
  }
  return {
    encounters: out ? Object.freeze(out) : encounters,
    intel,
    enablePerception,
  };
}
