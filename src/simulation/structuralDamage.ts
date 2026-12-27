import { DEFAULT_STRUCTURAL_DAMAGE_CONFIG, type StructuralDamageConfig } from './config.ts';
import { clamp } from './math.ts';

/**
 * Sectional structural damage model for surface vessels (pure TypeScript, deterministic).
 *
 * The hull is split into watertight sections along its length (`HullStructureLayout`, data per
 * class in `vesselClasses.ts`). Each section keeps its own integrity, flooding, fire, visual
 * damage and the health of the components sited in it; adjacent sections are tied by hull girder
 * joints. A hit (torpedo or shell) is resolved at its ship-local position: it wrecks the struck
 * section, shares damage with neighbours, weakens nearby joints (far more when detonating under
 * the keel), opens a breach and may start a fire. `stepShipStructure` then floods, spills water
 * over failed bulkheads, burns, fatigues weakened joints under uneven flooding loads and may
 * break the hull in two.
 *
 * Everything gameplay needs is derived (`deriveStructuralMetrics`): buoyancy margin, trim, list,
 * propulsion, steering, weapons, combat effectiveness and the cause of loss. Rendering reads the
 * same state for persistent damage, fires, the break and the sinking attitude.
 */

/** What a hull component contributes to the ship. */
export type HullComponentRole =
  'propulsion' | 'steering' | 'command' | 'gunnery' | 'torpedo' | 'asw';

export interface HullComponentLayout {
  readonly id: string;
  readonly role: HullComponentRole;
  /** Share of its role the component provides (weights of one role sum to 1 per ship). */
  readonly weight: number;
  /** Fuel or boilers: torpedo hits here start larger fires. */
  readonly fuel?: boolean;
  /**
   * Propulsion chain: steam raising (`steam`) and turbines/shafts (`drive`). Propulsion is the
   * product of the chains, so losing either one stops the ship.
   */
  readonly chain?: 'steam' | 'drive';
}

export interface HullSectionLayout {
  readonly id: string;
  /** Section span along the hull (+Z bow), m. Sections are ordered stern -> bow and contiguous. */
  readonly zMinM: number;
  readonly zMaxM: number;
  /** Share of the intact displacement this section's buoyancy provides (sums to 1). */
  readonly buoyancyShare: number;
  /** Resistance of the section's plating and framing (1 = nominal). */
  readonly strength: number;
  readonly components: readonly HullComponentLayout[];
}

export interface HullStructureLayout {
  readonly sections: readonly HullSectionLayout[];
  /** Girder strength of each joint between section i and i + 1 (length = sections - 1). */
  readonly jointStrength: readonly number[];
  /** Hull volume / displacement: a flooded section takes `share x this` of displacement in water. */
  readonly floodCapacityScale: number;
  /** Water weight (fraction of displacement) the hull can carry before it loses all buoyancy. */
  readonly reserveBuoyancy: number;
  /** Design draught, m (decides whether a detonation is under the keel). */
  readonly draughtM: number;
  readonly halfLengthM: number;
  /** Tall fittings used to decide when each connected body has cleared the surface. */
  readonly topside?: readonly { readonly z: number; readonly y: number }[];
}

export type ComponentStatus = 'ok' | 'damaged' | 'destroyed';

/** Persistent damage site in the shared hull model coordinates. */
export interface HullBreachSite {
  readonly kind: StructuralHit['kind'];
  readonly localX: number;
  readonly localY: number;
  readonly localZ: number;
  readonly power: number;
}

const NO_BREACH_SITES: readonly HullBreachSite[] = Object.freeze([]);

export interface HullSectionState {
  /** Structural integrity of the section's plating and frames in [0, 1]. */
  readonly integrity: number;
  /** Flooded share of the section's capacity in [0, 1]. */
  readonly flooding: number;
  /** Current inflow, capacity fraction per second. */
  readonly floodRate: number;
  /** Which side the water sits on in [-1, 1] (-1 port, +1 starboard). */
  readonly floodSide: number;
  /** Fire intensity in [0, 1]. */
  readonly fire: number;
  /** Accumulated (never repaired) visual damage in [0, 1]. */
  readonly visualDamage: number;
  /** Number of hull breaches opened in this section. */
  readonly breaches: number;
  /** Bounded presentation geometry sites, including nonflooding shell strikes. */
  readonly breachSites: readonly HullBreachSite[];
  /** Health in [0, 1] of each component, aligned with the layout section's `components`. */
  readonly components: readonly number[];
}

/** Gameplay outcomes a hit (or the following progression) produced, mildest first. */
export const STRUCTURAL_OUTCOMES = [
  'localized',
  'severe',
  'functionLoss',
  'progressiveFlooding',
  'stabilityLoss',
  'structuralCollapse',
  'sectionSeparation',
  'sinking',
] as const;
export type StructuralOutcome = (typeof STRUCTURAL_OUTCOMES)[number];

/** Authoritative naval survival state machine (SH III/IV inspired). */
export const SHIP_SURVIVAL_STATES = [
  'OPERATIONAL',
  'DAMAGED',
  'CRITICAL',
  'DOOMED',
  'SUNK',
] as const;
export type ShipSurvivalState = (typeof SHIP_SURVIVAL_STATES)[number];

/**
 * Seven-state operational damage machine conditioning navigation, AI priorities and visuals.
 * Derived deterministically from sectional structure, flooding, stability and propulsion.
 */
