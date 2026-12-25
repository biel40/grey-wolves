import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import type {
  Command,
  NavalShipState,
  SimulationSnapshot,
  Vec2,
  WreckRecord,
} from '../simulation/types.ts';
import type { MissionDefinition } from './missions.ts';

export interface MissionScore {
  readonly outcome: 'success' | 'lost' | 'impossible';
  readonly grt: number;
  readonly durationS: number;
}
export interface MissionResult extends MissionScore {
  readonly merchants: number;
  readonly escorts: number;
  readonly launched: number;
  readonly hits: number;
  readonly damage: number;
  readonly remaining: number;
  readonly shells: number;
}
export type MissionNotice =
  'report' | 'sighted' | 'alert' | 'support' | 'confirmed' | 'withdraw' | 'optional';
/** A radio contact report: where the convoy was, its course and speed, rounded like a grid square. */
export interface ContactReport {
  readonly groupId?: string;
  readonly name: string;
  readonly positionM: Vec2;
  readonly courseDeg: number;
  readonly speedMps: number;
  readonly timeS: number;
}
export interface MissionNoticeDetail {
  readonly name?: string;
  readonly grt?: number;
  readonly report?: ContactReport;
}
type Notify = (kind: MissionNotice, detail?: MissionNoticeDetail) => void;

