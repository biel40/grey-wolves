import {
  DEFAULT_SUBMARINE_CONFIG,
  DEFAULT_TORPEDO_ARMAMENT_CONFIG,
  type SubmarineConfig,
  type TorpedoArmamentConfig,
} from './config.ts';
import { areTorpedoTubesOperational, submarineTorpedoTubeScale } from './submarineDamage.ts';
import type { SubmarineCombatDamageState } from './submarineDamage.ts';

/**
 * Pure TypeScript torpedo tube, finite ammunition inventory and sequential reload queue
 * for the Type VII-C submarine (four independent bow tubes I–IV, architected to accept
 * stern tube V without refactoring).
 *
 * Single source of truth invariants:
 * - Each tube holds at most 1 torpedo (`hasTorpedo` or active `RELOADING` transfer).
 * - Reloading deducts 1 torpedo from `reserveAmmo` exactly when the reload starts.
 * - At most `maxConcurrentReloads` (default 1) tube reloads simultaneously per bank.
 * - No torpedo is ever regenerated, duplicated, or allowed to go negative.
 * - Conservation: `loadedInTubes + reloadingCount + reserveAmmo + launchedCount === initialTotal`
 *   (counting loaded torpedoes seated in temporarily disabled tubes so repair never loses/duplicates).
 */

export const TORPEDO_TUBE_STATUSES = ['READY', 'FIRING', 'EMPTY', 'RELOADING', 'DISABLED'] as const;

export type TorpedoTubeStatus = (typeof TORPEDO_TUBE_STATUSES)[number];

export type TorpedoTubeLocation = 'bow' | 'stern';

export type BowTubeId = 1 | 2 | 3 | 4;
export type TorpedoTubeId = BowTubeId | 5;

export const BOW_TUBE_IDS: readonly BowTubeId[] = Object.freeze([1, 2, 3, 4]);

/** Deterministic per-tube armament state. */
export interface TorpedoTubeSlot {
  readonly id: TorpedoTubeId;
  readonly location: TorpedoTubeLocation;
  /** Authoritative player-visible & simulation state of this tube. */
  readonly state: TorpedoTubeStatus;
  /** True when a torpedo is seated in this tube (preserved across temporary DISABLED state). */
  readonly hasTorpedo: boolean;
  /** True when this specific tube is individually disabled by damage. */
  readonly disabled: boolean;
  /** Remaining seconds in FIRING before transitioning to EMPTY. */
  readonly firingRemainingS: number;
  /** Remaining seconds in RELOADING before transitioning to READY. */
  readonly reloadRemainingS: number;
  /** Configured duration of the active reload cycle in seconds (for progress ratios). */
  readonly reloadDurationS: number;
}

/** Authoritative bow torpedo armament & inventory state stored on `SubmarineState`. */
export interface TorpedoArmamentState {
  /** Independent bow torpedo tubes (I, II, III, IV). */
  readonly bowTubes: readonly TorpedoTubeSlot[];
  /** Torpedoes stored in forward reserve racks (not seated in a tube or actively reloading). */
  readonly reserveAmmo: number;
  /** Number of bow tubes currently READY to launch. */
  readonly loadedCount: number;
  /** Number of bow tubes currently actively RELOADING (already deducted from `reserveAmmo`). */
  readonly reloadingCount: number;
  /** Total bow torpedoes launched during this patrol. */
  readonly launchedCount: number;
  /** Total initial bow torpedoes at patrol start (loaded + reserve). */
  readonly initialTotal: number;
  /** Global minimum launch interval remaining before the next launch, seconds. */
  readonly launchCooldownS: number;
  /** Ordered FIFO queue of empty bow tube IDs awaiting reload. */
  readonly reloadQueue: readonly BowTubeId[];
  /** Tube ID currently being reloaded, or null if idle. */
  readonly activeReloadTubeId: BowTubeId | null;
}

export const TORPEDO_EVENT_KINDS = [
  'launched',
  'reloadStarted',
  'reloadCompleted',
  'noTubeReady',
  'ammoDepleted',
  'depthBlocked',
  'doorsNotOpen',
  'tubesDisabled',
] as const;

export type TorpedoEventKind = (typeof TORPEDO_EVENT_KINDS)[number];

