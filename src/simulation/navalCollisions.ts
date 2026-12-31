import {
  DEFAULT_NAVAL_COLLISION_CONFIG,
  SHIP_COLLISION_PROFILES,
  TYPE_VIIC_COLLISION,
  type CollisionProfile,
  type CollisionZone,
  type NavalCollisionConfig,
} from './collisionConfig.ts';
import {
  applyBoatCollision,
  applyShipCollision,
  collisionSeverity,
  impactLoad,
  worstSeverity,
  type CollisionSeverity,
  type CollisionSide,
} from './collisionDamage.ts';
import {
  CollisionBody,
  NO_CONTACT_MOTION,
  decayContactMotion,
  resolveContact,
  type ContactResponse,
} from './collisionDynamics.ts';
import {
  HullShape,
  PIECE_STRIDE,
  POSE_SIZE,
  POSE_STRIDE,
  collideHulls,
  compileHull,
  createHullContact,
  type CompiledHull,
  type HullContact,
} from './collisionShapes.ts';
import { NO_BOATS, type Boat } from './boats.ts';
import { FleetIndex } from './fleetIndex.ts';
import type { HullMotionState } from './hullSinkingDynamics.ts';
import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import { STEERING_AT_REST } from './steering.ts';
import { jointZ } from './structuralDamage.ts';
import { TARGET_SUBMARINE_ENTITY_ID } from './targetingSystem.ts';
import type { NavalShipState, SubmarineState, Vec2 } from './types.ts';
import { getVesselClassConfig } from './vesselClasses.ts';

/**
 * Hull-to-hull contacts of every vessel in the scenario. Runs once per fixed tick after all
 * vessels have moved: broad phase over the fleet, swept narrow phase between nearby hulls,
 * physical response and, for each new blow, one damage event.
 */

export interface CollisionEvent {
  readonly id: number;
  readonly timeS: number;
  /** A blow, or one interval of hulls scraping along each other. */
  readonly kind: 'impact' | 'scrape';
  readonly severity: CollisionSeverity;
  readonly a: CollisionSide;
  readonly b: CollisionSide;
  readonly positionM: Vec2;
  /** Contact height over the mean sea level (negative under water), m. */
  readonly heightM: number;
  readonly closingMps: number;
  readonly slipMps: number;
  readonly energyMJ: number;
}

/** Hulls touching on this tick (audio, debug view). */
export interface CollisionContact {
  readonly aId: string;
  readonly bId: string;
  readonly positionM: Vec2;
  readonly heightM: number;
  /** Direction from hull A to hull B. */
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
  readonly depthM: number;
  readonly slipMps: number;
  readonly severity: CollisionSeverity;
}

/** The boat is on course to strike a hull. */
export interface CollisionWarning {
  readonly shipId: string;
  readonly timeToContactS: number;
}

export interface NavalCollisionInput {
  readonly ships: readonly NavalShipState[];
  readonly previousShips: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly previousSubmarine: SubmarineState;
  readonly allies?: readonly Boat[];
  readonly previousAllies?: readonly Boat[];
  readonly surfacedDraughtM: number;
  readonly timeS: number;
  readonly dtS: number;
}

export interface NavalCollisionResult {
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly allies: readonly Boat[];
  readonly events: readonly CollisionEvent[];
  readonly contacts: readonly CollisionContact[];
  readonly warning: CollisionWarning | null;
}

export const NO_COLLISION_EVENTS: readonly CollisionEvent[] = Object.freeze([]);
export const NO_COLLISION_CONTACTS: readonly CollisionContact[] = Object.freeze([]);

interface PairMemory {
  lastContactS: number;
  lastImpactS: number;
  scrapeS: number;
  scrapeM: number;
  scrapeLoad: number;
  severity: CollisionSeverity;
}

/** A vessel that jumps further than this in one tick was moved by a debug order, not by sailing. */
const TELEPORT_M = 60;
const CONTACT_ZONE_DOWN = -0.6;
/** Broad-phase allowance for a boat's travel in one tick. */
const ALLY_TRAVEL_M = 1;

