import type { Flight } from './aviationTypes.ts';
import { AIR } from './aviationConfig.ts';
import { range, visibility } from './aviationSensors.ts';
import type { BathymetryConfig } from './bathymetry.ts';
import { applyBoatHarm, stepBoatArmament, type Boat, type BoatHarm } from './boats.ts';
import type { SubmarineConfig } from './config.ts';
import type { DepthChargeEvent } from './depthCharges.ts';
import { RAD_TO_DEG, shortestHeadingDeltaDeg } from './math.ts';
import type { ArtilleryEvent } from './navalArtillery.ts';
import type { CollisionEvent } from './navalCollisions.ts';
import type { AsdicPingEvent } from './navalDetection.ts';
import { applyHelmCommand, sanitizeState, stepSubmarine } from './navigation.ts';
import type { SubmarineLossCause } from './pressure.ts';
import { createLaunchedTorpedo, evaluateTorpedoLaunch } from './torpedoes.ts';
import type { ImpactEvent, NavalShipState, SubmarineState, TorpedoState, Vec2 } from './types.ts';
import type { VesselPerceptionConfig } from './vesselPerception.ts';
import { Captain, type Alarm } from './packCaptain.ts';
import { PACK, PACK_RADIO, PACK_ROSTER, type PackBoatId } from './packConfig.ts';
import { WolfpackCoordinator } from './wolfpackCoordinator.ts';
import { PackRandom } from './packRandom.ts';
import type { ConvoyFix, PackBoatState, PackCondition, WolfpackState } from './packTypes.ts';

export interface WolfpackSetup {
  readonly boats: readonly { readonly id: PackBoatId; readonly submarine: SubmarineState }[];
  /** Convoy estimate in the operation order. */
  readonly briefing: ConvoyFix;
  /** Radius within which each boat's starting position varies from run to run. */
  readonly scatterM: number;
}

/** The world as it stood at the end of the previous tick. */
export interface PackWorld {
  readonly player: SubmarineState;
  readonly ships: readonly NavalShipState[];
  readonly impacts: readonly ImpactEvent[];
  readonly artilleryEvents: readonly ArtilleryEvent[];
  readonly depthChargeEvents: readonly DepthChargeEvent[];
  readonly collisionEvents: readonly CollisionEvent[];
  readonly asdicPings: readonly AsdicPingEvent[];
  readonly flights: readonly Flight[];
  readonly perception: VesselPerceptionConfig;
}

interface Unit {
  state: PackBoatState;
  readonly captain: Captain;
  readonly struck: Set<string>;
  lostAtS: number;
  nextReportS: number;
  warnedDamage: boolean;
}

const LOUD_HIT_M = 4200;

/**
 * The allied boats of a pack mission: hulls, crews and radio net. Each boat runs the player's
 * own submarine physics, tubes and damage. `Simulation` feeds it the previous tick, lands enemy
 * weapons on it and collects the torpedoes it fires.
 */
export class Wolfpack {
  readonly #config: SubmarineConfig;
  readonly #bathymetry: BathymetryConfig;
  readonly #units: Unit[] = [];
  readonly #net: WolfpackCoordinator;
  readonly #random: PackRandom;
  #seenImpactId = 0;
  #seenShellId = 0;
  #seenChargeId = 0;
  #seenPingId = 0;
  #seenCollisionId = 0;
  #launched = 0;
  #hits = 0;
  #sunk = 0;
  #grt = 0;
  #lost = 0;
  #state: WolfpackState;

