import { NO_BOATS, type Boat } from './boats.ts';
import { clamp } from './math.ts';
import { DEFAULT_TARGETING_CONFIG, type TargetingSystemConfig } from './navalAiConfig.ts';
import {
  assessFactionHostility,
  type ContactHostility,
  type ContactStatus,
  type NavalContact,
  type StimulusKind,
} from './navalContacts.ts';
import type { NavalShipState, SubmarineState, Vec2 } from './types.ts';
import type { VesselFaction } from './vesselClasses.ts';

/**
 * Independent Naval Target Acquisition System (pure TypeScript).
 *
 * Completely decoupled from vessel movement/navigation controllers and weapon physics:
 * - Registers candidate targets strictly from the vessel's own `NavalContact[]` registry.
 * - Validates hostility relative to the observer's faction (never attacks allied/neutral ships
 *   or unidentified smoke plumes).
 * - Validates entity liveness, presence and detectability (destroyed, removed, or lost targets
 *   are cleanly invalidated).
 * - Distinguishes a confirmed `known` position from an uncertain `estimated` position.
 * - Recommends the appropriate weapon channel (`guns` for visual surface contacts, `depthCharges`
 *   for submerged tracks) and records explicit diagnostic reasons whenever a target is rejected
 *   or weapons cannot fire.
 */

export const TARGET_SUBMARINE_ENTITY_ID = 'submarine';

export type TargetInvalidReason =
  | 'none'
  | 'noContacts'
  | 'observerIncapacitated'
  | 'unidentified'
  | 'notHostile'
  | 'alliedTarget'
  | 'neutralTarget'
  | 'lowConfidence'
  | 'contactLost'
  | 'targetDestroyed'
  | 'targetRemoved'
  | 'targetSubmerged'
  | 'outOfRange';

export type WeaponFireBlockReason =
  | 'none'
  | 'noValidTarget'
  | 'weaponsHold'
  | 'observerIncapacitated'
  | 'targetSubmergedForGuns'
  | 'noVisualSolution'
  | 'outOfRange'
  | 'tooClose'
  | 'blindArc'
  | 'training'
  | 'firstShotDelay'
  | 'reloading'
  | 'allMountsDisabled'
  | 'noDepthChargeTrack'
  | 'depthChargeOutOfDropRange'
  | 'depthChargeCooldown'
  | 'depthChargeOutOfAmmo';

export type TargetPositionKind = 'known' | 'estimated';

export type RecommendedWeapon = 'none' | 'guns' | 'depthCharges';

export interface EvaluatedTargetCandidate {
  readonly contactId: string;
  readonly entityId: string | null;
  readonly valid: boolean;
  readonly invalidReason: TargetInvalidReason;
  readonly score: number;
  readonly hostility: ContactHostility;
  readonly status: ContactStatus;
  readonly confidence: number;
  readonly positionKind: TargetPositionKind;
  readonly positionM: Vec2;
  readonly lastKnownPositionM: Vec2;
  readonly estimatedDepthM: number;
  readonly rangeM: number;
  readonly recommendedWeapon: RecommendedWeapon;
}

export interface SelectedTarget {
  readonly contactId: string;
  readonly entityId: string;
  readonly stimulusKind: StimulusKind;
  readonly status: ContactStatus;
  readonly hostility: ContactHostility;
  readonly confidence: number;
  /** Distinguishes an actively locked `known` fix from a bounded `estimated` fix. */
  readonly positionKind: TargetPositionKind;
  /** Bounded aim coordinate communicated to combat controllers (never raw secret coordinates). */
  readonly aimPositionM: Vec2;
  readonly lastKnownPositionM: Vec2;
  readonly uncertaintyRadiusM: number;
  readonly estimatedDepthM: number;
  readonly rangeM: number;
  readonly hasVisualLock: boolean;
  readonly hasSubmergedTrack: boolean;
  readonly recommendedWeapon: RecommendedWeapon;
  readonly acquiredAtS: number;
}

