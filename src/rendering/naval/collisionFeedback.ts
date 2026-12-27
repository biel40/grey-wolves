import type { CollisionSeverity } from '../../simulation/collisionDamage.ts';
import type { CollisionEvent } from '../../simulation/navalCollisions.ts';
import { TARGET_SUBMARINE_ENTITY_ID } from '../../simulation/targetingSystem.ts';
import type { NavalEffects } from './navalEffects.ts';

/** Sober presentation of hull contacts: a heavy thud, groaning plates and disturbed water. */
interface ContactStyle {
  readonly sound: number;
  /** Camera shudder with the player aboard or next to the contact. */
  readonly shake: number;
  readonly splash: number;
  /** Steel fragments and sparks, only when plating really gives way. */
  readonly debris: number;
  readonly groan: boolean;
}

export const COLLISION_FEEDBACK: Readonly<Record<CollisionSeverity | 'scrape', ContactStyle>> =
  Object.freeze({
    scrape: { sound: 0.5, shake: 0.05, splash: 0, debris: 0, groan: false },
    light: { sound: 0.45, shake: 0.1, splash: 0.4, debris: 0, groan: false },
    moderate: { sound: 0.8, shake: 0.26, splash: 0.8, debris: 0, groan: false },
    severe: { sound: 1.15, shake: 0.48, splash: 1.3, debris: 0.6, groan: true },
    critical: { sound: 1.5, shake: 0.75, splash: 1.9, debris: 1.1, groan: true },
  });

/** Contacts within this distance of the surface throw up water, m. */
const SPLASH_REACH_M = 3;
/** Distance at which the shudder felt from a contact has fallen to half, m. */
const SHAKE_RANGE_M = 90;

/** How a contact is felt aboard the boat. */
export type BoatShudder = (
  shake: number,
  aboard: boolean,
  localX: number,
  localY: number,
  localZ: number,
  underwater: boolean,
) => void;

/** Plays each collision event once. */
export class CollisionFeedback {
  #lastId = -1;

  update(
    events: readonly CollisionEvent[] | undefined,
    naval: NavalEffects,
    cameraX: number,
    cameraY: number,
    cameraZ: number,
    shudder: BoatShudder,
  ): void {
    const first = this.#lastId < 0;
    if (first) this.#lastId = 0;
    if (!events) return;
    for (let i = 0; i < events.length; i++) {
      const e = events[i]!;
      if (e.id <= this.#lastId) continue;
      this.#lastId = e.id;
      // Events that precede this renderer (restart, quality change) stay silent.
      if (first) continue;
      const style = COLLISION_FEEDBACK[e.kind === 'scrape' ? 'scrape' : e.severity];
      const { x, z } = e.positionM;
      const underwater = e.heightM < -SPLASH_REACH_M;
      naval.cueContact(
        e.kind === 'scrape' ? 'collisionScrape' : 'collisionImpact',
        x,
        e.heightM,
        z,
        style.sound,
      );
      if (style.groan) naval.cueContact('collisionGroan', x, e.heightM, z, style.sound);
      if (style.splash > 0) {
        if (underwater) naval.spawnStructuralBurst(x, e.heightM, z, 'hullContact', style.splash);
        else naval.spawnSplash(x, z, style.splash);
      }
      if (style.debris > 0 && !underwater) naval.spawnHullFragments(x, e.heightM, z, style.debris);

      const boat =
        e.a.id === TARGET_SUBMARINE_ENTITY_ID
          ? e.a
          : e.b.id === TARGET_SUBMARINE_ENTITY_ID
            ? e.b
            : null;
      const distance = Math.hypot(x - cameraX, e.heightM - cameraY, z - cameraZ);
      const shake = style.shake / (1 + Math.pow(distance / SHAKE_RANGE_M, 1.5));
      if (boat) shudder(shake, true, boat.localX, boat.localY, boat.localZ, underwater);
      else if (shake > 0.02) shudder(shake, false, 0, 0, 0, underwater);
    }
  }
}
