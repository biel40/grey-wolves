import type { ShipClass } from '../../simulation/types.ts';

/**
 * Data-driven ship presentation profiles (pure TypeScript). These are artistic gameplay
 * parameters for how a hull reacts, burns and sinks on screen, not naval engineering models.
 * Gameplay damage (hits, damage state) stays in `src/simulation`; profiles only shape visuals.
 */

export const SHIP_PROFILE_IDS = [
  'merchantFreighter',
  'oilTanker',
  'patrolBoat',
  'corvette',
  'destroyer',
  'tribalDestroyer',
  'cruiser',
  'battleship',
] as const;
export type ShipProfileId = (typeof SHIP_PROFILE_IDS)[number];

export const SINKING_VARIANTS = ['bowFirst', 'sternFirst', 'horizontal', 'capsize'] as const;
export type SinkingVariant = (typeof SINKING_VARIANTS)[number];

/** Inclusive [min, max] range sampled with seeded randomness. */
export type Range = readonly [number, number];

export interface ShipClassProfile {
  readonly id: ShipProfileId;
  readonly label: string;
  /** Presentation hull box used for pivots, immersion and emitter placement, metres. */
  readonly hull: {
    readonly lengthM: number;
    readonly beamM: number;
    readonly draughtM: number;
    /** Height of the highest point (mast, funnel) above the design waterline. */
    readonly airDraftM: number;
    /** Deck height above the design waterline (fire and smoke sources). */
    readonly deckM: number;
  };
  readonly sinking: {
    /** Seconds of settling and growing list after fatal damage, before the hull goes under. */
    readonly unstableS: Range;
    /** Seconds from the start of SINKING until the hull is fully submerged. */
    readonly durationS: Range;
    readonly variantWeights: Readonly<Record<SinkingVariant, number>>;
    /** Exponent of the progressive flooding curve (> 1 = slow start, accelerating). */
    readonly curveExponent: number;
    /** Progress fraction where the final plunge accelerates. */
    readonly plungeAt: number;
    /** End trim for bow/stern-first sinkings, degrees. */
    readonly maxPitchDeg: Range;
    /** End list for horizontal sinkings, degrees. */
    readonly maxRollDeg: Range;
    /** End roll for a lateral capsize, degrees. */
    readonly capsizeRollDeg: Range;
    /** Wreck settles this far below the point of full immersion, metres. */
    readonly restDepthM: number;
  };
  readonly inertia: {
    /** Natural angular frequency of attitude response, rad/s (lower = heavier). */
    readonly attitudeOmega: number;
    /** Natural angular frequency of heave response, rad/s. */
    readonly heaveOmega: number;
    /** Damping ratio (< 1 overshoots slightly, conveying mass). */
    readonly damping: number;
    /** Scales the shudder of an explosion against the hull. */
    readonly impulseScale: number;
    /** Peak vertical structural whipping amplitude after a torpedo hit, metres. */
    readonly shudderAmpM: number;
    /** Structural hull vibration frequency, Hz (heavier vessels whip slower). */
    readonly shudderFreqHz: number;
    /** Exponential decay time constant of structural hull vibration, seconds. */
    readonly shudderTauS: number;
    /** Seconds for a moving hull to lose way once mortally hit. */
    readonly coastS: number;
  };
  readonly explosion: {
    /** Overall VFX scale (1 = a 280 kg warhead against a merchant hull). */
    readonly scale: number;
    /** Debris fragments per explosion at high quality. */
    readonly debris: number;
    /** Share of 3D wreckage that is buoyant timber/cargo vs. heavy torn steel plating [0..1]. */
    readonly woodRatio: number;
  };
  readonly smoke: {
    /** Smoke puffs per second per damage point at full intensity. */
    readonly rate: number;
    /** Black oil smoke instead of grey-brown coal and cargo smoke. */
    readonly oily: boolean;
    /** Starting puff size, metres. */
    readonly sizeM: number;
    /** Fire flames per second per damage point at full intensity (0 = no fire). */
    readonly fireRate: number;
    readonly fireSizeM: number;
  };
  /** Surface foam strength around the hull while it floods (0–1). */
  readonly foam: number;
  /** Escaping-air bubbles per second while flooding. */
  readonly bubbleRate: number;
}

const WEIGHTS = (bow: number, stern: number, flat: number, capsize: number) =>
  Object.freeze({ bowFirst: bow, sternFirst: stern, horizontal: flat, capsize });

