import type { Vec2 } from './types.ts';
import type { Flight } from './aviationTypes.ts';

// Operational tuning is provisional. Fuel is remaining time on station, excluding transit.
export const AIRFRAMES = {
  sunderland: {
    span: 34.38,
    length: 26,
    engines: 4,
    speed: 64,
    altitude: 235,
    ammo: 6,
    fuel: 800,
    radarYear: 1941,
    range: 4700,
    year: 1938,
  },
  hudson: {
    span: 19.96,
    length: 13.51,
    engines: 2,
    speed: 80,
    altitude: 190,
    ammo: 4,
    fuel: 420,
    radarYear: 1940,
    range: 3900,
    year: 1939,
  },
  catalina: {
    span: 31.7,
    length: 19.46,
    engines: 2,
    speed: 56,
    altitude: 290,
    ammo: 4,
    fuel: 1200,
    radarYear: 1942,
    range: 5200,
    year: 1941,
  },
  condor: {
    span: 32.84,
    length: 23.46,
    engines: 4,
    speed: 76,
    altitude: 410,
    ammo: 0,
    fuel: 940,
    radarYear: 1943,
    range: 11000,
    year: 1940,
  },
} as const;
export type Model = keyof typeof AIRFRAMES;
export const AIR = {
  spawnM: 12500,
  retireM: 15000,
  legM: 3600,
  waypointM: 750,
  maxBankDeg: 31,
  rollRate: 10,
  climbMps: 7,
  verticalAcceleration: 2,
  acceleration: 2,
  attackHeight: 52,
  attackBoost: 1.12,
  scanS: 0.25,
  farScanS: 1.6,
  departingScanS: 6,
  halfCone: 105,
  radarRangeM: 3400,
  radarStrength: 0.33,
  night: 0.54,
  seaPenalty: 0.48,
  gain: 0.29,
  decay: 0.18,
  confirm: 0.74,
  investigate: 0.12,
  commitS: 1.5,
  blindRunS: 5,
  egressS: 17,
  chargesPerPass: 2,
  enginePenalty: 0.65,
  searchHeightFactor: 0.55,
  turnGain: 1.5,
  climbGain: 0.45,
  searchS: 125,
  driftMps: 5,
  observationErrorM: 32,
  aimErrorM: 11,
  radioErrorM: 360,
  radioRangeM: 8500,
  radioIntervalS: 48,
  radioMaxAgeS: 8,
  reportIntervalS: 90,
  crashRetentionS: 2,
  reportGridM: 700,
  reportExpiryS: 480,
  packSpeed: 6,
  lookoutM: 6200,
  contactExpiryS: 18,
  alarmM: 2600,
  releaseMarginM: 18,
  missLimitM: 105,
  spreadM: 18,
  fuseM: 12,
  damage: 0.56,
  engineLoss: 0.5,
  crashDescent: 38,
  crashBank: 70,
  searchRadiusM: 1500,
  searchLegS: 32,
  patrolOffsetM: 2000,
  dawnAfterS: 6.25 * 3600,
  twilightS: 3600,
  threatRiseS: 3000,
  radioConfidence: 0.56,
};
export interface AirMission {
  readonly year: number;
  readonly region: 'coastal' | 'atlantic' | 'midOcean';
  readonly convoy: boolean;
  readonly firstS: number;
  readonly intervalS: number;
  readonly maxFlights: number;
  readonly packStations: readonly Vec2[];
  readonly scoutDatum?: Vec2;
  readonly initialFlights?: readonly Flight[];
}
export const PATROL_AIR: AirMission = {
  year: 1942,
  region: 'atlantic',
  convoy: false,
  firstS: 240,
  intervalS: 1320,
  maxFlights: 1,
  packStations: [],
};
export const WOLFPACK_AIR: AirMission = {
  year: 1943,
  region: 'midOcean',
  convoy: true,
  firstS: 35,
  intervalS: 850,
  maxFlights: 2,
  packStations: [
    { x: -5300, z: 8200 },
    { x: 8500, z: -4500 },
  ],
};
export const REGION_AIR = {
  coastal: { rate: 1.5, types: ['hudson', 'hudson', 'sunderland', 'catalina'] },
  atlantic: { rate: 1, types: ['sunderland', 'sunderland', 'hudson', 'catalina', 'condor'] },
  midOcean: { rate: 0.7, types: ['catalina', 'sunderland'] },
} as const;