export const VESSEL_DAMAGE_STATES = [
  'OPERATIONAL',
  'DAMAGED',
  'HEAVILY_DAMAGED',
  'CRITICAL',
  'DISABLED',
  'SINKING',
  'SUNK',
] as const;
export type VesselDamageState = (typeof VESSEL_DAMAGE_STATES)[number];

/** Why a ship was lost (`none` while it still floats). */
export type StructuralLossCause = 'none' | 'flooded' | 'broken' | 'capsized';

export interface ShipStructureState {
  readonly sections: readonly HullSectionState[];
  /** Girder strength of each joint in [0, 1] (0 = failed). */
  readonly joints: readonly number[];
  /** Failed joint the hull broke at (-1 while in one piece). */
  readonly brokenJoint: number;
  /** Simulated time of the break (null while in one piece). */
  readonly brokenAtS: number | null;
  readonly hits: number;
  /** Section struck last (-1 before any hit). */
  readonly lastHitSection: number;
  /** Outcomes of the last hit, plus any reached later by progression (deduplicated). */
  readonly outcomes: readonly StructuralOutcome[];
  readonly lossCause: StructuralLossCause;
}

/** A hit resolved against the structure, in ship-local metres. */
export interface StructuralHit {
  readonly kind: 'torpedo' | 'shell';
  readonly localX: number;
  readonly localZ: number;
  /** Detonation depth below the sea surface (negative = above), m. */
  readonly depthM: number;
  /** Height in the moving hull's model coordinates, when available. */
  readonly localY?: number;
  /** Warhead / shell power multiplier (1 = nominal). */
  readonly power: number;
  readonly timeS: number;
}

export interface StructuralMetrics {
  /** Water weight carried, fraction of displacement. */
  readonly floodWeight: number;
  /** Equilibrium water weight projected from active unshorable breaches & failed bulkheads. */
  readonly projectedFloodWeight: number;
  /** 1 = intact reserve buoyancy, <= 0 = no buoyancy left. */
  readonly buoyancyMargin: number;
  /** Equilibrium buoyancy margin once current flooding & bulkhead spills run their course. */
  readonly projectedBuoyancyMargin: number;
  /** Displacement-weighted section integrity in [0, 1]. */
  readonly hullIntegrity: number;
  /** Positive = bow down, degrees. */
  readonly trimDeg: number;
  /** Positive = starboard down, degrees. */
  readonly listDeg: number;
  /** Projected equilibrium list angle, degrees. */
  readonly projectedListDeg: number;
  /** Remaining hydrostatic transverse stability in [0, 1] (0 = capsizing). */
  readonly stabilityFactor: number;
  /** Total active flooding rate as fraction of reserve buoyancy lost per second. */
  readonly totalFloodRate: number;
  /** Number of compartments with significant accumulated water (>= 15%). */
  readonly floodedCompartments: number;
  /** Total open hull breaches across all sections. */
  readonly openBreaches: number;
  /** Strongest active fire across all sections in [0, 1]. */
  readonly maxFire: number;
  /** Weakest hull girder joint strength in [0, 1]. */
  readonly minJointStrength: number;
  readonly propulsion: number;
  readonly steering: number;
  readonly gunnery: number;
  readonly asw: number;
  readonly command: number;
  readonly combatEffectiveness: number;
  readonly immobilized: boolean;
  readonly withdrawing: boolean;
  readonly mortal: boolean;
  readonly lossCause: StructuralLossCause;
  /** Authoritative survival classification before submersion (`SUNK` is applied once under). */
  readonly survivalState: Exclude<ShipSurvivalState, 'SUNK'>;
  /** 7-state operational damage classification before submersion (`SUNK` once under). */
  readonly operationalState: Exclude<VesselDamageState, 'SUNK'>;
  /** Persistent rudder/yaw bias in [-0.55, 0.55] caused by asymmetric flooding & list. */
  readonly helmBias: number;
}

const sumShares = (layout: HullStructureLayout): number =>
  layout.sections.reduce((acc, s) => acc + s.buoyancyShare, 0) || 1;

/** Fresh, undamaged structure for a layout. */
export function createShipStructure(layout: HullStructureLayout): ShipStructureState {
  return Object.freeze({
    sections: Object.freeze(
      layout.sections.map((s) =>
        Object.freeze({
          integrity: 1,
          flooding: 0,
          floodRate: 0,
          floodSide: 0,
          fire: 0,
          visualDamage: 0,
          breaches: 0,
          breachSites: NO_BREACH_SITES,
          components: Object.freeze(s.components.map(() => 1)),
        }),
      ),
    ),
    joints: Object.freeze(layout.jointStrength.map(() => 1)),
    brokenJoint: -1,
    brokenAtS: null,
    hits: 0,
    lastHitSection: -1,
    outcomes: Object.freeze([]),
    lossCause: 'none',
  });
}

/** Index of the section containing a ship-local Z (clamped to the ends). */
export function sectionIndexAt(layout: HullStructureLayout, localZ: number): number {
  const sections = layout.sections;
  for (let i = 0; i < sections.length; i++) {
    if (localZ < sections[i]!.zMaxM) return i;
  }
  return sections.length - 1;
}

/** Ship-local Z of joint `j` (between section j and j + 1). */
export function jointZ(layout: HullStructureLayout, j: number): number {
  return layout.sections[j]?.zMaxM ?? 0;
}

/** Status of a component from its health. */
export function componentStatus(
  health: number,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): ComponentStatus {
  if (health < config.componentDestroyedBelow) return 'destroyed';
  if (health < config.componentDamagedBelow) return 'damaged';
  return 'ok';
}

