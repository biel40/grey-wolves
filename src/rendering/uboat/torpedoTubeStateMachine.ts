/**
 * Deterministic per-tube visual and audio presentation state machine for the
 * Type VII-C submarine's five torpedo tubes (Bow I-IV, Stern V).
 *
 * Pure TypeScript (no Babylon, DOM or Web Audio dependencies) so transitions,
 * kinematic curves, frame-rate invariance and event deduplication are fully
 * unit-testable and allocation-free in the render loop.
 */

export type TorpedoTubeIndex = 1 | 2 | 3 | 4 | 5;

export const TORPEDO_TUBE_INDICES: readonly TorpedoTubeIndex[] = Object.freeze([1, 2, 3, 4, 5]);

/** Deterministic presentation states per torpedo tube. */
export type TorpedoTubeVisualState =
  'CLOSED' | 'OPENING' | 'OPEN' | 'FIRING' | 'EMPTY_OPEN' | 'CLOSING';

/** Synchronized presentation/audio events emitted at most once per transition. */
export type TorpedoTubeEventKind =
  | 'unlock'
  | 'doorOpeningStart'
  | 'doorOpeningStop'
  | 'openComplete'
  | 'launchImpact'
  | 'underwaterTurbulence'
  | 'doorClosingStart'
  | 'doorClosingStop'
  | 'closeComplete';

export interface TorpedoTubeEvent {
  readonly kind: TorpedoTubeEventKind;
  readonly tube: TorpedoTubeIndex;
}

/** Configurable timing and kinematic parameters for torpedo tube presentation. */
export interface TorpedoTubeAnimConfig {
  /** Total opening duration per tube (s), excluding optional group stagger. Default ~2.4 s. */
  readonly openDurationS: number;
  /** Total closing duration per tube (s), excluding optional group stagger. Default ~2.3 s. */
  readonly closeDurationS: number;
  /** Initial interlock unlatch / break-seal duration before heavy shutter sweep (s). */
  readonly unlockDurationS: number;
  /** Duration a tube remains in FIRING while the torpedo clears the bore and air vents (s). */
  readonly firingDurationS: number;
  /** Delay after launch impulse before the localized underwater turbulence peak triggers (s). */
  readonly turbulenceDelayS: number;
  /**
   * Normalized outer shutter progress [0, 1] at which the recessed circular pressure-tight
   * inner tube door (Mündungsklappe) begins swinging open / finishes closing.
   */
  readonly innerDoorStartFrac: number;
  readonly innerDoorEndFrac: number;
  /** Subtle per-tube start stagger when all 5 tubes are operated together (Tubes I..V, s). */
  readonly groupOpenStaggerS: readonly [number, number, number, number, number];
  /** Subtle per-tube start stagger when all 5 tubes close together (Tubes I..V, s). */
  readonly groupCloseStaggerS: readonly [number, number, number, number, number];
  /**
   * Outward unseat clearance normal to the bow hull plating before aft retraction (m).
   * Kept deliberately tight (~4.8 cm) so open shutters hug the hull with zero wing silhouette.
   */
  readonly bowOutwardClearanceM: number;
  /** Subtle hull-parallel yaw cant during bow shutter retraction (rad, ~2.5 deg). */
  readonly bowRetractCantRad: number;
  /** Restrained outer door swing angle for stern Tube V (rad, ~81 deg, compact & clear of rudder). */
  readonly outerTravelRadStern: number;
  /**
   * Recessed top-hinged circular inner muzzle door swing angle for bow tubes I-IV (rad, ~84 deg).
   * Pivots upward strictly inside the recessed launch bay (zero external protrusion).
   */
  readonly innerTravelRadBow: number;
}

export const DEFAULT_TORPEDO_TUBE_ANIM_CONFIG: TorpedoTubeAnimConfig = Object.freeze({
  openDurationS: 2.38,
  closeDurationS: 2.28,
  unlockDurationS: 0.28,
  firingDurationS: 0.95,
  turbulenceDelayS: 0.08,
  innerDoorStartFrac: 0.22,
  innerDoorEndFrac: 0.92,
  groupOpenStaggerS: Object.freeze([0.0, 0.06, 0.13, 0.19, 0.09] as const),
  groupCloseStaggerS: Object.freeze([0.0, 0.05, 0.11, 0.17, 0.08] as const),
  bowOutwardClearanceM: 0.065,
  bowRetractCantRad: 0.036,
  outerTravelRadStern: 1.42,
  innerTravelRadBow: 1.57,
});

