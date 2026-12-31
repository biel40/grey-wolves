import type { SubmarineConfig } from './config.ts';
import { effectiveConvoySightingRangeM } from './convoyContacts.ts';
import { DEG_TO_RAD, RAD_TO_DEG, clamp, normalizeHeadingDeg } from './math.ts';
import { submarineHydrophoneEfficiency } from './submarineDamage.ts';
import type { NavalShipState, SubmarineState, Vec2 } from './types.ts';
import type { VesselPerceptionConfig } from './vesselPerception.ts';
import { PACK } from './packConfig.ts';
import type { PackRandom } from './packRandom.ts';
import type { ConvoyFix } from './packTypes.ts';

/** A ship as one boat has plotted it. Coordinates are the plot's, errors included. */
export interface PlottedShip {
  readonly shipId: string;
  readonly merchant: boolean;
  readonly grt: number;
  readonly halfLengthM: number;
  x: number;
  z: number;
  courseDeg: number;
  speedMps: number;
  timeS: number;
  seenAtS: number;
  /** Refinement of the plot in [0, 1]: it grows while the ship stays in sight. */
  quality: number;
  /** Seen to be going down. */
  foundering: boolean;
  readonly bias: readonly [number, number, number, number];
}

/** One boat's lookouts, hydrophone and plotting table. The only door to the enemy's positions. */
export class Plot {
  readonly ships = new Map<string, PlottedShip>();
  readonly #random: PackRandom;
  /** Last time a merchant was actually in sight. */
  convoySeenAtS = -Infinity;
  #fix: ConvoyFix | null = null;

  constructor(random: PackRandom) {
    this.#random = random;
  }

  /** Convoy fix from this boat's own sightings. */
  get fix(): ConvoyFix | null {
    return this.#fix;
  }