/** Effective output of a component in [0, 1] (health, and drowned machinery). */
function componentOutput(
  health: number,
  role: HullComponentRole,
  sectionFlooding: number,
  config: StructuralDamageConfig,
): number {
  if (health < config.componentDestroyedBelow) return 0;
  if (role === 'propulsion' && sectionFlooding >= config.machineryDrownFlooding) return 0;
  // Damaged components keep working at reduced output.
  return clamp(0.35 + 0.65 * health, 0, 1);
}

/** Distance from a Z position to a section's span (0 inside), m. */
function distanceToSection(section: HullSectionLayout, z: number): number {
  if (z < section.zMinM) return section.zMinM - z;
  if (z > section.zMaxM) return z - section.zMaxM;
  return 0;
}

function recordBreachSite(
  sites: readonly HullBreachSite[],
  hit: StructuralHit,
  localY: number,
  power: number,
  config: StructuralDamageConfig,
): readonly HullBreachSite[] {
  const same = sites.findIndex(
    (site) =>
      site.kind === hit.kind &&
      site.localX >= 0 === hit.localX >= 0 &&
      Math.abs(site.localZ - hit.localZ) <= config.breachMergeDistanceM,
  );
  if (same >= 0) {
    const site = sites[same]!;
    return power > site.power
      ? Object.freeze(sites.map((s, i) => (i === same ? Object.freeze({ ...s, power }) : s)))
      : sites;
  }
  const replace =
    sites.length >= config.maxBreachSitesPerSection
      ? hit.kind === 'torpedo'
        ? sites.findLastIndex((site) => site.kind === 'shell')
        : -1
      : sites.length;
  if (replace < 0) return sites;
  const next = sites.slice();
  next[replace] = Object.freeze({
    kind: hit.kind,
    localX: hit.localX,
    localY,
    localZ: hit.localZ,
    power,
  });
  return Object.freeze(next);
}

/**
 * Resolves one hit against the structure. Returns the next state; `outcomes` lists what this
 * hit caused (the caller derives gameplay consequences with `deriveStructuralMetrics`).
 */
