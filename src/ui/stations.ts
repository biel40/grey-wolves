import type { InputContext } from '../core/input/inputContext.ts';
import type { StationAction } from '../core/input/actions.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';

/**
 * Command stations (Silent Hunter style). A station is either a 3D view (camera + light
 * overlay) or a full-screen panel drawn over the scene above the command strip. Stations
 * only present simulation state and issue the same commands as the keyboard.
 */
export const STATION_IDS = [
  'command',
  'bridge',
  'periscope',
  'chart',
  'hydrophone',
  'weapons',
  'crew',
  'damage',
  'log',
  'external',
] as const;
export type StationId = (typeof STATION_IDS)[number];

/** Camera a station uses; panels keep the follow camera behind them. */
export type StationCamera = 'follow' | 'bridge' | 'periscope' | 'freeRoam';

export interface StationInfo {
  readonly id: StationId;
  readonly label: string;
  /** Engraving on the selector button (2-4 letters). */
  readonly mark: string;
  readonly tooltip: string;
  /** Action that selects the station from the keyboard (undefined: button only). */
  readonly action?: StationAction | 'toggleFreeRoam';
  readonly kind: 'view' | 'panel';
  readonly camera: StationCamera;
}

export const STATIONS: Readonly<Record<StationId, StationInfo>> = Object.freeze({
  command: {
    id: 'command',
    label: 'Command room',
    mark: 'CMD',
    tooltip: 'Command room: instruments over the external follow camera',
    action: 'stationCommand',
    kind: 'view',
    camera: 'follow',
  },
  bridge: {
    id: 'bridge',
    label: 'Bridge',
    mark: 'BRG',
    tooltip: 'Bridge watch: look-out from the conning tower (surfaced only)',
    action: 'stationBridge',
    kind: 'view',
    camera: 'bridge',
  },
  periscope: {
    id: 'periscope',
    label: 'Attack periscope',
    mark: 'PER',
    tooltip: 'Attack periscope optics, tube status and firing panel',
    action: 'stationPeriscope',
    kind: 'view',
    camera: 'periscope',
  },
  chart: {
    id: 'chart',
    label: 'Navigation chart',
    mark: 'MAP',
    tooltip: 'Navigation chart: own track, waypoints, ruler and notes',
    action: 'stationChart',
    kind: 'panel',
    camera: 'follow',
  },
  hydrophone: {
    id: 'hydrophone',
    label: 'Hydrophone',
    mark: 'GHG',
    tooltip: 'Hydrophone (GHG) station',
    action: 'stationHydrophone',
    kind: 'panel',
    camera: 'follow',
  },
  weapons: {
    id: 'weapons',
    label: 'Weapons',
    mark: 'TOR',
    tooltip: 'Torpedo management: tubes, doors and inventory',
    action: 'stationWeapons',
    kind: 'panel',
    camera: 'follow',
  },
  crew: {
    id: 'crew',
    label: 'Crew',
    mark: 'CRW',
    tooltip: 'Crew management by compartment',
    action: 'stationCrew',
    kind: 'panel',
    camera: 'follow',
  },
  damage: {
    id: 'damage',
    label: 'Damage control',
    mark: 'DMG',
    tooltip: 'Damage control: compartment and system status',
    kind: 'panel',
    camera: 'follow',
  },
  log: {
    id: 'log',
    label: "Captain's log",
    mark: 'LOG',
    tooltip: "Captain's log, mission orders and patrol summary",
    action: 'stationLog',
    kind: 'panel',
    camera: 'follow',
  },
  external: {
    id: 'external',
    label: 'Free camera',
    mark: 'EXT',
    tooltip: 'External free-roam observation camera',
    action: 'toggleFreeRoam',
    kind: 'view',
    camera: 'freeRoam',
  },
});

export function inputContextFor(station: StationId): InputContext {
  const camera = STATIONS[station].camera;
  if (camera === 'freeRoam') return 'freeRoam';
  if (camera === 'bridge' || camera === 'periscope') return 'optics';
  return 'command';
}

export interface StationAvailability {
  readonly available: boolean;
  /** Why the station is unavailable (tooltip and log text); '' when available. */
  readonly reason: string;
}

const AVAILABLE: StationAvailability = Object.freeze({ available: true, reason: '' });
const BRIDGE_CLOSED: StationAvailability = Object.freeze({
  available: false,
  reason: 'Bridge cleared: the boat is not surfaced',
});

/** Availability follows the simulation only (no UI-side rules of its own). */
export function stationAvailability(
  station: StationId,
  snapshot: SimulationSnapshot,
): StationAvailability {
  if (station === 'bridge' && snapshot.diveState !== 'surfaced') return BRIDGE_CLOSED;
  return AVAILABLE;
}

/** Periscope optics as the attack-periscope station shows them. */
export type OpticsState = 'lowered' | 'raising' | 'lowering' | 'up';

export function periscopeOptics(snapshot: SimulationSnapshot): OpticsState {
  const sub = snapshot.submarine;
  if (sub.periscopeRaised) return sub.periscopeExtension >= 1 ? 'up' : 'raising';
  return sub.periscopeExtension <= 0 ? 'lowered' : 'lowering';
}

/** Keel depth band in which the periscope head is out of the water (from config). */
export function atPeriscopeDepth(snapshot: SimulationSnapshot, config: SubmarineConfig): boolean {
  return (
    snapshot.diveState === 'submerged' &&
    snapshot.submarine.depthM >= config.periscopeDepthMinM &&
    snapshot.submarine.depthM <= config.periscopeDepthMaxM
  );
}

/** Station selected by a station action (F-keys / letters). */
export const STATION_FOR_ACTION: Readonly<Partial<Record<StationAction, StationId>>> =
  Object.freeze({
    stationCommand: 'command',
    stationBridge: 'bridge',
    stationPeriscope: 'periscope',
    stationChart: 'chart',
    stationHydrophone: 'hydrophone',
    stationWeapons: 'weapons',
    stationCrew: 'crew',
    stationOrders: 'log',
    stationLog: 'log',
  });