  scan(
    boat: SubmarineState,
    ships: readonly NavalShipState[],
    perception: VesselPerceptionConfig | undefined,
    config: SubmarineConfig,
    timeS: number,
    dtS: number,
  ): void {
    const sightM = effectiveConvoySightingRangeM(
      boat,
      config.periscopeDepthMaxM,
      perception,
      config.convoyAutopilot.contacts,
    );
    const listening =
      boat.depthM >= PACK.hydrophoneMinDepthM &&
      Math.abs(boat.speedMps) <= PACK.hydrophoneMaxSpeedMps
        ? submarineHydrophoneEfficiency(boat.damage)
        : 0;
    let heard: NavalShipState | null = null;
    let heardM = PACK.hydrophoneMerchantM * listening;
    let x = 0;
    let z = 0;
    let sin = 0;
    let cos = 0;
    let speed = 0;
    let seen = 0;
    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i]!;
      if (ship.damageState === 'sunk') {
        const known = this.ships.get(ship.id);
        if (known && timeS - known.seenAtS < PACK.freshContactS * 2) this.ships.delete(ship.id);
        continue;
      }
      const merchant = ship.role === 'merchant';
      const distM = Math.hypot(
        ship.positionM.x - boat.positionM.x,
        ship.positionM.z - boat.positionM.z,
      );
      const burning = ship.damageState !== 'intact';
      if (distM <= sightM * (burning ? PACK.burningSightFactor : 1)) {
        const known = this.#see(ship, merchant, distM, sightM, timeS, dtS);
        if (merchant && !known.foundering) {
          x += known.x;
          z += known.z;
          sin += Math.sin(known.courseDeg * DEG_TO_RAD);
          cos += Math.cos(known.courseDeg * DEG_TO_RAD);
          speed += known.speedMps;
          seen++;
        }
        continue;
      }
      if (listening <= 0) continue;
      // Single merchants cannot be told apart in the convoy's noise: only the nearest is plotted.
      if (merchant) {
        if (distM < heardM) {
          heardM = distM;
          heard = ship;
        }
      } else if (distM < PACK.hydrophoneEscortM * listening) this.#hear(ship, false, distM, timeS);
    }
    if (heard) this.#hear(heard, true, heardM, timeS);
    if (seen > 0) {
      this.convoySeenAtS = timeS;
      this.#fix = {
        positionM: { x: x / seen, z: z / seen },
        courseDeg: normalizeHeadingDeg(Math.atan2(sin, cos) * RAD_TO_DEG),
        speedMps: speed / seen,
        timeS,
      };
    }
    for (const [id, known] of this.ships) {
      if (timeS - known.timeS > PACK.contactMemoryS) this.ships.delete(id);
      else if (timeS - known.seenAtS > PACK.freshContactS) {
        known.quality = Math.max(0, known.quality - PACK.plotDecayPerS * dtS);
      }
    }
  }

  #entry(ship: NavalShipState, merchant: boolean, timeS: number): PlottedShip {
    let known = this.ships.get(ship.id);
    if (!known) {
      const r = this.#random;
      known = {
        shipId: ship.id,
        merchant,
        grt: ship.tonnageGrt ?? 0,
        halfLengthM: ship.hull.halfLengthM,
        x: 0,
        z: 0,
        courseDeg: 0,
        speedMps: 0,
        timeS,
        seenAtS: -Infinity,
        quality: 0,
        foundering: false,
        bias: [r.signed(), r.signed(), r.signed(), r.signed()],
      };
      this.ships.set(ship.id, known);
    }
    return known;
  }

  #see(
    ship: NavalShipState,
    merchant: boolean,
    distM: number,
    sightM: number,
    timeS: number,
    dtS: number,
  ): PlottedShip {
    const known = this.#entry(ship, merchant, timeS);
    const clarity = clamp(1.2 - distM / Math.max(1, sightM), 0.2, 1);
    known.quality = Math.min(1, known.quality + PACK.plotGainPerS * clarity * dtS);
    this.#place(known, ship, distM, 1 - known.quality, PACK.rangeError);
    known.timeS = known.seenAtS = timeS;
    known.foundering = ship.damageState === 'heavilyDamaged';
    return known;
  }

  #hear(ship: NavalShipState, merchant: boolean, distM: number, timeS: number): void {
    const known = this.#entry(ship, merchant, timeS);
    // A bearing by ear never spoils a plot taken by eye moments ago.
    if (timeS - known.seenAtS < 25) return;
    this.#place(known, ship, distM, 1, [0, PACK.hydrophoneRangeError]);
    known.timeS = timeS;
  }

  #place(
    known: PlottedShip,
    ship: NavalShipState,
    distM: number,
    rough: number,
    rangeError: readonly [number, number],
  ): void {
    const [bx, bz, bc, bs] = known.bias;
    const err = distM * (rangeError[0] + rangeError[1] * rough);
    known.x = ship.positionM.x + bx * err;
    known.z = ship.positionM.z + bz * err;
    known.courseDeg = normalizeHeadingDeg(
      ship.headingDeg + bc * (PACK.courseErrorDeg[0] + PACK.courseErrorDeg[1] * rough),
    );
    known.speedMps = Math.max(
      0,
      ship.speedMps * (1 + bs * (PACK.speedError[0] + PACK.speedError[1] * rough)),
    );
  }
}

/** Dead reckons a plotted ship or a convoy fix to `timeS`. */
export function deadReckon(
  from: {
    readonly x: number;
    readonly z: number;
    readonly courseDeg: number;
    readonly speedMps: number;
    readonly timeS: number;
  },
  timeS: number,
): Vec2 {
  const run = from.speedMps * Math.max(0, timeS - from.timeS);
  const course = from.courseDeg * DEG_TO_RAD;
  return { x: from.x + Math.sin(course) * run, z: from.z + Math.cos(course) * run };
}

export function convoyAt(fix: ConvoyFix, timeS: number): Vec2 {
  return deadReckon({ ...fix, x: fix.positionM.x, z: fix.positionM.z }, timeS);
}