/** Deterministic gameplay event emitted by the torpedo armament system for audio/UI feedback. */
export interface TorpedoEvent {
  readonly id: number;
  readonly timeS: number;
  readonly kind: TorpedoEventKind;
  readonly tubeId?: TorpedoTubeId;
  readonly location: TorpedoTubeLocation;
  readonly remainingLoaded?: number;
  readonly reserveAmmo?: number;
}

const TIMER_EPSILON_S = 1e-9;

function clampNonNegativeInt(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return Math.max(0, Math.round(fallback));
  return Math.max(0, Math.round(value));
}

function clampNonNegativeS(value: number): number {
  if (!Number.isFinite(value) || value <= TIMER_EPSILON_S) return 0;
  return value;
}

/** Resolves the active armament config with safe fallback to defaults. */
export function resolveTorpedoArmamentConfig(
  config: Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
): TorpedoArmamentConfig {
  return config.torpedoArmament ?? DEFAULT_TORPEDO_ARMAMENT_CONFIG;
}

/**
 * Resolves the effective global minimum launch interval in seconds.
 * Honors custom overrides on either `config.torpedoArmament.minLaunchIntervalS`
 * or the legacy top-level `config.torpedoLaunchCooldownS`.
 */
export function effectiveTorpedoLaunchIntervalS(
  config: Pick<SubmarineConfig, 'torpedoLaunchCooldownS'> &
    Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
): number {
  const arm = resolveTorpedoArmamentConfig(config);
  if (arm.minLaunchIntervalS !== DEFAULT_TORPEDO_ARMAMENT_CONFIG.minLaunchIntervalS) {
    return Math.max(0, arm.minLaunchIntervalS);
  }
  return Math.max(0, config.torpedoLaunchCooldownS);
}

/**
 * Resolves the effective operational depth limit in metres.
 * Honors custom overrides on either `config.maxTorpedoOperationalDepth` or
 * `config.torpedoArmament.maxOperationalDepthM`.
 */
export function effectiveMaxTorpedoDepthM(
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> &
    Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
): number {
  const arm = config.torpedoArmament;
  if (config.maxTorpedoOperationalDepth !== DEFAULT_SUBMARINE_CONFIG.maxTorpedoOperationalDepth) {
    return config.maxTorpedoOperationalDepth;
  }
  return arm?.maxOperationalDepthM ?? config.maxTorpedoOperationalDepth;
}

/**
 * Total unlaunched bow torpedoes remaining (loaded in tubes including temporarily disabled
 * loaded tubes + actively reloading + reserve racks).
 */
export function totalRemainingBowTorpedoes(system: TorpedoArmamentState): number {
  let inTubes = 0;
  for (let i = 0; i < system.bowTubes.length; i++) {
    const tube = system.bowTubes[i]!;
    if (tube.hasTorpedo || tube.reloadRemainingS > 0) inTubes++;
  }
  return inTubes + system.reserveAmmo;
}

/** Recomputes derived counters (`loadedCount`, `reloadingCount`, `activeReloadTubeId`) cleanly. */
function finalizeArmamentState(
  bowTubes: readonly TorpedoTubeSlot[],
  reserveAmmo: number,
  launchedCount: number,
  initialTotal: number,
  launchCooldownS: number,
  reloadQueue: readonly BowTubeId[],
): TorpedoArmamentState {
  let loadedCount = 0;
  let reloadingCount = 0;
  let activeReloadTubeId: BowTubeId | null = null;
  for (let i = 0; i < bowTubes.length; i++) {
    const tube = bowTubes[i]!;
    if (tube.state === 'READY') loadedCount++;
    else if (tube.state === 'RELOADING') {
      reloadingCount++;
      if (activeReloadTubeId === null) activeReloadTubeId = tube.id as BowTubeId;
    }
  }
  return Object.freeze({
    bowTubes: Object.freeze(bowTubes),
    reserveAmmo: Math.max(0, Math.round(reserveAmmo)),
    loadedCount,
    reloadingCount,
    launchedCount: Math.max(0, Math.round(launchedCount)),
    initialTotal: Math.max(0, Math.round(initialTotal)),
    launchCooldownS: clampNonNegativeS(launchCooldownS),
    reloadQueue: Object.freeze(reloadQueue),
    activeReloadTubeId,
  });
}

/**
 * Creates a fresh patrol bow torpedo armament state:
 * 4 tubes loaded (READY), 8 torpedoes in reserve (12 total) by default.
 * If `overrideTotalBow` is provided (e.g. a test specifying `torpedoesRemaining: 2`),
 * loads up to `bowTubeCount` tubes first and places any remainder in reserve.
 */