export function applyStructuralHit(
  layout: HullStructureLayout,
  state: ShipStructureState,
  hit: StructuralHit,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): ShipStructureState {
  const power = clamp(Number.isFinite(hit.power) ? hit.power : 1, 0.1, 3);
  const torpedo = hit.kind === 'torpedo';
  const struck = sectionIndexAt(layout, hit.localZ);
  const side = hit.localX >= 0 ? 1 : -1;
  const localY = hit.localY ?? -hit.depthM;
  const before = deriveStructuralMetrics(layout, state, config);
  const baseDamage = (torpedo ? config.torpedoSectionDamage : config.shellSectionDamage) * power;
  // A torpedo in the machinery spaces shocks the whole plant (ruptured steam lines, tripped turbines).
  const shock =
    torpedo && layout.sections[struck]!.components.some((c) => c.role === 'propulsion')
      ? config.machineryShock * power
      : 0;

  let functionLost = false;
  let severe = false;
  const sections = state.sections.map((sec, i) => {
    if (state.brokenJoint >= 0 && i <= state.brokenJoint !== struck <= state.brokenJoint) {
      return sec;
    }
    const lay = layout.sections[i]!;
    const dist = distanceToSection(lay, hit.localZ);
    const share =
      i === struck ? 1 : config.neighbourDamageShare * clamp(1 - dist / config.blastRadiusM, 0, 1);
    const shocked = shock > 0 && lay.components.some((c) => c.role === 'propulsion');
    if (share <= 0 && !shocked) return sec;
    const damage = (baseDamage * share) / Math.max(0.2, lay.strength);
    const integrity = clamp(sec.integrity - damage, 0, 1);
    if (integrity < 0.4 && sec.integrity >= 0.4) severe = true;

    // A breach floods the section; shells only hole it near the waterline.
    const holed = torpedo || localY < 1.2;
    const floodShare = i === struck ? 1 : 0.6 * share * share;
    const breachRate = holed
      ? (torpedo ? config.torpedoFloodRatePerS : config.shellFloodRatePerS) *
        power *
        floodShare *
        (1.2 - integrity)
      : 0;
    const floodRate = clamp(sec.floodRate + breachRate, 0, config.maxFloodRatePerS);
    const flooding =
      breachRate > 0
        ? clamp(sec.flooding + breachRate * config.breachInitialInrushS, 0, 1)
        : sec.flooding;
    const floodSide =
      breachRate > 0
        ? clamp(sec.floodSide * 0.6 + side * Math.min(1, share), -1, 1)
        : sec.floodSide;

    const fuel = lay.components.some((c) => c.fuel === true);
    // Fire depends on what was struck: fuel/machinery compartments ignite readily, while deep
    // underwater breaches in cold non-fuel compartments primarily flood without guaranteed fire.
    const shallowOrHeavy = localY > -2.2 || power >= 1.15 || sec.integrity < 0.35;
    const fireAdd = torpedo
      ? fuel
        ? config.torpedoFireFuel * power * share
        : shallowOrHeavy
          ? config.torpedoFireOther * power * share
          : 0
      : i === struck
        ? config.shellFire * power
        : 0;
    const fire = clamp(sec.fire + fireAdd, 0, 1);

    const components = sec.components.map((health, c) => {
      const extra = shocked && lay.components[c]!.role === 'propulsion' ? shock : 0;
      const next = clamp(health - damage * config.componentVulnerability - extra, 0, 1);
      if (next < config.componentDestroyedBelow && health >= config.componentDestroyedBelow) {
        functionLost = true;
      }
      return next;
    });

    return Object.freeze({
      integrity,
      flooding,
      floodRate,
      floodSide,
      fire,
      visualDamage: Math.max(sec.visualDamage, 1 - integrity, i === struck ? 0.25 * power : 0),
      breaches: sec.breaches + (i === struck && holed ? 1 : 0),
      breachSites:
        i === struck
          ? recordBreachSite(sec.breachSites ?? NO_BREACH_SITES, hit, localY, power, config)
          : (sec.breachSites ?? NO_BREACH_SITES),
      components: Object.freeze(components),
    });
  });

  // Girder blow: strongest at the joints next to the hit, much stronger under the keel.
  const depthM = -localY;
  const underKeel = torpedo && depthM >= layout.draughtM * config.underKeelDepthRatio;
  const depthFactor = torpedo
    ? underKeel
      ? config.underKeelGirderFactor
      : 0.8 + 0.2 * clamp(depthM / Math.max(0.5, layout.draughtM), 0, 1)
    : 0.12;
  let collapsed = false;
  let brokenJoint = state.brokenJoint;
  let brokenAtS = state.brokenAtS;
  let worstStrength = 0;
  const crushed = torpedo
    ? Math.max(
        0,
        baseDamage / Math.max(0.2, layout.sections[struck]!.strength) -
          state.sections[struck]!.integrity,
      ) * config.crushedFrameGirderFactor
    : 0;
  const joints = state.joints.map((strength, j) => {
    if (state.brokenJoint >= 0 && j < state.brokenJoint !== struck <= state.brokenJoint) {
      return strength;
    }
    const d = Math.abs(jointZ(layout, j) - hit.localZ);
    const proximity = Math.pow(clamp(1 - d / config.girderRadiusM, 0, 1), 0.7);
    if (strength <= 0) return strength;
    // A hit into already crushed frames transfers load into the joints that still hold them.
    const frameLoad = j === struck || j === struck - 1 ? crushed : 0;
    const blow =
      (config.torpedoGirderDamage * (torpedo ? 1 : 0.1) * power * depthFactor * proximity +
        frameLoad) /
      Math.max(0.2, layout.jointStrength[j] ?? 1);
    const next = strength - blow;
    if (next <= worstStrength && state.brokenJoint < 0) {
      worstStrength = next;
      brokenJoint = j;
      brokenAtS = hit.timeS;
      collapsed = true;
    }
    return Math.max(0, next);
  });

  let next: ShipStructureState = Object.freeze({
    sections: Object.freeze(sections),
    joints: Object.freeze(joints),
    brokenJoint,
    brokenAtS,
    hits: state.hits + 1,
    lastHitSection: struck,
    outcomes: Object.freeze([]),
    lossCause: state.lossCause,
  });
  if (collapsed) next = openBrokenEnds(next, config);

  const after = deriveStructuralMetrics(layout, next, config);
  const outcomes: StructuralOutcome[] = ['localized'];
  if (severe) outcomes.push('severe');
  if (functionLost || (after.immobilized && !before.immobilized)) outcomes.push('functionLoss');
  if (next.sections.some((s) => s.floodRate > 0)) outcomes.push('progressiveFlooding');
  if (after.buoyancyMargin < config.stabilityLossMargin || Math.abs(after.listDeg) > 10) {
    outcomes.push('stabilityLoss');
  }
  if (collapsed) outcomes.push('structuralCollapse', 'sectionSeparation');
  if (after.mortal) outcomes.push('sinking');
  return Object.freeze({
    ...next,
    outcomes: Object.freeze(outcomes),
    lossCause: after.lossCause,
  });
}

/** After a break, the two sections either side of the failed joint are open to the sea. */
export function openBrokenEnds(
  state: ShipStructureState,
  config: StructuralDamageConfig,
): ShipStructureState {
  const j = state.brokenJoint;
  if (j < 0) return state;
  const sections = state.sections.map((sec, i) =>
    i === j || i === j + 1
      ? Object.freeze({
          ...sec,
          integrity: Math.min(sec.integrity, 0.15),
          floodRate: Math.max(sec.floodRate, config.brokenFloodRatePerS),
          visualDamage: 1,
          components: Object.freeze(sec.components.map((h) => Math.min(h, 0.1))),
        })
      : sec,
  );
  return Object.freeze({ ...state, sections: Object.freeze(sections) });
}

/**
 * Advances flooding, spills over failed bulkheads, fires and girder fatigue by `dtS`.
 * Returns the input unchanged (no allocation) when nothing is in progress.
 */
