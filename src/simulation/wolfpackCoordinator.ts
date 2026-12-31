import { computeSubmarineVisualProfile } from './navalDetection.ts';
import { RAD_TO_DEG, shortestHeadingDeltaDeg } from './math.ts';
import type { SubmarineState } from './types.ts';
import { PACK, PACK_RADIO, PACK_ROSTER, type PackBoatId } from './packConfig.ts';
import { convoyAt } from './packPlot.ts';
import { PackRandom } from './packRandom.ts';
import type { ConvoyFix, KnownBoat, PackBoatState, RadioKind, RadioMessage } from './packTypes.ts';

/** Approach sectors as bearings off the convoy's course. */
const SECTORS_DEG = [0, 48, 100, 150, -150, -100, -48] as const;
type Sector = number;
type Tempo = 'gather' | 'attack' | 'scatter';
type Addressee = PackBoatId | 'player' | 'bdu';

/** What one boat has heard so far. It is all a commander knows of the rest of the pack. */
export interface Advice {
  fix: ConvoyFix | null;
  sectorDeg: number;
  tempo: Tempo;
  /** Ships other boats said they were firing at, and when. */
  readonly claims: Map<string, number>;
}

interface Transmission {
  readonly message: RadioMessage;
  readonly dueS: Map<Addressee, number>;
}

type Signal = Pick<RadioMessage, 'kind' | 'fix' | 'targetId'>;

/**
 * Headquarters and the radio net between the boats. It shares what boats report, late and
 * sometimes never, spreads them around the convoy and sets the tempo. It never steers a boat:
 * commanders weigh its advice with everything else they know.
 */
export class WolfpackCoordinator {
  readonly #random: PackRandom;
  readonly #advice = new Map<PackBoatId, Advice>();
  readonly #known = new Map<PackBoatId, KnownBoat>();
  readonly #outbox: { readonly from: PackBoatId; readonly signal: Signal; readonly atS: number }[] =
    [];
  readonly #onAir: Transmission[] = [];
  readonly #lastSentS = new Map<string, number>();
  readonly #boatQuietUntilS = new Map<PackBoatId, number>();
  readonly #lossDueS = new Map<PackBoatId, number>();
  // Headquarters' picture, built from received signals only.
  readonly #heat = SECTORS_DEG.map(() => 0);
  readonly #sectorOf = new Map<PackBoatId, Sector>();
  readonly #reported = new Map<PackBoatId, RadioMessage>();
  readonly #struckOff = new Set<PackBoatId>();
  #hqFix: ConvoyFix | null;
  #tempo: Tempo = 'gather';
  #netQuietUntilS = 0;
  #nextPlanS: number;
  #nextId = 1;
  #knownList: readonly KnownBoat[] = [];