/** Session-owned ledger. Only the simulation can confirm a loss. */
export class MissionRun {
  readonly definition: MissionDefinition;
  readonly #notify: Notify | undefined;
  readonly #losses = new Set<string>();
  readonly #hits = new Set<number>();
  readonly #reports: ContactReport[] = [];
  #sighted = false;
  #alert = false;
  #support = false;
  #exitX: number | null = null;
  #grt = 0;
  #merchants = 0;
  #escorts = 0;
  #result: MissionResult | null = null;
  constructor(definition: MissionDefinition, notify?: Notify) {
    this.definition = definition;
    this.#notify = notify;
  }
  get grt() {
    return this.#grt;
  }
  get merchants() {
    return this.#merchants;
  }
  get escorts() {
    return this.#escorts;
  }
  get withdrawing() {
    return this.#exitX !== null;
  }
  get result() {
    return this.#result;
  }
  /** Contact reports received so far, oldest first. */
  get reports(): readonly ContactReport[] {
    return this.#reports;
  }
  distanceWestM(x: number) {
    return this.#exitX === null ? 0 : Math.max(0, x - this.#exitX);
  }
  #confirm(ship: NavalShipState | WreckRecord) {
    if (this.#losses.has(ship.id)) return;
    this.#losses.add(ship.id);
    if (ship.shipClass === 'merchantCargo') {
      this.#grt += ship.tonnageGrt ?? 0;
      this.#merchants++;
      this.#notify?.('confirmed', {
        name: ship.name,
        ...(ship.tonnageGrt === undefined ? {} : { grt: ship.tonnageGrt }),
      });
    } else this.#escorts++;
  }
  update(s: SimulationSnapshot, pending: Command[]): void {
    if (s.paused || this.#result) return;
    const sub = s.submarine;
    const def = this.definition;
    const group = s.groups?.find((g) => g.id === def.convoy.id);
    const encounter = s.encounters?.find((e) => e.id === def.id);
    if (group && encounter?.phase === 'DORMANT' && s.timeS >= def.reinforcements.callAtS) {
      pending.push({
        type: 'triggerEncounter',
        encounterId: encounter.id,
        datumM: group.referenceM,
      });
    }
    if (!this.#support && encounter?.phase === 'ACTIVE') {
      this.#support = true;
      if (encounter.responders.some((r) => r.status === 'pending' || r.status === 'acknowledged'))
        this.#notify?.('support');
    }
    const radio = def.contactReports;
    const last = this.#reports.at(-1);
    if (group && !this.#sighted && (!last || s.timeS - last.timeS >= radio.intervalS)) {
      const grid = (v: number) => Math.round(v / radio.gridM) * radio.gridM;
      const report: ContactReport = {
        groupId: group.id,
        name: group.name,
        positionM: { x: grid(group.referenceM.x), z: grid(group.referenceM.z) },
        courseDeg: (Math.round(group.headingDeg / 5) * 5) % 360,
        speedMps: group.speedMps,
        timeS: s.timeS,
      };
      this.#reports.push(report);
      this.#notify?.('report', { report });
    }
    if (!this.#alert && group?.status === 'alerted') {
      this.#alert = true;
      this.#notify?.('alert');
    }
    for (const impact of s.impacts) if (impact.torpedoId > 0) this.#hits.add(impact.torpedoId);
    const before = this.#grt;
    let afloat = 0;
    let unsettled = 0;
    for (const ship of s.ships) {
      if (ship.damageState === 'sunk') {
        this.#confirm(ship);
        continue;
      }
      if (ship.shipClass !== 'merchantCargo' || this.#losses.has(ship.id)) continue;
      afloat += ship.tonnageGrt ?? 0;
      if (
        ship.damageState === 'heavilyDamaged' ||
        ship.structure?.sections.some(
          (section) => section.fire > 0 || (section.floodRate > 0 && section.flooding < 1),
        )
      )
        unsettled += ship.tonnageGrt ?? 0;
      if (
        !this.#sighted &&
        (s.diveState === 'surfaced' ||
          (sub.periscopeRaised && sub.depthM <= DEFAULT_SUBMARINE_CONFIG.periscopeDepthMaxM)) &&
        Math.hypot(ship.positionM.x - sub.positionM.x, ship.positionM.z - sub.positionM.z) <=
          def.sightingRangeM
      ) {
        this.#sighted = true;
        this.#notify?.('sighted');
      }
    }
    if (s.wrecks) for (const wreck of s.wrecks) this.#confirm(wreck);
    const { merchantGrt, withdrawWestM, optionalGrt } = def.objectives;
    const x = sub.positionM.x;
    const remaining = sub.torpedoesRemaining + sub.sternTorpedoesRemaining;
    const shells = sub.deckGun?.ammoRemaining ?? 0;
    const unarmed =
      !remaining &&
      (!shells || !sub.deckGun?.condition) &&
      !s.torpedoes.length &&
      !s.ballisticShells?.length;
    let outcome: MissionScore['outcome'] | undefined;
    if (sub.pressure?.imploded) outcome = 'lost';
    else if (this.#exitX !== null && x <= this.#exitX) outcome = 'success';
    else if (this.#grt + (unarmed ? unsettled : afloat) < merchantGrt) outcome = 'impossible';
    else if (this.#exitX === null && this.#grt >= merchantGrt) {
      this.#exitX = Math.min(0, x) - withdrawWestM;
      this.#notify?.('withdraw');
    }
    if (optionalGrt && before < optionalGrt && this.#grt >= optionalGrt) this.#notify?.('optional');
    if (!outcome) return;
    const start = def.initialSubmarine;
    this.#result = {
      outcome,
      grt: this.#grt,
      merchants: this.#merchants,
      escorts: this.#escorts,
      durationS: s.timeS,
      launched: start.torpedoesRemaining + start.sternTorpedoesRemaining - remaining,
      hits: this.#hits.size,
      damage: 1 - (sub.pressure?.hullIntegrity ?? 1),
      remaining,
      shells,
    };
  }
}

const key = (id: string) => 'grey-wolves.missions.v1.' + id;
export function readBest(
  storage: Pick<Storage, 'getItem'> | null,
  id: string,
): MissionScore | null {
  try {
    const item = JSON.parse(storage?.getItem(key(id)) ?? 'null') as MissionScore | null;
    if (
      item &&
      ['success', 'lost', 'impossible'].includes(item.outcome) &&
      Number.isSafeInteger(item.grt) &&
      item.grt >= 0 &&
      Number.isFinite(item.durationS) &&
      item.durationS >= 0
    )
      return item;
  } catch {
    /* Storage may be corrupt or unavailable. */
  }
  return null;
}
export function saveResult(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  id: string,
  score: MissionScore,
): void {
  const best = readBest(storage, id);
  if (best) {
    if (best.outcome === 'success' && score.outcome !== 'success') return;
    if (
      (best.outcome === 'success') === (score.outcome === 'success') &&
      (best.grt > score.grt || (best.grt === score.grt && best.durationS <= score.durationS))
    )
      return;
  }
  const { outcome, grt, durationS } = score;
  try {
    storage?.setItem(key(id), JSON.stringify({ outcome, grt, durationS }));
  } catch {
    /* Private mode or quota. */
  }
}