export function stepShipStructure(
  layout: HullStructureLayout,
  state: ShipStructureState,
  dtS: number,
  timeS: number,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
  deckFloodRates?: readonly number[],
): ShipStructureState {
  const dt = Math.max(0, dtS);
  if (dt <= 0) return state;
  const secs = state.sections;
  const doomed = state.lossCause !== 'none' || state.brokenJoint >= 0;
  let active = false;
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i]!;
    if (
      ((s.floodRate > 0 || (deckFloodRates?.[i] ?? 0) > 0 || (doomed && s.breaches > 0)) &&
        s.flooding < 1) ||
      s.fire > 0
    ) {
      active = true;
      break;
    }
    const adjacent = secs[i + 1];
    if (!adjacent || i === state.brokenJoint || s.flooding === adjacent.flooding) continue;
    if (
      Math.max(s.flooding, adjacent.flooding) > config.spillThreshold &&
      (doomed ||
        (s.integrity + adjacent.integrity) * 0.5 < config.bulkheadFailIntegrity ||
        state.joints[i]! <= 0)
    ) {
      active = true;
      break;
    }
  }
  if (!active && doomed && secs.some((section) => section.flooding < 1)) {
    active = true;
  }
  if (!active && state.brokenJoint < 0 && secs.some((section) => section.flooding > 0)) {
    for (let j = 0; j < state.joints.length; j++) {
      if (state.joints[j]! > 0 && state.joints[j]! < config.fatigueBelow) {
        active = true;
        break;
      }
    }
  }
  if (!active) return state;

  const n = secs.length;
  const flooding = secs.map((s) => s.flooding);
  const floodRate = secs.map((s) => s.floodRate);
  const fire = secs.map((s) => s.fire);
  const integrity = secs.map((s) => s.integrity);

  for (let i = 0; i < n; i++) {
    const s = secs[i]!;
    const open = state.brokenJoint >= 0 && (i === state.brokenJoint || i === state.brokenJoint + 1);
    // Once DOOMED, open breaches never stall before exhausting reserve buoyancy.
    if (doomed && s.breaches > 0 && flooding[i]! < 1) {
      floodRate[i] = Math.max(floodRate[i]!, config.doomedMinFloodRatePerS);
    }
    // Inflow, slowed by damage control only while the section's plating holds and crew hasn't abandoned ship.
    const inflow = Math.min(config.maxFloodRatePerS, floodRate[i]! + (deckFloodRates?.[i] ?? 0));
    flooding[i] = clamp(flooding[i]! + inflow * dt, 0, 1);
    if (!open && !doomed && s.integrity > config.shoringFailureIntegrity) {
      floodRate[i] = floodRate[i]! * Math.exp(-config.shoringPerS * s.integrity * dt);
    }
    if (flooding[i]! >= 1) floodRate[i] = 0;

    // Fire burns the structure, decays, drowns under flooding.
    if (fire[i]! > 0) {
      integrity[i] = clamp(integrity[i]! - fire[i]! * config.fireDamagePerS * dt, 0, 1);
      const drown = flooding[i]! >= config.fireDrownFlooding ? 0.08 : 0;
      fire[i] = Math.max(0, fire[i]! - (config.fireDecayPerS + drown) * dt);
    }
  }

  // Water spills over failed bulkheads (and strained bulkheads once DOOMED); fire spreads to neighbours.
  for (let i = 0; i < n - 1; i++) {
    if (i === state.brokenJoint) continue;
    const a = i;
    const b = i + 1;
    // The shared bulkhead gives way once the frames either side are wrecked on average,
    // or once an irreversibly sinking hull is overwhelmed.
    const weak = (integrity[a]! + integrity[b]!) * 0.5 < config.bulkheadFailIntegrity;
    const jointOpen = (state.joints[i] ?? 1) <= 0;
    if (weak || jointOpen || doomed) {
      const hi = flooding[a]! >= flooding[b]! ? a : b;
      const lo = hi === a ? b : a;
      if (flooding[hi]! > config.spillThreshold) {
        const spillMult = weak || jointOpen ? 1 : 0.6;
        const flow = config.spillRatePerS * spillMult * (flooding[hi]! - flooding[lo]!) * dt;
        flooding[lo] = clamp(flooding[lo]! + flow, 0, 1);
      }
    }
    if (fire[a]! > config.fireSpreadThreshold) {
      fire[b] = clamp(fire[b]! + config.fireSpreadPerS * dt, 0, 1);
    }
    if (fire[b]! > config.fireSpreadThreshold) {
      fire[a] = clamp(fire[a]! + config.fireSpreadPerS * dt, 0, 1);
    }
  }

  // Girder fatigue: weakened joints yield under the bending load of uneven flooding.
  let brokenJoint = state.brokenJoint;
  let brokenAtS = state.brokenAtS;
  let collapsed = false;
  const joints = state.joints.map((strength, j) => {
    if (strength <= 0 || strength >= config.fatigueBelow || brokenJoint >= 0) return strength;
    let fore = 0;
    let aft = 0;
    for (let i = 0; i < n; i++) {
      const w = flooding[i]! * (layout.sections[i]!.buoyancyShare ?? 0);
      if (i <= j) aft += w;
      else fore += w;
    }
    const load = Math.abs(fore - aft) + 0.5 * Math.min(fore, aft);
    const next = clamp(strength - config.fatigueRatePerS * load * dt, 0, 1);
    if (next <= 0) {
      brokenJoint = j;
      brokenAtS = timeS;
      collapsed = true;
    }
    return next;
  });

  const sections = secs.map((s, i) => {
    if (
      flooding[i] === s.flooding &&
      floodRate[i] === s.floodRate &&
      fire[i] === s.fire &&
      integrity[i] === s.integrity
    ) {
      return s;
    }
    const comps =
      integrity[i] !== s.integrity
        ? s.components.map((h) =>
            clamp(h - (s.integrity - integrity[i]!) * config.componentVulnerability, 0, 1),
          )
        : s.components;
    return Object.freeze({
      ...s,
      integrity: integrity[i]!,
      flooding: flooding[i]!,
      floodRate: floodRate[i]!,
      fire: fire[i]!,
      visualDamage: Math.max(s.visualDamage, 1 - integrity[i]!, fire[i]! * 0.5),
      components: comps === s.components ? comps : Object.freeze(comps),
    });
  });

  if (
    !collapsed &&
    sections.every((s, i) => s === secs[i]) &&
    joints.every((j, i) => j === state.joints[i])
  ) {
    return state;
  }

  let next: ShipStructureState = Object.freeze({
    ...state,
    sections: Object.freeze(sections),
    joints: Object.freeze(joints),
    brokenJoint,
    brokenAtS,
  });
  if (collapsed) {
    next = openBrokenEnds(next, config);
  }

  const metrics = deriveStructuralMetrics(layout, next, config);
  if (collapsed || (metrics.mortal && state.lossCause === 'none')) {
    const outcomes = new Set<StructuralOutcome>(state.outcomes);
    if (collapsed) {
      outcomes.add('structuralCollapse');
      outcomes.add('sectionSeparation');
    }
    if (metrics.mortal) outcomes.add('sinking');
    next = Object.freeze({
      ...next,
      outcomes: Object.freeze(STRUCTURAL_OUTCOMES.filter((o) => outcomes.has(o))),
      lossCause: metrics.lossCause,
    });
  }
  return next;
}