  constructor(boats: readonly PackBoatState[], briefing: ConvoyFix, seed: number) {
    this.#random = new PackRandom(seed);
    this.#hqFix = briefing;
    this.#nextPlanS = this.#random.between(PACK_RADIO.replanS);
    for (const boat of boats) {
      const { positionM, headingDeg } = boat.submarine;
      const sector = this.#nearestSector(positionM.x, positionM.z, briefing, 0);
      this.#sectorOf.set(boat.id, sector);
      this.#advice.set(boat.id, {
        fix: briefing,
        sectorDeg: SECTORS_DEG[sector]!,
        tempo: 'gather',
        claims: new Map(),
      });
      this.#know(boat.id, positionM.x, positionM.z, headingDeg, 0, boat.condition);
    }
  }

  get known(): readonly KnownBoat[] {
    return this.#knownList;
  }

  adviceFor(id: PackBoatId): Readonly<Advice> {
    return this.#advice.get(id)!;
  }

  /** A commander hands a signal to the radio room. Repeats within the cooldown are dropped. */
  signal(from: PackBoatId, signal: Signal, timeS: number): boolean {
    const key = from + '/' + signal.kind;
    const last = this.#lastSentS.get(key) ?? -Infinity;
    if (timeS - last < PACK_RADIO.repeatS[signal.kind]) return false;
    this.#lastSentS.set(key, timeS);
    this.#outbox.push({ from, signal, atS: timeS });
    return true;
  }

  /** The reconnaissance or headquarters convoy report every boat listens for. */
  broadcastFix(fix: ConvoyFix, timeS: number): void {
    this.#hqFix = fix;
    this.#send({ kind: 'position', from: 'bdu', sentAtS: timeS, fix }, timeS);
  }

  /** Runs the net for a tick and returns the signals the player's boat took in. */
  step(
    boats: readonly PackBoatState[],
    player: SubmarineState,
    timeS: number,
    dtS: number,
  ): readonly RadioMessage[] {
    this.#transmit(boats, timeS);
    const received = this.#deliver(boats, player, timeS);
    this.#watchForLosses(boats, timeS);
    if (Math.floor(timeS) !== Math.floor(timeS - dtS)) this.#lookOut(boats, player, timeS);
    const cooling = Math.pow(0.5, dtS / PACK_RADIO.sectorHeatHalfLifeS);
    for (let i = 0; i < this.#heat.length; i++) this.#heat[i]! *= cooling;
    if (timeS >= this.#nextPlanS) this.#plan(boats, timeS);
    return received;
  }

  #transmit(boats: readonly PackBoatState[], timeS: number): void {
    for (let i = 0; i < this.#outbox.length; i++) {
      const { from, signal, atS } = this.#outbox[i]!;
      const boat = boats.find((b) => b.id === from);
      const keepS = signal.kind === 'alarmDive' ? PACK_RADIO.keepAlarmS : PACK_RADIO.keepS;
      if (!boat || boat.condition === 'lost' || timeS - atS > keepS) {
        this.#outbox.splice(i--, 1);
        continue;
      }
      if (
        timeS < this.#netQuietUntilS ||
        timeS < (this.#boatQuietUntilS.get(from) ?? 0) ||
        boat.submarine.depthM > PACK_RADIO.antennaDepthM
      )
        continue;
      this.#outbox.splice(i, 1);
      const { positionM, headingDeg } = boat.submarine;
      this.#send(
        {
          ...signal,
          from,
          sentAtS: timeS,
          positionM,
          courseDeg: headingDeg,
          condition: boat.condition,
        },
        timeS,
      );
      this.#boatQuietUntilS.set(from, timeS + PACK_RADIO.boatGapS);
      return;
    }
  }

  #send(body: Omit<RadioMessage, 'id'>, timeS: number): void {
    const message: RadioMessage = Object.freeze({ id: this.#nextId++, ...body });
    this.#netQuietUntilS = timeS + PACK_RADIO.netGapS;
    const dueS = new Map<Addressee, number>();
    const addressees: Addressee[] = ['bdu', 'player', ...this.#advice.keys()];
    for (const to of addressees) {
      if (to === body.from) continue;
      // Headquarters repeats its traffic and asks for repeats, so nothing stays lost there.
      const garbled =
        to !== 'bdu' && body.from !== 'bdu' && this.#random.next() < PACK_RADIO.lossChance;
      if (!garbled) dueS.set(to, timeS + this.#random.between(PACK_RADIO.delayS));
    }
    this.#onAir.push({ message, dueS });
  }

  #deliver(
    boats: readonly PackBoatState[],
    player: SubmarineState,
    timeS: number,
  ): readonly RadioMessage[] {
    let received: RadioMessage[] | null = null;
    for (let i = 0; i < this.#onAir.length; i++) {
      const { message, dueS } = this.#onAir[i]!;
      for (const [to, due] of dueS) {
        if (timeS < due) continue;
        if (to === 'bdu') {
          this.#file(message, timeS);
        } else if (to === 'player') {
          if (player.depthM > PACK_RADIO.antennaDepthM) continue;
          this.#plotForPlayer(message);
          (received ??= []).push(message);
        } else {
          const boat = boats.find((b) => b.id === to);
          if (boat && boat.submarine.depthM > PACK_RADIO.antennaDepthM) continue;
          this.#advise(this.#advice.get(to)!, message);
        }
        dueS.delete(to);
      }
      if (dueS.size === 0 || timeS - message.sentAtS > PACK_RADIO.keepS) this.#onAir.splice(i--, 1);
    }
    return received ?? NO_MESSAGES;
  }

  #advise(advice: Advice, message: RadioMessage): void {
    if (message.fix && message.fix.timeS > (advice.fix?.timeS ?? -Infinity)) {
      advice.fix = message.fix;
    }
    if (message.targetId) advice.claims.set(message.targetId, message.sentAtS);
  }

  #file(message: RadioMessage, timeS: number): void {
    if (message.from === 'bdu') return;
    this.#reported.set(message.from, message);
    if (message.fix && message.fix.timeS > (this.#hqFix?.timeS ?? -Infinity)) {
      this.#hqFix = message.fix;
    }
    const heat = HEAT[message.kind];
    const sector = this.#sectorOf.get(message.from);
    if (heat && sector !== undefined) this.#heat[sector]! += heat;
    if (
      message.condition === 'withdrawn' ||
      message.kind === 'critical' ||
      message.kind === 'empty'
    )
      this.#struckOff.add(message.from);
    if (message.kind === 'contact' && this.#tempo === 'gather') {
      this.#tempo = 'attack';
      this.#order('converge', timeS);
      this.#nextPlanS = timeS;
    } else if (heat && heat >= 1) this.#nextPlanS = Math.min(this.#nextPlanS, timeS + 12);
  }

  #order(kind: 'converge' | 'scatter', timeS: number): void {
    const last = this.#lastSentS.get(kind) ?? -Infinity;
    if (timeS - last < PACK_RADIO.repeatS[kind]) return;
    this.#lastSentS.set(kind, timeS);
    const fix = this.#hqFix ?? undefined;
    this.#send({ kind, from: 'bdu', sentAtS: timeS, ...(fix ? { fix } : {}) }, timeS);
  }

  /** Spreads the boats away from each other and from the sectors where the escorts are biting. */
  #plan(boats: readonly PackBoatState[], timeS: number): void {
    this.#nextPlanS = timeS + this.#random.between(PACK_RADIO.replanS);
    const fix = this.#hqFix;
    if (!fix) return;
    const total = this.#heat.reduce((sum, h) => sum + h, 0);
    if (this.#tempo !== 'gather') {
      const next: Tempo =
        total > PACK_RADIO.scatterHeat
          ? 'scatter'
          : total < PACK_RADIO.scatterHeat * 0.5
            ? 'attack'
            : this.#tempo;
      if (next === 'scatter' && this.#tempo !== 'scatter') this.#order('scatter', timeS);
      this.#tempo = next;
    }
    const taken = new Set<Sector>();
    for (const [id, advice] of this.#advice) {
      if (this.#struckOff.has(id)) continue;
      const at = this.#reported.get(id)?.positionM;
      const sector = at
        ? this.#nearestSector(at.x, at.z, fix, timeS, taken)
        : this.#sectorOf.get(id)!;
      taken.add(sector);
      this.#sectorOf.set(id, sector);
      // A deep boat misses the scheduled broadcast, and so does an unlucky one.
      const boat = boats.find((b) => b.id === id);
      if (!boat || boat.submarine.depthM > PACK_RADIO.antennaDepthM) continue;
      if (this.#random.next() < PACK_RADIO.lossChance) continue;
      advice.sectorDeg = SECTORS_DEG[sector]!;
      advice.tempo = this.#tempo;
    }
  }

  #nearestSector(
    x: number,
    z: number,
    fix: ConvoyFix,
    timeS: number,
    taken?: ReadonlySet<Sector>,
  ): Sector {
    const centre = convoyAt(fix, timeS);
    const bearing = Math.atan2(x - centre.x, z - centre.z) * RAD_TO_DEG - fix.courseDeg;
    let best = 0;
    let bestCost = Infinity;
    for (let i = 0; i < SECTORS_DEG.length; i++) {
      const cost =
        Math.abs(shortestHeadingDeltaDeg(bearing, SECTORS_DEG[i]!)) / 60 +
        this.#heat[i]! * 1.2 +
        (taken?.has(i) ? 2.2 : 0) +
        (taken ? this.#random.next() * 0.45 : 0);
      if (cost >= bestCost) continue;
      bestCost = cost;
      best = i;
    }
    return best;
  }

  /** A boat that stops answering is given up after a while. */
  #watchForLosses(boats: readonly PackBoatState[], timeS: number): void {
    for (const boat of boats) {
      if (boat.condition !== 'lost' || this.#lossDueS.has(boat.id)) continue;
      this.#lossDueS.set(boat.id, timeS + this.#random.between(PACK_RADIO.lossDeclaredS));
    }
    for (const [about, due] of this.#lossDueS) {
      if (timeS < due) continue;
      this.#lossDueS.set(about, Infinity);
      this.#struckOff.add(about);
      const sector = this.#sectorOf.get(about);
      if (sector !== undefined) this.#heat[sector]! += 1.6;
      this.#send({ kind: 'lost', from: 'bdu', about, sentAtS: timeS }, timeS);
    }
  }

  #plotForPlayer(message: RadioMessage): void {
    if (message.about) {
      const known = this.#known.get(message.about);
      if (known) {
        this.#know(
          known.id,
          known.positionM.x,
          known.positionM.z,
          known.courseDeg,
          known.timeS,
          'lost',
        );
      }
      return;
    }
    if (message.from === 'bdu' || !message.positionM) return;
    this.#know(
      message.from,
      message.positionM.x,
      message.positionM.z,
      message.courseDeg ?? 0,
      message.sentAtS,
      message.condition ?? 'operational',
    );
  }

  /** Friendly boats in plain sight of the player's watch are plotted without a signal. */
  #lookOut(boats: readonly PackBoatState[], player: SubmarineState, timeS: number): void {
    if (player.dive.phase !== 'surfaced' && player.periscopeExtension < 0.5) return;
    if (player.depthM > PACK_RADIO.antennaDepthM) return;
    for (const { id, submarine: boat, condition } of boats) {
      const { x, z } = boat.positionM;
      if (
        Math.hypot(x - player.positionM.x, z - player.positionM.z) > PACK_RADIO.knownSightM ||
        computeSubmarineVisualProfile(boat).exposedPart === 'none'
      )
        continue;
      this.#know(id, x, z, boat.headingDeg, timeS, condition);
    }
  }

  #know(
    id: PackBoatId,
    x: number,
    z: number,
    courseDeg: number,
    timeS: number,
    condition: KnownBoat['condition'],
  ): void {
    this.#known.set(
      id,
      Object.freeze({
        id,
        name: PACK_ROSTER[id].name,
        positionM: Object.freeze({ x, z }),
        courseDeg,
        timeS,
        condition,
      }),
    );
    this.#knownList = Object.freeze([...this.#known.values()]);
  }
}

const NO_MESSAGES: readonly RadioMessage[] = Object.freeze([]);

const HEAT: Partial<Record<RadioKind, number>> = {
  alarmDive: 0.7,
  damaged: 1,
  critical: 1.6,
};

/** True while another boat's claim on a ship is still worth respecting. */
export function claimed(advice: Readonly<Advice>, shipId: string, timeS: number): boolean {
  const at = advice.claims.get(shipId);
  return at !== undefined && timeS - at < PACK.claimS;
}
