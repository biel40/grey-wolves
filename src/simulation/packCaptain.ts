import type { SubmarineConfig } from './config.ts';
import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  normalizeHeadingDeg,
  shortestHeadingDeltaDeg,
} from './math.ts';
import { effectiveSafeDepthM } from './pressure.ts';
import { areTorpedoTubesOperational } from './submarineDamage.ts';
import { canLaunchTorpedo } from './torpedoes.ts';
import type { Command, NavalShipState, SubmarineState, Vec2 } from './types.ts';
import type { VesselPerceptionConfig } from './vesselPerception.ts';
import { PACK, type PackBoatId, type Temperament } from './packConfig.ts';
import { claimed, type Advice } from './wolfpackCoordinator.ts';
import { Plot, convoyAt, deadReckon, type PlottedShip } from './packPlot.ts';
import { PackRandom, lerp } from './packRandom.ts';
import type { PackCondition, PackMode, RadioMessage } from './packTypes.ts';

/** Something the crew noticed: a sound, a splash alongside, a silhouette in the sky. */
export interface Alarm {
  readonly kind: 'ping' | 'shell' | 'blast' | 'aircraft' | 'collision';
  readonly positionM: Vec2;
}

/** What a commander is given at each look around. Nothing here is hidden enemy knowledge. */
export interface Watch {
  readonly boat: SubmarineState;
  readonly condition: PackCondition;
  readonly ships: readonly NavalShipState[];
  readonly perception: VesselPerceptionConfig | undefined;
  readonly advice: Readonly<Advice>;
  /** Friendly boats, the player's included, for keeping clear and holding fire. */
  readonly friends: readonly SubmarineState[];
  readonly timeS: number;
  readonly dtS: number;
}

type Signal = Pick<RadioMessage, 'kind' | 'fix' | 'targetId'>;

const at = (from: Vec2, courseDeg: number, distanceM: number): Vec2 => ({
  x: from.x + Math.sin(courseDeg * DEG_TO_RAD) * distanceM,
  z: from.z + Math.cos(courseDeg * DEG_TO_RAD) * distanceM,
});
const bearing = (from: Vec2, to: Vec2): number =>
  normalizeHeadingDeg(Math.atan2(to.x - from.x, to.z - from.z) * RAD_TO_DEG);
const distance = (a: Vec2, b: Vec2): number => Math.hypot(b.x - a.x, b.z - a.z);

/**
 * The commander of one allied boat. Weighs six courses of action every couple of seconds from
 * its own plot, what it has heard and the state of the boat, then gives the same helm orders
 * the player can give. Physics, tubes and reloads treat both alike.
 */
export class Captain {
  readonly plot: Plot;
  readonly #random: PackRandom;
  readonly #temper: Temperament;
  readonly #index: number;
  readonly #config: SubmarineConfig;
  readonly #orders: Command[] = [];
  readonly #signals: Signal[] = [];
  readonly #heardFrom = new Map<string, { positionM: Vec2; timeS: number }>();

  mode: PackMode = 'patrol';
  modeSinceS = 0;
  alert = 0;
  targetId: string | null = null;

  #nextScanS: number;
  #nextHelmS = 0;
  #nextDecisionS = 0;
  #threatAt: Vec2 | null = null;
  #lastThreatS = -Infinity;
  #fromAir = false;
  #brave = false;
  #braveUntilS = -Infinity;
  #blastS = -Infinity;
  #shock = 0;
  /** Nearest escort on the plot. */
  #escortM = Infinity;
  #reachedStationS = Infinity;
  #searchTurnDeg = 0;
  #sideSign = 1;
  #salvo = 0;
  #fired = 0;
  #salvoErrorDeg = 0;
  #pauseUntilS = 0;
  #evadeCourseDeg = 0;
  #evadeLegEndsS = 0;
  #evadeDepthM = 100;
  #hadConvoy = false;
  #dodgeDeg = 0;
  #aimCourseDeg = 0;
  #aimCreep = 0;