/** Local reserve relative to an intact section, with a negative value once flooded beyond it. */
export function sectionBuoyancyMargin(
  layout: HullStructureLayout,
  section: HullSectionState,
): number {
  return (
    1 - (section.flooding * layout.floodCapacityScale) / Math.max(0.05, layout.reserveBuoyancy)
  );
}

const PROJ_SCRATCH = new Float64Array(16);

/** Gameplay figures derived from the structure (allocation-free apart from the result). */
export function deriveStructuralMetrics(
  layout: HullStructureLayout,
  state: ShipStructureState,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): StructuralMetrics {
  const n = layout.sections.length;
  const totalShare = sumShares(layout);
  let floodWeight = 0;
  let trimMoment = 0;
  let listMoment = 0;
  let hullIntegrity = 0;
  let bowFlood = 0;
  let totalFloodWeightRate = 0;
  let floodedCompartments = 0;
  let openBreaches = 0;
  let torpedoBreaches = 0;
  let maxFire = 0;
  let maxBreachedFlooding = 0;
  const roleSum = { propulsion: 0, steering: 0, command: 0, gunnery: 0, torpedo: 0, asw: 0 };
  const roleOut = { propulsion: 0, steering: 0, command: 0, gunnery: 0, torpedo: 0, asw: 0 };
  let steamSum = 0;
  let steamOut = 0;
  let driveSum = 0;
  let driveOut = 0;

  const proj = n <= PROJ_SCRATCH.length ? PROJ_SCRATCH : new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const lay = layout.sections[i]!;
    const sec = state.sections[i];
    if (!sec) {
      proj[i] = 0;
      continue;
    }
    const cap = lay.buoyancyShare * layout.floodCapacityScale;
    const w = sec.flooding * cap;
    floodWeight += w;
    if (sec.flooding < 1) totalFloodWeightRate += sec.floodRate * cap;
    if (sec.flooding >= 0.15) floodedCompartments++;
    openBreaches += sec.breaches;
    for (let b = 0; b < sec.breachSites.length; b++) {
      if (sec.breachSites[b]!.kind === 'torpedo') torpedoBreaches++;
    }
    if (sec.breaches > 0 && sec.flooding > maxBreachedFlooding) {
      maxBreachedFlooding = sec.flooding;
    }
    if (sec.fire > maxFire) maxFire = sec.fire;

    const zc = (lay.zMinM + lay.zMaxM) * 0.5;
    trimMoment += w * (zc / Math.max(1, layout.halfLengthM));
    listMoment += w * sec.floodSide;
    hullIntegrity += (sec.integrity * lay.buoyancyShare) / totalShare;
    if (zc > layout.halfLengthM * 0.45) bowFlood = Math.max(bowFlood, sec.flooding);

    // Projected equilibrium flooding for this section before cross-bulkhead spill:
    // if plating is shredded (integrity <= shoringFailureIntegrity) or open at a break, shoring fails.
    const open = state.brokenJoint >= 0 && (i === state.brokenJoint || i === state.brokenJoint + 1);
    if (open) {
      proj[i] = 1;
    } else if (sec.floodRate > 0) {
      if (sec.integrity <= config.shoringFailureIntegrity || config.shoringPerS <= 0) {
        proj[i] = 1;
      } else {
        const decay = config.shoringPerS * sec.integrity;
        proj[i] = clamp(sec.flooding + sec.floodRate / decay, 0, 1);
      }
    } else {
      proj[i] = sec.flooding;
    }

    for (let c = 0; c < lay.components.length; c++) {
      const comp = lay.components[c]!;
      const out =
        comp.weight * componentOutput(sec.components[c] ?? 1, comp.role, sec.flooding, config);
      roleSum[comp.role] += comp.weight;
      roleOut[comp.role] += out;
      if (comp.chain === 'steam') {
        steamSum += comp.weight;
        steamOut += out;
      } else if (comp.chain === 'drive') {
        driveSum += comp.weight;
        driveOut += out;
      }
    }
  }

  // Propagate equilibrium flooding across failed bulkheads or failed joints.
  for (let pass = 0; pass < n; pass++) {
    let changed = false;
    for (let i = 0; i < n - 1; i++) {
      if (i === state.brokenJoint) continue;
      const a = state.sections[i];
      const b = state.sections[i + 1];
      if (!a || !b) continue;
      const weak = (a.integrity + b.integrity) * 0.5 < config.bulkheadFailIntegrity;
      const jointOpen = (state.joints[i] ?? 1) <= 0;
      if (!weak && !jointOpen) continue;
      const hiVal = Math.max(proj[i]!, proj[i + 1]!);
      if (hiVal <= config.spillThreshold) continue;
      if (proj[i]! < hiVal) {
        proj[i] = hiVal;
        changed = true;
      }
      if (proj[i + 1]! < hiVal) {
        proj[i + 1] = hiVal;
        changed = true;
      }
    }
    if (!changed) break;
  }

  let projectedFloodWeight = 0;
  let projectedListMoment = 0;
  for (let i = 0; i < n; i++) {
    const lay = layout.sections[i]!;
    const sec = state.sections[i];
    if (!sec) continue;
    const pw = proj[i]! * lay.buoyancyShare * layout.floodCapacityScale;
    projectedFloodWeight += pw;
    projectedListMoment += pw * sec.floodSide;
  }

  let minJointStrength = 1;
  for (let j = 0; j < state.joints.length; j++) {
    const s = state.joints[j]!;
    if (s < minJointStrength) minJointStrength = s;
  }

  const reserve = Math.max(0.05, layout.reserveBuoyancy);
  const buoyancyMargin = 1 - floodWeight / reserve;
  const projectedBuoyancyMargin = 1 - projectedFloodWeight / reserve;
  const totalFloodRate = totalFloodWeightRate / reserve;
  const role = (r: HullComponentRole): number =>
    roleSum[r] > 0 ? clamp(roleOut[r] / roleSum[r], 0, 1) : 1;

  // Propulsion needs both steam (boilers) and drive (turbines, shafts): the product of the two
  // chains (unchained components average in). Flooded compartments add waterlogged mass & drag.
  const propulsionRaw =
    steamSum > 0 || driveSum > 0
      ? (steamSum > 0 ? steamOut / steamSum : 1) * (driveSum > 0 ? driveOut / driveSum : 1)
      : role('propulsion');
  const floodRatio = clamp(floodWeight / reserve, 0, 1);
  const floodDrag = clamp(floodRatio * config.floodSpeedDragPenalty, 0, 0.72);
  const propulsion = clamp(
    propulsionRaw * (1 - config.bowFloodDragPenalty * bowFlood) * (1 - floodDrag),
    0,
    1,
  );
  const steeringRaw = role('steering');

  const trimDeg = clamp((trimMoment / reserve) * config.maxTrimDeg * 1.6, -25, 25);
  // Loss of stability: as reserve buoyancy runs out, free-surface water amplifies the list.
  const stabilityGain =
    buoyancyMargin < config.stabilityLossMargin
      ? 1 + 2.5 * clamp((config.stabilityLossMargin - buoyancyMargin) / 0.25, 0, 1)
      : 1;
  const listDeg = clamp((listMoment / reserve) * config.maxListDeg * 2 * stabilityGain, -60, 60);
  const attitudeSteerFactor = clamp(
    1 - (Math.abs(listDeg) / 38) * 0.45 - (Math.abs(trimDeg) / 20) * 0.25,
    0.35,
    1,
  );
  const steering =
    steeringRaw <= 0
      ? config.jammedSteeringFactor
      : clamp(Math.max(config.jammedSteeringFactor, steeringRaw * attitudeSteerFactor), 0, 1);
  // Asymmetric flooding & list create steady yaw pull toward the listing/breached side.
  const helmBias = clamp((listDeg / 28) * 0.38, -0.55, 0.55);
  const projStabilityGain =
    projectedBuoyancyMargin < config.stabilityLossMargin
      ? 1 + 2.5 * clamp((config.stabilityLossMargin - projectedBuoyancyMargin) / 0.25, 0, 1)
      : 1;
  const projectedListDeg = clamp(
    (projectedListMoment / reserve) * config.maxListDeg * 2 * projStabilityGain,
    -60,
    60,
  );
  const stabilityFactor = clamp(1 - Math.abs(listDeg) / Math.max(1, config.capsizeListDeg), 0, 1);

  const broken = state.brokenJoint >= 0;
  const capsized = Math.abs(listDeg) >= config.capsizeListDeg;
  const projectedCapsized = Math.abs(projectedListDeg) >= config.capsizeListDeg;
  const projectedFlooded = projectedBuoyancyMargin <= 0;
  // Confirm projected doom once flooding visibly progresses past confirmation threshold,
  // buoyancy is nearly gone, or multiple torpedo breaches seal the vessel's fate.
  const projectedDoomConfirmed =
    (projectedFlooded || projectedCapsized) &&
    (maxBreachedFlooding >= config.doomedConfirmFlooding ||
      buoyancyMargin <= 0.15 ||
      torpedoBreaches >= 2);
  const lossCause: StructuralLossCause = broken
    ? 'broken'
    : state.lossCause !== 'none'
      ? state.lossCause
      : buoyancyMargin <= 0
        ? 'flooded'
        : capsized
          ? 'capsized'
          : projectedDoomConfirmed
            ? projectedCapsized && !projectedFlooded
              ? 'capsized'
              : 'flooded'
            : 'none';
  const mortal = lossCause !== 'none';
  const gunnery = role('gunnery');
  const asw = role('asw');
  const command = role('command');
  const combatEffectiveness = clamp(
    0.35 * propulsion + 0.25 * gunnery + 0.15 * asw + 0.1 * command + 0.15 * hullIntegrity,
    0,
    1,
  );
  const immobilized = propulsion < config.immobilizedBelow;
  const clampedIntegrity = clamp(hullIntegrity, 0, 1);
  const isCritical =
    buoyancyMargin <= config.criticalBuoyancyMargin ||
    projectedBuoyancyMargin <= config.criticalProjectedBuoyancyMargin ||
    clampedIntegrity <= config.criticalIntegrity ||
    Math.abs(listDeg) >= config.criticalListDeg ||
    maxFire >= config.criticalFire ||
    minJointStrength <= config.criticalJointStrength;
  const isHeavilyDamaged =
    torpedoBreaches >= 1 ||
    openBreaches >= 2 ||
    floodedCompartments >= 2 ||
    clampedIntegrity <= 0.8 ||
    buoyancyMargin <= 0.72 ||
    Math.abs(listDeg) >= 6 ||
    maxFire >= 0.3;
  const isDamaged =
    state.hits > 0 ||
    floodWeight > 0.005 ||
    maxFire > 0.05 ||
    clampedIntegrity < 0.995 ||
    openBreaches > 0;

  const survivalState: Exclude<ShipSurvivalState, 'SUNK'> = mortal
    ? 'DOOMED'
    : isCritical || immobilized
      ? 'CRITICAL'
      : isDamaged
        ? 'DAMAGED'
        : 'OPERATIONAL';

  const operationalState: Exclude<VesselDamageState, 'SUNK'> = mortal
    ? 'SINKING'
    : immobilized
      ? 'DISABLED'
      : isCritical
        ? 'CRITICAL'
        : isHeavilyDamaged
          ? 'HEAVILY_DAMAGED'
          : isDamaged
            ? 'DAMAGED'
            : 'OPERATIONAL';

  const withdrawing =
    !mortal &&
    !immobilized &&
    state.hits > 0 &&
    (buoyancyMargin < config.withdrawMargin ||
      combatEffectiveness < config.withdrawEffectiveness ||
      isCritical);

  return {
    floodWeight,
    projectedFloodWeight,
    buoyancyMargin,
    projectedBuoyancyMargin,
    hullIntegrity: clampedIntegrity,
    trimDeg,
    listDeg,
    projectedListDeg,
    stabilityFactor,
    totalFloodRate,
    floodedCompartments,
    openBreaches,
    maxFire,
    minJointStrength,
    propulsion: mortal ? 0 : propulsion,
    steering: mortal ? 0 : steering,
    gunnery: mortal ? 0 : gunnery,
    asw: mortal ? 0 : asw,
    command,
    combatEffectiveness: mortal ? 0 : combatEffectiveness,
    immobilized: mortal || immobilized,
    withdrawing,
    mortal,
    lossCause,
    survivalState,
    operationalState,
    helmBias: mortal ? 0 : helmBias,
  };
}