export function createTorpedoArmamentState(
  config: Partial<Pick<SubmarineConfig, 'torpedoArmament'>> = DEFAULT_SUBMARINE_CONFIG,
  overrideTotalBow?: number,
  damage?: SubmarineCombatDamageState,
): TorpedoArmamentState {
  const arm = resolveTorpedoArmamentConfig(config);
  const tubeCount = Math.max(1, Math.min(4, Math.round(arm.bowTubeCount)));
  const defaultTotal =
    clampNonNegativeInt(arm.initialLoadedBow, 4) + clampNonNegativeInt(arm.initialBowReserve, 8);
  const totalBow =
    overrideTotalBow !== undefined && Number.isFinite(overrideTotalBow)
      ? Math.max(0, Math.round(overrideTotalBow))
      : defaultTotal;
  const actualLoaded = Math.min(tubeCount, totalBow, Math.max(0, Math.round(arm.initialLoadedBow)));
  const reserveAmmo = Math.max(0, totalBow - actualLoaded);
  const subsystemDead = !areTorpedoTubesOperational(damage);

  const bowTubes: TorpedoTubeSlot[] = [];
  for (let i = 0; i < tubeCount; i++) {
    const id = BOW_TUBE_IDS[i]!;
    const hasTorpedo = i < actualLoaded;
    bowTubes.push(
      Object.freeze({
        id,
        location: 'bow' as const,
        state: subsystemDead ? 'DISABLED' : hasTorpedo ? 'READY' : 'EMPTY',
        hasTorpedo,
        disabled: false,
        firingRemainingS: 0,
        reloadRemainingS: 0,
        reloadDurationS: Math.max(0.05, arm.reloadDurationS),
      }),
    );
  }
  return finalizeArmamentState(bowTubes, reserveAmmo, 0, totalBow, 0, []);
}

/** Sanitizes an existing or omitted `TorpedoArmamentState` so invariants always hold. */
export function sanitizeTorpedoArmamentState(
  existing: TorpedoArmamentState | undefined,
  fallbackTotalBow: number,
  fallbackCooldownS: number,
  config: SubmarineConfig,
  damage?: SubmarineCombatDamageState,
): TorpedoArmamentState {
  if (!existing) {
    const created = createTorpedoArmamentState(config, fallbackTotalBow, damage);
    const cd = clampNonNegativeS(fallbackCooldownS);
    return cd > 0 ? Object.freeze({ ...created, launchCooldownS: cd }) : created;
  }
  const arm = resolveTorpedoArmamentConfig(config);
  const subsystemDead = !areTorpedoTubesOperational(damage);
  const defaultDur = Math.max(0.05, arm.reloadDurationS);
  const tubes: TorpedoTubeSlot[] = [];
  const seenQueue = new Set<BowTubeId>();
  const cleanQueue: BowTubeId[] = [];

  for (let i = 0; i < 4; i++) {
    const id = BOW_TUBE_IDS[i]!;
    const src = existing.bowTubes[i];
    if (!src) {
      tubes.push(
        Object.freeze({
          id,
          location: 'bow' as const,
          state: subsystemDead ? 'DISABLED' : 'EMPTY',
          hasTorpedo: false,
          disabled: false,
          firingRemainingS: 0,
          reloadRemainingS: 0,
          reloadDurationS: defaultDur,
        }),
      );
      continue;
    }
    const disabled = Boolean(src.disabled);
    const reloadRemainingS = clampNonNegativeS(src.reloadRemainingS);
    const firingRemainingS = clampNonNegativeS(src.firingRemainingS);
    const reloadDurationS =
      Number.isFinite(src.reloadDurationS) && src.reloadDurationS > 0
        ? src.reloadDurationS
        : defaultDur;
    const hasTorpedo = Boolean(src.hasTorpedo) && reloadRemainingS <= 0 && firingRemainingS <= 0;
    const state: TorpedoTubeStatus =
      subsystemDead || disabled
        ? 'DISABLED'
        : firingRemainingS > 0
          ? 'FIRING'
          : reloadRemainingS > 0
            ? 'RELOADING'
            : hasTorpedo
              ? 'READY'
              : 'EMPTY';
    tubes.push(
      Object.freeze({
        id,
        location: 'bow' as const,
        state,
        hasTorpedo,
        disabled,
        firingRemainingS,
        reloadRemainingS,
        reloadDurationS,
      }),
    );
  }

  for (let i = 0; i < existing.reloadQueue.length; i++) {
    const id = existing.reloadQueue[i];
    if (!id || seenQueue.has(id)) continue;
    const tube = tubes[id - 1];
    if (tube && tube.state === 'EMPTY') {
      seenQueue.add(id);
      cleanQueue.push(id);
    }
  }

  const reserveAmmo = clampNonNegativeInt(existing.reserveAmmo, 0);
  const launchedCount = clampNonNegativeInt(existing.launchedCount, 0);
  const minTotal =
    tubes.reduce((acc, t) => acc + (t.hasTorpedo || t.reloadRemainingS > 0 ? 1 : 0), 0) +
    reserveAmmo +
    launchedCount;
  const initialTotal = Math.max(minTotal, clampNonNegativeInt(existing.initialTotal, minTotal));
  const launchCooldownS = clampNonNegativeS(
    Number.isFinite(existing.launchCooldownS) ? existing.launchCooldownS : fallbackCooldownS,
  );

  return finalizeArmamentState(
    tubes,
    reserveAmmo,
    launchedCount,
    initialTotal,
    launchCooldownS,
    cleanQueue,
  );
}

