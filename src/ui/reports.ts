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

const PHASE_REPORTS: Partial<Record<DiveState, readonly [string, string, ReportCategory]>> = {
  preparingDive: ['Bridge', 'Clear the bridge! Diesels declutched, preparing to dive.', 'report'],
  diving: ['Chief', 'Flooding main ballast. Planes to dive.', 'report'],
  crashDiving: ['Chief', 'ALARM! Crash dive — all hands forward!', 'alert'],
  surfacing: ['Chief', 'Blowing main ballast. Surfacing.', 'report'],
  ascending: ['Chief', 'Planes to rise.', 'report'],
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
        source: 'Helm',
        message: `Come to ${formatHeading(Math.round(v) % 360)}, aye.`,
        category: 'order',
      });
    });
    this.#settle(this.#depth, sub.targetDepthM, t, (v) => sink(this.#depthReport(v, t)));

    if (!this.#headingSteady && Math.abs(sub.headingDeg - sub.targetHeadingDeg) < 0.5) {
      this.#headingSteady = true;
      sink({
        timeS: t,
        source: 'Helm',
        message: `Steady on ${formatHeading(Math.round(sub.targetHeadingDeg) % 360)}.`,
        category: 'report',
      });
    }

    if (snapshot.diveState !== prev.diveState) {
      const entry = PHASE_REPORTS[snapshot.diveState];
      if (entry) sink({ timeS: t, source: entry[0], message: entry[1], category: entry[2] });
      if (snapshot.diveState === 'surfaced') {
        sink({
          timeS: t,
          source: 'Engine room',
          message: 'Boat surfaced. Diesels engaged.',
          category: 'report',
        });
      } else if (snapshot.diveState === 'submerged' && prev.diveState !== 'submerged') {
        sink({
          timeS: t,
          source: 'Chief',
          message: `Boat trimmed. Holding ${Math.round(sub.depthM)} m.`,
          category: 'report',
        });
      }
      if (
        isSubmergedPhase(snapshot.diveState) !== isSubmergedPhase(prev.diveState) &&
        snapshot.diveState !== 'surfaced'
      ) {
        sink({
          timeS: t,
          source: 'Engine room',
          message: 'Switching to electric motors.',
          category: 'report',
        });
      }
    }

    if (sub.periscopeRaised !== p.periscopeRaised) {
      sink({
        timeS: t,
        source: 'Control room',
        message: sub.periscopeRaised ? 'Up periscope.' : 'Down periscope.',
        category: 'order',
      });
    }
    if (sub.torpedoDoorState !== p.torpedoDoorState) {
      if (sub.torpedoDoorState === 'OPEN')
        sink({
          timeS: t,
          source: 'Torpedo room',
          message: 'Outer doors open.',
          category: 'report',
        });
      else if (sub.torpedoDoorState === 'CLOSED')
        sink({
          timeS: t,
          source: 'Torpedo room',
          message: 'Outer doors shut.',
          category: 'report',
        });
      else if (sub.torpedoDoorState === 'OPENING')
        sink({
          timeS: t,
          source: 'Torpedo room',
          message: 'Opening outer doors.',
          category: 'order',
        });
      else if (
        sub.torpedoDoorState === 'CLOSING' &&
        (p.torpedoDoorState === 'OPEN' || p.torpedoDoorState === 'OPENING') &&
        isTorpedoDepthExceeded(sub.depthM, this.#config)
      )
        sink({
          timeS: t,
          source: 'Torpedo room',
          message: formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth),
          category: 'alert',
        });
      else
        sink({
          timeS: t,
          source: 'Torpedo room',
          message: 'Closing outer doors.',
          category: 'order',
        });
    }
    if (sub.torpedoesRemaining < p.torpedoesRemaining) {
      sink({
        timeS: t,
        source: 'Torpedo room',
        message: `Bow tube fired! ${sub.torpedoesRemaining} remaining.`,
        category: 'event',
      });
    }
    if (sub.sternTorpedoesRemaining < p.sternTorpedoesRemaining) {
      sink({
        timeS: t,
        source: 'Torpedo room',
        message: `Stern tube V fired! ${sub.sternTorpedoesRemaining} remaining.`,
        category: 'event',
      });
    }
    for (const impact of snapshot.impacts) {
      if (this.#seenImpacts.has(impact.id)) continue;
      this.#seenImpacts.add(impact.id);
      sink({
        timeS: t,
        source: 'Sound room',
        message: 'Detonation — torpedo hit!',
        category: 'event',
      });
    }
    for (const ship of snapshot.ships) {
      const before = prev.ships.find((s) => s.id === ship.id);
      if (!before || before.damageState === ship.damageState) continue;
      if (ship.damageState === 'heavilyDamaged') {
        sink({
          timeS: t,
          source: 'Sound room',
          message: 'Breaking-up noises. Target is sinking.',
          category: 'event',
        });
      } else if (ship.damageState === 'sunk') {
        sink({
          timeS: t,
          source: 'Sound room',
          message: 'Target has gone down.',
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
            source: 'Chief',
            message: 'Exceeding normal operating depth — pressure hull creaking.',
            category: 'alert',
          });
        } else if (level === 'dangerous' && (prevLevel === 'none' || prevLevel === 'warning')) {
          sink({
            timeS: t,
            source: 'Chief',
            message: 'Dangerous depth! Hull straining — water ingress reported!',
            category: 'alert',
          });
        } else if (level === 'critical' && prevLevel !== 'imploded') {
          sink({
            timeS: t,
            source: 'Chief',
            message: 'CRITICAL PRESSURE! Hull buckling — surface immediately!',
            category: 'alert',
          });
        } else if (level === 'imploded') {
          sink({
            timeS: t,
            source: 'Control room',
            message: 'Pressure hull failure!',
            category: 'alert',
          });
        } else if (level === 'none' && prevLevel !== 'imploded') {
          sink({
            timeS: t,
            source: 'Chief',
            message: 'Back within safe operating depth. Hull strain easing.',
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
          source: 'Chief',
          message: 'Approaching test depth! Hull under strain.',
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
          source: 'Chief',
          message:
            seabed.impactIntensity > 0.12
              ? 'Bottom impact! Keel struck the seabed — check hull integrity!'
              : 'Keel resting gently on the seabed.',
          category: seabed.impactIntensity > 0.12 ? 'alert' : 'report',
        });
      } else if (!seabed.grounded && this.#wasGrounded) {
        sink({
          timeS: t,
          source: 'Chief',
          message: 'Clear of the seabed.',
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
      ? `${order.label}${order.fraction === 0 ? '' : ` — ${knots} kn`}, aye.`
      : `Make revolutions for ${knots} kn, aye.`;
    return { timeS: t, source: 'Engine room', message, category: 'order' };
  }

  #depthReport(depthM: number, t: number): Report {
    let message: string;
    if (depthM === 0) message = 'Surface, aye.';
    else if (depthM === this.#config.dive.minSubmergedDepthM)
      message = `Periscope depth, aye — ${depthM} m.`;
    else message = `Make depth ${Math.round(depthM)} m, aye.`;
    return { timeS: t, source: 'Chief', message, category: 'order' };
  }
}