/** True when the weapon sited at `localZ` has been knocked out with its section. */
export function weaponLostAt(
  layout: HullStructureLayout,
  state: ShipStructureState,
  localZ: number,
  role: 'gunnery' | 'asw' | 'torpedo',
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): boolean {
  const i = sectionIndexAt(layout, localZ);
  const sec = state.sections[i];
  const lay = layout.sections[i];
  if (!sec || !lay) return false;
  if (sec.integrity < config.weaponLostIntegrity) return true;
  for (let c = 0; c < lay.components.length; c++) {
    const comp = lay.components[c]!;
    if (comp.role === role && (sec.components[c] ?? 1) < config.componentDestroyedBelow) {
      return true;
    }
  }
  return false;
}

/** Debug: floods a section by `amount` of its capacity (sandbox only). */
export function debugFloodSection(
  state: ShipStructureState,
  index: number,
  amount: number,
  side = 1,
): ShipStructureState {
  return patchSection(state, index, (s) => ({
    ...s,
    flooding: clamp(s.flooding + amount, 0, 1),
    floodRate: Math.max(s.floodRate, 0.01),
    floodSide: clamp(s.floodSide * 0.5 + side * 0.6, -1, 1),
    visualDamage: Math.max(s.visualDamage, 0.15),
  }));
}

