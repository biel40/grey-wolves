import { t as tr, type MessageKey } from '../i18n/index.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import { SUBMARINE_TARGET_ID } from '../simulation/navalArtillery.ts';
import type { StructuralStressLevel } from '../simulation/pressure.ts';
import { shipSurvivalStateOf } from '../simulation/shipStructure.ts';
import type { ShipSurvivalState } from '../simulation/structuralDamage.ts';
import { isTorpedoDepthExceeded } from '../simulation/torpedoes.ts';
import { ENGINE_ORDER_IDS } from '../simulation/propulsion.ts';
import type { DiveState, SimulationSnapshot, SubmarineState, Vec2 } from '../simulation/types.ts';
import { formatHeading, formatTorpedoDepthLimitMessage } from './format.ts';
import { ENGINE_ORDERS } from './helmController.ts';
import { mpsToKnots } from './units.ts';

/** Engine-room order identity: the telegraph position, or the ordered speed (m/s). */
function engineOrderKey(sub: SubmarineState): number {
  const p = sub.propulsion;
  if (!p) return sub.targetSpeedMps;
  return p.engineOrder !== null
    ? 1000 + ENGINE_ORDER_IDS.indexOf(p.engineOrder)
    : p.orderedSpeedMps;
}

/**
 * Crew reports derived from simulation transitions. Pure: it compares consecutive snapshots
 * and never invents state. Order confirmations wait until an order has been stable for
 * `settleS` of simulated time, so holding W/S does not flood the log.
 */
export type ReportCategory = 'order' | 'report' | 'event' | 'alert';

export interface Report {
  readonly timeS: number;
  readonly source: string;
  readonly message: string;
  readonly category: ReportCategory;
}

export interface ReportSettings {
  /** Seconds an order must stay unchanged before the crew confirms it. */
  readonly settleS: number;
  /** Fraction of max depth that triggers the depth warning (hysteresis below it). */
  readonly depthWarnFraction: number;
  /** Quiet gap after which enemy gunfire is reported again as a new bombardment, s. */
  readonly underFireRepeatS: number;
  /** A shell landing within this distance of the boat is reported as a near miss, m. */
  readonly nearMissM: number;
  /** Pack missions: how far off another boat's victims are still seen or heard breaking up, m. */
  readonly packEarshotM: number;
  /** Pack missions: how far off a depth-charge drop still concerns this boat, m. */
  readonly packChargesM: number;
  readonly nearMissRepeatS: number;
  /** Quiet gap after which a scrape or a collision course is reported again, s. */
  readonly collisionRepeatS: number;
}

export const DEFAULT_REPORT_SETTINGS: ReportSettings = Object.freeze({
  settleS: 0.6,
  depthWarnFraction: 0.75,
  underFireRepeatS: 45,
  nearMissM: 60,
  packEarshotM: 4000,
  packChargesM: 1500,
  nearMissRepeatS: 12,
  collisionRepeatS: 15,
});

type Sink = (report: Report) => void;

const helmReport = (timeS: number, message: string, category: Report['category']): Report => ({
  timeS,
  source: tr('source.helm'),
  message,
  category,
});

/** [source key, message key, category]; text is translated when the report is emitted. */
const PHASE_REPORTS: Partial<Record<DiveState, readonly [MessageKey, MessageKey, ReportCategory]>> =
  {
    preparingDive: ['source.bridge', 'report.preparingDive', 'report'],
    diving: ['source.chief', 'report.diving', 'report'],
    crashDiving: ['source.chief', 'report.crashDiving', 'alert'],
    surfacing: ['source.chief', 'report.surfacing', 'report'],
    ascending: ['source.chief', 'report.ascending', 'report'],
  };

const SURVIVAL_RANK: Readonly<Record<ShipSurvivalState, number>> = Object.freeze({
  OPERATIONAL: 0,
  DAMAGED: 1,
  CRITICAL: 2,
  DOOMED: 3,
  SUNK: 4,
});

interface Pending {
  value: number;
  sinceS: number;
  reported: number;
}