  constructor(
    id: PackBoatId,
    index: number,
    temperament: Temperament,
    config: SubmarineConfig,
    seed: number,
  ) {
    this.#random = new PackRandom(seed + index * 7919 + id.length);
    this.plot = new Plot(this.#random);
    this.#temper = temperament;
    this.#index = index;
    this.#config = config;
    this.#nextScanS = (index / 4) * PACK.scanS;
  }

  /** Noises and sights reach the commander at once, whatever the watch cycle. */
  raise(alarm: Alarm, watch: Pick<Watch, 'boat' | 'timeS'>): void {
    const { timeS, boat } = watch;
    const near = distance(alarm.positionM, boat.positionM);
    let level = 0;
    if (alarm.kind === 'shell') level = 0.96;
    else if (alarm.kind === 'aircraft') {
      // Some commanders trust the dark and stay up unless it comes straight over them.
      if (timeS > this.#braveUntilS) {
        this.#brave = this.#random.next() > 0.25 + 0.75 * this.#temper.caution;
        this.#braveUntilS = timeS + PACK.braveS;
      }
      level = this.#brave && near > PACK.aircraftNearM ? 0.34 : 0.92;
    } else if (alarm.kind === 'collision') level = 0.6;
    else if (alarm.kind === 'blast') {
      if (near < PACK.blastAlarmM) {
        this.#blastS = timeS;
        level = 0.9;
      } else level = 0.35;
    } else level = 0.18 + 0.62 * clamp(1 - near / PACK.pingAudibleM, 0, 1) ** 1.6;
    if (alarm.kind === 'ping' || alarm.kind === 'aircraft') {
      this.#heardFrom.set(alarm.kind, { positionM: alarm.positionM, timeS });
    }
    if (alarm.kind === 'ping' ? near < PACK.pingAlarmM : level >= 0.5) {
      this.#lastThreatS = timeS;
      this.#fromAir = alarm.kind === 'aircraft';
      if (alarm.kind !== 'blast' && alarm.kind !== 'shell') this.#threatAt = alarm.positionM;
    }
    if (level > this.alert + 0.2) this.#nextDecisionS = timeS;
    this.#shock = Math.max(this.#shock, level);
    this.alert = Math.max(this.alert, level);
  }

  /** Runs the watch. Orders and signals stay valid until the next call. */
  command(watch: Watch): { orders: readonly Command[]; signals: readonly Signal[] } {
    this.#orders.length = 0;
    this.#signals.length = 0;
    const { timeS, dtS, boat } = watch;
    if (timeS >= this.#nextScanS) {
      this.#nextScanS = timeS + PACK.scanS;
      this.plot.scan(
        boat,
        watch.ships,
        watch.perception,
        this.#config,
        timeS,
        Math.max(dtS, PACK.scanS),
      );
      this.#assess(watch);
      this.#reportConvoy(watch);
    }
    if (timeS >= this.#nextDecisionS) {
      this.#nextDecisionS = timeS + PACK.decisionS + this.#random.next() * PACK.decisionJitterS;
      this.#decide(watch);
    }
    if (timeS >= this.#nextHelmS) {
      this.#nextHelmS = timeS + (this.mode === 'attack' ? dtS : PACK.helmS);
      this.#steer(watch);
    }
    return { orders: this.#orders, signals: this.#signals };
  }

  #signal(signal: Signal): void {
    this.#signals.push(signal);
  }

  // --- judgement ---------------------------------------------------------------------------

  /** Reads the danger off the plot: escorts by range and by whether they are pointing here. */
  #assess({ boat, timeS }: Watch): void {
    const submerged = boat.depthM > this.#config.periscopeDepthMinM;
    const alarmM = submerged ? PACK.escortAlarmSubmergedM : PACK.escortAlarmSurfacedM;
    let level = this.#shock;
    this.#shock *= Math.exp(-PACK.scanS / 9);
    this.#escortM = Infinity;
    for (const ship of this.plot.ships.values()) {
      if (ship.merchant || ship.foundering || timeS - ship.timeS > 15) continue;
      const here = deadReckon(ship, timeS);
      const range = distance(here, boat.positionM);
      this.#escortM = Math.min(this.#escortM, range);
      if (range > alarmM) continue;
      const aim = Math.cos(
        shortestHeadingDeltaDeg(ship.courseDeg, bearing(here, boat.positionM)) * DEG_TO_RAD,
      );
      const danger = clamp((1.25 - range / alarmM) * (0.42 + 0.58 * Math.max(0, aim)), 0, 1);
      if (danger < 0.2) continue;
      if (danger >= level) this.#threatAt = here;
      level = Math.max(level, danger);
      if (danger < PACK.composure) continue;
      this.#lastThreatS = timeS;
      this.#fromAir = false;
    }
    for (const [kind, { timeS: heardS }] of this.#heardFrom) {
      if (timeS - heardS > PACK.pingMemoryS) this.#heardFrom.delete(kind);
    }
    this.alert = Math.max(level, this.alert * Math.exp(-PACK.scanS / PACK.alertDecayS));
  }

