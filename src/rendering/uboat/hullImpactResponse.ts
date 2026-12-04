import { clamp } from '../../simulation/math.ts';

/**
 * Pure, deterministic visual-only structural impact response for a heavy steel submarine hull.
 *
 * Completely decoupled from navigation and diving physics: computes micro-scale high-frequency
 * steel shudder, restrained heavy-mass damped roll/pitch/heave oscillation and localized
 * component rattle to apply exclusively to the submarine's visual sub-root transform.
 */

export interface HullImpactResponseConfig {
  /** Maximum steel shudder translational displacement, m (clamped to keep heavy-mass realism). */
  readonly maxShudderM: number;
  /** Maximum transient visual heave kick, m. */
  readonly maxHeaveM: number;
  /** Maximum transient visual roll oscillation, rad (~1.25 deg). */
  readonly maxRollRad: number;
  /** Maximum transient visual pitch oscillation, rad (~0.5 deg). */
  readonly maxPitchRad: number;
  /** Exponential decay time constant for steel hull ringing, s. */
  readonly shudderDecayS: number;
  /** Exponential decay time constant for localized fittings/component rattle, s. */
  readonly rattleDecayS: number;
  /** Natural angular frequency (rad/s) for heavy hull roll/pitch/heave spring return. */
  readonly rollOmega: number;
  readonly pitchOmega: number;
  readonly heaveOmega: number;
  /** Viscous damping ratio (zeta) for heavy hull oscillations. */
  readonly dampingRatio: number;
}

export const DEFAULT_HULL_IMPACT_RESPONSE_CONFIG: HullImpactResponseConfig = Object.freeze({
  maxShudderM: 0.032,
  maxHeaveM: 0.14,
  maxRollRad: 0.022,
  maxPitchRad: 0.009,
  shudderDecayS: 0.38,
  rattleDecayS: 0.56,
  rollOmega: 4.8,
  pitchOmega: 5.6,
  heaveOmega: 6.2,
  dampingRatio: 0.42,
});

export interface HullImpactVisualOffset {
  /** High-frequency structural steel shudder (local metres). */
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  /** Restrained heavy-mass rotational oscillations (radians). */
  pitchRad: number;
  rollRad: number;
  /** Localized component vibration signal in [-1, 1] scaled by remaining rattle envelope. */
  componentRattle: number;
  /** Remaining rattle envelope in [0, 1] (0 when completely settled). */
  rattleEnvelope: number;
}

export function createHullImpactVisualOffset(): HullImpactVisualOffset {
  return {
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0,
    pitchRad: 0,
    rollRad: 0,
    componentRattle: 0,
    rattleEnvelope: 0,
  };
}

/**
 * Stateful damped oscillator for visual-only submarine hull shock. Allocation-free per frame.
 */
export class HullImpactResponse {
  readonly #cfg: HullImpactResponseConfig;
  #shudderAmp = 0;
  #shudderTimeS = 0;
  #rattleAmp = 0;
  #rattleTimeS = 0;
  #rollRad = 0;
  #rollVel = 0;
  #pitchRad = 0;
  #pitchVel = 0;
  #heaveM = 0;
  #heaveVel = 0;
  #dirX = 0;
  #dirY = -1;
  #dirZ = 0;
  #underwaterMode = false;

  constructor(cfg: HullImpactResponseConfig = DEFAULT_HULL_IMPACT_RESPONSE_CONFIG) {
    this.#cfg = cfg;
  }