/** Read-only snapshot of a single tube's presentation state. */
export interface TorpedoTubeSnapshot {
  readonly tube: TorpedoTubeIndex;
  readonly state: TorpedoTubeVisualState;
  /** Linear normalized progress in [0, 1] (0 = closed, 1 = open). */
  readonly progress: number;
  /** Eased mechanical outer hull shutter fraction in [0, 1] (0 = flush closed, 1 = retracted/open). */
  readonly outerShutterFraction: number;
  /**
   * Bow shutter outward unseat fraction in [0, 1] (ramps up first during unlatch so the
   * shutter clears the hull plating cleanly before sliding aft).
   */
  readonly outerUnseatFraction: number;
  /**
   * Bow shutter aft hull-hugging retraction fraction in [0, 1] (glides aft after unseating).
   */
  readonly outerSlideFraction: number;
  /**
   * Eased outer shutter rotation angle in radians (subtle cant on bow tubes, restrained
   * vertical-hinge swing on stern Tube V).
   */
  readonly outerShutterAngleRad: number;
  /** Eased mechanical inner recessed circular tube door fraction in [0, 1] (bow tubes I-IV). */
  readonly innerDoorFraction: number;
  /** Eased mechanical inner recessed tube door pitch angle in radians (bow tubes I-IV). */
  readonly innerDoorAngleRad: number;
  /** True while a torpedo is seated in this tube bore. */
  readonly loaded: boolean;
  /** True while the shutter is actively moving through water (drives audio/bubbles). */
  readonly moving: boolean;
  /** Elapsed time inside the current state (s). */
  readonly phaseTimeS: number;
}

