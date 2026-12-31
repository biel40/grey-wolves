import { t, type MessageKey } from '../i18n/index.ts';
import { SUBMARINE_TARGET_ID } from '../simulation/navalArtillery.ts';
import {
  SUBMARINE_SUBSYSTEM_IDS,
  getSubmarineSubsystems,
  type SubmarineSubsystemId,
  type SubsystemStatus,
} from '../simulation/submarineDamage.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';

export type CombatAlertPriority = 'low' | 'medium' | 'high' | 'critical';

const PRIORITY_RANK: Readonly<Record<CombatAlertPriority, number>> = Object.freeze({
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
});

const STATUS_SEVERITY: Readonly<Record<SubsystemStatus, number>> = Object.freeze({
  operational: 0,
  damaged: 1,
  critical: 2,
  inoperative: 3,
});

export interface CombatAlertConfig {
  readonly maxVisible: number;
  /** Default lifetime of a tactical notification in simulated seconds. */
  readonly durationS: number;
  /** Window within which repeated events of the same key fold into a grouped counter. */
  readonly groupWindowS: number;
  /** Minimum seconds before a dismissed/expired key can re-appear unless priority escalates. */
  readonly cooldownS: number;
  /** Hull integrity threshold at or below which `CRITICAL HULL INTEGRITY` triggers. */
  readonly criticalHullThreshold: number;
}

export const DEFAULT_COMBAT_ALERT_CONFIG: CombatAlertConfig = Object.freeze({
  maxVisible: 3,
  durationS: 4.8,
  groupWindowS: 6.0,
  cooldownS: 8.0,
  criticalHullThreshold: 0.35,
});

export interface CombatNotificationItem {
  readonly key: string;
  readonly messageKey: MessageKey;
  readonly priority: CombatAlertPriority;
  readonly createdAtS: number;
  readonly expiresAtS: number;
  readonly count: number;
}

interface MutableAlert {
  key: string;
  messageKey: MessageKey;
  priority: CombatAlertPriority;
  createdAtS: number;
  expiresAtS: number;
  count: number;
}

function subsystemAlertKey(
  id: SubmarineSubsystemId,
  status: Exclude<SubsystemStatus, 'operational'>,
): MessageKey {
  return `alert.subsystem.${id}.${status}` as MessageKey;
}

/**
 * Priority-ordered, grouped and frequency-throttled combat notification controller.
 * Pure TypeScript (no DOM): compares consecutive `SimulationSnapshot`s so salvos and
 * depth-charge sticks produce clear, concise Silent Hunter-style alerts without flooding the HUD.
 */
export class CombatNotificationQueue {
  readonly #cfg: CombatAlertConfig;
  readonly #active: MutableAlert[] = [];
  readonly #lastEmitted = new Map<string, number>();
  readonly #lastSubsystemStatus = new Map<SubmarineSubsystemId, SubsystemStatus>();
  #primed = false;
  #lastTick = -1;
  #lastArtilleryEventId = 0;
  #lastDepthChargeEventId = 0;
  #lastLeakRate = 0;
  #lastFlooding = 0;
  #criticalHullWarned = false;
  #version = 0;

  constructor(cfg: CombatAlertConfig = DEFAULT_COMBAT_ALERT_CONFIG) {
    this.#cfg = cfg;
  }

  /** Monotonic counter incremented whenever visible alert content changes. */
  get version(): number {
    return this.#version;
  }

  /** Currently visible alerts ordered by descending priority, then recency. */
  get visible(): readonly CombatNotificationItem[] {
    return this.#active;
  }

  /** Pushes or groups one notification directly (also usable by tests). */
  push(key: string, messageKey: MessageKey, priority: CombatAlertPriority, timeS: number): boolean {
    const existing = this.#active.find((item) => item.key === key);
    if (existing) {
      if (PRIORITY_RANK[priority] > PRIORITY_RANK[existing.priority]) {
        existing.priority = priority;
        existing.messageKey = messageKey;
      }
      existing.count++;
      existing.expiresAtS = timeS + this.#cfg.durationS;
      this.#lastEmitted.set(key, timeS);
      this.#sortAndTrim();
      this.#version++;
      return true;
    }

    const lastTime = this.#lastEmitted.get(key);
    if (
      lastTime !== undefined &&
      timeS - lastTime < this.#cfg.cooldownS &&
      priority !== 'critical'
    ) {
      return false;
    }

    const item: MutableAlert = {
      key,
      messageKey,
      priority,
      createdAtS: timeS,
      expiresAtS: timeS + this.#cfg.durationS,
      count: 1,
    };
    this.#active.push(item);
    this.#lastEmitted.set(key, timeS);
    this.#sortAndTrim();
    this.#version++;
    return true;
  }