  constructor(
    setup: WolfpackSetup,
    config: SubmarineConfig,
    bathymetry: BathymetryConfig,
    seed: number,
  ) {
    this.#config = config;
    this.#bathymetry = bathymetry;
    this.#random = new PackRandom(seed);
    for (const [index, { id, submarine }] of setup.boats.entries()) {
      const { name, temperament } = PACK_ROSTER[id];
      const positionM = {
        x: submarine.positionM.x + this.#random.signed() * setup.scatterM,
        z: submarine.positionM.z + this.#random.signed() * setup.scatterM,
      };
      const hull = sanitizeState(
        { ...submarine, positionM },
        config,
        bathymetry,
        (seed + index * 977) | 0,
      );
      this.#units.push({
        state: {
          id,
          name,
          submarine: hull,
          mode: 'patrol',
          alert: 0,
          targetId: null,
          contactCount: 0,
          condition: 'operational',
        },
        captain: new Captain(id, index, temperament, config, seed),
        struck: new Set(),
        lostAtS: Infinity,
        nextReportS: this.#random.between(PACK_RADIO.positionReportS),
        warnedDamage: false,
      });
    }
    const boats = this.#boats();
    this.#net = new WolfpackCoordinator(boats, setup.briefing, seed ^ 0x51ed27);
    this.#state = { boats, known: this.#net.known, received: [], tally: this.#tally() };
  }

  /** Hulls as they stand in the middle of a tick. */
  get boats(): readonly PackBoatState[] {
    return this.#boats();
  }

  get state(): WolfpackState {
    return this.#state;
  }

  /** Headquarters repeats convoy reports to the whole pack, not only to the player. */
  hearConvoyReport({ positionM, courseDeg, speedMps, timeS: at }: ConvoyFix, timeS: number): void {
    this.#net.broadcastFix({ positionM, courseDeg, speedMps, timeS: at }, timeS);
  }

  /** Commands, moves and arms every boat. Returns the torpedoes that left their tubes. */
  step(world: PackWorld, timeS: number, dtS: number, nextTorpedoId: () => number): TorpedoState[] {
    this.#raiseAlarms(world, timeS, dtS);
    this.#creditImpacts(world, timeS);
    const launched: TorpedoState[] = [];
    for (let i = 0; i < this.#units.length; i++) {
      const unit = this.#units[i]!;
      let boat = unit.state.submarine;
      if (!boat.pressure?.imploded) {
        boat = this.#command(unit, world, timeS, dtS, nextTorpedoId, launched);
      }
      boat = stepSubmarine(boat, this.#config, dtS, timeS, this.#bathymetry);
      if (!boat.pressure?.imploded) {
        boat = stepBoatArmament(boat, this.#config, dtS, timeS, 1).submarine;
      }
      unit.state = { ...unit.state, submarine: boat };
    }
    return launched;
  }

  /** Takes back hulls moved or damaged by another system. */
  adopt(boats: readonly Boat[]): void {
    for (const { id, submarine } of boats) {
      const unit = this.#units.find((u) => u.state.id === id);
      if (unit && unit.state.submarine !== submarine) unit.state = { ...unit.state, submarine };
    }
  }

  suffer(
    harm: ReadonlyMap<string, BoatHarm>,
    cause: SubmarineLossCause,
    timeS: number,
    blastResponse?: Parameters<typeof applyBoatHarm>[4],
  ): void {
    for (const unit of this.#units) {
      const taken = harm.get(unit.state.id);
      if (!taken) continue;
      const submarine = applyBoatHarm(unit.state.submarine, taken, cause, timeS, blastResponse);
      if (submarine !== unit.state.submarine) unit.state = { ...unit.state, submarine };
    }
  }

  /** Settles conditions, runs the radio net and closes the tick. */
  settle(player: SubmarineState, timeS: number, dtS: number): WolfpackState {
    for (let i = 0; i < this.#units.length; i++) {
      const unit = this.#units[i]!;
      const condition = this.#conditionOf(unit, player, timeS);
      const { captain, state } = unit;
      unit.state = {
        ...state,
        condition,
        mode: captain.mode,
        alert: captain.alert,
        targetId: captain.targetId,
        contactCount: captain.plot.ships.size,
      };
      if (condition === 'lost' && unit.lostAtS === Infinity) {
        unit.lostAtS = timeS;
        this.#lost++;
      }
    }
    const received = this.#net.step(this.#boats(), player, timeS, dtS);
    for (let i = this.#units.length - 1; i >= 0; i--) {
      if (this.#released(this.#units[i]!, timeS)) this.#units.splice(i, 1);
    }
    this.#state = {
      boats: this.#boats(),
      known: this.#net.known,
      received,
      tally: this.#tally(),
    };
    return this.#state;
  }

  #boats(): PackBoatState[] {
    return this.#units.map((unit) => unit.state);
  }

  #tally() {
    return {
      launched: this.#launched,
      hits: this.#hits,
      sunk: this.#sunk,
      grt: this.#grt,
      lost: this.#lost,
    };
  }

  #command(
    unit: Unit,
    world: PackWorld,
    timeS: number,
    dtS: number,
    nextTorpedoId: () => number,
    launched: TorpedoState[],
  ): SubmarineState {
    const { captain, state } = unit;
    const { id } = state;
    const friends = [world.player];
    for (const other of this.#units) {
      if (other !== unit && other.state.condition !== 'lost') friends.push(other.state.submarine);
    }
    const { orders, signals } = captain.command({
      boat: state.submarine,
      condition: state.condition,
      ships: world.ships,
      perception: world.perception,
      advice: this.#net.adviceFor(id),
      friends,
      timeS,
      dtS,
    });
    let boat = state.submarine;
    for (const order of orders) {
      if (order.type !== 'launchTorpedo') {
        boat = applyHelmCommand(boat, order, this.#config);
        continue;
      }
      if (!evaluateTorpedoLaunch(boat, this.#config, 'bow').allowed) continue;
      const shot = createLaunchedTorpedo(nextTorpedoId(), boat, this.#config, 'bow', id);
      boat = shot.submarine;
      launched.push(shot.torpedo);
      this.#launched++;
    }
    for (const signal of signals) this.#net.signal(id, signal, timeS);
    if (state.condition === 'damaged' && !unit.warnedDamage) {
      unit.warnedDamage = true;
      this.#net.signal(id, { kind: 'damaged' }, timeS);
    }
    if (timeS >= unit.nextReportS) {
      unit.nextReportS = timeS + this.#random.between(PACK_RADIO.positionReportS);
      this.#net.signal(id, { kind: 'position' }, timeS);
    }
    return boat;
  }

  /** Turns the last tick's noises and sights into alarms for the crews within reach of them. */
  #raiseAlarms(world: PackWorld, timeS: number, dtS: number): void {
    for (const ev of world.artilleryEvents) {
      if (ev.id <= this.#seenShellId) continue;
      this.#seenShellId = ev.id;
      if (ev.kind !== 'waterImpact' && ev.kind !== 'submarineHit') continue;
      for (const { captain, state } of this.#units) {
        const boat = state.submarine;
        const alongside =
          ev.targetId === state.id ||
          (boat.depthM < 12 && gap(ev.positionM, boat.positionM) < PACK.shellAlarmM);
        if (alongside)
          this.#alarm(captain, boat, { kind: 'shell', positionM: ev.positionM }, timeS);
      }
    }
    for (const ev of world.depthChargeEvents) {
      if (ev.id <= this.#seenChargeId) continue;
      this.#seenChargeId = ev.id;
      if (ev.kind === 'detonation')
        this.#alarmNear({ kind: 'blast', positionM: ev.positionM }, PACK.blastAudibleM, timeS);
    }
    for (const ev of world.asdicPings) {
      if (ev.id <= this.#seenPingId) continue;
      this.#seenPingId = ev.id;
      this.#alarmNear({ kind: 'ping', positionM: ev.positionM }, PACK.pingAudibleM, timeS, 8);
    }
    for (const ev of world.collisionEvents) {
      if (ev.id <= this.#seenCollisionId) continue;
      this.#seenCollisionId = ev.id;
      for (const { captain, state } of this.#units) {
        if (ev.a.id === state.id || ev.b.id === state.id)
          this.#alarm(
            captain,
            state.submarine,
            { kind: 'collision', positionM: ev.positionM },
            timeS,
          );
      }
    }
    // Lookouts sweep the sky about once a second.
    if (Math.floor(timeS) === Math.floor(timeS - dtS)) return;
    const reach = AIR.lookoutM * visibility({ perception: world.perception });
    for (const flight of world.flights) {
      if (flight.model === 'condor' || flight.health <= 0) continue;
      for (const { captain, state } of this.#units) {
        const boat = state.submarine;
        if (boat.dive.phase !== 'surfaced') continue;
        const away = range(flight, boat.positionM);
        if (away > reach) continue;
        const bearing =
          Math.atan2(boat.positionM.x - flight.x, boat.positionM.z - flight.z) * RAD_TO_DEG;
        const aim = Math.abs(shortestHeadingDeltaDeg(flight.headingDeg, bearing));
        if (aim > PACK.aircraftAimDeg && away > PACK.aircraftNearM) continue;
        this.#alarm(
          captain,
          boat,
          { kind: 'aircraft', positionM: { x: flight.x, z: flight.z } },
          timeS,
        );
        this.#net.signal(state.id, { kind: 'aircraft' }, timeS);
      }
    }
  }

  #alarmNear(alarm: Alarm, withinM: number, timeS: number, minDepthM = 0): void {
    for (const { captain, state } of this.#units) {
      const boat = state.submarine;
      if (boat.depthM < minDepthM || gap(alarm.positionM, boat.positionM) > withinM) continue;
      this.#alarm(captain, boat, alarm, timeS);
    }
  }

  #alarm(captain: Captain, boat: SubmarineState, alarm: Alarm, timeS: number): void {
    if (!boat.pressure?.imploded) captain.raise(alarm, { boat, timeS });
  }

  /** A crew reports its hits when it can see or hear them, and sinkings when the ship goes. */
  #creditImpacts(world: PackWorld, timeS: number): void {
    for (const impact of world.impacts) {
      if (impact.id <= this.#seenImpactId) continue;
      this.#seenImpactId = impact.id;
      const unit = this.#units.find((u) => u.state.id === impact.ownerId);
      if (!unit) continue;
      this.#hits++;
      unit.struck.add(impact.targetId);
      if (gap(impact.positionM, unit.state.submarine.positionM) < LOUD_HIT_M)
        this.#net.signal(unit.state.id, { kind: 'hit' }, timeS);
    }
    for (const unit of this.#units) {
      for (const shipId of unit.struck) {
        const ship = world.ships.find((s) => s.id === shipId);
        if (ship && ship.damageState !== 'sunk') continue;
        unit.struck.delete(shipId);
        if (!ship) continue;
        // Two boats may have hit her: the first one to see her go takes the credit.
        for (const other of this.#units) other.struck.delete(shipId);
        this.#sunk++;
        this.#grt += ship.tonnageGrt ?? 0;
        if (
          !unit.state.submarine.pressure?.imploded &&
          gap(ship.positionM, unit.state.submarine.positionM) < LOUD_HIT_M
        )
          this.#net.signal(unit.state.id, { kind: 'sunk' }, timeS);
      }
    }
  }

  #conditionOf({ state, captain }: Unit, player: SubmarineState, timeS: number): PackCondition {
    const { submarine: boat, condition } = state;
    const pressure = boat.pressure;
    if (condition === 'lost' || pressure?.imploded) return 'lost';
    if (condition === 'withdrawn') return condition;
    if (captain.mode === 'retreat' && timeS - captain.modeSinceS > 240) {
      const fix = captain.plot.fix ?? this.#net.adviceFor(state.id).fix;
      if (
        gap(boat.positionM, player.positionM) > PACK.withdrawnRangeM &&
        (!fix || gap(boat.positionM, fix.positionM) > PACK.withdrawnRangeM)
      )
        return 'withdrawn';
    }
    const hull = pressure?.hullIntegrity ?? 1;
    if (hull <= PACK.retreatHull[0] || (pressure?.flooding ?? 0) >= PACK.retreatFlooding)
      return 'critical';
    return hull < PACK.damagedHull || condition === 'damaged' ? 'damaged' : 'operational';
  }

  /** Wrecks on the bottom and boats over the horizon leave the simulation for good. */
  #released({ state, lostAtS }: Unit, timeS: number): boolean {
    if (state.condition === 'withdrawn') return true;
    if (state.condition !== 'lost') return false;
    // The net still has to notice the silence.
    const deep =
      state.submarine.depthM > PACK.wreckReleaseDepthM ||
      Boolean(state.submarine.seabedContact?.grounded);
    return timeS - lostAtS > PACK.wreckReleaseS || (deep && timeS - lostAtS > 60);
  }
}

function gap(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