/** Returns the first bow tube currently in `READY` state (I -> II -> III -> IV), or null. */
export function findNextReadyBowTube(system: TorpedoArmamentState): TorpedoTubeSlot | null {
  for (let i = 0; i < system.bowTubes.length; i++) {
    const tube = system.bowTubes[i]!;
    if (tube.state === 'READY') return tube;
  }
  return null;
}

/** True when all bow torpedoes are completely exhausted (0 ready, 0 reloading, 0 reserve). */
export function isBowAmmoCompletelyDepleted(system: TorpedoArmamentState): boolean {
  if (system.reserveAmmo > 0) return false;
  for (let i = 0; i < system.bowTubes.length; i++) {
    const tube = system.bowTubes[i]!;
    if (tube.hasTorpedo || tube.reloadRemainingS > 0) return false;
  }
  return true;
}

/** Normalized reload progress in [0, 1] for a tube (0 when not reloading, 1 at completion). */
export function tubeReloadProgress(tube: TorpedoTubeSlot): number {
  if (tube.state !== 'RELOADING' || tube.reloadDurationS <= 0) return 0;
  const p = 1 - tube.reloadRemainingS / tube.reloadDurationS;
  return p <= 0 ? 0 : p >= 1 ? 1 : p;
}

export interface BowLaunchCommitResult {
  readonly system: TorpedoArmamentState;
  readonly tubeId: BowTubeId;
}

/**
 * Atomically consumes one READY bow tube:
 * - Transitions the selected tube `READY -> FIRING` (`hasTorpedo = false`)
 * - Increments `launchedCount`
 * - Sets the global launch cooldown (`minLaunchIntervalS`)
 * Returns `null` if no READY tube exists or cooldown is active.
 */
export function commitBowTubeLaunch(
  system: TorpedoArmamentState,
  config: SubmarineConfig,
): BowLaunchCommitResult | null {
  if (system.launchCooldownS > TIMER_EPSILON_S) return null;
  const readyTube = findNextReadyBowTube(system);
  if (!readyTube) return null;

  const arm = resolveTorpedoArmamentConfig(config);
  const firingDurationS = Math.max(0, arm.firingDurationS);
  const cooldownS = effectiveTorpedoLaunchIntervalS(config);
  const tubeId = readyTube.id as BowTubeId;

  const nextTubes = system.bowTubes.map((tube) => {
    if (tube.id !== tubeId) return tube;
    const immediateEmpty = firingDurationS <= TIMER_EPSILON_S;
    return Object.freeze({
      ...tube,
      state: immediateEmpty ? ('EMPTY' as const) : ('FIRING' as const),
      hasTorpedo: false,
      firingRemainingS: immediateEmpty ? 0 : firingDurationS,
    });
  });

  const nextQueue =
    firingDurationS <= TIMER_EPSILON_S && !system.reloadQueue.includes(tubeId)
      ? [...system.reloadQueue, tubeId]
      : system.reloadQueue;

  return {
    tubeId,
    system: finalizeArmamentState(
      nextTubes,
      system.reserveAmmo,
      system.launchedCount + 1,
      system.initialTotal,
      cooldownS,
      nextQueue,
    ),
  };
}

