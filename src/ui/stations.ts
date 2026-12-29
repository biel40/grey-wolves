import type { InputContext } from '../core/input/inputContext.ts';
import type { StationAction } from '../core/input/actions.ts';
import { t } from '../i18n/index.ts';
import { evaluateMountOperability } from '../simulation/artilleryMount.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { isPeriscopeOperational } from '../simulation/submarineDamage.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';

/**
 * Command stations (Silent Hunter style). A station is either a 3D view (camera + light
 * overlay) or a full-screen panel drawn over the scene above the command strip. Stations
 * only present simulation state and issue the same commands as the keyboard.
 */
export const STATION_IDS = [
  'command',
  'bridge',
  'deckGun',
  'flak',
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
export type StationCamera = 'follow' | 'bridge' | 'deckGun' | 'periscope' | 'freeRoam';

export interface StationInfo {
  readonly id: StationId;
  readonly label: string;
  /** Short readable name displayed on station navigation buttons. */
  readonly short: string;
  /** Engraving on the selector button (2-4 letters). */
  readonly mark: string;
  readonly tooltip: string;
  /** Action that selects the station from the keyboard (undefined: button only). */
  readonly action?: StationAction | 'toggleFreeRoam';
  readonly kind: 'view' | 'panel';
  readonly camera: StationCamera;
}

/** Label, short name, engraving and tooltip are read through `t()` so they follow the active language. */
function station(
  id: StationId,
  kind: StationInfo['kind'],
  camera: StationCamera,
  action?: StationInfo['action'],
): StationInfo {
  return Object.freeze({
    id,
    kind,
    camera,
    ...(action ? { action } : {}),
    get label(): string {
      return t(`station.${id}.label`);
    },
    get short(): string {
      return t(`station.${id}.short`);
    },
    get mark(): string {
      return t(`station.${id}.mark`);
    },
    get tooltip(): string {
      return t(`station.${id}.tooltip`);
    },
  });
}

export const STATIONS: Readonly<Record<StationId, StationInfo>> = Object.freeze({
  command: station('command', 'view', 'follow', 'stationCommand'),
  bridge: station('bridge', 'view', 'bridge', 'stationBridge'),
  flak: station('flak', 'view', 'deckGun', 'stationFlak'),
  deckGun: station('deckGun', 'view', 'deckGun', 'stationDeckGun'),
  periscope: station('periscope', 'view', 'periscope', 'stationPeriscope'),
  chart: station('chart', 'panel', 'follow', 'stationChart'),
  hydrophone: station('hydrophone', 'panel', 'follow', 'stationHydrophone'),
  weapons: station('weapons', 'panel', 'follow', 'stationWeapons'),
  crew: station('crew', 'panel', 'follow', 'stationCrew'),
  damage: station('damage', 'panel', 'follow'),
  log: station('log', 'panel', 'follow', 'stationLog'),
  external: station('external', 'view', 'freeRoam', 'toggleFreeRoam'),
});

export function inputContextFor(station: StationId): InputContext {
  const camera = STATIONS[station].camera;
  if (camera === 'freeRoam') return 'freeRoam';
  if (camera === 'bridge' || camera === 'periscope' || camera === 'deckGun') return 'optics';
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
  get reason(): string {
    return t('station.bridgeClosed');
  },
});
const PERISCOPE_DAMAGED: StationAvailability = Object.freeze({
  available: false,
  get reason(): string {
    return t('station.periscopeDamaged');
  },
});
const DECK_GUN_SUBMERGED: StationAvailability = Object.freeze({
  available: false,
  get reason(): string {
    return t('deckGun.reason.submerged');
  },
});
const DECK_GUN_DIVING: StationAvailability = Object.freeze({
  available: false,
  get reason(): string {
    return t('deckGun.reason.diving');
  },
});
const DECK_GUN_DESTROYED: StationAvailability = Object.freeze({
  available: false,
  get reason(): string {
    return t('deckGun.reason.destroyed');
  },
});

/** Availability follows the simulation only (no UI-side rules of its own). */
export function stationAvailability(
  station: StationId,
  snapshot: SimulationSnapshot,
): StationAvailability {
  if (station === 'bridge' && snapshot.diveState !== 'surfaced') return BRIDGE_CLOSED;
  if (station === 'periscope' && !isPeriscopeOperational(snapshot.submarine.damage)) {
    return PERISCOPE_DAMAGED;
  }
  if (station === 'deckGun' || station === 'flak') {
    const sub = snapshot.submarine;
    const isSurfaced =
      snapshot.diveState === 'surfaced' &&
      sub.targetDepthM === 0 &&
      !sub.dive.emergency &&
      !sub.pressure?.imploded;
    const isDiving =
      snapshot.diveState === 'preparingDive' ||
      snapshot.diveState === 'diving' ||
      snapshot.diveState === 'crashDiving' ||
      sub.targetDepthM > 0;
    const mount = sub[station];
    if (mount) {
      const reason = evaluateMountOperability(mount, {
        isSurfaced,
        isDiving,
        keelDepthM: sub.depthM,
      });
      if (reason === 'destroyed') return DECK_GUN_DESTROYED;
      if (reason === 'diving') return DECK_GUN_DIVING;
      if (reason === 'submerged') return DECK_GUN_SUBMERGED;
    } else if (!isSurfaced) {
      return isDiving ? DECK_GUN_DIVING : DECK_GUN_SUBMERGED;
    }
  }
  return AVAILABLE;
}

/** Periscope optics as the attack-periscope station shows them. */
export type OpticsState = 'lowered' | 'raising' | 'lowering' | 'up';

export function formatOpticsState(state: OpticsState): string {
  return t(`opticsState.${state}`);
}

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
    stationDeckGun: 'deckGun',
    stationFlak: 'flak',
    stationPeriscope: 'periscope',
    stationChart: 'chart',
    stationHydrophone: 'hydrophone',
    stationWeapons: 'weapons',
    stationCrew: 'crew',
    stationOrders: 'log',
    stationLog: 'log',
  });
