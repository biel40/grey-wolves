import { t as tr, type MessageKey } from '../i18n/index.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import type { StructuralStressLevel } from '../simulation/pressure.ts';
import { isTorpedoDepthExceeded } from '../simulation/torpedoes.ts';
import type { DiveState, SimulationSnapshot } from '../simulation/types.ts';
import { formatHeading, formatTorpedoDepthLimitMessage } from './format.ts';
import { ENGINE_ORDERS, engineOrderSpeedMps } from './helmController.ts';
import { mpsToKnots } from './units.ts';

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
}

export const DEFAULT_REPORT_SETTINGS: ReportSettings = Object.freeze({
  settleS: 0.6,
  depthWarnFraction: 0.75,
});

type Sink = (report: Report) => void;

/** [source key, message key, category]; text is translated when the report is emitted. */
const PHASE_REPORTS: Partial<Record<DiveState, readonly [MessageKey, MessageKey, ReportCategory]>> =
  {
    preparingDive: ['source.bridge', 'report.preparingDive', 'report'],
    diving: ['source.chief', 'report.diving', 'report'],
    crashDiving: ['source.chief', 'report.crashDiving', 'alert'],
    surfacing: ['source.chief', 'report.surfacing', 'report'],
    ascending: ['source.chief', 'report.ascending', 'report'],
  };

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
      this.#speed.value = this.#speed.reported = sub.targetSpeedMps;
      this.#heading.value = this.#heading.reported = sub.targetHeadingDeg;
      this.#depth.value = this.#depth.reported = sub.targetDepthM;
      this.#lastStressLevel = sub.pressure?.stressLevel ?? 'none';
      this.#wasGrounded = Boolean(sub.seabedContact?.grounded);
      for (const impact of snapshot.impacts) this.#seenImpacts.add(impact.id);
      return;
    }
    if (snapshot === prev || snapshot.tick === prev.tick) return;
    const p = prev.submarine;

    this.#settle(this.#speed, sub.targetSpeedMps, t, (v) => sink(this.#speedReport(v, t)));
    this.#settle(this.#heading, sub.targetHeadingDeg, t, (v) => {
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
      )
        sink({
          timeS: t,
          source: tr('source.torpedoRoom'),
          message: formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth),
          category: 'alert',
        });
      else
        sink({
          timeS: t,
          source: tr('source.torpedoRoom'),
          message: tr('report.doorsClosing'),
          category: 'order',
        });
    }
    if (sub.torpedoesRemaining < p.torpedoesRemaining) {
      sink({
        timeS: t,
        source: tr('source.torpedoRoom'),
        message: tr('report.bowFired', { remaining: sub.torpedoesRemaining }),
        category: 'event',
      });
    }
    if (sub.sternTorpedoesRemaining < p.sternTorpedoesRemaining) {
      sink({
        timeS: t,
        source: tr('source.torpedoRoom'),
        message: tr('report.sternFired', { remaining: sub.sternTorpedoesRemaining }),
        category: 'event',
      });
    }
    for (const impact of snapshot.impacts) {
      if (this.#seenImpacts.has(impact.id)) continue;
      this.#seenImpacts.add(impact.id);
      sink({
        timeS: t,
        source: tr('source.soundRoom'),
        message: tr('report.hit'),
        category: 'event',
      });
    }
    for (const ship of snapshot.ships) {
      const before = prev.ships.find((s) => s.id === ship.id);
      if (!before || before.damageState === ship.damageState) continue;
      if (ship.damageState === 'heavilyDamaged') {
        sink({
          timeS: t,
          source: tr('source.soundRoom'),
          message: tr('report.breakingUp'),
          category: 'event',
        });
      } else if (ship.damageState === 'sunk') {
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

  #speedReport(speedMps: number, t: number): Report {
    const order = ENGINE_ORDERS.find(
      (o) => Math.abs(engineOrderSpeedMps(o, this.#config) - speedMps) < 1e-6,
    );
    const knots = mpsToKnots(speedMps).toFixed(1);
    const message = order
      ? order.fraction === 0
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
}