  #reportConvoy({ timeS }: Watch): void {
    const seenAgo = timeS - this.plot.convoySeenAtS;
    if (seenAgo < 2 && !this.#hadConvoy) {
      this.#hadConvoy = true;
      this.#signal({ kind: 'contact', fix: this.plot.fix! });
    } else if (seenAgo > 150 && this.#hadConvoy) {
      this.#hadConvoy = false;
      if (this.mode === 'patrol' || this.mode === 'approach') this.#signal({ kind: 'contactLost' });
    }
  }

  #fix(advice: Readonly<Advice>) {
    const own = this.plot.fix;
    const told = advice.fix;
    return own && (!told || own.timeS >= told.timeS) ? own : told;
  }

  readyTubes(boat: SubmarineState): number {
    return boat.torpedoSystem?.bowTubes.filter((t) => t.state === 'READY').length ?? 0;
  }

  /** Utility of each course of action. The best one wins unless the present one is close. */
  #decide(watch: Watch): void {
    const { boat, advice, timeS, condition } = watch;
    const { aggression, caution, patience } = this.#temper;
    const hull = boat.pressure?.hullIntegrity ?? 1;
    const flooding = boat.pressure?.flooding ?? 0;
    const ready = this.readyTubes(boat);
    const armed = boat.torpedoesRemaining > 0 && areTorpedoTubesOperational(boat.damage);
    const unfit =
      condition === 'critical' ||
      hull < lerp(PACK.retreatHull, caution) ||
      flooding > PACK.retreatFlooding;
    const nerve = 1 - this.alert * (0.55 + 0.75 * caution - 0.45 * aggression);
    const shot = this.#pickShot(watch);
    const target = this.#pickTarget(watch);
    const sinceThreat = timeS - this.#lastThreatS;
    const hold = lerp(PACK.evadeHoldS, patience) * (this.#fromAir ? PACK.aircraftHoldShare : 1);
    const scattered = advice.tempo === 'scatter' ? 0.14 : 0;
    const paused = timeS < this.#pauseUntilS;

    const score: Record<PackMode, number> = {
      patrol: 0.2,
      approach:
        target && ready > 0 && !paused ? 0.4 + 0.24 * aggression + 0.2 * nerve - scattered : 0,
      attack: shot && ready > 0 && !paused ? 0.62 + 0.3 * aggression * nerve - scattered : 0,
      evade:
        clamp((this.alert - PACK.composure) / (1 - PACK.composure), 0, 1) *
          (0.85 + 0.42 * caution) +
        (this.mode === 'evade' && sinceThreat < hold ? 0.55 : 0),
      regroup:
        (armed && ready === 0 ? 0.52 : 0) +
        (armed && ready === 1 && boat.torpedoesRemaining > 1 ? 0.24 * caution : 0) +
        scattered * 1.6 +
        (this.mode === 'evade' && sinceThreat >= hold ? 0.3 : 0),
      retreat: unfit || !armed ? 0.98 : 0,
    };
    // A salvo in the making is only broken off for a real scare.
    score[this.mode] += this.mode === 'attack' ? 0.2 : 0.09;
    let best: PackMode = 'patrol';
    let bestScore = -Infinity;
    for (const mode of Object.keys(score) as PackMode[]) {
      const value = score[mode] + this.#random.signed() * 0.035;
      if (value <= bestScore) continue;
      bestScore = value;
      best = mode;
    }
    if (best === 'approach' || best === 'attack') {
      const chosen = best === 'attack' ? shot! : target!;
      if (this.targetId !== chosen.shipId) {
        this.targetId = chosen.shipId;
        this.#sideSign = this.#sideOf(boat, chosen, timeS);
      }
    } else this.targetId = null;
    if (best !== this.mode) this.#enter(best, watch);
  }

  #enter(mode: PackMode, { boat, timeS }: Watch): void {
    const before = this.mode;
    this.mode = mode;
    this.modeSinceS = timeS;
    if (before === 'attack') this.#closeDoors(boat);
    if (mode === 'attack') {
      const ready = this.readyTubes(boat);
      this.#salvo = Math.min(ready, this.#random.next() < this.#temper.aggression * 0.7 ? 3 : 2);
      this.#fired = 0;
      this.#salvoErrorDeg = this.#random.signed() * PACK.salvoErrorDeg;
    } else if (mode === 'evade') {
      this.#evadeLegEndsS = 0;
      const safe = safeDepthM(boat, this.#config);
      const band = this.#random.between(PACK.evadeDepthM) + this.#index * PACK.depthLaneM;
      this.#evadeDepthM = Math.min(band, safe * PACK.safeDepthShare);
    } else if (mode === 'regroup' && before !== 'patrol') this.#signal({ kind: 'regrouping' });
    else if (mode === 'retreat') {
      const spent = boat.torpedoesRemaining <= 0 && (boat.pressure?.hullIntegrity ?? 1) > 0.6;
      this.#signal({ kind: spent ? 'empty' : 'critical' });
    } else if (mode === 'patrol') this.#reachedStationS = Infinity;
  }

  #pickTarget({ boat, advice, timeS }: Watch): PlottedShip | null {
    let best: PlottedShip | null = null;
    let bestScore = 0.12;
    for (const ship of this.plot.ships.values()) {
      if (!ship.merchant || ship.foundering || timeS - ship.seenAtS > PACK.trackMemoryS) continue;
      const here = deadReckon(ship, timeS);
      const range = distance(here, boat.positionM);
      // Ships already past the beam cannot be caught submerged and barely on the surface.
      const ahead = Math.cos(
        shortestHeadingDeltaDeg(ship.courseDeg, bearing(here, boat.positionM)) * DEG_TO_RAD,
      );
      const score =
        0.42 * clamp(1 - range / 4200, 0, 1) +
        0.3 * clamp(ship.grt / 11000, 0, 1) +
        0.24 * ahead +
        0.16 * ship.quality +
        0.07 * ship.bias[0] -
        (claimed(advice, ship.shipId, timeS) ? 0.42 : 0) +
        (ship.shipId === this.targetId ? 0.16 : 0);
      if (score <= bestScore) continue;
      bestScore = score;
      best = ship;
    }
    return best;
  }

  /** Ship with a firing solution now, weighing her worth against the turn it takes. */
  #pickShot({ boat, advice, timeS }: Watch): PlottedShip | null {
    let best: PlottedShip | null = null;
    let bestScore = 0;
    for (const ship of this.plot.ships.values()) {
      if (!ship.merchant) continue;
      const shot = this.#attackGeometry(boat, ship, timeS);
      if (!shot) continue;
      const turn = Math.abs(shortestHeadingDeltaDeg(boat.headingDeg, shot.courseDeg));
      const score =
        0.55 +
        0.3 * clamp(ship.grt / 11000, 0, 1) +
        0.25 * ship.quality -
        0.6 * (turn / 90) -
        0.2 * (shot.runM / PACK.fireRangeM[1]) -
        (claimed(advice, ship.shipId, timeS) ? 0.35 : 0) +
        (ship.shipId === this.targetId ? 0.18 : 0);
      if (score <= bestScore) continue;
      bestScore = score;
      best = ship;
    }
    return best;
  }

  /** +1 when the boat lies to starboard of the target's track. */
  #sideOf(boat: SubmarineState, ship: PlottedShip, timeS: number): number {
    const here = deadReckon(ship, timeS);
    return shortestHeadingDeltaDeg(ship.courseDeg, bearing(here, boat.positionM)) >= 0 ? 1 : -1;
  }

  /** Collision course for a straight-running torpedo, or null without a worthwhile shot. */
  #attackGeometry(
    boat: SubmarineState,
    ship: PlottedShip,
    timeS: number,
  ): { readonly courseDeg: number; readonly runM: number; readonly runS: number } | null {
    if (timeS - ship.seenAtS > PACK.freshContactS || ship.foundering) return null;
    if (ship.quality < lerp(PACK.minQuality, 1 - this.#temper.aggression)) return null;
    const muzzle = at(boat.positionM, boat.headingDeg, this.#config.torpedoTubeForwardM);
    const speed = this.#config.torpedoCruiseSpeedMps;
    let runS = distance(muzzle, ship) / speed + PACK.runLagS;
    let point = deadReckon(ship, timeS + runS);
    for (let i = 0; i < 3; i++) {
      runS = distance(muzzle, point) / speed + PACK.runLagS;
      point = deadReckon(ship, timeS + runS);
    }
    const runM = distance(muzzle, point);
    if (runM < PACK.fireRangeM[0] || runM > PACK.fireRangeM[1]) return null;
    const courseDeg = bearing(muzzle, point);
    const angle = Math.abs(shortestHeadingDeltaDeg(ship.courseDeg, courseDeg));
    if (angle < PACK.minTrackAngleDeg || angle > 180 - PACK.minTrackAngleDeg) return null;
    return { courseDeg, runM, runS };
  }

  // --- helm --------------------------------------------------------------------------------

  #steer(watch: Watch): void {
    switch (this.mode) {
      case 'patrol':
        return this.#patrol(watch);
      case 'approach':
        return this.#approach(watch);
      case 'attack':
        return this.#attack(watch);
      case 'evade':
        return this.#evade(watch);
      case 'regroup':
        return this.#regroup(watch);
      case 'retreat':
        return this.#retreat(watch);
    }
  }

  #patrol(watch: Watch): void {
    const { boat, advice, timeS } = watch;
    const fix = this.#fix(advice);
    if (!fix) return this.#order(watch, boat.headingDeg, PACK.stationMps, 0);
    const convoy = convoyAt(fix, timeS);
    const waited = timeS - this.#reachedStationS;
    const tighten = clamp(waited / PACK.stationTightenS, 0, 1);
    const station = at(
      convoy,
      fix.courseDeg + advice.sectorDeg + this.#searchTurnDeg,
      PACK.stationM[0] + (PACK.stationM[1] - PACK.stationM[0]) * tighten,
    );
    const range = distance(boat.positionM, station);
    if (range < 700 && waited < 0) this.#reachedStationS = timeS;
    if (waited > PACK.stationTightenS * 1.6) {
      // Nothing where the convoy should be: sweep along its estimated flank.
      this.#searchTurnDeg += (this.#random.next() < 0.5 ? -1 : 1) * 35;
      this.#reachedStationS = Infinity;
    }
    // Aim ahead of the moving station instead of trailing it.
    const goal = at(station, fix.courseDeg, fix.speedMps * Math.min(240, range / 8));
    this.#order(
      watch,
      bearing(boat.positionM, goal),
      range > 1500 ? PACK.chaseMps : PACK.stationMps,
      0,
    );
  }

  #approach(watch: Watch): void {
    const { boat, timeS } = watch;
    const ship = this.targetId ? this.plot.ships.get(this.targetId) : undefined;
    if (!ship) return this.#patrol(watch);
    const { stealth, aggression } = this.#temper;
    const here = deadReckon(ship, timeS);
    const range = distance(boat.positionM, here);
    const wary = this.alert > 0.3 + 0.35 * aggression;
    const screened = stealth > 0.5 && this.#escortM < PACK.slipUnderM;
    const catchable =
      this.#leadPoint(boat, ship, PACK.submergedTransitMps, timeS).leftM <
      PACK.submergedTransitMps * PACK.submergedRunMaxS;
    const dived =
      (catchable && screened) ||
      (range < PACK.submergeAtM &&
        (wary || (catchable && (stealth > 0.5 || (boat.depthM > 8 && this.alert > 0.15)))));
    const speed = dived
      ? this.#escortM < PACK.slipUnderM
        ? PACK.submergedAimMps
        : PACK.submergedTransitMps
      : wary
        ? PACK.stalkMps
        : PACK.transitMps;
    const { point, leftM: left } = this.#leadPoint(boat, ship, speed, timeS);
    if (left < 260) {
      // On station ahead of the target: swing the bow across its track and let it come.
      return this.#order(
        watch,
        ship.courseDeg - 90 * this.#sideSign,
        dived ? PACK.silentMps : PACK.silentMps * 1.4,
        dived ? PACK.periscopeDepthM : 0,
        dived,
      );
    }
    this.#order(
      watch,
      bearing(boat.positionM, point),
      left < 900 ? Math.min(speed, PACK.stalkMps) : speed,
      dived ? PACK.periscopeDepthM : 0,
      dived,
    );
  }

  /** Ambush point ahead of the target and off its track, met at the given speed. */
  #leadPoint(
    boat: SubmarineState,
    ship: PlottedShip,
    speedMps: number,
    timeS: number,
  ): { readonly point: Vec2; readonly leftM: number } {
    const standoff = lerp(PACK.standoffM, 1 - this.#temper.aggression) * this.#sideSign;
    const track = ship.courseDeg * DEG_TO_RAD;
    let point = deadReckon(ship, timeS);
    let leftM = distance(boat.positionM, point);
    for (let i = 0; i < 3; i++) {
      const then = deadReckon(ship, timeS + Math.min(leftM / speedMps, 900));
      point = {
        x: then.x + Math.sin(track) * PACK.leadM + Math.cos(track) * standoff,
        z: then.z + Math.cos(track) * PACK.leadM - Math.sin(track) * standoff,
      };
      leftM = distance(boat.positionM, point);
    }
    return { point, leftM };
  }

  #attack(watch: Watch): void {
    const { boat, timeS, dtS, friends } = watch;
    const ship = this.targetId ? this.plot.ships.get(this.targetId) : undefined;
    const shot = ship ? this.#attackGeometry(boat, ship, timeS) : null;
    if (!ship || !shot || timeS - this.modeSinceS > PACK.attackTimeoutS) {
      this.#breakOff(watch, 0);
      return;
    }
    if (
      !this.#isClear(watch, boat.headingDeg, boat.speedMps, PACK.ramClearanceM, PACK.ramHorizonS)
    ) {
      this.#breakOff(watch, PACK.ramHorizonS * 0.5);
      return;
    }
    const submerged = boat.depthM > 8;
    if (!submerged && boat.dive.phase !== 'surfaced') return;
    // Fan the salvo over the target's length: aim fore, aft and at the middle.
    const share = this.#salvo > 1 ? (this.#fired - (this.#salvo - 1) / 2) * 0.55 : 0;
    const fan = Math.atan2(share * ship.halfLengthM, shot.runM) * RAD_TO_DEG;
    const course = shot.courseDeg + fan + this.#salvoErrorDeg;
    // The firing course creeps as the target crosses: lead it by the helm's own lag.
    const creep = clamp(shortestHeadingDeltaDeg(this.#aimCourseDeg, shot.courseDeg) / dtS, -1, 1);
    this.#aimCourseDeg = shot.courseDeg;
    this.#aimCreep += (creep - this.#aimCreep) * Math.min(1, dtS / 2);
    this.#push({
      type: 'setHeading',
      headingDeg: normalizeHeadingDeg(course + this.#aimCreep * PACK.helmLagS),
    });
    // Way on the boat turns it: ease down only once the bow is nearly there.
    const swinging = Math.abs(shortestHeadingDeltaDeg(boat.headingDeg, course)) > 9;
    this.#speed(
      boat,
      submerged
        ? swinging
          ? PACK.submergedTransitMps
          : PACK.submergedAimMps
        : swinging
          ? PACK.stalkMps
          : PACK.aimMps,
    );
    if (submerged) this.#periscope(boat, true);
    if (boat.torpedoDoorState === 'CLOSED') this.#push({ type: 'toggleTorpedoDoor' });
    if (this.readyTubes(boat) === 0) {
      this.#breakOff(watch, PACK.retargetPauseS);
      return;
    }
    // Fire as the bow swings through the course: what counts is the error at the target's side.
    const missM = Math.abs(
      Math.sin(shortestHeadingDeltaDeg(boat.headingDeg, course) * DEG_TO_RAD) * shot.runM,
    );
    const steady =
      missM <= PACK.aimToleranceShare * ship.halfLengthM &&
      Math.abs(boat.steering?.yawRateDegPerS ?? 0) <= PACK.yawToleranceDegPerS;
    if (!steady || !canLaunchTorpedo(boat, this.#config)) return;
    if (friends.some((f) => inLane(boat, course, f))) return;
    this.#push({ type: 'launchTorpedo' });
    this.#fired++;
    if (this.#fired === 1) this.#signal({ kind: 'torpedoAway', targetId: ship.shipId });
    if (this.#fired >= this.#salvo) this.#breakOff(watch, PACK.retargetPauseS + shot.runS * 0.4);
  }

  /** Ends an attack run, spent or cancelled, and lets the commander think again. */
  #breakOff({ boat, timeS }: Watch, pauseS: number): void {
    this.#closeDoors(boat);
    this.#pauseUntilS = timeS + pauseS;
    this.#nextDecisionS = timeS;
    this.mode = 'approach';
    this.modeSinceS = timeS;
    if (pauseS > 0) this.targetId = null;
  }

  #evade(watch: Watch): void {
    const { boat, timeS } = watch;
    const from = this.#threatAt;
    const threatM = from ? distance(from, boat.positionM) : Infinity;
    const surfaced = boat.dive.phase === 'surfaced';
    // A distant escort that has not turned this way can be outrun in the dark.
    const outrun =
      surfaced &&
      threatM > PACK.surfacedRunMinM &&
      this.alert < 0.42 + 0.3 * this.#temper.aggression;
    if (timeS >= this.#evadeLegEndsS) {
      this.#evadeLegEndsS = timeS + this.#random.between(PACK.evadeLegS);
      const away = from ? bearing(from, boat.positionM) : boat.headingDeg;
      this.#evadeCourseDeg = normalizeHeadingDeg(away + this.#random.signed() * 58);
    }
    if (outrun)
      return this.#order(watch, this.#evadeCourseDeg, this.#config.maxSpeedSurfacedMps, 0);
    if (surfaced && boat.targetDepthM === 0) this.#signal({ kind: 'alarmDive' });
    const pressed = threatM < PACK.sprintWithinM || timeS - this.#blastS < 9;
    this.#periscope(boat, false);
    this.#depth(boat, this.#evadeDepthM, surfaced || boat.dive.emergency);
    const speed =
      surfaced || boat.depthM < 25 || pressed ? PACK.submergedTransitMps : PACK.silentMps;
    this.#speed(boat, speed);
    const course = this.#clearCourse(watch, this.#evadeCourseDeg, speed);
    this.#push({ type: 'setHeading', headingDeg: normalizeHeadingDeg(course) });
  }

  #regroup(watch: Watch): void {
    const { boat, advice, timeS } = watch;
    const fix = this.#fix(advice);
    if (this.#comeUp(watch) || !fix) return;
    const convoy = convoyAt(fix, timeS);
    const rally = at(convoy, fix.courseDeg + advice.sectorDeg, PACK.rallyM);
    const range = distance(boat.positionM, rally);
    this.#order(
      watch,
      range < 600 ? fix.courseDeg : bearing(boat.positionM, rally),
      range < 600 ? fix.speedMps : PACK.transitMps,
      0,
    );
  }

  #retreat(watch: Watch): void {
    const { boat, advice, timeS } = watch;
    if (this.#comeUp(watch)) return;
    const fix = this.#fix(advice);
    const convoy = fix ? convoyAt(fix, timeS) : null;
    const course = convoy ? bearing(convoy, boat.positionM) : 270;
    this.#order(watch, course, PACK.transitMps, 0);
  }

  /** From deep to periscope depth, a look around, then the surface. True while still busy. */
  #comeUp(watch: Watch): boolean {
    const { boat } = watch;
    if (boat.depthM <= 8) return false;
    const looked = boat.periscopeExtension >= 1 && boat.depthM <= this.#config.periscopeDepthMaxM;
    this.#periscope(boat, true);
    if (looked && this.alert < 0.24) {
      this.#depth(boat, 0);
      return true;
    }
    this.#order(
      watch,
      boat.targetHeadingDeg,
      PACK.submergedTransitMps * 0.7,
      PACK.periscopeDepthM,
      true,
    );
    return true;
  }

  // --- orders ------------------------------------------------------------------------------

  #push(command: Command): void {
    this.#orders.push(command);
  }

  #order(
    watch: Watch,
    courseDeg: number,
    speedMps: number,
    depthM: number,
    periscope = false,
  ): void {
    const { boat } = watch;
    const clear = this.#clearCourse(watch, courseDeg, speedMps);
    this.#push({ type: 'setHeading', headingDeg: normalizeHeadingDeg(clear) });
    this.#speed(boat, speedMps);
    this.#depth(boat, depthM);
    this.#periscope(boat, periscope && depthM > 0);
  }

  #speed(boat: SubmarineState, speedMps: number): void {
    if (Math.abs((boat.propulsion?.orderedSpeedMps ?? 0) - speedMps) > 0.05)
      this.#push({ type: 'setSpeed', speedMps });
  }

  #depth(boat: SubmarineState, depthM: number, emergency = false): void {
    if (Math.abs(boat.targetDepthM - depthM) > 0.5)
      this.#push({ type: 'setDepth', depthM, emergency });
  }

  #periscope(boat: SubmarineState, raised: boolean): void {
    if (boat.periscopeRaised !== raised) this.#push({ type: 'setPeriscope', raised });
  }

  #closeDoors(boat: SubmarineState): void {
    if (boat.torpedoDoorState === 'OPEN') this.#push({ type: 'toggleTorpedoDoor' });
  }

  /** True when no hull the crew knows about comes within `clearM` on this course. */
  #isClear(
    { boat, friends, timeS }: Watch,
    courseDeg: number,
    speedMps: number,
    clearM: number,
    horizonS: number,
  ): boolean {
    const vx = Math.sin(courseDeg * DEG_TO_RAD) * speedMps;
    const vz = Math.cos(courseDeg * DEG_TO_RAD) * speedMps;
    if (boat.depthM < PACK.clearanceMaxDepthM) {
      for (const ship of this.plot.ships.values()) {
        if (timeS - ship.timeS > 25) continue;
        const here = deadReckon(ship, timeS);
        const c = ship.courseDeg * DEG_TO_RAD;
        const gap = closestApproach(
          here.x - boat.positionM.x,
          here.z - boat.positionM.z,
          Math.sin(c) * ship.speedMps - vx,
          Math.cos(c) * ship.speedMps - vz,
          horizonS,
        );
        if (gap < clearM) return false;
      }
    }
    for (const friend of friends) {
      if (Math.abs(friend.depthM - boat.depthM) > PACK.clearanceMaxDepthM) continue;
      const c = friend.headingDeg * DEG_TO_RAD;
      const gap = closestApproach(
        friend.positionM.x - boat.positionM.x,
        friend.positionM.z - boat.positionM.z,
        Math.sin(c) * friend.speedMps - vx,
        Math.cos(c) * friend.speedMps - vz,
        horizonS,
      );
      if (gap < clearM * 1.2) return false;
    }
    return true;
  }

  /** Nearest course to the wanted one that passes clear of every hull the crew knows about. */
  #clearCourse(watch: Watch, courseDeg: number, speedMps: number): number {
    const free = (course: number): boolean =>
      this.#isClear(watch, course, speedMps, PACK.clearanceM, PACK.clearanceHorizonS);
    // Keep dodging to the same side so the helm does not hunt between two gaps.
    const side = this.#dodgeDeg < 0 ? -1 : 1;
    for (const swing of DODGES) {
      for (const sign of [side, -side]) {
        if (!free(courseDeg + swing * sign)) continue;
        this.#dodgeDeg = swing * sign;
        return courseDeg + this.#dodgeDeg;
      }
    }
    return courseDeg + 180;
  }
}