  /** True while any residual hull vibration or damped oscillation is active. */
  get active(): boolean {
    return (
      this.#shudderAmp > 1e-4 ||
      this.#rattleAmp > 1e-4 ||
      Math.abs(this.#rollRad) > 1e-5 ||
      Math.abs(this.#rollVel) > 1e-4 ||
      Math.abs(this.#pitchRad) > 1e-5 ||
      Math.abs(this.#pitchVel) > 1e-4 ||
      Math.abs(this.#heaveM) > 1e-4 ||
      Math.abs(this.#heaveVel) > 1e-3
    );
  }

  /**
   * Injects a localized impact or nearby blast shockwave into the visual hull oscillator.
   * `localX/Y/Z` are in submarine-local coordinates (+X stbd, +Y up, +Z bow).
   */
  applyImpulse(intensity: number, localX = 0, localY = 0.5, localZ = 0, underwater = false): void {
    const p = clamp(intensity, 0, 1.5);
    if (p <= 0.01) return;

    this.#underwaterMode = underwater;
    // Direction of shock push (opposite to side struck).
    const len = Math.hypot(localX, localY, localZ) || 1;
    this.#dirX = -localX / len;
    this.#dirY = underwater ? 0.85 : -clamp(localY / len, -0.8, 0.9);
    this.#dirZ = -localZ / len;

    // Brief high-frequency structural ringing + interior/fittings rattle.
    this.#shudderAmp = clamp(this.#shudderAmp * 0.4 + p, 0, 1.35);
    this.#shudderTimeS = 0;
    this.#rattleAmp = clamp(this.#rattleAmp * 0.45 + p * (underwater ? 1.12 : 1), 0, 1.35);
    this.#rattleTimeS = 0;

    // Heavy-mass restrained angular & vertical velocity kicks (lever arm from impact location).
    const lateralArm = clamp(localX / 3.2, -1, 1);
    const longArm = clamp(localZ / 26, -1, 1);
    const rollSign = Math.abs(lateralArm) > 0.1 ? Math.sign(lateralArm) : 1;
    const rollKick =
      p *
      this.#cfg.maxRollRad *
      this.#cfg.rollOmega *
      (underwater ? 0.95 : 0.45 + 0.55 * Math.abs(lateralArm)) *
      rollSign;
    const pitchKick =
      p *
      this.#cfg.maxPitchRad *
      this.#cfg.pitchOmega *
      (underwater ? 0.72 : 0.35 + 0.65 * Math.abs(longArm)) *
      (longArm >= 0 ? -1 : 1);
    const heaveKick = p * this.#cfg.maxHeaveM * this.#cfg.heaveOmega * (underwater ? 0.92 : -0.58);

    this.#rollVel = clamp(
      this.#rollVel + rollKick,
      -this.#cfg.maxRollRad * this.#cfg.rollOmega * 1.4,
      this.#cfg.maxRollRad * this.#cfg.rollOmega * 1.4,
    );
    this.#pitchVel = clamp(
      this.#pitchVel + pitchKick,
      -this.#cfg.maxPitchRad * this.#cfg.pitchOmega * 1.4,
      this.#cfg.maxPitchRad * this.#cfg.pitchOmega * 1.4,
    );
    this.#heaveVel = clamp(
      this.#heaveVel + heaveKick,
      -this.#cfg.maxHeaveM * this.#cfg.heaveOmega * 1.4,
      this.#cfg.maxHeaveM * this.#cfg.heaveOmega * 1.4,
    );
  }

  /** Resets all visual vibrations immediately (scenario restart / dev reset). */
  reset(): void {
    this.#shudderAmp = 0;
    this.#shudderTimeS = 0;
    this.#rattleAmp = 0;
    this.#rattleTimeS = 0;
    this.#rollRad = 0;
    this.#rollVel = 0;
    this.#pitchRad = 0;
    this.#pitchVel = 0;
    this.#heaveM = 0;
    this.#heaveVel = 0;
  }

  /** Steps damped oscillators by `dtS` and writes current visual offsets into `out`. */
  update(dtS: number, out: HullImpactVisualOffset): HullImpactVisualOffset {
    const dt = clamp(dtS, 0, 0.05);
    if (!this.active) {
      out.offsetX = 0;
      out.offsetY = 0;
      out.offsetZ = 0;
      out.pitchRad = 0;
      out.rollRad = 0;
      out.componentRattle = 0;
      out.rattleEnvelope = 0;
      return out;
    }

    const cfg = this.#cfg;
    const z2 = 2 * cfg.dampingRatio;

    if (dt > 0) {
      this.#shudderTimeS += dt;
      this.#rattleTimeS += dt;

      // Semi-implicit Euler integration for damped heavy-hull spring oscillations.
      const rollAcc =
        -cfg.rollOmega * cfg.rollOmega * this.#rollRad - z2 * cfg.rollOmega * this.#rollVel;
      this.#rollVel += rollAcc * dt;
      this.#rollRad = clamp(this.#rollRad + this.#rollVel * dt, -cfg.maxRollRad, cfg.maxRollRad);

      const pitchAcc =
        -cfg.pitchOmega * cfg.pitchOmega * this.#pitchRad - z2 * cfg.pitchOmega * this.#pitchVel;
      this.#pitchVel += pitchAcc * dt;
      this.#pitchRad = clamp(
        this.#pitchRad + this.#pitchVel * dt,
        -cfg.maxPitchRad,
        cfg.maxPitchRad,
      );

      const heaveAcc =
        -cfg.heaveOmega * cfg.heaveOmega * this.#heaveM - z2 * cfg.heaveOmega * this.#heaveVel;
      this.#heaveVel += heaveAcc * dt;
      this.#heaveM = clamp(this.#heaveM + this.#heaveVel * dt, -cfg.maxHeaveM, cfg.maxHeaveM);
    }

    const decayS = this.#underwaterMode ? cfg.shudderDecayS * 1.35 : cfg.shudderDecayS;
    const shudderEnv = this.#shudderAmp * Math.exp(-this.#shudderTimeS / decayS);
    if (shudderEnv < 1e-3) {
      this.#shudderAmp = 0;
    }

    const rattleEnv = clamp(
      this.#rattleAmp * Math.exp(-this.#rattleTimeS / cfg.rattleDecayS),
      0,
      1,
    );
    if (rattleEnv < 1e-3) {
      this.#rattleAmp = 0;
    }

    // High-frequency steel hull vibration (18-24 Hz air impact, 11-16 Hz underwater pressure pulse).
    const t = this.#shudderTimeS;
    const f1 = this.#underwaterMode ? 76 : 126;
    const f2 = this.#underwaterMode ? 114 : 188;
    const waveX = Math.sin(t * f1) * 0.65 + Math.sin(t * f2 + 1.1) * 0.35;
    const waveY = Math.sin(t * (f1 * 0.92) + 0.7) * 0.65 + Math.sin(t * (f2 * 1.07) + 2.3) * 0.35;
    const waveZ = Math.sin(t * (f1 * 0.84) + 1.9) * 0.6 + Math.sin(t * (f2 * 0.95) + 0.4) * 0.4;

    const shudderM = clamp(shudderEnv * cfg.maxShudderM, 0, cfg.maxShudderM);
    out.offsetX = clamp(
      shudderM * (waveX * 0.72 + this.#dirX * 0.28),
      -cfg.maxShudderM,
      cfg.maxShudderM,
    );
    out.offsetY = clamp(
      this.#heaveM + shudderM * (waveY * 0.68 + this.#dirY * 0.32),
      -cfg.maxHeaveM - cfg.maxShudderM,
      cfg.maxHeaveM + cfg.maxShudderM,
    );
    out.offsetZ = clamp(
      shudderM * 0.55 * (waveZ * 0.75 + this.#dirZ * 0.25),
      -cfg.maxShudderM,
      cfg.maxShudderM,
    );
    out.pitchRad = this.#pitchRad;
    out.rollRad = this.#rollRad;
    out.rattleEnvelope = rattleEnv;
    out.componentRattle =
      rattleEnv *
      (Math.sin(this.#rattleTimeS * 148) * 0.65 + Math.sin(this.#rattleTimeS * 213 + 0.8) * 0.35);

    // Snap tiny settled tails cleanly to zero.
    if (
      this.#shudderAmp === 0 &&
      this.#rattleAmp === 0 &&
      Math.abs(this.#rollRad) < 1e-4 &&
      Math.abs(this.#rollVel) < 5e-4 &&
      Math.abs(this.#pitchRad) < 1e-4 &&
      Math.abs(this.#pitchVel) < 5e-4 &&
      Math.abs(this.#heaveM) < 5e-4 &&
      Math.abs(this.#heaveVel) < 2e-3
    ) {
      this.reset();
    }

    return out;
  }
}