/** Debug: sets a section on fire (sandbox only). */
export function debugIgniteSection(
  state: ShipStructureState,
  index: number,
  intensity = 0.9,
): ShipStructureState {
  return patchSection(state, index, (s) => ({
    ...s,
    fire: clamp(Math.max(s.fire, intensity), 0, 1),
    visualDamage: Math.max(s.visualDamage, 0.35),
  }));
}

/** Debug: fails the girder at joint `j` immediately (sandbox only). */
export function debugCollapseJoint(
  layout: HullStructureLayout,
  state: ShipStructureState,
  j: number,
  timeS: number,
  config: StructuralDamageConfig = DEFAULT_STRUCTURAL_DAMAGE_CONFIG,
): ShipStructureState {
  if (state.brokenJoint >= 0 || j < 0 || j >= state.joints.length) return state;
  const joints = state.joints.map((s, k) => (k === j ? 0 : s));
  const next = openBrokenEnds(
    Object.freeze({
      ...state,
      joints: Object.freeze(joints),
      brokenJoint: j,
      brokenAtS: timeS,
    }),
    config,
  );
  const metrics = deriveStructuralMetrics(layout, next, config);
  return Object.freeze({
    ...next,
    outcomes: Object.freeze(['structuralCollapse', 'sectionSeparation', 'sinking'] as const),
    lossCause: metrics.lossCause,
  });
}

function patchSection(
  state: ShipStructureState,
  index: number,
  patch: (s: HullSectionState) => HullSectionState,
): ShipStructureState {
  if (index < 0 || index >= state.sections.length) return state;
  const sections = state.sections.map((s, i) => (i === index ? Object.freeze(patch(s)) : s));
  return Object.freeze({ ...state, sections: Object.freeze(sections) });
}