/** Applies the global launch interval after a stern launch so both banks share spacing. */
export function applyGlobalLaunchCooldown(
  system: TorpedoArmamentState,
  config: SubmarineConfig,
): TorpedoArmamentState {
  const cooldownS = effectiveTorpedoLaunchIntervalS(config);
  if (cooldownS <= system.launchCooldownS) return system;
  return Object.freeze({ ...system, launchCooldownS: cooldownS });
}

export interface TorpedoArmamentStepResult {
  readonly system: TorpedoArmamentState;
  readonly events: readonly TorpedoEvent[];
  readonly nextEventId: number;
}

/**
 * Advances the bow torpedo tube state machines, global launch interval and sequential
 * automatic reload queue by `dtS` seconds of simulation time.
 *
 * Guarantees:
 * - Respects simulation pause (caller only steps when `!paused`) and time compression.
 * - `FIRING` tubes finish their firing sequence and transition cleanly to `EMPTY`, entering the reload queue.
 * - At most `maxConcurrentReloads` (default 1) tube reloads at any time.
 * - Starting a reload consumes exactly 1 torpedo from `reserveAmmo` (never negative, never duplicated).
 * - Reloading a tube never blocks other `READY` tubes from firing.
 * - When `torpedoTubes` subsystem is `inoperative`, all tubes report `DISABLED` and reloads pause without losing ordnance.
 */