export class ReportGenerator {
  readonly #config: SubmarineConfig;
  readonly #settings: ReportSettings;
  #prev: SimulationSnapshot | null = null;
  readonly #speed: Pending = { value: Number.NaN, sinceS: 0, reported: Number.NaN };
  readonly #heading: Pending = { value: Number.NaN, sinceS: 0, reported: Number.NaN };
  readonly #depth: Pending = { value: Number.NaN, sinceS: 0, reported: Number.NaN };
  #headingSteady = true;
  #depthWarned = false;
  #lastStressLevel: StructuralStressLevel = 'none';
  #wasGrounded = false;
  readonly #seenImpacts = new Set<number>();
  readonly #ownTargets = new Set<string>();
  readonly #reportedShipStage = new Map<string, { generation: number; rank: number }>();
  #lastArtilleryEventId = 0;
  #lastDepthChargeEventId = 0;
  #lastAsdicPingId = 0;
  #lastTorpedoEventId = 0;
  #lastCollisionId = 0;
  #lastScrapeS = Number.NEGATIVE_INFINITY;
  #lastCollisionWarningS = Number.NEGATIVE_INFINITY;
  #lastTorpedoRejectS = new Map<string, number>();
  #lastEnemyFireS = Number.NEGATIVE_INFINITY;
  #lastDepthChargeReportS = Number.NEGATIVE_INFINITY;
  #lastAsdicPingReportS = Number.NEGATIVE_INFINITY;
  #lastNearMissS = Number.NEGATIVE_INFINITY;
  #lastDeckGunHitS = Number.NEGATIVE_INFINITY;
  #reportedDeckGunEmpty = false;
  #reportedDeckGunDestroyed = false;

  constructor(config: SubmarineConfig, settings: ReportSettings = DEFAULT_REPORT_SETTINGS) {
    this.#config = config;
    this.#settings = settings;
  }