export class NavalCollisionSystem {
  readonly config: NavalCollisionConfig;
  readonly #index = new FleetIndex();
  readonly #pairs: number[] = [];
  readonly #near: number[] = [];
  readonly #bodies = new Map<string, CollisionBody>();
  readonly #active: (CollisionBody | null)[] = [];
  readonly #memory = new Map<string, PairMemory>();
  readonly #contact: HullContact = createHullContact();
  readonly #response: ContactResponse = { closingMps: 0, slipMps: 0, energyJ: 0 };
  readonly #local = new Float64Array(3);
  readonly #ahead = new Float64Array(POSE_SIZE);
  readonly #ownShape = new HullShape(compileHull(TYPE_VIIC_COLLISION, null));
  readonly #otherShape = new HullShape(compileHull(TYPE_VIIC_COLLISION, null));
  #events: readonly CollisionEvent[] = NO_COLLISION_EVENTS;
  #warning: CollisionWarning | null = null;
  #nextWarningS = 0;
  #nextEventId = 1;
  /** Hull pairs that reached the narrow phase on the last tick (diagnostics). */
  candidatePairs = 0;

  constructor(config: NavalCollisionConfig = DEFAULT_NAVAL_COLLISION_CONFIG) {
    this.config = config;
  }

  step(input: NavalCollisionInput): NavalCollisionResult {
    const { timeS, dtS, previousShips, previousSubmarine, surfacedDraughtM: draughtM } = input;
    const cfg = this.config;
    let submarine = input.submarine;
    let allies = input.allies ?? NO_BOATS;
    const previousAllies = input.previousAllies ?? NO_BOATS;
    const ships = this.#integrateDrift(input.ships, dtS);
    const n = ships.length;

    const total = n + 1 + allies.length;
    this.#index.begin(total);
    for (let i = 0; i < n; i++) {
      const ship = ships[i]!;
      const prev = previousOf(ship, previousShips, i);
      const moved = Math.hypot(
        ship.positionM.x - prev.positionM.x,
        ship.positionM.z - prev.positionM.z,
      );
      this.#index.set(
        i,
        ship.positionM.x,
        ship.positionM.z,
        reachOf(ship) + (moved < TELEPORT_M ? moved : 0),
      );
    }
    const subMoved = Math.hypot(
      submarine.positionM.x - previousSubmarine.positionM.x,
      submarine.positionM.z - previousSubmarine.positionM.z,
    );
    this.#index.set(
      n,
      submarine.positionM.x,
      submarine.positionM.z,
      hullReach(TYPE_VIIC_COLLISION) + Math.min(subMoved, TELEPORT_M),
    );
    for (let k = 0; k < allies.length; k++) {
      const { positionM } = allies[k]!.submarine;
      this.#index.set(
        n + 1 + k,
        positionM.x,
        positionM.z,
        hullReach(TYPE_VIIC_COLLISION) + ALLY_TRAVEL_M,
      );
    }
    this.#index.sort();
    this.candidatePairs = this.#index.pairs(this.#pairs);

    let contacts: CollisionContact[] | null = null;
    let events: CollisionEvent[] | null = null;
    if (this.candidatePairs > 0) {
      this.#active.length = total;
      this.#active.fill(null);
      const bodyAt = (i: number): CollisionBody => {
        let body = this.#active[i];
        if (!body) {
          body =
            i === n
              ? this.#boatBody(TARGET_SUBMARINE_ENTITY_ID, submarine, previousSubmarine, draughtM)
              : i > n
                ? this.#allyBody(allies[i - n - 1]!, previousAllies, draughtM)
                : this.#shipBody(ships[i]!, previousOf(ships[i]!, previousShips, i));
          this.#active[i] = body;
        }
        return body;
      };
      for (let p = 0; p < this.candidatePairs; p++) {
        const a = bodyAt(this.#pairs[p * 2]!);
        const b = bodyAt(this.#pairs[p * 2 + 1]!);
        if (a.invSurge === 0 && b.invSurge === 0) continue;
        const key = `${a.id}|${b.id}`;
        const known = this.#memory.get(key);
        const touching = known !== undefined && timeS - known.lastContactS <= dtS * 1.5;
        if (!this.#sweep(a, b, touching)) continue;
        const crushing =
          known === undefined ||
          timeS - known.lastContactS > cfg.damage.contactMemoryS ||
          timeS - known.lastImpactS < cfg.physics.crushPhaseS;
        resolveContact(a, b, this.#contact, crushing, dtS, cfg.physics, this.#response);
        a.to.set(a.pose);
        b.to.set(b.pose);
        const memory = known ?? newMemory();
        if (!known) this.#memory.set(key, memory);
        const event = this.#report(a, b, memory, timeS, dtS);
        if (event) (events ??= []).push(event);
        (contacts ??= []).push(this.#describe(a, b, memory));
        memory.lastContactS = timeS;
      }
    }

    let nextShips: readonly NavalShipState[] = ships;
    if (contacts) {
      nextShips = ships.map((ship, i) => {
        const body = this.#active[i];
        return body?.touched ? writeShip(ship, body, cfg.physics.maxTiltKickDegPerS) : ship;
      });
      const boat = this.#active[n];
      if (boat?.touched) {
        submarine = writeBoat(submarine, boat, draughtM, cfg.physics.maxTiltKickDegPerS);
      }
    }
    if (contacts && allies.length > 0) {
      allies = allies.map((ally, k) => {
        const body = this.#active[n + 1 + k];
        if (!body?.touched) return ally;
        const tilt = cfg.physics.maxTiltKickDegPerS;
        return { ...ally, submarine: writeBoat(ally.submarine, body, draughtM, tilt) };
      });
    }
    if (events) {
      const struck = [...nextShips];
      for (const event of events) {
        for (const side of [event.a, event.b]) {
          if (side.id === TARGET_SUBMARINE_ENTITY_ID) {
            submarine = applyBoatCollision(submarine, side, timeS, cfg.damage);
            continue;
          }
          const ally = allies.find((a) => a.id === side.id);
          if (ally) {
            const hit = applyBoatCollision(ally.submarine, side, timeS, cfg.damage);
            allies = allies.map((a) => (a === ally ? { ...a, submarine: hit } : a));
            continue;
          }
          const i = struck.findIndex((s) => s.id === side.id);
          if (i >= 0) struck[i] = applyShipCollision(struck[i]!, side, timeS, cfg.damage);
        }
      }
      nextShips = struck;
    }
    this.#forget(timeS);
    this.#retain(events, timeS);
    if (timeS >= this.#nextWarningS) {
      this.#nextWarningS = timeS + cfg.warning.intervalS;
      this.#warning = this.#lookAhead(nextShips, submarine, draughtM, contacts !== null);
    }
    return {
      ships: nextShips,
      submarine,
      allies,
      events: this.#events,
      contacts: contacts ?? NO_COLLISION_CONTACTS,
      warning: this.#warning,
    };
  }

  /** Current volumes of a vessel for the debug view. */
  shapeOf(vessel: NavalShipState | SubmarineState, surfacedDraughtM: number): HullShape {
    const shape = this.#otherShape;
    if ('shipClass' in vessel) {
      shape.setHull(hullOf(vessel));
      writeShipPose(vessel, this.#ahead);
    } else {
      shape.setHull(compileHull(TYPE_VIIC_COLLISION, null));
      writeBoatPose(vessel, surfacedDraughtM, this.#ahead);
    }
    shape.place(this.#ahead);
    return shape;
  }

  #integrateDrift(ships: readonly NavalShipState[], dtS: number): readonly NavalShipState[] {
    let next: NavalShipState[] | null = null;
    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i]!;
      const motion = ship.contactMotion;
      if (!motion) continue;
      next ??= [...ships];
      if (ship.hullMotion?.allResting) {
        next[i] = { ...ship, contactMotion: undefined };
        continue;
      }
      next[i] = {
        ...ship,
        positionM: {
          x: ship.positionM.x + motion.driftX * dtS,
          z: ship.positionM.z + motion.driftZ * dtS,
        },
        headingDeg: normalizeHeadingDeg(ship.headingDeg + motion.yawRateDegPerS * dtS),
        contactMotion: decayContactMotion(
          motion,
          ship.headingDeg,
          SHIP_COLLISION_PROFILES[ship.shipClass],
          dtS,
          this.config.physics,
        ),
      };
    }
    return next ?? ships;
  }

  /**
   * Finds the first contact along the movement of both hulls. Hulls already in contact are
   * tested where they stand, so they keep sliding instead of being held back.
   */
  #sweep(a: CollisionBody, b: CollisionBody, touching: boolean): boolean {
    const cfg = this.config.physics;
    if (touching) {
      a.placeAt(1);
      b.placeAt(1);
      if (
        collideHulls(a.shape, b.shape, this.#contact) &&
        this.#contact.depthM <= cfg.crushDepthM * 2
      ) {
        return true;
      }
    }
    const travel =
      Math.hypot(
        a.to[0]! - a.from[0]! - b.to[0]! + b.from[0]!,
        a.to[1]! - a.from[1]! - b.to[1]! + b.from[1]!,
        a.to[POSE_STRIDE]! - a.from[POSE_STRIDE]! - b.to[POSE_STRIDE]! + b.from[POSE_STRIDE]!,
      ) +
      Math.abs(a.to[2]! - a.from[2]!) * hullReach(a.profile) +
      Math.abs(b.to[2]! - b.from[2]!) * hullReach(b.profile);
    const steps = clamp(Math.ceil(travel / cfg.maxSweepStepM), 1, cfg.maxSweepSteps);
    for (let k = 1; k <= steps; k++) {
      a.placeAt(k / steps);
      b.placeAt(k / steps);
      if (collideHulls(a.shape, b.shape, this.#contact)) return true;
    }
    return false;
  }

  /** Decides whether this contact is a new blow, a scrape worth reporting or neither. */
  #report(
    a: CollisionBody,
    b: CollisionBody,
    memory: PairMemory,
    timeS: number,
    dtS: number,
  ): CollisionEvent | null {
    const cfg = this.config.damage;
    const { closingMps, slipMps, energyJ } = this.#response;
    const fresh = timeS - memory.lastContactS > cfg.contactMemoryS;
    if (fresh) {
      memory.scrapeS = memory.scrapeM = memory.scrapeLoad = 0;
      memory.severity = 'light';
    }
    const blow = fresh
      ? closingMps >= cfg.minImpactSpeedMps
      : closingMps >= cfg.repeatImpactSpeedMps &&
        timeS - memory.lastImpactS >= cfg.repeatImpactCooldownS;
    if (blow) {
      memory.lastImpactS = timeS;
      const energyMJ = energyJ / 1e6;
      const za = this.#zoneOf(a, this.#contact.partA, this.#contact.ny);
      const zb = this.#zoneOf(b, this.#contact.partB, -this.#contact.ny);
      const event = this.#event(
        'impact',
        a,
        za,
        impactLoad(energyMJ, a.profile, za, b.profile, zb),
        b,
        zb,
        impactLoad(energyMJ, b.profile, zb, a.profile, za),
        timeS,
        energyMJ,
      );
      memory.severity = event.severity;
      return event;
    }
    if (slipMps < cfg.scrapeSpeedMps) return null;
    memory.scrapeS += dtS;
    memory.scrapeM += slipMps * dtS;
    if (memory.scrapeS < cfg.scrapeIntervalS) return null;
    const load = Math.min(
      memory.scrapeM * cfg.scrapeLoadPerM,
      cfg.scrapeMaxLoad - memory.scrapeLoad,
    );
    memory.scrapeLoad += Math.max(0, load);
    memory.scrapeS = memory.scrapeM = 0;
    // Rubbing wears the plating of either hull but never opens it: always a light contact.
    const worn = Math.max(0, Math.min(load, cfg.moderateLoad * 0.5));
    return this.#event(
      'scrape',
      a,
      this.#zoneOf(a, this.#contact.partA, this.#contact.ny),
      worn,
      b,
      this.#zoneOf(b, this.#contact.partB, -this.#contact.ny),
      worn,
      timeS,
      0,
    );
  }

  #event(
    kind: CollisionEvent['kind'],
    a: CollisionBody,
    zoneA: CollisionZone,
    loadA: number,
    b: CollisionBody,
    zoneB: CollisionZone,
    loadB: number,
    timeS: number,
    energyMJ: number,
  ): CollisionEvent {
    const c = this.#contact;
    const sideA = this.#side(a, c.partA, zoneA, loadA);
    const sideB = this.#side(b, c.partB, zoneB, loadB);
    return Object.freeze({
      id: this.#nextEventId++,
      timeS,
      kind,
      severity: worstSeverity(sideA.severity, sideB.severity),
      a: sideA,
      b: sideB,
      positionM: Object.freeze({ x: c.x, z: c.z }),
      heightM: c.y,
      closingMps: this.#response.closingMps,
      slipMps: this.#response.slipMps,
      energyMJ,
    });
  }

  #side(body: CollisionBody, part: number, zone: CollisionZone, load: number): CollisionSide {
    const c = this.#contact;
    const piece = body.shape.hull.parts[part]!.piece;
    body.shape.toLocal(piece, c.x, c.y, c.z, this.#local);
    return Object.freeze({
      id: body.id,
      zone,
      localX: this.#local[0]!,
      localY: this.#local[1]!,
      localZ: this.#local[2]!,
      load,
      severity: collisionSeverity(load, this.config.damage),
    });
  }

  /** `outwardY` is the vertical direction in which the blow leaves this hull. */
  #zoneOf(body: CollisionBody, partIndex: number, outwardY: number): CollisionZone {
    const part = body.shape.hull.parts[partIndex]!;
    if (part.zone !== 'hull') return part.zone;
    if (outwardY < CONTACT_ZONE_DOWN) return 'keel';
    const c = this.#contact;
    body.shape.toLocal(part.piece, c.x, c.y, c.z, this.#local);
    const z = this.#local[2]!;
    return z > body.profile.bowZ ? 'bow' : z < body.profile.sternZ ? 'stern' : 'midships';
  }

  #describe(a: CollisionBody, b: CollisionBody, memory: PairMemory): CollisionContact {
    const c = this.#contact;
    return Object.freeze({
      aId: a.id,
      bId: b.id,
      positionM: Object.freeze({ x: c.x, z: c.z }),
      heightM: c.y,
      normalX: c.nx,
      normalY: c.ny,
      normalZ: c.nz,
      depthM: c.depthM,
      slipMps: this.#response.slipMps,
      severity: memory.severity,
    });
  }

  #bodyFor(id: string, profile: CollisionProfile, hull: CompiledHull, massKg: number) {
    let body = this.#bodies.get(id);
    if (!body) {
      body = new CollisionBody(profile, hull);
      this.#bodies.set(id, body);
    }
    body.begin(id, profile, hull, massKg);
    return body;
  }

  #allyBody(ally: Boat, previous: readonly Boat[], draughtM: number): CollisionBody {
    const prev = previous.find((b) => b.id === ally.id) ?? ally;
    return this.#boatBody(ally.id, ally.submarine, prev.submarine, draughtM);
  }

  #boatBody(
    id: string,
    sub: SubmarineState,
    prev: SubmarineState,
    draughtM: number,
  ): CollisionBody {
    const profile = TYPE_VIIC_COLLISION;
    const body = this.#bodyFor(
      id,
      profile,
      compileHull(profile, null),
      profile.displacementT * 1000,
    );
    writeBoatPose(sub, draughtM, body.to);
    writeBoatPose(prev, draughtM, body.from);
    alignStart(body);
    const sinH = Math.sin(body.to[2]!);
    const cosH = Math.cos(body.to[2]!);
    const sway = sub.steering?.swayMps ?? 0;
    body.vx = sinH * sub.speedMps + cosH * sway;
    body.vz = cosH * sub.speedMps - sinH * sway;
    body.vy[0] = -sub.dive.verticalSpeedMps;
    body.invHeave[0] = 1 / (profile.displacementT * 1000 * profile.heaveMassFactor);
    body.yawRate = (sub.steering?.yawRateDegPerS ?? 0) * DEG_TO_RAD;
    body.pitchRate = sub.dive.pitchRateDegPerS * DEG_TO_RAD;
    return body;
  }

  #shipBody(ship: NavalShipState, prev: NavalShipState): CollisionBody {
    const profile = SHIP_COLLISION_PROFILES[ship.shipClass];
    const [lightest, heaviest] = this.config.physics.loadFactorRange;
    const classGrt = getVesselClassConfig(ship.shipClass).tonnageGrt;
    const loadFactor = clamp((ship.tonnageGrt ?? classGrt) / classGrt, lightest, heaviest);
    const motion = ship.hullMotion;
    const massKg = motion?.allResting ? 0 : profile.displacementT * 1000 * loadFactor;
    const body = this.#bodyFor(ship.id, profile, hullOf(ship), massKg);
    writeShipPose(ship, body.to);
    writeShipPose(prev, body.from);
    if (!motion?.fore !== !prev.hullMotion?.fore) body.from.set(body.to);
    alignStart(body);
    body.vx = Math.sin(body.to[2]!) * ship.speedMps + (ship.contactMotion?.driftX ?? 0);
    body.vz = Math.cos(body.to[2]!) * ship.speedMps + (ship.contactMotion?.driftZ ?? 0);
    body.yawRate =
      ((steered(ship) ? (ship.yawRateDegPerS ?? 0) : 0) +
        (ship.contactMotion?.yawRateDegPerS ?? 0)) *
      DEG_TO_RAD;
    // An intact ship rides on its buoyancy: a boat cannot lift it. A sinking hull can be held up.
    if (motion && massKg > 0) {
      const pieces = motion.fore ? 2 : 1;
      const inv = pieces / (massKg * profile.heaveMassFactor);
      body.vy[0] = -motion.aft.sinkRateMps;
      body.invHeave[0] = motion.aft.resting ? 0 : inv;
      if (motion.fore) {
        body.vy[1] = -motion.fore.sinkRateMps;
        body.invHeave[1] = motion.fore.resting ? 0 : inv;
      }
    }
    return body;
  }

  #forget(timeS: number): void {
    for (const [key, memory] of this.#memory) {
      if (timeS - memory.lastContactS > this.config.damage.contactMemoryS) this.#memory.delete(key);
    }
  }

  #retain(added: readonly CollisionEvent[] | null, timeS: number): void {
    const stale = this.#events[0] && timeS - this.#events[0].timeS > this.config.eventRetentionS;
    if (!added && !stale) return;
    const kept = this.#events.filter((e) => timeS - e.timeS <= this.config.eventRetentionS);
    this.#events = Object.freeze(added ? [...kept, ...added] : kept);
  }

  /** Projects the boat and nearby ships along their present courses, in three dimensions. */
  #lookAhead(
    ships: readonly NavalShipState[],
    sub: SubmarineState,
    draughtM: number,
    touching: boolean,
  ): CollisionWarning | null {
    if (touching || sub.pressure?.imploded) return null;
    const { horizonS, sampleS } = this.config.warning;
    const ownReach = hullReach(TYPE_VIIC_COLLISION) + Math.abs(sub.speedMps) * horizonS;
    const found = this.#index.query(
      sub.positionM.x,
      sub.positionM.z,
      ownReach + 20 * horizonS,
      this.#near,
    );
    let warning: CollisionWarning | null = null;
    for (let k = 0; k < found; k++) {
      const ship = ships[this.#near[k]!];
      if (!ship || ship.hullMotion?.allResting) continue;
      const range = Math.hypot(
        ship.positionM.x - sub.positionM.x,
        ship.positionM.z - sub.positionM.z,
      );
      if (range > ownReach + reachOf(ship) + ship.speedMps * horizonS) continue;
      this.#otherShape.setHull(hullOf(ship));
      const until = warning ? warning.timeToContactS - sampleS : horizonS;
      for (let t = sampleS; t <= until; t += sampleS) {
        projectBoat(sub, draughtM, t, this.#ahead);
        this.#ownShape.place(this.#ahead);
        writeShipPose(ship, this.#ahead);
        this.#ahead[0]! += Math.sin(this.#ahead[2]!) * ship.speedMps * t;
        this.#ahead[1]! += Math.cos(this.#ahead[2]!) * ship.speedMps * t;
        this.#otherShape.place(this.#ahead);
        if (!collideHulls(this.#ownShape, this.#otherShape, this.#contact)) continue;
        warning = Object.freeze({ shipId: ship.id, timeToContactS: t });
        break;
      }
    }
    return warning;
  }
}

function newMemory(): PairMemory {
  return {
    lastContactS: -Infinity,
    lastImpactS: -Infinity,
    scrapeS: 0,
    scrapeM: 0,
    scrapeLoad: 0,
    severity: 'light',
  };
}

function steered(ship: NavalShipState): boolean {
  return ship.ai !== undefined && ship.damageState !== 'sunk' && ship.ai.state !== 'DESTROYED';
}

/** Same vessel on the previous tick, or itself when it has just appeared. */
function previousOf(
  ship: NavalShipState,
  previous: readonly NavalShipState[],
  i: number,
): NavalShipState {
  const same = previous[i]?.id === ship.id ? previous[i] : previous.find((s) => s.id === ship.id);
  return same && (same.spawnGeneration ?? 0) === (ship.spawnGeneration ?? 0) ? same : ship;
}

function hullReach(profile: CollisionProfile): number {
  const s = profile.stations;
  return Math.max(-s[0]!.z, s[s.length - 1]!.z) + 2;
}

function reachOf(ship: NavalShipState): number {
  const motion = ship.hullMotion;
  const spread = motion
    ? Math.max(Math.abs(motion.aft.zShift), Math.abs(motion.fore?.zShift ?? 0))
    : 0;
  return hullReach(SHIP_COLLISION_PROFILES[ship.shipClass]) + spread;
}

function hullOf(ship: NavalShipState): CompiledHull {
  const layout = getVesselClassConfig(ship.shipClass).structure;
  const motion = ship.hullMotion;
  return compileHull(
    SHIP_COLLISION_PROFILES[ship.shipClass],
    layout && motion?.fore ? jointZ(layout, motion.brokenJoint) : null,
  );
}

function writePiece(
  body: HullMotionState['aft'],
  roll: number,
  pitch: number,
  out: Float64Array,
  piece: number,
): void {
  const at = POSE_STRIDE + piece * PIECE_STRIDE;
  out[at] = body.sinkM;
  out[at + 1] = body.pitchRad + pitch;
  out[at + 2] = body.rollRad + roll;
  out[at + 3] = body.pivotZ;
  out[at + 4] = body.zShift;
  out[at + 5] = body.yawRad;
}

/** Mean-waterline pose: swell moves both hulls of a contact alike and is left out. */
function writeShipPose(ship: NavalShipState, out: Float64Array): void {
  out.fill(0);
  out[0] = ship.positionM.x;
  out[1] = ship.positionM.z;
  out[2] = ship.headingDeg * DEG_TO_RAD;
  const roll = ((ship.turnHeelDeg ?? 0) + (ship.contactMotion?.rollDeg ?? 0)) * DEG_TO_RAD;
  const pitch = (ship.contactMotion?.pitchDeg ?? 0) * DEG_TO_RAD;
  const motion = ship.hullMotion;
  if (motion) {
    writePiece(motion.aft, roll, pitch, out, 0);
    if (motion.fore) writePiece(motion.fore, roll, pitch, out, 1);
    return;
  }
  out[POSE_STRIDE] = ship.damageSinkM;
  out[POSE_STRIDE + 1] = pitch + (ship.damageTrimDeg ?? 0) * DEG_TO_RAD;
  out[POSE_STRIDE + 2] = roll + ship.damageListDeg * DEG_TO_RAD;
}

function writeBoatPose(sub: SubmarineState, draughtM: number, out: Float64Array): void {
  out.fill(0);
  out[0] = sub.positionM.x;
  out[1] = sub.positionM.z;
  out[2] = sub.headingDeg * DEG_TO_RAD;
  out[POSE_STRIDE] = sub.depthM - draughtM;
  out[POSE_STRIDE + 1] = sub.dive.pitchDeg * DEG_TO_RAD;
  out[POSE_STRIDE + 2] = sub.dive.rollDeg * DEG_TO_RAD;
}

/** Boat after `t` seconds on its present course, stopping its climb or dive at the ordered depth. */
function projectBoat(sub: SubmarineState, draughtM: number, t: number, out: Float64Array): void {
  writeBoatPose(sub, draughtM, out);
  const yaw = (sub.steering?.yawRateDegPerS ?? 0) * DEG_TO_RAD;
  const mid = out[2]! + (yaw * t) / 2;
  out[0]! += Math.sin(mid) * sub.speedMps * t;
  out[1]! += Math.cos(mid) * sub.speedMps * t;
  out[2]! += yaw * t;
  const w = sub.dive.verticalSpeedMps;
  const goal = Math.max(sub.targetDepthM, draughtM);
  const depth = sub.depthM + w * t;
  const bounded =
    w > 0
      ? Math.min(depth, Math.max(goal, sub.depthM))
      : Math.max(depth, Math.min(goal, sub.depthM));
  out[POSE_STRIDE] = bounded - draughtM;
}

/** Makes the start of the sweep continuous with its end (compass wrap, debug teleports). */
function alignStart(body: CollisionBody): void {
  const { from, to } = body;
  if (Math.hypot(to[0]! - from[0]!, to[1]! - from[1]!) > TELEPORT_M) {
    from.set(to);
    return;
  }
  from[2] =
    to[2]! - shortestHeadingDeltaDeg(from[2]! * RAD_TO_DEG, to[2]! * RAD_TO_DEG) * DEG_TO_RAD;
}

/** Adds a contact kick to a tilt rate without letting contacts spin it up beyond `limit`. */
function kicked(rateDegPerS: number, kickRadPerS: number, limit: number): number {
  const bound = Math.max(limit, Math.abs(rateDegPerS));
  return clamp(rateDegPerS + kickRadPerS * RAD_TO_DEG, -bound, bound);
}

function writeShip(ship: NavalShipState, body: CollisionBody, tiltLimit: number): NavalShipState {
  const headingDeg = normalizeHeadingDeg(body.to[2]! * RAD_TO_DEG);
  const sinH = Math.sin(body.to[2]!);
  const cosH = Math.cos(body.to[2]!);
  const old = ship.contactMotion ?? NO_CONTACT_MOTION;
  // The ship's own way only drops in a contact; what the other hull adds is drift.
  const surge = body.vx * sinH + body.vz * cosH;
  const speedMps = clamp(surge, 0, ship.speedMps);
  const yawRateDegPerS = body.yawRate * RAD_TO_DEG;
  const helm = steered(ship);
  const motion = ship.hullMotion;
  return {
    ...ship,
    positionM: { x: body.to[0]!, z: body.to[1]! },
    headingDeg,
    speedMps,
    ...(helm ? { yawRateDegPerS: yawRateDegPerS - old.yawRateDegPerS } : {}),
    contactMotion: {
      driftX: body.vx - sinH * speedMps,
      driftZ: body.vz - cosH * speedMps,
      yawRateDegPerS: helm ? old.yawRateDegPerS : yawRateDegPerS,
      rollDeg: old.rollDeg,
      rollRateDegPerS: kicked(old.rollRateDegPerS, body.rollKick, tiltLimit),
      pitchDeg: old.pitchDeg,
      pitchRateDegPerS: kicked(old.pitchRateDegPerS, body.pitchKick, tiltLimit),
    },
    ...(motion && !motion.allResting
      ? {
          hullMotion: {
            ...motion,
            aft: {
              ...motion.aft,
              sinkM: body.to[POSE_STRIDE]!,
              sinkRateMps: -body.vy[0]!,
            },
            fore: motion.fore
              ? {
                  ...motion.fore,
                  sinkM: body.to[POSE_STRIDE + PIECE_STRIDE]!,
                  sinkRateMps: -body.vy[1]!,
                }
              : null,
          },
        }
      : {}),
  };
}

function writeBoat(
  sub: SubmarineState,
  body: CollisionBody,
  draughtM: number,
  tiltLimit: number,
): SubmarineState {
  const sinH = Math.sin(body.to[2]!);
  const cosH = Math.cos(body.to[2]!);
  const depthM = Math.max(0, body.to[POSE_STRIDE]! + draughtM);
  return {
    ...sub,
    positionM: { x: body.to[0]!, z: body.to[1]! },
    headingDeg: normalizeHeadingDeg(body.to[2]! * RAD_TO_DEG),
    // The seabed under a grounded boat gives no way.
    depthM: sub.seabedContact?.grounded ? Math.min(depthM, sub.depthM) : depthM,
    speedMps: body.vx * sinH + body.vz * cosH,
    steering: {
      ...(sub.steering ?? STEERING_AT_REST),
      swayMps: body.vx * cosH - body.vz * sinH,
      yawRateDegPerS: body.yawRate * RAD_TO_DEG,
    },
    dive: {
      ...sub.dive,
      verticalSpeedMps: -body.vy[0]!,
      pitchRateDegPerS: kicked(
        sub.dive.pitchRateDegPerS,
        body.pitchRate - sub.dive.pitchRateDegPerS * DEG_TO_RAD,
        tiltLimit,
      ),
      rollRateDegPerS: kicked(sub.dive.rollRateDegPerS, body.rollKick, tiltLimit),
    },
  };
}