export interface VesselTargetingState {
  readonly selectedTarget: SelectedTarget | null;
  /** Primary explanation when `selectedTarget` is null (`'none'` while a valid target is held). */
  readonly invalidReason: TargetInvalidReason;
  /** Evaluated candidates (up to 4 most relevant) for AI debugging & rejection visibility. */
  readonly candidates: readonly EvaluatedTargetCandidate[];
  readonly recommendedWeapon: RecommendedWeapon;
  /** Diagnostic reason why main guns are currently not firing (updated by artillery step). */
  readonly gunBlockReason: WeaponFireBlockReason;
  /** Diagnostic reason why depth charges are currently not dropping (updated by depth-charge step). */
  readonly depthChargeBlockReason: WeaponFireBlockReason;
}

export const EMPTY_TARGETING_STATE: VesselTargetingState = Object.freeze({
  selectedTarget: null,
  invalidReason: 'noContacts',
  candidates: Object.freeze([]),
  recommendedWeapon: 'none',
  gunBlockReason: 'noValidTarget',
  depthChargeBlockReason: 'noValidTarget',
});

export interface TargetingEvaluationInput {
  readonly observer: NavalShipState;
  readonly contacts: readonly NavalContact[];
  readonly previous: VesselTargetingState | undefined;
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly allies?: readonly Boat[];
  readonly timeS: number;
  readonly config?: TargetingSystemConfig;
}

function observerOperational(ship: NavalShipState): boolean {
  if (ship.damageState === 'heavilyDamaged' || ship.damageState === 'sunk') return false;
  const st = ship.ai?.state;
  return st !== 'DISABLED' && st !== 'SINKING' && st !== 'DESTROYED';
}

function resolveEntityLivenessAndFaction(
  entityId: string,
  ships: readonly NavalShipState[],
  submarine: SubmarineState,
  allies: readonly Boat[],
): {
  readonly exists: boolean;
  readonly alive: boolean;
  readonly faction: VesselFaction | undefined;
} {
  if (entityId === TARGET_SUBMARINE_ENTITY_ID) {
    return {
      exists: true,
      alive: !submarine.pressure?.imploded,
      faction: 'kriegsmarine',
    };
  }
  for (let i = 0; i < allies.length; i++) {
    const ally = allies[i]!;
    if (ally.id !== entityId) continue;
    return { exists: true, alive: !ally.submarine.pressure?.imploded, faction: 'kriegsmarine' };
  }
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (!s || s.id !== entityId) continue;
    const alive = s.damageState !== 'sunk' && s.ai?.state !== 'DESTROYED';
    return { exists: true, alive, faction: s.faction };
  }
  return { exists: false, alive: false, faction: undefined };
}

function determinePositionKind(
  contact: NavalContact,
  config: TargetingSystemConfig,
): TargetPositionKind {
  if (
    contact.active &&
    contact.hasVisualLock &&
    contact.confidence >= config.knownPositionConfidenceThreshold &&
    contact.uncertaintyRadiusM <= config.knownPositionMaxUncertaintyM
  ) {
    return 'known';
  }
  return 'estimated';
}

function invalidReasonPriority(reason: TargetInvalidReason): number {
  switch (reason) {
    case 'targetDestroyed':
      return 10;
    case 'contactLost':
      return 9;
    case 'targetSubmerged':
      return 8;
    case 'outOfRange':
      return 7;
    case 'lowConfidence':
      return 6;
    case 'unidentified':
      return 5;
    case 'notHostile':
      return 4;
    case 'alliedTarget':
      return 3;
    case 'neutralTarget':
      return 2;
    case 'targetRemoved':
      return 2;
    case 'observerIncapacitated':
      return 1;
    case 'noContacts':
    case 'none':
      return 0;
  }
}

/**
 * Evaluates all contacts registered on `observer`, validates hostility, liveness and sensor lock,
 * selects the highest-priority valid target with hysteresis, and produces explicit diagnostics.
 */
