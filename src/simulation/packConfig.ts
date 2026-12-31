import { MPS_PER_KNOT } from './math.ts';

/** How a commander tends to act. Every value is in [0, 1]. */
export interface Temperament {
  /** Closes in, accepts poorer solutions and fires fuller salvos. */
  readonly aggression: number;
  /** Breaks off and goes home sooner. */
  readonly caution: number;
  /** Prefers to attack submerged instead of trimmed on the surface at night. */
  readonly stealth: number;
  /** Waits longer after a hunt and keeps on a cold trail. */
  readonly patience: number;
}

export const PACK_BOAT_IDS = ['nachtwolf', 'seefalke', 'nordstern', 'eisenhai'] as const;
export type PackBoatId = (typeof PACK_BOAT_IDS)[number];

export const PACK_ROSTER: Readonly<
  Record<PackBoatId, { readonly name: string; readonly temperament: Temperament }>
> = {
  nachtwolf: {
    name: 'Nachtwolf',
    temperament: { aggression: 0.9, caution: 0.25, stealth: 0.2, patience: 0.35 },
  },
  seefalke: {
    name: 'Seefalke',
    temperament: { aggression: 0.7, caution: 0.45, stealth: 0.45, patience: 0.5 },
  },
  nordstern: {
    name: 'Nordstern',
    temperament: { aggression: 0.4, caution: 0.7, stealth: 0.85, patience: 0.85 },
  },
  eisenhai: {
    name: 'Eisenhai',
    temperament: { aggression: 0.6, caution: 0.55, stealth: 0.65, patience: 0.7 },
  },
};

/** Provisional tuning of the allied boats. Distances in metres, times in seconds. */
export const PACK = {
  scanS: 1,
  helmS: 0.4,
  decisionS: 2.2,
  decisionJitterS: 1.4,

  // Plotting: error left at full plot quality plus what an unrefined plot adds.
  plotGainPerS: 0.035,
  plotDecayPerS: 0.02,
  rangeError: [0.016, 0.06],
  courseErrorDeg: [6, 18],
  speedError: [0.2, 0.42],
  burningSightFactor: 1.8,
  contactMemoryS: 260,

  hydrophoneMinDepthM: 8,
  hydrophoneMaxSpeedMps: 3.2,
  hydrophoneMerchantM: 5200,
  hydrophoneEscortM: 3000,
  hydrophoneRangeError: 0.28,

  // Threat perception.
  escortAlarmSurfacedM: 1900,
  escortAlarmSubmergedM: 1250,
  /** Alertness a commander shrugs off before thinking of breaking away. */
  composure: 0.36,
  pingAudibleM: 2600,
  pingAlarmM: 1100,
  pingMemoryS: 12,
  shellAlarmM: 420,
  blastAudibleM: 2200,
  blastAlarmM: 900,
  alertDecayS: 24,

  // Approach and attack.
  chaseMps: 17 * MPS_PER_KNOT,
  transitMps: 15 * MPS_PER_KNOT,
  stationMps: 10 * MPS_PER_KNOT,
  stalkMps: 7.5 * MPS_PER_KNOT,
  aimMps: 5 * MPS_PER_KNOT,
  submergedTransitMps: 6.5 * MPS_PER_KNOT,
  submergedAimMps: 4.5 * MPS_PER_KNOT,
  silentMps: 2.4 * MPS_PER_KNOT,
  periscopeDepthM: 12.5,
  standoffM: [820, 1250],
  leadM: 380,
  submergeAtM: 1850,
  /** A submerged approach that takes longer than this is made on the surface. */
  submergedRunMaxS: 420,
  trackMemoryS: 140,
  /** A stealthy boat goes under before an escort gets this close. */
  slipUnderM: 1900,
  fireRangeM: [420, 1520],
  minQuality: [0.42, 0.72],
  minTrackAngleDeg: 38,
  /** Accepted aiming error at the target, as a share of its half-length. */
  aimToleranceShare: 0.36,
  yawToleranceDegPerS: 0.8,
  helmLagS: 7,
  runLagS: 1.6,
  freshContactS: 5,
  /** Spread of the human error in each salvo's firing data. */
  salvoErrorDeg: 4.6,
  attackTimeoutS: 110,
  retargetPauseS: 18,
  claimS: 260,
  laneHalfWidthM: 170,
  laneMaxDepthM: 14,

  // Evasion.
  evadeDepthM: [92, 118],
  depthLaneM: 13,
  safeDepthShare: 0.72,
  sprintWithinM: 520,
  evadeHoldS: [70, 170],
  /** A boat driven under by an aircraft comes up again sooner than one hunted by escorts. */
  aircraftHoldShare: 0.45,
  /** An aircraft is a threat when it points this close to the boat, or passes this near. */
  aircraftAimDeg: 38,
  aircraftNearM: 700,
  braveS: 60,
  evadeLegS: [38, 80],
  surfacedRunMinM: 2300,

  // Fitness.
  damagedHull: 0.72,
  retreatHull: [0.34, 0.58],
  retreatFlooding: 0.5,
  withdrawnRangeM: 11000,
  wreckReleaseS: 150,
  wreckReleaseDepthM: 230,

  // Keeping clear of other hulls.
  clearanceM: 200,
  ramClearanceM: 80,
  ramHorizonS: 45,
  clearanceHorizonS: 110,
  clearanceMaxDepthM: 24,

  // Stations around the convoy.
  stationM: [4300, 2500],
  stationTightenS: 260,
  rallyM: 5600,
} as const;

/** The radio net: slow, lossy and only for boats near the surface. */
export const PACK_RADIO = {
  antennaDepthM: 15,
  delayS: [2.5, 9],
  lossChance: 0.09,
  netGapS: 3.5,
  boatGapS: 9,
  /** Seconds before the same boat repeats a kind of signal. */
  repeatS: {
    contact: 240,
    torpedoAway: 25,
    hit: 20,
    sunk: 5,
    contactLost: 260,
    alarmDive: 90,
    aircraft: 150,
    damaged: 200,
    critical: 1e9,
    empty: 1e9,
    regrouping: 420,
    position: 150,
    converge: 400,
    scatter: 300,
    lost: 0,
  },
  /** Seconds a signal waits for its sender or addressee to come shallow. */
  keepS: 210,
  /** An alarm dive is only news while it happens. */
  keepAlarmS: 25,
  positionReportS: [240, 420],
  lossDeclaredS: [70, 160],
  replanS: [80, 150],
  sectorHeatHalfLifeS: 260,
  scatterHeat: 2.6,
  knownSightM: 2400,
} as const;
