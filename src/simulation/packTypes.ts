import type { Boat } from './boats.ts';
import type { Vec2 } from './types.ts';
import type { PACK_RADIO, PackBoatId } from './packConfig.ts';

export type PackMode = 'patrol' | 'approach' | 'attack' | 'evade' | 'regroup' | 'retreat';

/** What a boat can still do. `lost` boats are sinking or gone, `withdrawn` ones left for home. */
export type PackCondition = 'operational' | 'damaged' | 'critical' | 'lost' | 'withdrawn';

export type RadioKind = keyof typeof PACK_RADIO.repeatS;

/** Where, and how, a convoy was last known to be steaming. */
export interface ConvoyFix {
  readonly positionM: Vec2;
  readonly courseDeg: number;
  readonly speedMps: number;
  readonly timeS: number;
}

export interface RadioMessage {
  readonly id: number;
  readonly kind: RadioKind;
  readonly from: PackBoatId | 'bdu';
  /** Boat a headquarters signal is about. */
  readonly about?: PackBoatId;
  readonly sentAtS: number;
  readonly positionM?: Vec2;
  readonly courseDeg?: number;
  readonly condition?: PackCondition;
  readonly fix?: ConvoyFix;
  readonly targetId?: string;
}

/** A boat as the player's plot has it, never where it really is. */
export interface KnownBoat {
  readonly id: PackBoatId;
  readonly name: string;
  readonly positionM: Vec2;
  readonly courseDeg: number;
  readonly timeS: number;
  readonly condition: PackCondition;
}

export interface PackBoatState extends Boat {
  readonly id: PackBoatId;
  readonly name: string;
  readonly mode: PackMode;
  /** Watch alertness in [0, 1]. */
  readonly alert: number;
  readonly targetId: string | null;
  /** Ships on this boat's own plot. */
  readonly contactCount: number;
  readonly condition: PackCondition;
}

export interface PackTally {
  readonly launched: number;
  readonly hits: number;
  readonly sunk: number;
  readonly grt: number;
  readonly lost: number;
}

export interface WolfpackState {
  /** Boats still on the scene, sinking ones included. */
  readonly boats: readonly PackBoatState[];
  readonly known: readonly KnownBoat[];
  /** Signals the player's radio room took in on this tick. */
  readonly received: readonly RadioMessage[];
  readonly tally: PackTally;
}