const DODGES = [0, 18, 36, 55, 78, 105, 140] as const;

/** Closest distance within the look-ahead between two hulls on straight courses. */
function closestApproach(x: number, z: number, vx: number, vz: number, horizonS: number): number {
  const now = Math.hypot(x, z);
  const v2 = vx * vx + vz * vz;
  const t = v2 < 0.01 ? 0 : clamp(-(x * vx + z * vz) / v2, 0, horizonS);
  // Hulls already this close but drawing apart are no reason to turn.
  return t === 0 && now > PACK.clearanceM * 0.5 ? Infinity : Math.hypot(x + vx * t, z + vz * t);
}

/** True when a friendly boat near the surface lies along the torpedo's run. */
function inLane(boat: SubmarineState, courseDeg: number, friend: SubmarineState): boolean {
  if (friend.depthM > PACK.laneMaxDepthM) return false;
  const c = courseDeg * DEG_TO_RAD;
  const dx = friend.positionM.x - boat.positionM.x;
  const dz = friend.positionM.z - boat.positionM.z;
  const along = dx * Math.sin(c) + dz * Math.cos(c);
  if (along < 0 || along > PACK.fireRangeM[1] + 400) return false;
  return Math.abs(dx * Math.cos(c) - dz * Math.sin(c)) < PACK.laneHalfWidthM;
}

/** Depth this hull still stands, as the engineer would put it. */
function safeDepthM({ pressure }: SubmarineState, config: SubmarineConfig): number {
  if (!pressure) return config.pressureHull.normalOperatingDepthM;
  return effectiveSafeDepthM(
    pressure.hullIntegrity,
    pressure.overdepthFatigue,
    pressure.vesselResistanceModifier,
    config.pressureHull,
  );
}
