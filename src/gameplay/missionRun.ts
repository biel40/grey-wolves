import {
  DEFAULT_SUBMARINE_CONFIG,
  DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG,
} from '../simulation/config.ts';
import { TARGET_SUBMARINE_ENTITY_ID } from '../simulation/targetingSystem.ts';
import { SUBMARINE_SUBSYSTEM_IDS } from '../simulation/submarineDamage.ts';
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
  readonly secondary?: {
    readonly tanker: boolean;
    readonly tonnage: boolean;
    readonly unscathed: boolean;
  };
  /** What the allied boats achieved, and lost. */
  readonly pack?: { readonly sunk: number; readonly grt: number; readonly lost: number };
  readonly merchants: number;
  readonly escorts: number;
  readonly launched: number;
  readonly hits: number;
  readonly damage: number;
  readonly remaining: number;
  readonly shells: number;
}
export type MissionNotice =
  | 'report'
  | 'sighted'
  | 'alert'
  | 'support'
  | 'confirmed'
  | 'withdraw'
  | 'optional'
  | 'breakContact'
  | 'tanker'
  | 'tonnage';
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
  readonly #struck = new Set<string>();
  #withdrawFrom: Vec2 | null = null;
  #remainingM = 0;
  #lastLockS = 0;
  #clearInS = 0;
  #tanker = false;
  #critical = false;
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
    return this.#exitX !== null || this.#withdrawFrom !== null;
  }
  get sighted() {
    return this.#sighted;
  }
  get remainingM() {
    return this.#remainingM;
  }
  get clearInS() {
    return this.#clearInS;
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
    // The Rockall quota is convoy-wide. Individual objectives require a recorded player hit.
    const goal = this.definition.objectives;
    if ('merchantCount' in goal && !this.#struck.has(ship.id)) return;
    if (ship.shipClass === 'merchantCargo') {
      this.#grt += ship.tonnageGrt ?? 0;
      this.#merchants++;
      if (
        'merchantCount' in goal &&
        !this.#tanker &&
        this.definition.convoy.members.some((m) => m.id === ship.id && m.convoyType === 'tanker')
      ) {
        this.#tanker = true;
        this.#notify?.('tanker');
      }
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
    if (
      group &&
      def.reinforcements &&
      encounter?.phase === 'DORMANT' &&
      s.timeS >= def.reinforcements.callAtS
    ) {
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
    const goal = def.objectives;
    const individual = 'merchantCount' in goal;
    for (const impact of s.impacts) {
      if (impact.ownerId === TARGET_SUBMARINE_ENTITY_ID) this.#struck.add(impact.targetId);
      if (
        impact.torpedoId > 0 &&
        (impact.ownerId === TARGET_SUBMARINE_ENTITY_ID || (!individual && !impact.ownerId))
      )
        this.#hits.add(impact.torpedoId);
    }
    if (s.artilleryEvents)
      for (const e of s.artilleryEvents) {
        if (e.kind === 'shipHit' && e.shipId === TARGET_SUBMARINE_ENTITY_ID && e.targetId)
          this.#struck.add(e.targetId);
      }
    if (individual && !this.#critical) {
      this.#critical =
        (sub.pressure?.hullIntegrity ?? 1) <=
        DEFAULT_SUBMARINE_COMBAT_DAMAGE_CONFIG.criticalThreshold;
      if (sub.damage)
        for (const id of SUBMARINE_SUBSYSTEM_IDS) {
          const status = sub.damage.subsystems[id].status;
          if (status === 'critical' || status === 'inoperative') this.#critical = true;
        }
    }
    const before = this.#grt;
    let afloat = 0;
    let unsettled = 0;
    for (const ship of s.ships) {
      if (ship.damageState === 'sunk') {
        this.#confirm(ship);
        continue;
      }
      if (individual && ship.contacts)
        for (const c of ship.contacts) {
          if (
            c.entityId === TARGET_SUBMARINE_ENTITY_ID &&
            (c.hasVisualLock || c.hasSubmergedTrack || c.active)
          )
            this.#lastLockS = s.timeS;
        }
      if (ship.shipClass !== 'merchantCargo' || this.#losses.has(ship.id)) continue;
      const value = individual ? 1 : (ship.tonnageGrt ?? 0);
      afloat += value;
      if (
        ship.damageState === 'heavilyDamaged' ||
        ship.structure?.sections.some(
          (section) => section.fire > 0 || (section.floodRate > 0 && section.flooding < 1),
        )
      )
        unsettled += individual && !this.#struck.has(ship.id) ? 0 : value;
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
    const x = sub.positionM.x;
    const remaining = sub.torpedoesRemaining + sub.sternTorpedoesRemaining;
    const shells = sub.deckGun?.ammoRemaining ?? 0;
    const unarmed =
      !remaining &&
      (!shells || !sub.deckGun?.condition) &&
      !s.torpedoes.some(
        (t) => (t.ownerId ?? TARGET_SUBMARINE_ENTITY_ID) === TARGET_SUBMARINE_ENTITY_ID,
      ) &&
      !s.ballisticShells?.length;
    let outcome: MissionScore['outcome'] | undefined;
    if (sub.pressure?.imploded) outcome = 'lost';
    else if (individual) {
      if (before <= goal.exceedGrt && this.#grt > goal.exceedGrt) this.#notify?.('tonnage');
      if (
        this.#merchants + (unarmed ? unsettled : afloat) < goal.merchantCount ||
        (!this.#sighted && !afloat)
      )
        outcome = 'impossible';
      else if (this.#sighted && this.#merchants >= goal.merchantCount) {
        if (!this.#withdrawFrom) {
          this.#withdrawFrom = sub.positionM;
          this.#lastLockS = s.timeS;
          this.#notify?.('breakContact');
        }
        const z = sub.positionM.z;
        const origin = this.#withdrawFrom;
        const centre = group?.referenceM ?? origin;
        this.#remainingM = Math.max(
          0,
          goal.withdrawM - Math.hypot(x - origin.x, z - origin.z),
          goal.exitRadiusM - Math.hypot(x - centre.x, z - centre.z),
        );
        this.#clearInS = Math.max(0, goal.clearTimeS - (s.timeS - this.#lastLockS));
        if (!this.#remainingM && !this.#clearInS) outcome = 'success';
      }
    } else {
      const { merchantGrt, withdrawWestM, optionalGrt } = goal;
      if (this.#exitX !== null && x <= this.#exitX) outcome = 'success';
      else if (this.#grt + (unarmed ? unsettled : afloat) < merchantGrt) outcome = 'impossible';
      else if (this.#exitX === null && this.#grt >= merchantGrt) {
        this.#exitX = Math.min(0, x) - withdrawWestM;
        this.#notify?.('withdraw');
      }
      if (optionalGrt && before < optionalGrt && this.#grt >= optionalGrt)
        this.#notify?.('optional');
    }
    if (!outcome) return;
    const start = def.initialSubmarine;
    this.#result = {
      outcome,
      ...(individual
        ? {
            secondary: {
              tanker: this.#tanker,
              tonnage: this.#grt > goal.exceedGrt,
              unscathed: outcome === 'success' && !this.#critical,
            },
          }
        : {}),
      ...(s.wolfpack
        ? {
            pack: {
              sunk: s.wolfpack.tally.sunk,
              grt: s.wolfpack.tally.grt,
              lost: s.wolfpack.tally.lost,
            },
          }
        : {}),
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