  /** Feeds a snapshot; emits reports for what changed since the previous one. */
  observe(snapshot: SimulationSnapshot, sink: Sink): void {
    const prev = this.#prev;
    this.#prev = snapshot;
    const sub = snapshot.submarine;
    const t = snapshot.timeS;
    if (prev === null) {
      this.#speed.value = this.#speed.reported = engineOrderKey(sub);
      this.#heading.value = this.#heading.reported = sub.targetHeadingDeg;
      this.#depth.value = this.#depth.reported = sub.targetDepthM;
      this.#lastStressLevel = sub.pressure?.stressLevel ?? 'none';
      this.#wasGrounded = Boolean(sub.seabedContact?.grounded);
      for (const impact of snapshot.impacts) this.#seenImpacts.add(impact.id);
      for (const ship of snapshot.ships) {
        this.#reportedShipStage.set(ship.id, {
          generation: ship.spawnGeneration ?? 0,
          rank: SURVIVAL_RANK[shipSurvivalStateOf(ship)],
        });
      }
      for (const ev of snapshot.artilleryEvents ?? []) {
        this.#lastArtilleryEventId = Math.max(this.#lastArtilleryEventId, ev.id);
      }
      for (const ev of snapshot.depthChargeEvents ?? []) {
        this.#lastDepthChargeEventId = Math.max(this.#lastDepthChargeEventId, ev.id);
      }
      for (const ping of snapshot.asdicPings ?? []) {
        this.#lastAsdicPingId = Math.max(this.#lastAsdicPingId, ping.id);
      }
      for (const ev of snapshot.torpedoEvents ?? []) {
        this.#lastTorpedoEventId = Math.max(this.#lastTorpedoEventId, ev.id);
      }
      this.#lastCollisionId = snapshot.collisionEvents?.at(-1)?.id ?? 0;
      return;
    }
    if (snapshot === prev || snapshot.tick === prev.tick) return;
    const p = prev.submarine;

    this.#settle(this.#speed, engineOrderKey(sub), t, () => sink(this.#speedReport(sub, t)));
    this.#routeReports(p, sub, t, sink);
    this.#convoyAutopilotReports(p, sub, t, sink);
    // Under direct rudder, waypoint route or convoy autopilot the ordered course updates on its own:
    // nothing to acknowledge until the captain orders one.
    const course =
      sub.steering?.mode === 'manual' ||
      sub.route?.engaged ||
      sub.convoyAutopilot?.status === 'active'
        ? this.#heading.value
        : sub.targetHeadingDeg;
    this.#settle(this.#heading, course, t, (v) => {
      this.#headingSteady = false;
      sink({
        timeS: t,
        source: tr('source.helm'),
        message: tr('report.comeTo', { heading: formatHeading(Math.round(v) % 360) }),
        category: 'order',
      });
    });
    this.#settle(this.#depth, sub.targetDepthM, t, (v) => sink(this.#depthReport(v, t)));

    if (!this.#headingSteady && Math.abs(sub.headingDeg - sub.targetHeadingDeg) < 0.5) {
      this.#headingSteady = true;
      sink({
        timeS: t,
        source: tr('source.helm'),
        message: tr('report.steadyOn', {
          heading: formatHeading(Math.round(sub.targetHeadingDeg) % 360),
        }),
        category: 'report',
      });
    }

    if (snapshot.diveState !== prev.diveState) {
      const entry = PHASE_REPORTS[snapshot.diveState];
      if (entry)
        sink({ timeS: t, source: tr(entry[0]), message: tr(entry[1]), category: entry[2] });
      if (snapshot.diveState === 'surfaced') {
        sink({
          timeS: t,
          source: tr('source.engineRoom'),
          message: tr('report.surfaced'),
          category: 'report',
        });
      } else if (snapshot.diveState === 'submerged' && prev.diveState !== 'submerged') {
        sink({
          timeS: t,
          source: tr('source.chief'),
          message: tr('report.trimmed', { depth: Math.round(sub.depthM) }),
          category: 'report',
        });
      }
      if (
        isSubmergedPhase(snapshot.diveState) !== isSubmergedPhase(prev.diveState) &&
        snapshot.diveState !== 'surfaced'
      ) {
        sink({
          timeS: t,
          source: tr('source.engineRoom'),
          message: tr('report.electric'),
          category: 'report',
        });
      }
    }

    if (sub.periscopeRaised !== p.periscopeRaised) {
      sink({
        timeS: t,
        source: tr('source.controlRoom'),
        message: tr(sub.periscopeRaised ? 'report.upScope' : 'report.downScope'),
        category: 'order',
      });
    }
    if (sub.torpedoDoorState !== p.torpedoDoorState) {
      if (sub.torpedoDoorState === 'OPEN')
        sink({
          timeS: t,
          source: tr('source.torpedoRoom'),
          message: tr('report.doorsOpen'),
          category: 'report',
        });
      else if (sub.torpedoDoorState === 'CLOSED')
        sink({
          timeS: t,
          source: tr('source.torpedoRoom'),
          message: tr('report.doorsShut'),
          category: 'report',
        });
      else if (sub.torpedoDoorState === 'OPENING')
        sink({
          timeS: t,
          source: tr('source.torpedoRoom'),
          message: tr('report.doorsOpening'),
          category: 'order',
        });
      else if (
        sub.torpedoDoorState === 'CLOSING' &&
        (p.torpedoDoorState === 'OPEN' || p.torpedoDoorState === 'OPENING') &&
        isTorpedoDepthExceeded(sub.depthM, this.#config)
      ) {
        this.#lastTorpedoRejectS.set('depthBlocked', t);
        sink({
          timeS: t,
          source: tr('source.torpedoRoom'),
          message: formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth),
          category: 'alert',
        });
      } else
        sink({
          timeS: t,
          source: tr('source.torpedoRoom'),
          message: tr('report.doorsClosing'),
          category: 'order',
        });
    }
    this.#torpedoEventReports(snapshot, p, t, sink);
    // With other boats fighting nearby, the crew only reports what concerns or reaches this one.
    for (const impact of snapshot.impacts) {
      if (this.#seenImpacts.has(impact.id)) continue;
      this.#seenImpacts.add(impact.id);
      if ((impact.ownerId ?? SUBMARINE_TARGET_ID) !== SUBMARINE_TARGET_ID) continue;
      this.#ownTargets.add(impact.targetId);
      sink({
        timeS: t,
        source: tr('source.soundRoom'),
        message: tr('report.hit'),
        category: 'event',
      });
    }
    for (const ship of snapshot.ships) {
      const gen = ship.spawnGeneration ?? 0;
      const survival = shipSurvivalStateOf(ship);
      const rank = SURVIVAL_RANK[survival];
      const tracked = this.#reportedShipStage.get(ship.id);
      if (!tracked || tracked.generation !== gen) {
        this.#reportedShipStage.set(ship.id, { generation: gen, rank });
        continue;
      }
      if (rank <= tracked.rank) continue;
      tracked.rank = rank;
      if (
        !this.#ownTargets.has(ship.id) &&
        !this.#within(snapshot, ship.positionM, this.#settings.packEarshotM)
      )
        continue;
      if (survival === 'CRITICAL') {
        sink({
          timeS: t,
          source: tr('source.bridge'),
          message: tr('report.targetCritical'),
          category: 'event',
        });
      } else if (survival === 'DOOMED') {
        sink({
          timeS: t,
          source: tr('source.soundRoom'),
          message: tr('report.breakingUp'),
          category: 'event',
        });
      } else if (survival === 'SUNK') {
        sink({
          timeS: t,
          source: tr('source.soundRoom'),
          message: tr('report.sunk'),
          category: 'event',
        });
      }
    }

    const pressure = sub.pressure;
    if (pressure) {
      const level = pressure.stressLevel;
      if (level !== this.#lastStressLevel) {
        const prevLevel = this.#lastStressLevel;
        this.#lastStressLevel = level;
        if (level === 'warning' && prevLevel === 'none') {
          sink({
            timeS: t,
            source: tr('source.chief'),
            message: tr('report.stressWarning'),
            category: 'alert',
          });
        } else if (level === 'dangerous' && (prevLevel === 'none' || prevLevel === 'warning')) {
          sink({
            timeS: t,
            source: tr('source.chief'),
            message: tr('report.stressDangerous'),
            category: 'alert',
          });
        } else if (level === 'critical' && prevLevel !== 'imploded') {
          sink({
            timeS: t,
            source: tr('source.chief'),
            message: tr('report.stressCritical'),
            category: 'alert',
          });
        } else if (level === 'imploded') {
          sink({
            timeS: t,
            source: tr('source.controlRoom'),
            message: tr('report.imploded'),
            category: 'alert',
          });
        } else if (level === 'none' && prevLevel !== 'imploded') {
          sink({
            timeS: t,
            source: tr('source.chief'),
            message: tr('report.stressEased'),
            category: 'report',
          });
        }
      }
    } else {
      const warnAt = this.#config.maxDepthM * this.#settings.depthWarnFraction;
      if (!this.#depthWarned && sub.depthM >= warnAt) {
        this.#depthWarned = true;
        sink({
          timeS: t,
          source: tr('source.chief'),
          message: tr('report.testDepth'),
          category: 'alert',
        });
      } else if (this.#depthWarned && sub.depthM < warnAt - 5) {
        this.#depthWarned = false;
      }
    }

    this.#gunfireReports(snapshot, sink);
    this.#collisionReports(snapshot, sink);

    const seabed = sub.seabedContact;
    if (seabed) {
      if (seabed.grounded && !this.#wasGrounded) {
        sink({
          timeS: t,
          source: tr('source.chief'),
          message:
            seabed.impactIntensity > 0.12 ? tr('report.bottomImpact') : tr('report.bottomRest'),
          category: seabed.impactIntensity > 0.12 ? 'alert' : 'report',
        });
      } else if (!seabed.grounded && this.#wasGrounded) {
        sink({
          timeS: t,
          source: tr('source.chief'),
          message: tr('report.clearSeabed'),
          category: 'report',
        });
      }
      this.#wasGrounded = seabed.grounded;
    }
  }

  /** Hull contacts of the boat, and the lookout's warning before one. */
  #collisionReports(snapshot: SimulationSnapshot, sink: Sink): void {
    const t = snapshot.timeS;
    const { collisionRepeatS } = this.#settings;
    const alert = (message: string): void =>
      sink({ timeS: t, source: tr('source.controlRoom'), message, category: 'alert' });
    if (snapshot.collisionWarning) {
      if (t - this.#lastCollisionWarningS >= collisionRepeatS) alert(tr('report.collisionCourse'));
      this.#lastCollisionWarningS = t;
    }
    for (const ev of snapshot.collisionEvents ?? []) {
      if (ev.id <= this.#lastCollisionId) continue;
      this.#lastCollisionId = ev.id;
      const own =
        ev.a.id === SUBMARINE_TARGET_ID ? ev.a : ev.b.id === SUBMARINE_TARGET_ID ? ev.b : null;
      if (!own) continue;
      if (own.severity !== 'light') {
        alert(tr(`report.collision.${own.severity}`));
      } else {
        if (t - this.#lastScrapeS >= collisionRepeatS) alert(tr('report.collision.light'));
        this.#lastScrapeS = t;
      }
    }
  }

  /** Enemy gunfire and player 8.8 cm deck gun crew reports. */
  #gunfireReports(snapshot: SimulationSnapshot, sink: Sink): void {
    const sub = snapshot.submarine;
    const t = snapshot.timeS;
    const gun = sub.deckGun;
    if (gun) {
      if (gun.ammoRemaining <= 0 && !this.#reportedDeckGunEmpty) {
        this.#reportedDeckGunEmpty = true;
        sink({
          timeS: t,
          source: tr('source.deckGun'),
          message: tr('report.deckGunEmpty'),
          category: 'alert',
        });
      } else if (gun.ammoRemaining > 0) {
        this.#reportedDeckGunEmpty = false;
      }
      if (gun.state === 'DESTROYED' && !this.#reportedDeckGunDestroyed) {
        this.#reportedDeckGunDestroyed = true;
        sink({
          timeS: t,
          source: tr('source.deckGun'),
          message: tr('report.deckGunDestroyed'),
          category: 'alert',
        });
      } else if (gun.state !== 'DESTROYED') {
        this.#reportedDeckGunDestroyed = false;
      }
    }

    for (const ev of snapshot.artilleryEvents ?? []) {
      if (ev.id <= this.#lastArtilleryEventId) continue;
      this.#lastArtilleryEventId = ev.id;
      const isOwnDeckGun = ev.shipId === SUBMARINE_TARGET_ID;
      if (ev.kind === 'fire') {
        const pack = snapshot.wolfpack;
        const aim = pack && snapshot.artillery?.find((b) => b.shipId === ev.shipId);
        const atAlly = pack?.boats.some((b) => b.id === aim?.selectedTargetId);
        if (!isOwnDeckGun && !atAlly) {
          if (t - this.#lastEnemyFireS > this.#settings.underFireRepeatS) {
            sink({
              timeS: t,
              source: tr('source.bridge'),
              message: tr('report.underFire'),
              category: 'alert',
            });
          }
          this.#lastEnemyFireS = t;
        }
      } else if (ev.kind === 'shipHit' && isOwnDeckGun && ev.mountId !== 'flak') {
        if (t - this.#lastDeckGunHitS >= 3.5) {
          this.#lastDeckGunHitS = t;
          const msgKey: MessageKey =
            ev.damageZone === 'waterline'
              ? 'report.deckGunHitWaterline'
              : ev.fireIgnited
                ? 'report.deckGunHitFire'
                : 'report.deckGunHit';
          sink({
            timeS: t,
            source: tr('source.deckGun'),
            message: tr(msgKey),
            category: 'event',
          });
        }
      } else if (
        ev.kind === 'submarineHit' &&
        (ev.targetId ?? SUBMARINE_TARGET_ID) === SUBMARINE_TARGET_ID
      ) {
        const integrity = Math.round((sub.pressure?.hullIntegrity ?? 0) * 100);
        const dmg = sub.damage;
        const hitMsgKey: MessageKey =
          ev.subHitZone === 'waterline' && ev.floodingAdded
            ? 'report.shellHitFlooding'
            : ev.fireIgnited
              ? 'report.shellHitFire'
              : 'report.shellHit';
        sink({
          timeS: t,
          source: tr('source.chief'),
          message: tr(hitMsgKey, { integrity }),
          category: 'alert',
        });
        if (dmg && ev.subFaultKind === 'engines' && dmg.engines < 0.9) {
          sink({
            timeS: t,
            source: tr('source.engineRoom'),
            message: tr('report.shellHitEngines', { pct: Math.round(dmg.engines * 100) }),
            category: 'alert',
          });
        } else if (dmg && ev.subFaultKind === 'diving' && dmg.diving < 0.9) {
          sink({
            timeS: t,
            source: tr('source.chief'),
            message: tr('report.shellHitDiving', { pct: Math.round(dmg.diving * 100) }),
            category: 'alert',
          });
        } else if (dmg && ev.subFaultKind === 'steering' && dmg.steering < 0.9) {
          sink({
            timeS: t,
            source: tr('source.helm'),
            message: tr('report.shellHitSteering', { pct: Math.round(dmg.steering * 100) }),
            category: 'alert',
          });
        }
      } else if (
        ev.kind === 'waterImpact' &&
        !isOwnDeckGun &&
        t - this.#lastNearMissS >= this.#settings.nearMissRepeatS &&
        Math.hypot(ev.positionM.x - sub.positionM.x, ev.positionM.z - sub.positionM.z) <=
          this.#settings.nearMissM
      ) {
        this.#lastNearMissS = t;
        sink({
          timeS: t,
          source: tr('source.bridge'),
          message: tr('report.shellNearMiss'),
          category: 'report',
        });
      }
    }

    for (const ev of snapshot.depthChargeEvents ?? []) {
      if (ev.id <= this.#lastDepthChargeEventId) continue;
      this.#lastDepthChargeEventId = ev.id;
      if (
        ev.kind === 'drop' &&
        t - this.#lastDepthChargeReportS >= 14 &&
        this.#within(snapshot, ev.positionM, this.#settings.packChargesM)
      ) {
        this.#lastDepthChargeReportS = t;
        sink({
          timeS: t,
          source: tr('source.chief'),
          message: tr('report.depthCharges'),
          category: 'alert',
        });
      }
    }

    for (const ping of snapshot.asdicPings ?? []) {
      if (ping.id <= this.#lastAsdicPingId) continue;
      this.#lastAsdicPingId = ping.id;
      if (ping.hitTarget && t - this.#lastAsdicPingReportS >= 38) {
        this.#lastAsdicPingReportS = t;
        sink({
          timeS: t,
          source: tr('source.soundRoom'),
          message: tr('report.asdicPing'),
          category: 'alert',
        });
      }
    }
  }

  /** Always true on a lone patrol, where every event is the player's own business. */
  #within(snapshot: SimulationSnapshot, at: Vec2, rangeM: number): boolean {
    const own = snapshot.submarine.positionM;
    return !snapshot.wolfpack || Math.hypot(at.x - own.x, at.z - own.z) <= rangeM;
  }

  #routeReports(p: SubmarineState, sub: SubmarineState, t: number, sink: Sink): void {
    const before = p.route;
    const now = sub.route;
    if (!now) return;
    const wasEngaged = before?.engaged ?? false;
    if (now.engaged && !wasEngaged) {
      sink(helmReport(t, tr('report.routeEngaged', { n: now.activeIndex + 1 }), 'order'));
    } else if (now.engaged && before && now.activeIndex > before.activeIndex) {
      const message = tr('report.waypointReached', {
        n: now.activeIndex,
        next: now.activeIndex + 1,
      });
      sink(helmReport(t, message, 'report'));
    } else if (!now.engaged && wasEngaged) {
      // The course left standing is the captain's now: acknowledge it here, not as a new order.
      this.#heading.value = this.#heading.reported = sub.targetHeadingDeg;
      this.#headingSteady = true;
      if (now.activeIndex >= now.waypoints.length && now.waypoints.length > 0) {
        const heading = formatHeading(Math.round(sub.targetHeadingDeg) % 360);
        sink(helmReport(t, tr('report.routeComplete', { heading }), 'report'));
      } else {
        sink(helmReport(t, tr('report.routeCancelled'), 'order'));
      }
    }
  }

  #convoyAutopilotReports(p: SubmarineState, sub: SubmarineState, t: number, sink: Sink): void {
    const before = p.convoyAutopilot;
    const now = sub.convoyAutopilot;
    if (!now) return;
    const wasActive = before?.status === 'active';
    const isActive = now.status === 'active';
    const name = now.targetName || before?.targetName || '';

    if (isActive && !wasActive) {
      const heading = formatHeading(
        Math.round(now.orderedHeadingDeg ?? sub.targetHeadingDeg) % 360,
      );
      sink(helmReport(t, tr('report.convoyAutopilotEngaged', { name, heading }), 'order'));
      return;
    }

    if (isActive && wasActive) {
      if (now.contactStatus === 'lost' && before?.contactStatus === 'detected') {
        sink({
          timeS: t,
          source: tr('source.bridge'),
          message: tr('report.convoyAutopilotLost', { name }),
          category: 'alert',
        });
      } else if (now.lastRecoveredTimeS > (before?.lastRecoveredTimeS ?? 0)) {
        sink({
          timeS: t,
          source: tr('source.bridge'),
          message: tr('report.convoyAutopilotReacquired', { name }),
          category: 'event',
        });
      }
      return;
    }

    if (!isActive && wasActive) {
      this.#heading.value = this.#heading.reported = sub.targetHeadingDeg;
      this.#headingSteady = true;
      const heading = formatHeading(Math.round(sub.targetHeadingDeg) % 360);
      if (now.status === 'arrived') {
        sink(helmReport(t, tr('report.convoyAutopilotArrived', { name, heading }), 'event'));
      } else if (now.status === 'reachedEstimateNoContact') {
        sink({
          timeS: t,
          source: tr('source.bridge'),
          message: tr('report.convoyAutopilotReachedEstimate', { name }),
          category: 'alert',
        });
      } else if (now.status === 'targetDissolved') {
        sink(helmReport(t, tr('report.convoyAutopilotDissolved', { name }), 'event'));
      } else if (now.status === 'cancelled') {
        sink(helmReport(t, tr('report.convoyAutopilotCancelled'), 'order'));
      }
    }
  }

  #settle(pending: Pending, value: number, t: number, emit: (value: number) => void): void {
    if (value !== pending.value) {
      pending.value = value;
      pending.sinceS = t;
      return;
    }
    if (value !== pending.reported && t - pending.sinceS >= this.#settings.settleS) {
      pending.reported = value;
      emit(value);
    }
  }

  #speedReport(sub: SubmarineState, t: number): Report {
    const id = sub.propulsion?.engineOrder;
    const order = id ? ENGINE_ORDERS.find((o) => o.id === id) : undefined;
    const knots = mpsToKnots(sub.targetSpeedMps).toFixed(1);
    const message = order
      ? order.id === 'allStop'
        ? tr('report.engineStop', { order: order.label })
        : tr('report.engineOrder', { order: order.label, knots })
      : tr('report.revolutions', { knots });
    return { timeS: t, source: tr('source.engineRoom'), message, category: 'order' };
  }

  #depthReport(depthM: number, t: number): Report {
    let message: string;
    if (depthM === 0) message = tr('report.surfaceAye');
    else if (depthM === this.#config.dive.minSubmergedDepthM)
      message = tr('report.periscopeAye', { depth: depthM });
    else message = tr('report.depthAye', { depth: Math.round(depthM) });
    return { timeS: t, source: tr('source.chief'), message, category: 'order' };
  }

  #torpedoEventReports(
    snapshot: SimulationSnapshot,
    prevSub: SubmarineState,
    t: number,
    sink: Sink,
  ): void {
    const sub = snapshot.submarine;
    const events = snapshot.torpedoEvents;
    const roman = ['', 'I', 'II', 'III', 'IV', 'V'] as const;
    let sawBowLaunch = false;
    let sawSternLaunch = false;

    const allowReject = (key: string, cooldownS: number): boolean => {
      const last = this.#lastTorpedoRejectS.get(key);
      if (last !== undefined && t - last < cooldownS) return false;
      this.#lastTorpedoRejectS.set(key, t);
      return true;
    };

    if (events && events.length > 0) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!ev || ev.id <= this.#lastTorpedoEventId) continue;
        this.#lastTorpedoEventId = ev.id;
        const tubeLabel = ev.tubeId ? (roman[ev.tubeId] ?? String(ev.tubeId)) : '';
        switch (ev.kind) {
          case 'launched':
            if (ev.location === 'stern') {
              sawSternLaunch = true;
              sink({
                timeS: t,
                source: tr('source.torpedoRoom'),
                message: tr('report.sternFired', { remaining: sub.sternTorpedoesRemaining }),
                category: 'event',
              });
            } else {
              sawBowLaunch = true;
              sink({
                timeS: t,
                source: tr('source.torpedoRoom'),
                message: tr('report.bowTubeFired', {
                  tube: tubeLabel,
                  remaining: sub.torpedoesRemaining,
                }),
                category: 'event',
              });
            }
            break;
          case 'reloadStarted':
            sink({
              timeS: t,
              source: tr('source.torpedoRoom'),
              message: tr('report.torpedoReloadStarted', {
                tube: tubeLabel,
                reserve: ev.reserveAmmo ?? sub.torpedoSystem?.reserveAmmo ?? 0,
              }),
              category: 'order',
            });
            break;
          case 'reloadCompleted':
            sink({
              timeS: t,
              source: tr('source.torpedoRoom'),
              message: tr('report.torpedoReloadCompleted', { tube: tubeLabel }),
              category: 'report',
            });
            break;
          case 'noTubeReady':
            if (allowReject('noTubeReady', 2.5)) {
              sink({
                timeS: t,
                source: tr('source.torpedoRoom'),
                message: tr('report.torpedoNoTubeReady'),
                category: 'report',
              });
            }
            break;
          case 'ammoDepleted':
            if (allowReject('ammoDepleted', 3.0)) {
              sink({
                timeS: t,
                source: tr('source.torpedoRoom'),
                message: tr('report.torpedoAmmoDepleted'),
                category: 'alert',
              });
            }
            break;
          case 'depthBlocked':
            if (allowReject('depthBlocked', 2.5)) {
              sink({
                timeS: t,
                source: tr('source.torpedoRoom'),
                message: formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth),
                category: 'alert',
              });
            }
            break;
          case 'doorsNotOpen':
            if (allowReject('doorsNotOpen', 2.5)) {
              sink({
                timeS: t,
                source: tr('source.torpedoRoom'),
                message: tr('report.torpedoDoorsClosed'),
                category: 'report',
              });
            }
            break;
          case 'tubesDisabled':
            if (allowReject('tubesDisabled', 3.0)) {
              sink({
                timeS: t,
                source: tr('source.torpedoRoom'),
                message: tr('report.torpedoTubesDisabled'),
                category: 'alert',
              });
            }
            break;
        }
      }
    }

    if (!sawBowLaunch && sub.torpedoesRemaining < prevSub.torpedoesRemaining) {
      sink({
        timeS: t,
        source: tr('source.torpedoRoom'),
        message: tr('report.bowFired', { remaining: sub.torpedoesRemaining }),
        category: 'event',
      });
    }
    if (!sawSternLaunch && sub.sternTorpedoesRemaining < prevSub.sternTorpedoesRemaining) {
      sink({
        timeS: t,
        source: tr('source.torpedoRoom'),
        message: tr('report.sternFired', { remaining: sub.sternTorpedoesRemaining }),
        category: 'event',
      });
    }
  }
}