export const SHIP_CLASS_PROFILES: Readonly<Record<ShipProfileId, ShipClassProfile>> = Object.freeze(
  {
    merchantFreighter: Object.freeze<ShipClassProfile>({
      id: 'merchantFreighter',
      label: 'Merchant freighter',
      hull: { lengthM: 118, beamM: 16.8, draughtM: 7.2, airDraftM: 25, deckM: 5 },
      sinking: {
        unstableS: [14, 22],
        durationS: [95, 140],
        variantWeights: WEIGHTS(0.4, 0.3, 0.2, 0.1),
        curveExponent: 1.6,
        plungeAt: 0.72,
        maxPitchDeg: [16, 26],
        maxRollDeg: [10, 18],
        capsizeRollDeg: [120, 160],
        restDepthM: 42,
      },
      inertia: {
        attitudeOmega: 0.55,
        heaveOmega: 0.7,
        damping: 0.62,
        impulseScale: 1,
        shudderAmpM: 0.34,
        shudderFreqHz: 5.2,
        shudderTauS: 0.85,
        coastS: 70,
      },
      explosion: { scale: 1, debris: 38, woodRatio: 0.65 },
      smoke: { rate: 4.5, oily: false, sizeM: 8.2, fireRate: 14, fireSizeM: 4.4 },
      foam: 0.85,
      bubbleRate: 70,
    }),
    oilTanker: Object.freeze<ShipClassProfile>({
      id: 'oilTanker',
      label: 'Oil tanker',
      hull: { lengthM: 140, beamM: 19.5, draughtM: 8.4, airDraftM: 24, deckM: 4.2 },
      sinking: {
        unstableS: [25, 40],
        durationS: [170, 260],
        variantWeights: WEIGHTS(0.15, 0.4, 0.4, 0.05),
        curveExponent: 2.1,
        plungeAt: 0.8,
        maxPitchDeg: [10, 18],
        maxRollDeg: [6, 12],
        capsizeRollDeg: [110, 150],
        restDepthM: 45,
      },
      inertia: {
        attitudeOmega: 0.42,
        heaveOmega: 0.55,
        damping: 0.7,
        impulseScale: 0.8,
        shudderAmpM: 0.26,
        shudderFreqHz: 4.4,
        shudderTauS: 0.88,
        coastS: 90,
      },
      explosion: { scale: 1.3, debris: 44, woodRatio: 0.2 },
      smoke: { rate: 6.5, oily: true, sizeM: 10, fireRate: 24, fireSizeM: 5.6 },
      foam: 0.6,
      bubbleRate: 55,
    }),
    patrolBoat: Object.freeze<ShipClassProfile>({
      id: 'patrolBoat',
      label: 'Patrol boat',
      hull: { lengthM: 34, beamM: 5.6, draughtM: 1.8, airDraftM: 9, deckM: 1.6 },
      sinking: {
        unstableS: [3, 6],
        durationS: [18, 32],
        variantWeights: WEIGHTS(0.25, 0.25, 0.1, 0.4),
        curveExponent: 1.2,
        plungeAt: 0.6,
        maxPitchDeg: [22, 38],
        maxRollDeg: [18, 30],
        capsizeRollDeg: [140, 175],
        restDepthM: 30,
      },
      inertia: {
        attitudeOmega: 1.5,
        heaveOmega: 1.8,
        damping: 0.45,
        impulseScale: 2.6,
        shudderAmpM: 0.34,
        shudderFreqHz: 9.5,
        shudderTauS: 0.48,
        coastS: 18,
      },
      explosion: { scale: 0.85, debris: 34, woodRatio: 0.45 },
      smoke: { rate: 1.6, oily: false, sizeM: 3.5, fireRate: 5, fireSizeM: 1.8 },
      foam: 1,
      bubbleRate: 40,
    }),
    corvette: Object.freeze<ShipClassProfile>({
      id: 'corvette',
      label: 'Corvette',
      hull: { lengthM: 62, beamM: 10.1, draughtM: 3.5, airDraftM: 18, deckM: 3.2 },
      sinking: {
        unstableS: [5, 9],
        durationS: [30, 55],
        variantWeights: WEIGHTS(0.35, 0.25, 0.1, 0.3),
        curveExponent: 1.3,
        plungeAt: 0.65,
        maxPitchDeg: [20, 34],
        maxRollDeg: [14, 24],
        capsizeRollDeg: [130, 170],
        restDepthM: 34,
      },
      inertia: {
        attitudeOmega: 1.05,
        heaveOmega: 1.25,
        damping: 0.5,
        impulseScale: 1.9,
        shudderAmpM: 0.26,
        shudderFreqHz: 7.4,
        shudderTauS: 0.56,
        coastS: 30,
      },
      explosion: { scale: 0.95, debris: 30, woodRatio: 0.25 },
      smoke: { rate: 2.2, oily: true, sizeM: 4.5, fireRate: 7, fireSizeM: 2.4 },
      foam: 0.95,
      bubbleRate: 50,
    }),
    destroyer: Object.freeze<ShipClassProfile>({
      id: 'destroyer',
      label: 'Destroyer',
      hull: { lengthM: 98.5, beamM: 10.1, draughtM: 3.8, airDraftM: 22.8, deckM: 3.2 },
      sinking: {
        unstableS: [6, 12],
        durationS: [40, 75],
        variantWeights: WEIGHTS(0.4, 0.35, 0.05, 0.2),
        curveExponent: 1.35,
        plungeAt: 0.62,
        maxPitchDeg: [24, 40],
        maxRollDeg: [12, 20],
        capsizeRollDeg: [120, 165],
        restDepthM: 38,
      },
      inertia: {
        attitudeOmega: 0.85,
        heaveOmega: 1.05,
        damping: 0.55,
        impulseScale: 1.6,
        shudderAmpM: 0.22,
        shudderFreqHz: 6.4,
        shudderTauS: 0.62,
        coastS: 40,
      },
      // A 21-inch warhead against a 1,350 t hull: oversized column, heavy steel fragments.
      explosion: { scale: 1.35, debris: 44, woodRatio: 0.15 },
      smoke: { rate: 2.8, oily: true, sizeM: 5.5, fireRate: 9, fireSizeM: 2.8 },
      foam: 0.9,
      bubbleRate: 60,
    }),
    tribalDestroyer: Object.freeze<ShipClassProfile>({
      id: 'tribalDestroyer',
      label: 'Tribal-class destroyer',
      hull: { lengthM: 114.9, beamM: 11.13, draughtM: 3.96, airDraftM: 23.8, deckM: 3.5 },
      sinking: {
        unstableS: [7, 14],
        durationS: [48, 86],
        variantWeights: WEIGHTS(0.4, 0.35, 0.08, 0.17),
        curveExponent: 1.4,
        plungeAt: 0.64,
        maxPitchDeg: [22, 38],
        maxRollDeg: [11, 19],
        capsizeRollDeg: [120, 160],
        restDepthM: 40,
      },
      inertia: {
        attitudeOmega: 0.78,
        heaveOmega: 0.96,
        damping: 0.58,
        impulseScale: 1.42,
        shudderAmpM: 0.2,
        shudderFreqHz: 5.8,
        shudderTauS: 0.68,
        coastS: 46,
      },
      explosion: { scale: 1.32, debris: 46, woodRatio: 0.14 },
      smoke: { rate: 3.1, oily: true, sizeM: 6.0, fireRate: 10, fireSizeM: 3.0 },
      foam: 0.9,
      bubbleRate: 66,
    }),
    cruiser: Object.freeze<ShipClassProfile>({
      id: 'cruiser',
      label: 'Cruiser',
      hull: { lengthM: 186, beamM: 20.6, draughtM: 6.6, airDraftM: 34, deckM: 6.5 },
      sinking: {
        unstableS: [25, 45],
        durationS: [150, 240],
        variantWeights: WEIGHTS(0.2, 0.2, 0.25, 0.35),
        curveExponent: 1.8,
        plungeAt: 0.75,
        maxPitchDeg: [12, 22],
        maxRollDeg: [10, 20],
        capsizeRollDeg: [110, 160],
        restDepthM: 50,
      },
      inertia: {
        attitudeOmega: 0.38,
        heaveOmega: 0.5,
        damping: 0.68,
        impulseScale: 0.6,
        shudderAmpM: 0.11,
        shudderFreqHz: 3.8,
        shudderTauS: 0.8,
        coastS: 100,
      },
      explosion: { scale: 1.2, debris: 24, woodRatio: 0.15 },
      smoke: { rate: 4.5, oily: true, sizeM: 8.5, fireRate: 12, fireSizeM: 3.8 },
      foam: 0.75,
      bubbleRate: 85,
    }),
    battleship: Object.freeze<ShipClassProfile>({
      id: 'battleship',
      label: 'Battleship',
      hull: { lengthM: 242, beamM: 32, draughtM: 9.6, airDraftM: 42, deckM: 8 },
      sinking: {
        unstableS: [40, 70],
        durationS: [220, 380],
        variantWeights: WEIGHTS(0.15, 0.15, 0.2, 0.5),
        curveExponent: 2,
        plungeAt: 0.78,
        maxPitchDeg: [8, 16],
        maxRollDeg: [8, 16],
        capsizeRollDeg: [140, 175],
        restDepthM: 60,
      },
      inertia: {
        attitudeOmega: 0.26,
        heaveOmega: 0.35,
        damping: 0.75,
        impulseScale: 0.35,
        shudderAmpM: 0.07,
        shudderFreqHz: 2.9,
        shudderTauS: 0.88,
        coastS: 140,
      },
      explosion: { scale: 1.6, debris: 22, woodRatio: 0.12 },
      smoke: { rate: 6, oily: true, sizeM: 11, fireRate: 16, fireSizeM: 4.8 },
      foam: 0.7,
      bubbleRate: 110,
    }),
  },
);

const CLASS_PROFILES: Readonly<Record<ShipClass, ShipProfileId>> = Object.freeze({
  merchantCargo: 'merchantFreighter',
  gClassDestroyer: 'destroyer',
  tribalClassDestroyer: 'tribalDestroyer',
});

/** Presentation profile for a gameplay ship class. */
export function profileForShipClass(shipClass: ShipClass): ShipClassProfile {
  return SHIP_CLASS_PROFILES[CLASS_PROFILES[shipClass]];
}

export function isShipProfileId(value: string): value is ShipProfileId {
  return (SHIP_PROFILE_IDS as readonly string[]).includes(value);
}

export function isSinkingVariant(value: string): value is SinkingVariant {
  return (SINKING_VARIANTS as readonly string[]).includes(value);
}
