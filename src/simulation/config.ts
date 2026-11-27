/**
 * Provisional balance parameters (brief: "Los parametros de balance son provisionales y
 * deben ser configurables"). Values are loosely inspired by a mid-war ocean-going U-boat
 * but tuned for an accessible prototype, not for historical accuracy.
 */
export interface SubmarineConfig {
  /** Hard top speed (surfaced, diesel). ~17.7 kn. */
  readonly maxSpeedSurfacedMps: number;
  /** Soft top speed while submerged (electric). Speed decays toward it gradually. ~7.6 kn. */
  readonly maxSpeedSubmergedMps: number;
  /** Hard astern limit, expressed as a positive magnitude. ~4 kn. */
  readonly maxReverseSpeedMps: number;
  /** Rate at which speed magnitude increases. */
  readonly accelerationMps2: number;
  /** Rate at which speed magnitude decreases (water drag helps, so it is faster). */
  readonly decelerationMps2: number;

  /** Turn rate available at or above `fullRudderSpeedMps`. */
  readonly maxTurnRateDegPerS: number;
  /** Speed at which the full turn rate becomes available. */
  readonly fullRudderSpeedMps: number;
  /**
   * Fraction of the turn rate available at zero speed. Unrealistic on purpose: an
   * accessibility aid so the boat always answers the helm, if slowly.
   */
  readonly minTurnFactor: number;
  /** Proportional gain used to ease into the ordered heading. */
  readonly headingGainPerS: number;
  /** Minimum turn rate while a heading error remains (guarantees convergence). */
  readonly minTurnRateDegPerS: number;

  /** Hard depth limit for this prototype. */
  readonly maxDepthM: number;
  /** Max descent rate. */
  readonly diveRateMps: number;
  /** Max ascent rate. */
  readonly surfaceRateMps: number;
  /** Proportional gain used to ease into the ordered depth. */
  readonly depthGainPerS: number;
  /** Minimum vertical rate while a depth error remains (guarantees convergence). */
  readonly minDepthRateMps: number;

  /** Depth at or above which the boat counts as surfaced. */
  readonly surfacedDepthM: number;
  /** Depth band in which a future periscope station is usable. */
  readonly periscopeDepthMinM: number;
  readonly periscopeDepthMaxM: number;
}

export const DEFAULT_SUBMARINE_CONFIG: SubmarineConfig = Object.freeze({
  maxSpeedSurfacedMps: 9.1,
  maxSpeedSubmergedMps: 3.9,
  maxReverseSpeedMps: 2.0,
  accelerationMps2: 0.12,
  decelerationMps2: 0.2,

  maxTurnRateDegPerS: 3,
  fullRudderSpeedMps: 4,
  minTurnFactor: 0.25,
  headingGainPerS: 0.6,
  minTurnRateDegPerS: 0.2,

  maxDepthM: 150,
  diveRateMps: 1.2,
  surfaceRateMps: 0.9,
  depthGainPerS: 0.3,
  minDepthRateMps: 0.05,

  surfacedDepthM: 1,
  periscopeDepthMinM: 9,
  periscopeDepthMaxM: 14,
});

/** Suggested fixed simulation tick (brief section 04). */
export const DEFAULT_FIXED_DT_S = 1 / 30;