  /** Observes a simulation snapshot, expires old alerts and enqueues new tactical events. */
  observe(snapshot: SimulationSnapshot): void {
    const timeS = snapshot.timeS;
    this.#expire(timeS);

    const sub = snapshot.submarine;
    if (!this.#primed) {
      this.#primed = true;
      this.#lastTick = snapshot.tick;
      for (const ev of snapshot.artilleryEvents ?? []) {
        this.#lastArtilleryEventId = Math.max(this.#lastArtilleryEventId, ev.id);
      }
      for (const ev of snapshot.depthChargeEvents ?? []) {
        this.#lastDepthChargeEventId = Math.max(this.#lastDepthChargeEventId, ev.id);
      }
      const subs = getSubmarineSubsystems(sub.damage);
      for (const id of SUBMARINE_SUBSYSTEM_IDS) {
        this.#lastSubsystemStatus.set(id, subs[id].status);
      }
      this.#lastLeakRate = sub.damage?.leakRatePerS ?? 0;
      this.#lastFlooding = sub.pressure?.flooding ?? 0;
      this.#criticalHullWarned =
        (sub.pressure?.hullIntegrity ?? 1) <= this.#cfg.criticalHullThreshold;
      return;
    }

    if (snapshot.tick === this.#lastTick) return;
    this.#lastTick = snapshot.tick;

    // 1. Direct artillery hits and close near-misses.
    for (const ev of snapshot.artilleryEvents ?? []) {
      if (ev.id <= this.#lastArtilleryEventId) continue;
      this.#lastArtilleryEventId = ev.id;
      if (
        ev.kind === 'submarineHit' &&
        (ev.targetId ?? SUBMARINE_TARGET_ID) === SUBMARINE_TARGET_ID
      ) {
        this.push('hullDamage', 'alert.hullDamage', 'high', timeS);
      } else if (ev.kind === 'waterImpact' && ev.nearMiss) {
        this.push('nearMiss', 'alert.nearMiss', 'low', timeS);
      }
    }

    for (const ev of snapshot.depthChargeEvents ?? []) {
      if (ev.id <= this.#lastDepthChargeEventId) continue;
      this.#lastDepthChargeEventId = ev.id;
      if (ev.kind === 'detonation') {
        const dist = Math.hypot(
          ev.positionM.x - sub.positionM.x,
          ev.positionM.z - sub.positionM.z,
          ev.depthM - sub.depthM,
        );
        if (dist <= 95 || (ev.damage ?? 0) > 0) {
          this.push(
            'depthChargeDetonation',
            'alert.depthChargeDetonation',
            (ev.damage ?? 0) > 0 ? 'high' : 'medium',
            timeS,
          );
        }
      }
    }

    // 3. Water ingress detection (breach onset or significant flooding rise).
    const leakRate = sub.damage?.leakRatePerS ?? 0;
    const flooding = sub.pressure?.flooding ?? 0;
    if (
      (leakRate > 0.001 && leakRate > this.#lastLeakRate + 0.001) ||
      (flooding >= 0.08 && this.#lastFlooding < 0.08)
    ) {
      this.push(
        'waterIngress',
        'alert.waterIngress',
        flooding >= 0.35 ? 'critical' : 'high',
        timeS,
      );
    }
    this.#lastLeakRate = leakRate;
    this.#lastFlooding = flooding;

    // 4. Critical hull integrity threshold.
    const hullIntegrity = sub.pressure?.hullIntegrity ?? 1;
    if (hullIntegrity <= this.#cfg.criticalHullThreshold && !this.#criticalHullWarned) {
      this.#criticalHullWarned = true;
      this.push('criticalHull', 'alert.criticalHull', 'critical', timeS);
    } else if (hullIntegrity > this.#cfg.criticalHullThreshold + 0.05) {
      this.#criticalHullWarned = false;
    }

    // 5. Subsystem status escalations (damaged -> critical -> inoperative).
    const subs = getSubmarineSubsystems(sub.damage);
    for (const id of SUBMARINE_SUBSYSTEM_IDS) {
      const nextStatus = subs[id].status;
      const prevStatus = this.#lastSubsystemStatus.get(id) ?? 'operational';
      this.#lastSubsystemStatus.set(id, nextStatus);
      if (
        nextStatus !== 'operational' &&
        STATUS_SEVERITY[nextStatus] > STATUS_SEVERITY[prevStatus]
      ) {
        const priority: CombatAlertPriority =
          nextStatus === 'inoperative' ? 'critical' : nextStatus === 'critical' ? 'high' : 'medium';
        this.push(`sub:${id}`, subsystemAlertKey(id, nextStatus), priority, timeS);
      }
    }
  }

  #expire(timeS: number): void {
    let removed = false;
    for (let i = this.#active.length - 1; i >= 0; i--) {
      if (timeS >= this.#active[i]!.expiresAtS) {
        this.#active.splice(i, 1);
        removed = true;
      }
    }
    if (removed) this.#version++;
  }

  #sortAndTrim(): void {
    this.#active.sort((a, b) => {
      const pr = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
      if (pr !== 0) return pr;
      return b.createdAtS - a.createdAtS;
    });
    if (this.#active.length > this.#cfg.maxVisible) {
      this.#active.length = this.#cfg.maxVisible;
    }
  }
}

/**
 * Compact Silent Hunter-styled HUD banner for priority-grouped tactical damage notifications.
 * Only mutates the DOM when the underlying `CombatNotificationQueue.version` changes.
 */
export class CombatNotificationBanner {
  readonly element: HTMLElement;
  readonly queue: CombatNotificationQueue;
  #lastVersion = -1;

  constructor(cfg: CombatAlertConfig = DEFAULT_COMBAT_ALERT_CONFIG) {
    this.queue = new CombatNotificationQueue(cfg);
    const root = document.createElement('div');
    root.className = 'combat-alerts';
    root.dataset['hud'] = 'combat-alerts';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'assertive');
    root.setAttribute('aria-label', t('alert.region'));
    this.element = root;
  }

  update(snapshot: SimulationSnapshot): void {
    this.queue.observe(snapshot);
    if (this.queue.version === this.#lastVersion) return;
    this.#lastVersion = this.queue.version;
    const items = this.queue.visible;
    this.element.replaceChildren();
    this.element.hidden = items.length === 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const pill = document.createElement('div');
      pill.className = 'combat-alert-pill';
      pill.dataset['priority'] = item.priority;
      pill.textContent =
        item.count > 1 ? `${t(item.messageKey)} ×${item.count}` : t(item.messageKey);
      this.element.append(pill);
    }
  }
}