export function stepTorpedoArmament(
  system: TorpedoArmamentState,
  config: SubmarineConfig,
  dtS: number,
  timeS: number,
  nextEventId: number,
  damage?: SubmarineCombatDamageState,
): TorpedoArmamentStepResult {
  const arm = resolveTorpedoArmamentConfig(config);
  const subsystemDead = !areTorpedoTubesOperational(damage);
  const tubeScale = submarineTorpedoTubeScale(damage);
  const reloadDur = Math.max(0.05, arm.reloadDurationS);
  const maxConcurrent = Math.max(1, Math.round(arm.maxConcurrentReloads));

  let eventId = nextEventId;
  let emitted: TorpedoEvent[] | null = null;
  const pushEvent = (
    kind: TorpedoEventKind,
    tubeId: TorpedoTubeId,
    remainingLoaded: number,
    reserveAmmo: number,
  ): void => {
    emitted ??= [];
    emitted.push(
      Object.freeze({
        id: eventId++,
        timeS,
        kind,
        tubeId,
        location: 'bow',
        remainingLoaded,
        reserveAmmo,
      }),
    );
  };

  let reserveAmmo = system.reserveAmmo;
  const queue: BowTubeId[] = [...system.reloadQueue];
  const tubes: TorpedoTubeSlot[] = [...system.bowTubes];
  let changed = false;

  // 1. Sync DISABLED state with subsystem health & per-tube disable flag, and advance FIRING / RELOADING timers.
  const cooldownScale = Math.max(0.35, tubeScale);
  const nextCooldown = clampNonNegativeS(system.launchCooldownS - dtS * cooldownScale);
  if (nextCooldown !== system.launchCooldownS) changed = true;

  let activeReloadCount = 0;
  let completedTubeIds: BowTubeId[] | null = null;

  for (let i = 0; i < tubes.length; i++) {
    const tube = tubes[i]!;
    const isDisabled = subsystemDead || tube.disabled;

    if (isDisabled) {
      if (tube.state !== 'DISABLED') {
        tubes[i] = Object.freeze({ ...tube, state: 'DISABLED' });
        changed = true;
      }
      continue;
    }

    // Restoring from DISABLED (e.g. after repairAll): resume preserved state cleanly.
    if (tube.state === 'DISABLED') {
      const restoredState: TorpedoTubeStatus =
        tube.firingRemainingS > TIMER_EPSILON_S
          ? 'FIRING'
          : tube.reloadRemainingS > TIMER_EPSILON_S
            ? 'RELOADING'
            : tube.hasTorpedo
              ? 'READY'
              : 'EMPTY';
      tubes[i] = Object.freeze({ ...tube, state: restoredState });
      changed = true;
    }

    const cur = tubes[i]!;
    if (cur.state === 'FIRING') {
      const rem = clampNonNegativeS(cur.firingRemainingS - dtS);
      if (rem <= 0) {
        tubes[i] = Object.freeze({
          ...cur,
          state: 'EMPTY',
          firingRemainingS: 0,
        });
        const id = cur.id as BowTubeId;
        if (!queue.includes(id)) queue.push(id);
      } else {
        tubes[i] = Object.freeze({ ...cur, firingRemainingS: rem });
      }
      changed = true;
    } else if (cur.state === 'RELOADING') {
      // Intact tubes reload at 1.0x (exact 35.0 s); damaged tubes slow proportionally via submarineTorpedoTubeScale.
      const rem = clampNonNegativeS(cur.reloadRemainingS - dtS * tubeScale);
      if (rem <= 0) {
        tubes[i] = Object.freeze({
          ...cur,
          state: 'READY',
          hasTorpedo: true,
          reloadRemainingS: 0,
        });
        completedTubeIds ??= [];
        completedTubeIds.push(cur.id as BowTubeId);
      } else {
        tubes[i] = Object.freeze({ ...cur, reloadRemainingS: rem });
        activeReloadCount++;
      }
      changed = true;
    } else if (cur.state === 'EMPTY') {
      const id = cur.id as BowTubeId;
      if (!queue.includes(id)) {
        queue.push(id);
        changed = true;
      }
    }
  }

  // Prune any non-EMPTY entries from the reload queue (e.g. disabled tubes).
  for (let i = queue.length - 1; i >= 0; i--) {
    const id = queue[i]!;
    const tube = tubes[id - 1];
    if (!tube || tube.state !== 'EMPTY') {
      queue.splice(i, 1);
      changed = true;
    }
  }

  // Emit reloadCompleted events with accurate post-completion loaded count.
  if (completedTubeIds) {
    let loadedNow = 0;
    for (let i = 0; i < tubes.length; i++) {
      if (tubes[i]!.state === 'READY') loadedNow++;
    }
    for (let i = 0; i < completedTubeIds.length; i++) {
      pushEvent('reloadCompleted', completedTubeIds[i]!, loadedNow, reserveAmmo);
    }
  }

  // 2. Start next queued reload if a reload slot is free, tubes are operational, and reserve > 0.
  while (
    !subsystemDead &&
    activeReloadCount < maxConcurrent &&
    reserveAmmo > 0 &&
    queue.length > 0
  ) {
    const nextId = queue.shift()!;
    const idx = nextId - 1;
    const tube = tubes[idx];
    if (!tube || tube.state !== 'EMPTY' || tube.disabled) continue;

    // Consume 1 torpedo from reserve immediately upon starting reload (zero duplication).
    reserveAmmo -= 1;
    tubes[idx] = Object.freeze({
      ...tube,
      state: 'RELOADING',
      hasTorpedo: false,
      reloadRemainingS: reloadDur,
      reloadDurationS: reloadDur,
    });
    activeReloadCount++;
    changed = true;

    let loadedNow = 0;
    for (let i = 0; i < tubes.length; i++) {
      if (tubes[i]!.state === 'READY') loadedNow++;
    }
    pushEvent('reloadStarted', nextId, loadedNow, reserveAmmo);
  }

  if (!changed && !emitted) {
    return { system, events: EMPTY_TORPEDO_EVENTS, nextEventId: eventId };
  }

  return {
    system: finalizeArmamentState(
      tubes,
      reserveAmmo,
      system.launchedCount,
      system.initialTotal,
      nextCooldown,
      queue,
    ),
    events: emitted ? Object.freeze(emitted) : EMPTY_TORPEDO_EVENTS,
    nextEventId: eventId,
  };
}

export const EMPTY_TORPEDO_EVENTS: readonly TorpedoEvent[] = Object.freeze([]);

/** Prunes expired torpedo events older than `retentionS` seconds while appending new ones. */
export function mergeTorpedoEvents(
  previous: readonly TorpedoEvent[],
  added: readonly TorpedoEvent[],
  timeS: number,
  retentionS = 6,
): readonly TorpedoEvent[] {
  let kept: TorpedoEvent[] | null = null;
  for (let i = 0; i < previous.length; i++) {
    const ev = previous[i]!;
    if (timeS - ev.timeS <= retentionS) {
      if (kept) kept.push(ev);
    } else if (!kept) {
      kept = previous.slice(0, i);
    }
  }
  if (added.length === 0) {
    return kept ? Object.freeze(kept) : previous;
  }
  const base = kept ?? [...previous];
  for (let i = 0; i < added.length; i++) base.push(added[i]!);
  return Object.freeze(base);
}
