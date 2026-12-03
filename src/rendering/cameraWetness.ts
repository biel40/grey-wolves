import { clamp } from '../simulation/math.ts';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Tunable parameters for UBOAT-style camera lens water exit animation. */
export interface CameraWetnessConfig {
  /** Half-width of the air/water crossing hysteresis band (m) to avoid wave-surface jitter. */
  readonly crossingHysteresisM: number;
  /** Time submerged (s) to saturate the lens wetness charge to 1.0. */
  readonly submersionChargeTimeS: number;
  /** Depth (m) that immediately saturates the lens wetness charge. */
  readonly submersionFullDepthM: number;
  /** Minimum droplet strength on exiting even a brief wave crest dip (0..1). */
  readonly minExitDroplets: number;
  /** Total drying duration (s) for surface droplets after emerging from water. */
  readonly dryDurationS: number;
  /** Duration (s) of the initial downward water-sheet runoff right after exiting water. */
  readonly sheetRunoffDurationS: number;
  /** Rate (1/s) at which air-side droplets wash off once the lens is submerged again. */
  readonly underwaterWashRatePerS: number;
  /** Base downward drip speed (normalized lens units/s) while heavy water runs off. */
  readonly dripSpeedBase: number;
  /** Extra downward drip speed (normalized lens units/s) driven by active sheet runoff. */
  readonly dripSpeedSheetBoost: number;
  /** Maximum frame delta (s) accepted per step to guard against tab-switch spikes. */
  readonly maxDtS: number;
}

export const DEFAULT_CAMERA_WETNESS_CONFIG: CameraWetnessConfig = Object.freeze({
  crossingHysteresisM: 0.04,
  submersionChargeTimeS: 0.35,
  submersionFullDepthM: 0.45,
  minExitDroplets: 0.62,
  dryDurationS: 3.6,
  sheetRunoffDurationS: 0.9,
  underwaterWashRatePerS: 6.0,
  dripSpeedBase: 0.22,
  dripSpeedSheetBoost: 0.58,
  maxDtS: 0.1,
});

/** Read-only snapshot of the current camera lens wetness animation state. */
export interface CameraWetnessState {
  /** True when any surface droplets or draining water sheet is visible. */
  readonly active: boolean;
  /** True while the controller considers the lens submerged (with hysteresis). */
  readonly submerged: boolean;
  /** Clinging & dripping lens droplets intensity (0..1), active after exiting water. */
  readonly droplets: number;
  /** Initial water-sheet film coating intensity (0..1), drains quickly after exit. */
  readonly sheet: number;
  /** Normalized downward runoff progress of the exit water sheet (0..1). */
  readonly sheetProgress: number;
  /** Cumulative downward gravity offset for sliding droplets and trails. */
  readonly dripOffset: number;
  /** Deterministic pattern seed incremented on fresh wettings so droplets vary naturally. */
  readonly seed: number;
}

const EPSILON = 0.002;

/**
 * Pure TypeScript state machine tracking camera water -> air crossings and driving
 * the lens water-sheet runoff and dripping refractive droplets on surfacing.
 * Allocation-free per frame.
 */
export class CameraWetnessController {
  readonly #cfg: CameraWetnessConfig;
  #initialized = false;
  #cameraKey = '';
  #submerged = false;
  #submersionCharge = 0;

  #droplets = 0;
  #sheet = 0;
  #sheetProgress = 1;
  #dripOffset = 0;
  #seed = 1;