export function evaluateTargeting(input: TargetingEvaluationInput): VesselTargetingState {
  const cfg = input.config ?? DEFAULT_TARGETING_CONFIG;
  const { observer, contacts, previous, ships, submarine, timeS } = input;

  if (!observerOperational(observer)) {
    return Object.freeze({
      selectedTarget: null,
      invalidReason: 'observerIncapacitated',
      candidates: Object.freeze([]),
      recommendedWeapon: 'none',
      gunBlockReason: 'observerIncapacitated',
      depthChargeBlockReason: 'observerIncapacitated',
    });
  }

  if (contacts.length === 0) {
    return EMPTY_TARGETING_STATE;
  }

  const observerFaction: VesselFaction = observer.faction ?? 'royalNavy';
  const prevTarget = previous?.selectedTarget ?? null;
  const evaluated: EvaluatedTargetCandidate[] = [];
  let bestCandidate: EvaluatedTargetCandidate | null = null;
  let bestContact: NavalContact | null = null;

  for (let i = 0; i < contacts.length; i++) {
    const contact = contacts[i];
    if (!contact) continue;
    const isCurrent =
      prevTarget !== null &&
      (prevTarget.contactId === contact.contactId ||
        (contact.entityId !== null && prevTarget.entityId === contact.entityId));

    const rangeM = Math.hypot(
      contact.estimatedPositionM.x - observer.positionM.x,
      contact.estimatedPositionM.z - observer.positionM.z,
    );
    const posKind = determinePositionKind(contact, cfg);
    const ageWithoutUpdateS = Math.max(0, timeS - contact.lastUpdateTimeS);

    let invalidReason: TargetInvalidReason = 'none';
    let hostility: ContactHostility = contact.hostility;
    let recommendedWeapon: RecommendedWeapon = 'none';

    // 1. Must be an identified entity (unidentified smoke/explosions/clues are NEVER fired upon).
    if (contact.entityId === null) {
      invalidReason = 'unidentified';
    } else if (contact.entityId === observer.id) {
      invalidReason = 'alliedTarget';
    } else {
      // 2. Verify entity still exists, is alive, and re-verify faction hostility.
      const truth = resolveEntityLivenessAndFaction(
        contact.entityId,
        ships,
        submarine,
        input.allies ?? NO_BOATS,
      );
      if (!truth.exists) {
        invalidReason = 'targetRemoved';
      } else if (!truth.alive) {
        invalidReason = 'targetDestroyed';
      } else {
        const verifiedHostility = assessFactionHostility(observerFaction, truth.faction);
        hostility = verifiedHostility;
        if (verifiedHostility === 'allied') {
          invalidReason = 'alliedTarget';
        } else if (verifiedHostility === 'neutral') {
          invalidReason = 'neutralTarget';
        } else if (verifiedHostility !== 'hostile') {
          invalidReason = 'notHostile';
        } else if (
          contact.status === 'lost' ||
          (!contact.active && ageWithoutUpdateS > cfg.targetHoldGraceS)
        ) {
          invalidReason = 'contactLost';
        } else {
          const minConf = isCurrent
            ? cfg.maintainConfidenceThreshold
            : cfg.acquireConfidenceThreshold;
          if (contact.confidence < minConf) {
            invalidReason = 'lowConfidence';
          } else {
            // 3. Determine valid weapon engagement mode based on active sensor channel & range.
            if (contact.hasVisualLock) {
              if (rangeM > cfg.maxGunEngageRangeM) {
                invalidReason = 'outOfRange';
              } else {
                recommendedWeapon = 'guns';
              }
            } else if (contact.hasSubmergedTrack) {
              if (rangeM > cfg.maxDepthChargeEngageRangeM) {
                invalidReason = 'outOfRange';
              } else {
                recommendedWeapon = 'depthCharges';
              }
            } else if (
              isCurrent &&
              ageWithoutUpdateS <= cfg.targetHoldGraceS &&
              contact.confidence >= cfg.maintainConfidenceThreshold
            ) {
              // Brief hold grace during transient sensor flicker (guns still require visual lock!).
              recommendedWeapon = 'none';
            } else {
              invalidReason =
                contact.estimatedDepthM > cfg.maxGunTargetDepthM
                  ? 'targetSubmerged'
                  : 'contactLost';
            }
          }
        }
      }
    }

    const valid = invalidReason === 'none';
    const rangeScore = clamp(1 - rangeM / Math.max(1, cfg.maxGunEngageRangeM), 0, 1);
    const channelBonus =
      recommendedWeapon === 'guns' ? 0.35 : recommendedWeapon === 'depthCharges' ? 0.25 : 0;
    const stickiness = isCurrent ? cfg.currentTargetStickiness : 0;
    const score = valid
      ? contact.confidence * 0.65 + rangeScore * 0.35 + channelBonus + stickiness
      : 0;

    const candidate: EvaluatedTargetCandidate = Object.freeze({
      contactId: contact.contactId,
      entityId: contact.entityId,
      valid,
      invalidReason,
      score,
      hostility,
      status: contact.status,
      confidence: contact.confidence,
      positionKind: posKind,
      positionM: contact.estimatedPositionM,
      lastKnownPositionM: contact.lastKnownPositionM,
      estimatedDepthM: contact.estimatedDepthM,
      rangeM,
      recommendedWeapon,
    });
    evaluated.push(candidate);

    if (
      valid &&
      (bestCandidate === null ||
        score > bestCandidate.score ||
        (score === bestCandidate.score && contact.contactId < bestCandidate.contactId))
    ) {
      bestCandidate = candidate;
      bestContact = contact;
    }
  }

  // Sort diagnostic summary: valid first, then highest rejection priority & confidence.
  evaluated.sort((a, b) => {
    if (a.valid !== b.valid) return a.valid ? -1 : 1;
    if (a.valid) return b.score - a.score;
    const prioDiff =
      invalidReasonPriority(b.invalidReason) - invalidReasonPriority(a.invalidReason);
    if (prioDiff !== 0) return prioDiff;
    return b.confidence - a.confidence;
  });
  const topCandidates = evaluated.length > 4 ? evaluated.slice(0, 4) : evaluated;

  if (bestCandidate && bestContact && bestCandidate.entityId !== null) {
    const acquiredAtS =
      prevTarget && prevTarget.entityId === bestCandidate.entityId ? prevTarget.acquiredAtS : timeS;
    const selectedTarget: SelectedTarget = Object.freeze({
      contactId: bestContact.contactId,
      entityId: bestCandidate.entityId,
      stimulusKind: bestContact.stimulusKind,
      status: bestContact.status,
      hostility: bestCandidate.hostility,
      confidence: bestContact.confidence,
      positionKind: bestCandidate.positionKind,
      aimPositionM: bestContact.estimatedPositionM,
      lastKnownPositionM: bestContact.lastKnownPositionM,
      uncertaintyRadiusM: bestContact.uncertaintyRadiusM,
      estimatedDepthM: bestContact.estimatedDepthM,
      rangeM: bestCandidate.rangeM,
      hasVisualLock: bestContact.hasVisualLock,
      hasSubmergedTrack: bestContact.hasSubmergedTrack,
      recommendedWeapon: bestCandidate.recommendedWeapon,
      acquiredAtS,
    });

    const gunBlockReason: WeaponFireBlockReason =
      bestCandidate.recommendedWeapon === 'guns'
        ? (previous?.gunBlockReason ?? 'none')
        : bestContact.hasSubmergedTrack || bestContact.estimatedDepthM > cfg.maxGunTargetDepthM
          ? 'targetSubmergedForGuns'
          : 'noVisualSolution';
    const depthChargeBlockReason: WeaponFireBlockReason =
      bestCandidate.recommendedWeapon === 'depthCharges'
        ? (previous?.depthChargeBlockReason ?? 'none')
        : 'noDepthChargeTrack';

    return Object.freeze({
      selectedTarget,
      invalidReason: 'none',
      candidates: Object.freeze(topCandidates),
      recommendedWeapon: bestCandidate.recommendedWeapon,
      gunBlockReason,
      depthChargeBlockReason,
    });
  }

  const primaryInvalid: TargetInvalidReason = topCandidates[0]?.invalidReason ?? 'noContacts';
  return Object.freeze({
    selectedTarget: null,
    invalidReason: primaryInvalid,
    candidates: Object.freeze(topCandidates),
    recommendedWeapon: 'none',
    gunBlockReason:
      primaryInvalid === 'targetSubmerged' ? 'targetSubmergedForGuns' : 'noValidTarget',
    depthChargeBlockReason: 'noValidTarget',
  });
}

/** Updates weapon firing block reasons on a vessel's targeting snapshot (called after weapon steps). */
export function withWeaponBlockReasons(
  targeting: VesselTargetingState,
  gunBlockReason: WeaponFireBlockReason,
  depthChargeBlockReason?: WeaponFireBlockReason,
): VesselTargetingState {
  const nextDc = depthChargeBlockReason ?? targeting.depthChargeBlockReason;
  if (targeting.gunBlockReason === gunBlockReason && targeting.depthChargeBlockReason === nextDc) {
    return targeting;
  }
  return Object.freeze({
    ...targeting,
    gunBlockReason,
    depthChargeBlockReason: nextDc,
  });
}