interface MutableTubeState {
  readonly tube: TorpedoTubeIndex;
  state: TorpedoTubeVisualState;
  progress: number;
  outerShutterFraction: number;
  outerUnseatFraction: number;
  outerSlideFraction: number;
  outerShutterAngleRad: number;
  innerDoorFraction: number;
  innerDoorAngleRad: number;
  loaded: boolean;
  moving: boolean;
  phaseTimeS: number;
  pendingDelayS: number;
  unlockEmitted: boolean;
  moveSoundActive: boolean;
  turbulenceEmitted: boolean;
  closeAfterFiring: boolean;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/** C2-continuous quintic smoothstep for weighted mechanical acceleration/deceleration. */
function smootherstep(t: number): number {
  const u = clamp01(t);
  return u * u * u * (u * (u * 6 - 15) + 10);
}

/**
 * Mechanical hydraulic shutter kinematic profile in [0, 1] with subtle acceleration,
 * hydrodynamic mid-travel weight, and damped end-stop seating (strictly 0 at 0, 1 at 1).
 */
export function shutterMechanicalProfile(progress: number, closing: boolean): number {
  const u = clamp01(progress);
  if (u <= 0) return 0;
  if (u >= 1) return 1;

  if (closing) {
    // Closing: reverse travel from 1 -> 0.
    // Smooth acceleration off the open stop, weighty drag-resisted pull-in,
    // soft hydraulic deceleration into the watertight hull seat (zero hull clipping).
    const c = 1 - u; // 0 at start of close, 1 when fully seated
    if (c < 0.1) {
      const k = c / 0.1;
      return 1 - 0.04 * k * k * (2 - k);
    }
    if (c < 0.92) {
      const k = (c - 0.1) / 0.82;
      return 1 - (0.04 + 0.94 * smootherstep(k));
    }
    // Final 8%: firm damped seating into the gasket bevel.
    const k = (c - 0.92) / 0.08;
    return 0.02 * (1 - k * k * (3 - 2 * k));
  }

  // Opening:
  // Stage 1 (0..0.12): interlock unlatch / break-seal creep against sea pressure (3% travel).
  if (u < 0.12) {
    const k = u / 0.12;
    return 0.03 * k * k * (2 - k);
  }
  // Stage 2 (0.12..0.93): weighty damped hydraulic sweep against water drag.
  if (u < 0.93) {
    const k = (u - 0.12) / 0.81;
    return 0.03 + 0.97 * smootherstep(k);
  }
  // Stage 3 (0.93..1.0): subtle damped mechanical end-stop bumper settle (~1.0 deg recoil).
  const k = (u - 0.93) / 0.07;
  const settle = 0.008 * Math.sin(k * Math.PI) * (1 - k);
  return 1 + settle;
}

/**
 * Two-stage bow shutter kinematics:
 * - `unseat`: shifts subtly outward (~4.8 cm) during the opening 0..0.18 window (and pulls back
 *   flush into the hull bezel during the final 0.18..0 closing window).
 * - `slide`: glides smoothly aft along the hull contour once unseated (0.14..0.95) with subtle
 *   acceleration, weighted hydraulic travel and damped end-stop seating.
 */
export function bowShutterUnseatProfile(progress: number): number {
  const u = clamp01(progress);
  if (u <= 0) return 0;
  if (u >= 0.18) return 1;
  return smootherstep(u / 0.18);
}

export function bowShutterSlideProfile(progress: number, closing: boolean): number {
  const u = clamp01(progress);
  if (u <= 0.12) return 0;
  if (u >= 1) return 1;
  const local = clamp01((u - 0.12) / 0.88);
  return shutterMechanicalProfile(local, closing);
}

/**
 * Recessed top-hinged circular inner pressure door (Mündungsklappe) kinematic profile.
 * Pivots upward cleanly inside the recessed launch bay after the outer hull shutter slides
 * clear, and closes ahead of the outer hull shutter re-seating.
 */
export function innerMuzzleDoorProfile(
  outerProgress: number,
  config: TorpedoTubeAnimConfig = DEFAULT_TORPEDO_TUBE_ANIM_CONFIG,
): number {
  const span = Math.max(1e-4, config.innerDoorEndFrac - config.innerDoorStartFrac);
  const local = clamp01((outerProgress - config.innerDoorStartFrac) / span);
  return smootherstep(local);
}

/**
 * Deterministic controller managing all 5 independent Type VII-C torpedo tubes.
 * Integrates with gameplay commands while guaranteeing valid state transitions,
 * deduplicated audio/FX events and zero per-frame heap allocations.
 */
export class TorpedoTubeController {
  readonly config: TorpedoTubeAnimConfig;
  readonly #tubes: readonly MutableTubeState[];
  readonly #events: Array<{ kind: TorpedoTubeEventKind; tube: TorpedoTubeIndex }> = [];
  #eventCount = 0;