  readonly #state: {
    active: boolean;
    submerged: boolean;
    droplets: number;
    sheet: number;
    sheetProgress: number;
    dripOffset: number;
    seed: number;
  } = {
    active: false,
    submerged: false,
    droplets: 0,
    sheet: 0,
    sheetProgress: 1,
    dripOffset: 0,
    seed: 1,
  };

  constructor(config: CameraWetnessConfig = DEFAULT_CAMERA_WETNESS_CONFIG) {
    this.#cfg = config;
  }

  get config(): CameraWetnessConfig {
    return this.#cfg;
  }

  get state(): CameraWetnessState {
    return this.#state;
  }

  /** Resets all transient lens water effects and re-baselines the camera depth without triggering a crossing. */
  reset(cameraDepthM = -10, cameraKey = ''): void {
    this.#initialized = true;
    this.#cameraKey = cameraKey;
    this.#submerged = cameraDepthM > 0;
    this.#submersionCharge = this.#submerged ? 1 : 0;
    this.#droplets = 0;
    this.#sheet = 0;
    this.#sheetProgress = 1;
    this.#dripOffset = 0;
    this.#syncState();
  }

  /**
   * Advances the wetness state for one frame.
   *
   * - `cameraDepthM`: depth of the active camera eye below the dynamic wave surface (m; > 0 underwater, < 0 air).
   * - `dtS`: real-time frame delta (s). Pass `0` while paused to freeze droplets in place.
   * - `cameraKey`: logical camera identity (e.g. `'external'`, `'freeRoam'`, `'periscope'`).
   *   Switching keys re-baselines depth so camera cuts never trigger false splashes.
   */
  update(cameraDepthM: number, dtS: number, cameraKey = 'default'): CameraWetnessState {
    if (!Number.isFinite(cameraDepthM)) return this.#state;

    if (!this.#initialized || cameraKey !== this.#cameraKey) {
      this.reset(cameraDepthM, cameraKey);
      return this.#state;
    }

    const stepDt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, this.#cfg.maxDtS) : 0;
    if (stepDt <= 0) {
      return this.#state;
    }

    const cfg = this.#cfg;
    const prevSubmerged = this.#submerged;

    // Hysteresis prevents jitter when riding right along the wave crest.
    if (!this.#submerged && cameraDepthM > cfg.crossingHysteresisM) {
      this.#submerged = true;
    } else if (this.#submerged && cameraDepthM < -cfg.crossingHysteresisM) {
      this.#submerged = false;
    }

    if (this.#submerged) {
      // Accumulate lens submersion charge based on time underwater and depth reached.
      const depthFill = clamp(cameraDepthM / Math.max(0.05, cfg.submersionFullDepthM), 0, 1);
      const timeFill = stepDt / Math.max(0.05, cfg.submersionChargeTimeS);
      this.#submersionCharge = clamp(Math.max(this.#submersionCharge + timeFill, depthFill), 0, 1);

      // Air-side droplets and runoff sheet wash away rapidly once submerged again.
      const wash = Math.exp(-stepDt * cfg.underwaterWashRatePerS);
      this.#droplets *= wash;
      this.#sheet *= wash;
      if (this.#droplets < EPSILON) this.#droplets = 0;
      if (this.#sheet < EPSILON) this.#sheet = 0;
    } else {
      if (prevSubmerged) {
        // Water -> Air crossing: trigger draining water sheet & refractive droplets.
        const charge = clamp(this.#submersionCharge, 0, 1);
        const exitStrength = cfg.minExitDroplets + (1 - cfg.minExitDroplets) * charge;
        if (this.#droplets < 0.15) {
          this.#seed = (this.#seed % 997) + 1;
          this.#dripOffset = 0;
        }
        this.#droplets = Math.max(this.#droplets, exitStrength);
        this.#sheet = Math.max(this.#sheet, 0.72 + 0.28 * charge);
        this.#sheetProgress = 0;
        this.#submersionCharge = 0;
      } else {
        this.#submersionCharge = Math.max(0, this.#submersionCharge - stepDt * 2.0);
      }

      // Advance exit water-sheet runoff (top -> bottom wipe).
      if (this.#sheet > 0) {
        const sheetStep = stepDt / Math.max(0.1, cfg.sheetRunoffDurationS);
        this.#sheetProgress = clamp(this.#sheetProgress + sheetStep, 0, 1);
        const remaining = 1 - smoothstep(0.12, 1.0, this.#sheetProgress);
        this.#sheet = Math.min(this.#sheet, remaining);
        if (this.#sheet < EPSILON || this.#sheetProgress >= 1) {
          this.#sheet = 0;
          this.#sheetProgress = 1;
        }
      }

      // Advance gravity drip offset and evaporate clinging droplets smoothly.
      if (this.#droplets > 0) {
        const gravitySpeed =
          cfg.dripSpeedBase * (0.35 + 0.65 * this.#droplets) +
          cfg.dripSpeedSheetBoost * this.#sheet;
        this.#dripOffset += stepDt * gravitySpeed;

        // Smooth decay: lingers briefly while water beads form, then dries steadily.
        const dryRate = stepDt / Math.max(0.25, cfg.dryDurationS);
        const decayWeight = 0.65 + 0.55 * (1 - this.#sheet);
        this.#droplets = Math.max(0, this.#droplets - dryRate * decayWeight);
        if (this.#droplets < EPSILON) {
          this.#droplets = 0;
        }
      }
    }

    this.#syncState();
    return this.#state;
  }

  #syncState(): void {
    const s = this.#state;
    s.submerged = this.#submerged;
    s.droplets = this.#droplets;
    s.sheet = this.#sheet;
    s.sheetProgress = this.#sheetProgress;
    s.dripOffset = this.#dripOffset;
    s.seed = this.#seed;
    s.active = this.#droplets > 0 || this.#sheet > 0;
  }
}
