import type { Boat } from './boats.ts';
import type { Vec2, SubmarineState, NavalShipState } from './types.ts';
import type { NavalGroupState } from './navalGroups.ts';
import type { VesselPerceptionConfig } from './vesselPerception.ts';
import type { AirMission, Model } from './aviationConfig.ts';

export interface AirWorld {
  readonly mission: AirMission;
  readonly submarine: SubmarineState;
  readonly ships: readonly NavalShipState[];
  readonly groups: readonly NavalGroupState[];
  readonly perception: VesselPerceptionConfig;
  readonly smoke: number;
  /** Other boats at sea. Only their exposure and position can reach a crew's observation. */
  readonly allies?: readonly Boat[];
}
export interface Fix {
  readonly positionM: Vec2;
  readonly timeS: number;
  readonly errorM: number;
}
export interface AirReport extends Fix {
  readonly groupId: string;
  readonly name: string;
  readonly courseDeg: number;
  readonly speedMps: number;
}
export interface AirContact extends Fix {
  readonly id: number;
  readonly model: Model;
  readonly headingDeg: number;
}
export type Phase =
  'PATROL' | 'INVESTIGATE' | 'CONTACT_CONFIRMED' | 'ATTACK' | 'SEARCH' | 'RETURN_TO_BASE';
export interface Flight extends Vec2 {
  readonly id: number;
  readonly model: Model;
  readonly phase: Phase;
  readonly sinceS: number;
  readonly centre: Vec2;
  readonly leg: number;
  readonly altitudeM: number;
  readonly speedMps: number;
  readonly headingDeg: number;
  readonly bankDeg: number;
  readonly climb: number;
  readonly fuelS: number;
  readonly ammo: number;
  readonly pendingDrops: number;
  readonly nextDropS: number;
  readonly health: number;
  readonly enginesOut: number;
  readonly nextScanS: number;
  readonly lastScanS: number;
  readonly confidence: number;
  readonly fix: Fix | null;
  /** Boat this crew is observing. A committed run keeps it. */
  readonly quarry: string;
  readonly uncertaintyM: number;
  readonly nextRadioS: number;
  readonly clearRunS: number;
  readonly spotted: boolean;
  readonly alarm: boolean;
}
export interface Airspace {
  readonly flights: readonly Flight[];
  readonly contacts: readonly AirContact[];
  readonly drops: readonly Flight[];
  readonly crashes: readonly (Vec2 & { readonly timeS: number })[];
  readonly notices: readonly (
    'spotted' | 'enemy' | 'dive' | 'recon' | 'down' | 'hit' | 'friendlyHit'
  )[];
  readonly intel: readonly { shipId: string; fix: Fix }[];
  readonly report: AirReport | null;
  readonly seed: number;
  readonly nextId: number;
  readonly nextSpawnS: number;
}