  constructor(
    config: Partial<TorpedoTubeAnimConfig> = {},
    initialLoaded: readonly [boolean, boolean, boolean, boolean, boolean] = [
      true,
      true,
      true,
      true,
      true,
    ],
  ) {
    this.config = Object.freeze({
      ...DEFAULT_TORPEDO_TUBE_ANIM_CONFIG,
      ...config,
    });
    this.#tubes = TORPEDO_TUBE_INDICES.map((tube, idx) => ({
      tube,
      state: 'CLOSED',
      progress: 0,
      outerShutterFraction: 0,
      outerUnseatFraction: 0,
      outerSlideFraction: 0,
      outerShutterAngleRad: 0,
      innerDoorFraction: 0,
      innerDoorAngleRad: 0,
      loaded: initialLoaded[idx] ?? true,
      moving: false,
      phaseTimeS: 0,
      pendingDelayS: 0,
      unlockEmitted: false,
      moveSoundActive: false,
      turbulenceEmitted: false,
      closeAfterFiring: false,
    }));
  }

  /** Read-only view of a single tube's state (zero allocations). */
  getTube(tube: TorpedoTubeIndex): TorpedoTubeSnapshot {
    return this.#tubes[tube - 1]!;
  }

  /** Read-only view of all five tubes (Tubes I-V). */
  get tubes(): readonly TorpedoTubeSnapshot[] {
    return this.#tubes;
  }

  /** True if any tube door is currently in physical motion. */
  get anyMoving(): boolean {
    for (let i = 0; i < this.#tubes.length; i++) {
      if (this.#tubes[i]!.moving) return true;
    }
    return false;
  }

  /** Resets all tubes to CLOSED (e.g., on scenario restart). */
  reset(
    loaded: readonly [boolean, boolean, boolean, boolean, boolean] = [true, true, true, true, true],
  ): void {
    this.#eventCount = 0;
    for (let i = 0; i < this.#tubes.length; i++) {
      const t = this.#tubes[i]!;
      t.state = 'CLOSED';
      t.progress = 0;
      t.outerShutterFraction = 0;
      t.outerUnseatFraction = 0;
      t.outerSlideFraction = 0;
      t.outerShutterAngleRad = 0;
      t.innerDoorFraction = 0;
      t.innerDoorAngleRad = 0;
      t.loaded = loaded[i] ?? true;
      t.moving = false;
      t.phaseTimeS = 0;
      t.pendingDelayS = 0;
      t.unlockEmitted = false;
      t.moveSoundActive = false;
      t.turbulenceEmitted = false;
      t.closeAfterFiring = false;
    }
  }

  /**
   * Orders a single tube to open. Valid only from CLOSED.
   * Returns true if the transition was accepted.
   */
  openTube(tube: TorpedoTubeIndex, startDelayS = 0): boolean {
    const t = this.#tubes[tube - 1];
    if (!t || t.state !== 'CLOSED') return false;
    t.state = 'OPENING';
    t.phaseTimeS = 0;
    t.pendingDelayS = Math.max(0, startDelayS);
    t.unlockEmitted = false;
    t.moveSoundActive = false;
    t.moving = false;
    return true;
  }

  /**
   * Orders a single tube to close. Valid only from OPEN or EMPTY_OPEN.
   * Returns true if the transition was accepted.
   */
  closeTube(tube: TorpedoTubeIndex, startDelayS = 0): boolean {
    const t = this.#tubes[tube - 1];
    if (!t || (t.state !== 'OPEN' && t.state !== 'EMPTY_OPEN')) return false;
    t.state = 'CLOSING';
    t.phaseTimeS = 0;
    t.pendingDelayS = Math.max(0, startDelayS);
    t.moveSoundActive = false;
    t.moving = false;
    return true;
  }

  /**
   * Orders all eligible tubes to open with the configured hydraulic manifold stagger.
   */
  openAll(): void {
    for (let i = 0; i < this.#tubes.length; i++) {
      this.openTube((i + 1) as TorpedoTubeIndex, this.config.groupOpenStaggerS[i] ?? 0);
    }
  }

  /**
   * Orders all eligible open tubes to close with the configured hydraulic manifold stagger.
   */
  closeAll(): void {
    for (let i = 0; i < this.#tubes.length; i++) {
      this.closeTube((i + 1) as TorpedoTubeIndex, this.config.groupCloseStaggerS[i] ?? 0);
    }
  }

  /**
   * Forces a tube closed when an operational safety constraint triggers (e.g. diving past
   * `maxTorpedoOperationalDepth`). Handles OPEN, EMPTY_OPEN, mid-travel OPENING (reversing
   * cleanly from current progress without snapping or overlapping audio) and FIRING (queues
   * closing immediately upon firing completion). Never affects already-closed or closing tubes.
   */
  forceCloseTube(tube: TorpedoTubeIndex, startDelayS = 0): boolean {
    const t = this.#tubes[tube - 1];
    if (!t || t.state === 'CLOSED' || t.state === 'CLOSING') return false;
    if (t.state === 'OPEN' || t.state === 'EMPTY_OPEN') {
      return this.closeTube(tube, startDelayS);
    }
    if (t.state === 'FIRING') {
      t.closeAfterFiring = true;
      return true;
    }
    // Interrupting OPENING mid-travel: stop opening motion audio cleanly and close from exact progress.
    if (t.moveSoundActive) {
      t.moveSoundActive = false;
      this.#pushEvent('doorOpeningStop', t.tube);
    }
    t.pendingDelayS = 0;
    if (t.progress <= 0.005) {
      t.state = 'CLOSED';
      t.progress = 0;
      t.phaseTimeS = 0;
      t.moving = false;
      t.unlockEmitted = false;
      this.#updateKinematics(t, true);
      return true;
    }
    const closeDur = Math.max(0.05, this.config.closeDurationS);
    t.state = 'CLOSING';
    t.phaseTimeS = (1 - t.progress) * closeDur;
    t.moving = true;
    this.#updateKinematics(t, true);
    return true;
  }

  /** Forces all open, opening, or firing tubes closed cleanly (operational depth auto-close). */
  forceCloseAll(): void {
    for (let i = 0; i < this.#tubes.length; i++) {
      this.forceCloseTube((i + 1) as TorpedoTubeIndex, this.config.groupCloseStaggerS[i] ?? 0);
    }
  }

  /**
   * Marks a tube as loaded (e.g., when sandbox bow reserves cycle back to a tube).
   * Transitions EMPTY_OPEN -> OPEN if the tube is already open and idle.
   */
  reloadTube(tube: TorpedoTubeIndex): boolean {
    const t = this.#tubes[tube - 1];
    if (!t || t.state === 'FIRING') return false;
    t.loaded = true;
    if (t.state === 'EMPTY_OPEN') {
      t.state = 'OPEN';
    }
    return true;
  }

  /**
   * Transitions a single tube from OPEN -> FIRING and emits `launchImpact`.
   * Invalid in any state other than OPEN (or if not loaded).
   */
  fireTube(tube: TorpedoTubeIndex): boolean {
    const t = this.#tubes[tube - 1];
    if (!t || t.state !== 'OPEN' || !t.loaded) return false;
    t.state = 'FIRING';
    t.loaded = false;
    t.phaseTimeS = 0;
    t.turbulenceEmitted = false;
    t.moving = false;
    this.#pushEvent('launchImpact', tube);
    return true;
  }

  /**
   * Forces a tube directly to OPEN / EMPTY_OPEN or CLOSED without emitting transition sounds.
   * Useful when syncing initial scenario state (e.g., a test starting with doors already OPEN).
   */
  snapToState(tube: TorpedoTubeIndex, open: boolean, loaded?: boolean): void {
    const t = this.#tubes[tube - 1];
    if (!t) return;
    if (loaded !== undefined) t.loaded = loaded;
    t.progress = open ? 1 : 0;
    t.state = open ? (t.loaded ? 'OPEN' : 'EMPTY_OPEN') : 'CLOSED';
    t.phaseTimeS = 0;
    t.pendingDelayS = 0;
    t.moving = false;
    t.unlockEmitted = false;
    t.moveSoundActive = false;
    t.turbulenceEmitted = false;
    this.#updateKinematics(t, false);
  }

  /**
   * Advances all 5 tube state machines by `dtS` seconds. Allocation-free.
   * Consumed via `drainEvents(sink)`.
   */
  step(dtS: number): void {
    if (!Number.isFinite(dtS) || dtS <= 0) return;
    const cfg = this.config;
    const openDur = Math.max(0.05, cfg.openDurationS);
    const closeDur = Math.max(0.05, cfg.closeDurationS);
    const unlockDur = Math.min(openDur * 0.4, Math.max(0, cfg.unlockDurationS));
    const sweepOpenDur = Math.max(0.05, openDur - unlockDur);

    for (let i = 0; i < this.#tubes.length; i++) {
      const t = this.#tubes[i]!;

      if (t.state === 'OPENING') {
        let remaining = dtS;
        if (t.pendingDelayS > 0) {
          if (remaining < t.pendingDelayS) {
            t.pendingDelayS -= remaining;
            continue;
          }
          remaining -= t.pendingDelayS;
          t.pendingDelayS = 0;
        }
        if (!t.unlockEmitted) {
          t.unlockEmitted = true;
          this.#pushEvent('unlock', t.tube);
        }
        t.phaseTimeS += remaining;
        if (t.phaseTimeS >= unlockDur && !t.moveSoundActive) {
          t.moveSoundActive = true;
          this.#pushEvent('doorOpeningStart', t.tube);
        }
        // Subtle creep during unlock (0..0.06), main sweep during remainder (0.06..1.0).
        if (t.phaseTimeS < unlockDur && unlockDur > 0) {
          t.progress = 0.06 * (t.phaseTimeS / unlockDur);
          t.moving = t.progress > 0.005;
        } else {
          const sweepElapsed = t.phaseTimeS - unlockDur;
          t.progress = clamp01(0.06 + 0.94 * (sweepElapsed / sweepOpenDur));
          t.moving = t.progress < 1;
        }

        if (t.progress >= 1) {
          t.progress = 1;
          t.moving = false;
          t.state = t.loaded ? 'OPEN' : 'EMPTY_OPEN';
          t.phaseTimeS = 0;
          if (t.moveSoundActive) {
            t.moveSoundActive = false;
            this.#pushEvent('doorOpeningStop', t.tube);
          }
          this.#pushEvent('openComplete', t.tube);
        }
        this.#updateKinematics(t, false);
      } else if (t.state === 'CLOSING') {
        let remaining = dtS;
        if (t.pendingDelayS > 0) {
          if (remaining < t.pendingDelayS) {
            t.pendingDelayS -= remaining;
            continue;
          }
          remaining -= t.pendingDelayS;
          t.pendingDelayS = 0;
        }
        if (!t.moveSoundActive) {
          t.moveSoundActive = true;
          this.#pushEvent('doorClosingStart', t.tube);
        }
        t.phaseTimeS += remaining;
        t.progress = clamp01(1 - t.phaseTimeS / closeDur);
        t.moving = t.progress > 0;

        if (t.progress <= 0) {
          t.progress = 0;
          t.moving = false;
          t.state = 'CLOSED';
          t.phaseTimeS = 0;
          if (t.moveSoundActive) {
            t.moveSoundActive = false;
            this.#pushEvent('doorClosingStop', t.tube);
          }
          this.#pushEvent('closeComplete', t.tube);
        }
        this.#updateKinematics(t, true);
      } else if (t.state === 'FIRING') {
        t.phaseTimeS += dtS;
        if (!t.turbulenceEmitted && t.phaseTimeS >= cfg.turbulenceDelayS) {
          t.turbulenceEmitted = true;
          this.#pushEvent('underwaterTurbulence', t.tube);
        }
        if (t.phaseTimeS >= cfg.firingDurationS) {
          t.state = 'EMPTY_OPEN';
          t.phaseTimeS = 0;
          if (t.closeAfterFiring) {
            t.closeAfterFiring = false;
            this.closeTube(t.tube, 0);
          }
        }
      }
    }
  }

  /** Hands all queued events since the last drain to `sink` and clears the queue. */
  drainEvents(sink: (event: TorpedoTubeEvent) => void): void {
    for (let i = 0; i < this.#eventCount; i++) {
      const ev = this.#events[i];
      if (ev) sink(ev);
    }
    this.#eventCount = 0;
  }

  #updateKinematics(t: MutableTubeState, closing: boolean): void {
    const outerFrac = shutterMechanicalProfile(t.progress, closing);
    t.outerShutterFraction = outerFrac;
    if (t.tube === 5) {
      t.outerUnseatFraction = 0;
      t.outerSlideFraction = 0;
      t.outerShutterAngleRad = outerFrac * this.config.outerTravelRadStern;
      t.innerDoorFraction = 0;
      t.innerDoorAngleRad = 0;
    } else {
      const unseat = bowShutterUnseatProfile(t.progress);
      const slide = bowShutterSlideProfile(t.progress, closing);
      t.outerUnseatFraction = unseat;
      t.outerSlideFraction = slide;
      t.outerShutterAngleRad = slide * this.config.bowRetractCantRad;
      const innerFrac = innerMuzzleDoorProfile(t.progress, this.config);
      t.innerDoorFraction = innerFrac;
      t.innerDoorAngleRad = innerFrac * this.config.innerTravelRadBow;
    }
  }

  #pushEvent(kind: TorpedoTubeEventKind, tube: TorpedoTubeIndex): void {
    const idx = this.#eventCount;
    let slot = this.#events[idx];
    if (!slot) {
      slot = { kind, tube };
      this.#events[idx] = slot;
    } else {
      slot.kind = kind;
      slot.tube = tube;
    }
    this.#eventCount = idx + 1;
  }
}
