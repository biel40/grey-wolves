import type { NavalShipState, Vec2 } from './types.ts';

/**
 * Simulation domain events for gameplay systems (pure TypeScript).
 *
 * Producers compare consecutive snapshots and raise an event exactly once per state change;
 * consumers (encounters, future missions or reports) read them without knowing the producer.
 */

export const GAMEPLAY_EVENT_KINDS = ['shipFoundering'] as const;
export type GameplayEventKind = (typeof GAMEPLAY_EVENT_KINDS)[number];

/** A ship entered irreversible sinking (mortally damaged or sunk outright). */
export interface ShipFounderingEvent {
  readonly id: number;
  readonly timeS: number;
  readonly kind: 'shipFoundering';
  readonly shipId: string;
  /** Where the ship was when it started to founder (the incident datum), m. */
  readonly positionM: Vec2;
}

export type GameplayEvent = ShipFounderingEvent;

function isFoundering(ship: NavalShipState): boolean {
  return ship.damageState === 'heavilyDamaged' || ship.damageState === 'sunk';
}

/**
 * Raises `shipFoundering` for every ship that is foundering in `next` but was not in `prev`
 * (a respawned hull counts as a new ship). Returns `null` when nothing changed, so the
 * common case allocates nothing.
 */
export function detectShipFounderingEvents(
  prev: readonly NavalShipState[],
  next: readonly NavalShipState[],
  timeS: number,
  firstId: number,
): GameplayEvent[] | null {
  let out: GameplayEvent[] | null = null;
  for (let i = 0; i < next.length; i++) {
    const ship = next[i];
    if (!ship || !isFoundering(ship)) continue;
    const before = prev[i]?.id === ship.id ? prev[i] : prev.find((s) => s.id === ship.id);
    if (
      before &&
      isFoundering(before) &&
      (before.spawnGeneration ?? 0) === (ship.spawnGeneration ?? 0)
    ) {
      continue;
    }
    out ??= [];
    out.push(
      Object.freeze({
        id: firstId + out.length,
        timeS,
        kind: 'shipFoundering',
        shipId: ship.id,
        positionM: Object.freeze({ x: ship.positionM.x, z: ship.positionM.z }),
      }),
    );
  }
  return out;
}

/** Appends events to a bounded chronological log (oldest dropped first). */
export function appendGameplayEvents(
  log: readonly GameplayEvent[],
  events: readonly GameplayEvent[],
  maxLog: number,
): readonly GameplayEvent[] {
  const merged = [...log, ...events];
  const limit = Math.max(1, Math.round(maxLog));
  return Object.freeze(merged.length > limit ? merged.slice(merged.length - limit) : merged);
}
