import { clamp } from './math.ts';

/**
 * Centralized, configurable balance parameters for the Naval AI, Detection,
 * Smoke Stimuli, Contact Registry, Target Acquisition, and Depth Charge systems
 * (pure TypeScript). All gameplay values live here so tuning never scatters.
 */

export const WEATHER_CONDITION_IDS = ['clear', 'overcast', 'haze', 'fog', 'squall'] as const;
export type WeatherConditionId = (typeof WEATHER_CONDITION_IDS)[number];

export interface WeatherProfile {
  readonly id: WeatherConditionId;
  /** Multiplier on visual sight ranges in (0, 1.1]. */
  readonly visibilityMultiplier: number;
  /** Additional air fog extinction coefficient (1/m) added to the lighting preset. */
  readonly extraFogDensity: number;
  /** Ambient sea/rain noise penalty reducing hydrophone reach in [0.6, 1]. */
  readonly acousticMultiplier: number;
  /** Sea-state / thermal surface agitation modifier for sonar in [0.75, 1]. */
  readonly sonarMultiplier: number;
}

export const WEATHER_PROFILES: Readonly<Record<WeatherConditionId, WeatherProfile>> = Object.freeze(
  {
    clear: Object.freeze({
      id: 'clear',
      visibilityMultiplier: 1.05,
      extraFogDensity: 0,
      acousticMultiplier: 1.0,
      sonarMultiplier: 1.0,
    }),
    overcast: Object.freeze({
      id: 'overcast',
      visibilityMultiplier: 0.92,
      extraFogDensity: 0.00012,
      acousticMultiplier: 0.96,
      sonarMultiplier: 0.96,
    }),
    haze: Object.freeze({
      id: 'haze',
      visibilityMultiplier: 0.72,
      extraFogDensity: 0.00045,
      acousticMultiplier: 0.94,
      sonarMultiplier: 0.94,
    }),
    fog: Object.freeze({
      id: 'fog',
      visibilityMultiplier: 0.42,
      extraFogDensity: 0.00115,
      acousticMultiplier: 0.95,
      sonarMultiplier: 0.92,
    }),
    squall: Object.freeze({
      id: 'squall',
      visibilityMultiplier: 0.52,
      extraFogDensity: 0.00085,
      acousticMultiplier: 0.74,
      sonarMultiplier: 0.82,
    }),
  },
);

export interface LightingVisibilityProfile {
  /** Ambient illumination multiplier in [0.3, 1.0]. */
  readonly ambientFactor: number;
  /** Base exponential air fog density matching `src/rendering/lighting.ts` (1/m). */
  readonly fogDensityAir: number;
  /** Default weather paired with this preset when no explicit weather override is set. */
  readonly defaultWeather: WeatherConditionId;
}

export const LIGHTING_VISIBILITY_PROFILES: Readonly<Record<string, LightingVisibilityProfile>> =
  Object.freeze({
    day: Object.freeze({
      ambientFactor: 1.0,
      fogDensityAir: 0.00038,
      defaultWeather: 'clear',
    }),
    overcast: Object.freeze({
      ambientFactor: 0.82,
      fogDensityAir: 0.00062,
      defaultWeather: 'overcast',
    }),
    sunset: Object.freeze({
      ambientFactor: 0.68,
      fogDensityAir: 0.00046,
      defaultWeather: 'haze',
    }),
    night: Object.freeze({
      ambientFactor: 0.45,
      fogDensityAir: 0.00052,
      defaultWeather: 'overcast',
    }),
  });

export interface NavalVisualConfig {
  /** Base visual spotting range for a full surfaced U-boat in clear daylight, m. */
  readonly baseHullRangeM: number;
  readonly hullGainScale: number;
  /** Range multiplier when only the conning tower is awash. */
  readonly awashRangeFactor: number;
  /** Range multiplier when only the periscope mast + feather is exposed. */
  readonly periscopeRangeFactor: number;
  /** Default destroyer lookout bridge height above waterline, m. */
  readonly observerEyeHeightM: number;
  /** Gameplay-scaled horizon reach constant: horizonM = scale * (sqrt(hObs) + sqrt(hTgt)). */
  readonly horizonScaleM: number;
  /** Strength of exponential air fog attenuation across range. */
  readonly fogAttenuationScale: number;
  /** Nominal superstructure height added to hull freeboard for LOS occlusion checks, m. */
  readonly vesselSuperstructureHeightM: number;
  /** Keel depth above which the submarine hull is considered surfaced, m. */
  readonly surfacedCutoffDepthM: number;
  /** Keel depth below which the conning tower is completely underwater, m. */
  readonly conningTowerCutoffDepthM: number;
  /** Keel depth below which even a fully raised periscope is submerged, m. */
  readonly submergedCutoffDepthM: number;
  /** Minimum periscope extension in [0, 1] required to break the surface. */
  readonly minPeriscopeExtension: number;
}

export const DEFAULT_NAVAL_VISUAL_CONFIG: NavalVisualConfig = Object.freeze({
  baseHullRangeM: 3100,
  hullGainScale: 1.55,
  awashRangeFactor: 0.52,
  periscopeRangeFactor: 0.19,
  observerEyeHeightM: 14.5,
  horizonScaleM: 760,
  fogAttenuationScale: 480,
  vesselSuperstructureHeightM: 9.0,
  surfacedCutoffDepthM: 6.2,
  conningTowerCutoffDepthM: 10.5,
  submergedCutoffDepthM: 15.0,
  minPeriscopeExtension: 0.22,
});

export interface NavalSmokeConfig {
  /** Visual detection reach for each logical smoke source at full visibility, m. */
  readonly funnelRangeM: number;
  readonly fireRangeM: number;
  readonly damageRangeM: number;
  readonly explosionRangeM: number;
  /** Logical plume heights (above sea level) used for horizon / LOS visibility, m. */
  readonly funnelHeightM: number;
  readonly fireHeightM: number;
  readonly damageHeightM: number;
  readonly explosionHeightM: number;
  /** Persistence duration of post-explosion smoke columns, s. */
  readonly explosionSmokeDurationS: number;
  /** Minimum surface ship speed emitting detectable funnel smoke, m/s. */
  readonly funnelMinSpeedMps: number;
  /** Minimum surfaced submarine speed emitting noticeable diesel exhaust, m/s. */
  readonly subDieselSmokeMinSpeedMps: number;
  /** Hard confidence ceiling for smoke-only cues (never identifies submarine as hostile). */
  readonly maxConfidenceFromSmoke: number;
  /** Gentle downwind drift applied to explosion smoke columns, m/s. */
  readonly windDriftX: number;
  readonly windDriftZ: number;
  /** Maximum simultaneously tracked logical smoke plumes. */
  readonly maxActivePlumes: number;
}

export const DEFAULT_NAVAL_SMOKE_CONFIG: NavalSmokeConfig = Object.freeze({
  funnelRangeM: 2850,
  fireRangeM: 4200,
  damageRangeM: 3800,
  explosionRangeM: 4600,
  funnelHeightM: 18,
  fireHeightM: 42,
  damageHeightM: 32,
  explosionHeightM: 52,
  explosionSmokeDurationS: 55,
  funnelMinSpeedMps: 1.0,
  subDieselSmokeMinSpeedMps: 4.8,
  maxConfidenceFromSmoke: 0.52,
  windDriftX: 0.85,
  windDriftZ: -0.35,
  maxActivePlumes: 24,
});

export interface NavalExplosionStimulusConfig {
  readonly torpedoVisualRangeM: number;
  readonly torpedoAcousticRangeM: number;
  readonly torpedoDurationS: number;
  readonly shellVisualRangeM: number;
  readonly shellAcousticRangeM: number;
  readonly shellDurationS: number;
  readonly gunfireVisualRangeM: number;
  readonly gunfireAcousticRangeM: number;
  readonly gunfireDurationS: number;
  readonly depthChargeVisualRangeM: number;
  readonly depthChargeAcousticRangeM: number;
  readonly depthChargeDurationS: number;
  readonly damagedVesselVisualRangeM: number;
  readonly maxActiveExplosions: number;
}

export const DEFAULT_NAVAL_EXPLOSION_CONFIG: NavalExplosionStimulusConfig = Object.freeze({
  torpedoVisualRangeM: 4500,
  torpedoAcousticRangeM: 3800,
  torpedoDurationS: 10,
  shellVisualRangeM: 3200,
  shellAcousticRangeM: 2800,
  shellDurationS: 5,
  gunfireVisualRangeM: 3400,
  gunfireAcousticRangeM: 3000,
  gunfireDurationS: 4,
  depthChargeVisualRangeM: 2200,
  depthChargeAcousticRangeM: 2600,
  depthChargeDurationS: 6,
  damagedVesselVisualRangeM: 3400,
  maxActiveExplosions: 24,
});

export interface NavalSonarConfig {
  /** Enables simulated ASDIC active sonar on warships (destroyers/corvettes/frigates). */
  readonly enabled: boolean;
  /** Maximum active sonar detection range in favourable conditions, m. */
  readonly baseRangeM: number;
  /** Minimum close-in ASDIC dead-zone range (beam passes over deep boat), m. */
  readonly minRangeM: number;
  /** Forward active sonar sweep half-angle from bow, deg (stern wake creates blind baffles). */
  readonly coneHalfAngleDeg: number;
  /** Ping cadence during calm PATROL, s. */
  readonly patrolPingIntervalS: number;
  /** Ping cadence while SUSPICIOUS / INVESTIGATING / ENGAGING / SEARCHING, s. */
  readonly activePingIntervalS: number;
  /** Minimum keel depth where hull is tracked by sonar rather than surface optics alone, m. */
  readonly minTargetDepthM: number;
  /** Depth below which a simulated thermal layer weakens sonar returns, m. */
  readonly thermalLayerDepthM: number;
  /** Range multiplier below the thermal layer. */
  readonly thermalLayerAttenuation: number;
  /** Escort speed above which hull flow noise degrades sonar range, m/s. */
  readonly maxQuietSpeedMps: number;
  /** Bounded depth estimation error for sonar returns, m. */
  readonly depthEstimateErrorM: number;
  /** Base positional uncertainty radius of a sonar fix, m. */
  readonly baseUncertaintyM: number;
  /** Organic deterministic cadence variation fraction in [0, 0.25] (avoids robotic ticks). */
  readonly pingCadenceJitterFraction: number;
  /** Additional confidence multiplier per consecutive ASDIC ping hit (capped at 4 hits). */
  readonly consecutivePingBoost: number;
  /** Seconds an emitted `AsdicPingEvent` is retained in `SimulationSnapshot` for audio/debug. */
  readonly pingEventRetentionS: number;
  /** Maximum distance at which player submarine/cameras hear destroyer ASDIC transmissions, m. */
  readonly maxPingAudibleRangeM: number;
}

export const DEFAULT_NAVAL_SONAR_CONFIG: NavalSonarConfig = Object.freeze({
  enabled: true,
  baseRangeM: 940,
  minRangeM: 42,
  coneHalfAngleDeg: 78,
  patrolPingIntervalS: 8.5,
  activePingIntervalS: 3.2,
  minTargetDepthM: 7.5,
  thermalLayerDepthM: 55,
  thermalLayerAttenuation: 0.56,
  maxQuietSpeedMps: 11.5,
  depthEstimateErrorM: 9,
  baseUncertaintyM: 52,
  pingCadenceJitterFraction: 0.06,
  consecutivePingBoost: 0.06,
  pingEventRetentionS: 5,
  maxPingAudibleRangeM: 2600,
});

export interface NavalContactConfig {
  /** Maximum simultaneous contacts tracked per destroyer. */
  readonly maxContactsPerVessel: number;
  /** Distance within which two unidentified stimuli merge into one contact, m. */
  readonly mergeRadiusM: number;
  /** Progressive classification thresholds in [0, 1]. */
  readonly clueThreshold: number;
  readonly suspiciousThreshold: number;
  readonly identifiedThreshold: number;
  readonly hostileThreshold: number;
  /** Confidence below which an unrefreshed contact flips to `lost`. */
  readonly lostThreshold: number;
  /** Confidence below which a lost contact is forgotten and purged. */
  readonly forgetThreshold: number;
  /** Grace seconds without active stimulus before a contact becomes `lost`. */
  readonly lostGraceS: number;
  /** Extended grace seconds for discrete active ASDIC sonar contacts between ping sweeps. */
  readonly sonarLostGraceS?: number;
  /** Maximum age of an unrefreshed contact before forced purge, s. */
  readonly maxMemoryS: number;
  /** Base confidence decay rate per second when no active stimulus refreshes the contact. */
  readonly confidenceDecayPerS: number;
  /** Rate at which uncertainty expands on lost/stale contacts, m/s. */
  readonly uncertaintyGrowthPerS: number;
  /** Upper bound on uncertainty radius, m. */
  readonly maxUncertaintyM: number;
}

export const DEFAULT_NAVAL_CONTACT_CONFIG: NavalContactConfig = Object.freeze({
  maxContactsPerVessel: 8,
  mergeRadiusM: 220,
  clueThreshold: 0.14,
  suspiciousThreshold: 0.34,
  identifiedThreshold: 0.58,
  hostileThreshold: 0.74,
  lostThreshold: 0.32,
  forgetThreshold: 0.05,
  lostGraceS: 3.2,
  sonarLostGraceS: 4.8,
  maxMemoryS: 140,
  confidenceDecayPerS: 0.055,
  uncertaintyGrowthPerS: 9.0,
  maxUncertaintyM: 460,
});

export interface TargetingSystemConfig {
  /** Minimum contact confidence required to acquire a hostile target. */
  readonly acquireConfidenceThreshold: number;
  /** Lower hysteresis threshold to retain an already-acquired target. */
  readonly maintainConfidenceThreshold: number;
  /** Confidence & max uncertainty required to classify a fix as `known` vs `estimated`. */
  readonly knownPositionConfidenceThreshold: number;
  readonly knownPositionMaxUncertaintyM: number;
  /** Brief grace period retaining a target after signal loss before invalidating, s. */
  readonly targetHoldGraceS: number;
  /** Score bonus granted to the currently locked target to avoid flapping. */
  readonly currentTargetStickiness: number;
  /** Maximum engagement distance for surface gunfire, m. */
  readonly maxGunEngageRangeM: number;
  /** Minimum safe firing distance for main deck guns, m. */
  readonly minGunRangeM: number;
  /** Deepest keel depth considered a valid surface gun target, m. */
  readonly maxGunTargetDepthM: number;
  /** Maximum distance to initiate a submerged depth-charge run, m. */
  readonly maxDepthChargeEngageRangeM: number;
}

export const DEFAULT_TARGETING_CONFIG: TargetingSystemConfig = Object.freeze({
  acquireConfidenceThreshold: 0.72,
  maintainConfidenceThreshold: 0.44,
  knownPositionConfidenceThreshold: 0.78,
  knownPositionMaxUncertaintyM: 95,
  targetHoldGraceS: 4.5,
  currentTargetStickiness: 0.14,
  maxGunEngageRangeM: 3000,
  minGunRangeM: 150,
  maxGunTargetDepthM: 6.5,
  maxDepthChargeEngageRangeM: 950,
});

export interface SubmarineBlastResponseConfig {
  /** Roll angular velocity impulse at full physical shock, deg/s. */
  readonly rollRateGainDegPerS: number;
  readonly maxRollRateKickDegPerS: number;
  /** Maximum transient blast roll angle excursion (heavy-mass clamp), deg. */
  readonly maxRollDeg: number;
  /** Maximum transient blast roll angular rate, deg/s. */
  readonly maxRollRateDegPerS: number;
  /** Natural angular frequency of heavy-hull roll recovery oscillation, rad/s. */
  readonly rollNaturalFreqRadPerS: number;
  /** Viscous damping ratio for roll oscillation (< 1 = underdamped heavy rocking). */
  readonly rollDampingRatio: number;

  /** Pitch angular velocity impulse at full physical shock, deg/s. */
  readonly pitchRateGainDegPerS: number;
  readonly maxPitchRateKickDegPerS: number;
  /** Maximum transient blast pitch angle excursion (heavy-mass clamp), deg. */
  readonly maxPitchDeg: number;
  /** Maximum transient blast pitch angular rate, deg/s. */
  readonly maxPitchRateDegPerS: number;
  /** Natural angular frequency of heavy-hull pitch recovery oscillation, rad/s. */
  readonly pitchNaturalFreqRadPerS: number;
  /** Viscous damping ratio for pitch oscillation (< 1 = underdamped heavy pitching). */
  readonly pitchDampingRatio: number;

  /** Vertical heave drift velocity kick at full physical shock, m/s. */
  readonly verticalSpeedGainMps: number;
  readonly maxVerticalKickMps: number;
  /** Maximum total transient vertical drift velocity, m/s. */
  readonly maxTotalVerticalMps: number;
  /** Vertical water drag decay rate on blast heave drift, 1/s. */
  readonly heaveDragPerS: number;
  /** Coupled vertical buoyant oscillation kick at full physical shock, m/s. */
  readonly heaveOscGainMps: number;
  /** Natural angular frequency of vertical heave oscillation, rad/s. */
  readonly heaveNaturalFreqRadPerS: number;
  /** Viscous damping ratio for vertical heave oscillation. */
  readonly heaveDampingRatio: number;
  /** Maximum transient vertical heave oscillation amplitude, m. */
  readonly maxHeaveOscM: number;

  /** Smooth yaw angular velocity impulse fed into hydrodynamic yaw inertia, deg/s. */
  readonly yawRateGainDegPerS: number;
  readonly maxYawRateKickDegPerS: number;
  /** Maximum total transient blast yaw rate, deg/s. */
  readonly maxYawRateDegPerS: number;
  /** Hydrodynamic rotational drag decay rate on transient blast yaw, 1/s. */
  readonly yawDragPerS: number;

  /** Lateral hydrodynamic sway impulse, m/s. */
  readonly swayGainMps: number;
  readonly maxSwayKickMps: number;
  /** Maximum total transient blast lateral velocity, m/s. */
  readonly maxTotalSwayMps: number;
  /** Broadside hydrodynamic drag decay rate on transient blast sway, 1/s. */
  readonly swayDragPerS: number;

  /** Longitudinal (fore/aft) surge impulse, m/s. */
  readonly surgeGainMps: number;
  readonly maxSurgeKickMps: number;
  /** Maximum total transient blast longitudinal surge velocity, m/s. */
  readonly maxTotalSurgeMps: number;
  /** Streamlined longitudinal hydrodynamic drag decay rate on blast surge, 1/s. */
  readonly surgeDragPerS: number;

  /** Soft saturation strength when consecutive blasts overlap in a short interval. */
  readonly consecutiveSaturationScale: number;
  /** Peak automatic heading/depth autopilot suppression in [0, 0.95] on strong impact. */
  readonly autopilotSuppressionPeak: number;
  /** Exponential recovery time constant for heading autopilot authority, s. */
  readonly headingSuppressionDecayS: number;
  /** Exponential recovery time constant for depth-keeping planesman authority, s. */
  readonly depthSuppressionDecayS: number;
  /** Exponential decay time constant for hull structural vibration signal, s. */
  readonly vibrationDecayS: number;
  /** Minimum damping multiplier under severe flooding/hull damage (longer recovery). */
  readonly damagedDampingFloor: number;
  /** Maximum integration substep for FPS-independent blast oscillation & drift, s. */
  readonly maxSubstepS: number;
}

export interface DepthChargeConfig {
  /** Horizontal distance from stern chute to estimated target datum to drop a stick, m. */
  readonly dropRangeM: number;
  /** Minimum & maximum hydrostatic detonation depth settings, m. */
  readonly minTriggerDepthM: number;
  readonly maxTriggerDepthM: number;
  /** Depth-charge sinking speed through water, m/s. */
  readonly sinkRateMps: number;
  /** Depth at which the hydrostatic pistol arms (`SUBMERGED` -> `ACTIVE`), m. */
  readonly armingDepthM: number;
  /** Stern rail release height above mean sea level (`DEPLOYED` initial altitude), m. */
  readonly launchHeightM: number;
  /** Lateral ejection speed for K-gun side throwers, m/s. */
  readonly throwerLateralSpeedMps: number;
  /** Upward ejection speed for K-gun side throwers, m/s. */
  readonly throwerUpwardSpeedMps: number;
  /** Underwater horizontal drag decay rate, 1/s. */
  readonly waterDragPerS: number;
  /** Maximum 3D blast damage radius, m (legacy alias for structural damage outer radius). */
  readonly blastRadiusM: number;
  /** Inner severe-damage reference radius, m. */
  readonly lethalRadiusM: number;
  /** Peak hull integrity damage at close center for intensity = 1. */
  readonly maxHullDamage: number;
  /** Configurable fictional gameplay detonation intensity scalar (default 1.0). */
  readonly defaultIntensity: number;
  /** Continuous radial structural-damage outer taper radius, m. */
  readonly structuralRadiusM: number;
  /** Half-power distance for continuous structural-damage attenuation curve, m. */
  readonly structuralHalfRadiusM: number;
  /** Steepness exponent for continuous structural-damage curve. */
  readonly structuralFalloffExponent: number;
  /** Continuous radial component/subsystem concussion outer radius, m. */
  readonly componentRadiusM: number;
  /** Half-power distance for component/subsystem concussion curve, m. */
  readonly componentHalfRadiusM: number;
  /** Steepness exponent for component/subsystem concussion curve. */
  readonly componentFalloffExponent: number;
  /** Outer radius for physical hull impulse (vibration, roll, pitch, heave), m. */
  readonly physicalRadiusM: number;
  /** Outer radius for audiovisual perception (muffled boom, subtle rattle), m. */
  readonly audibleRadiusM: number;
  /** Extra vulnerability factor when pressure hull is already weakened (0..0.6). */
  readonly damagedHullVulnerabilityFactor: number;
  /** Extra vulnerability factor from accumulated combat shock fatigue (0..0.5). */
  readonly accumulatedDamageVulnerabilityFactor: number;
  /** Extra vulnerability factor from already-damaged submarine subsystems (0..0.4). */
  readonly affectedSystemVulnerabilityFactor?: number;
  /** Configurable physical hydrodynamic impulse gains applied to the submarine by close blasts. */
  readonly blastResponse?: SubmarineBlastResponseConfig;
  /** Charges released per attack-run pattern (stick). */
  readonly patternCount: number;
  /** Seconds between consecutive charges within a single drop stick. */
  readonly dropIntervalS: number;
  /** Cooldown between full drop patterns while re-attacking, s. */
  readonly salvoCooldownS: number;
  /** Vertical depth spread between charges in a stick, m. */
  readonly depthSpreadM: number;
  /** Maximum simultaneously sinking charges in the simulation. */
  readonly maxActiveCharges: number;
  /** Seconds detonation/drop events remain in snapshot for renderers/audio. */
  readonly eventRetentionS: number;
}

export const DEFAULT_DEPTH_CHARGE_CONFIG: DepthChargeConfig = Object.freeze({
  dropRangeM: 95,
  minTriggerDepthM: 18,
  maxTriggerDepthM: 140,
  sinkRateMps: 3.2,
  armingDepthM: 6,
  launchHeightM: 2.3,
  throwerLateralSpeedMps: 9.5,
  throwerUpwardSpeedMps: 5.2,
  waterDragPerS: 2.8,
  blastRadiusM: 42,
  lethalRadiusM: 10,
  maxHullDamage: 0.24,
  defaultIntensity: 1.0,
  structuralRadiusM: 42,
  structuralHalfRadiusM: 16,
  structuralFalloffExponent: 2.0,
  componentRadiusM: 58,
  componentHalfRadiusM: 24,
  componentFalloffExponent: 1.75,
  physicalRadiusM: 96,
  audibleRadiusM: 240,
  damagedHullVulnerabilityFactor: 0.35,
  accumulatedDamageVulnerabilityFactor: 0.22,
  affectedSystemVulnerabilityFactor: 0.18,
  blastResponse: Object.freeze({
    rollRateGainDegPerS: 13.5,
    maxRollRateKickDegPerS: 16.5,
    maxRollDeg: 15.5,
    maxRollRateDegPerS: 18.0,
    rollNaturalFreqRadPerS: 1.35,
    rollDampingRatio: 0.34,

    pitchRateGainDegPerS: 8.4,
    maxPitchRateKickDegPerS: 10.5,
    maxPitchDeg: 10.5,
    maxPitchRateDegPerS: 12.0,
    pitchNaturalFreqRadPerS: 1.12,
    pitchDampingRatio: 0.38,

    verticalSpeedGainMps: 1.55,
    maxVerticalKickMps: 2.05,
    maxTotalVerticalMps: 2.35,
    heaveDragPerS: 0.72,
    heaveOscGainMps: 1.05,
    heaveNaturalFreqRadPerS: 0.98,
    heaveDampingRatio: 0.42,
    maxHeaveOscM: 1.65,

    yawRateGainDegPerS: 4.5,
    maxYawRateKickDegPerS: 6.2,
    maxYawRateDegPerS: 6.8,
    yawDragPerS: 0.62,

    swayGainMps: 1.55,
    maxSwayKickMps: 2.2,
    maxTotalSwayMps: 2.65,
    swayDragPerS: 0.78,

    surgeGainMps: 0.74,
    maxSurgeKickMps: 1.1,
    maxTotalSurgeMps: 1.35,
    surgeDragPerS: 0.58,

    consecutiveSaturationScale: 0.85,
    autopilotSuppressionPeak: 0.88,
    headingSuppressionDecayS: 3.1,
    depthSuppressionDecayS: 3.6,
    vibrationDecayS: 1.45,
    damagedDampingFloor: 0.66,
    maxSubstepS: 1 / 60,
  }),
  patternCount: 4,
  dropIntervalS: 1.35,
  salvoCooldownS: 26,
  depthSpreadM: 8,
  maxActiveCharges: 28,
  eventRetentionS: 8,
});

export interface NavalAiSchedulingConfig {
  /** Fixed simulation interval between perception/contact evaluations per vessel, s. */
  readonly evalIntervalS: number;
  readonly alertIntervalScale: number;
  /** Number of deterministic phase slots distributing evaluations across vessels. */
  readonly staggerSlots: number;
}

export const DEFAULT_NAVAL_AI_SCHEDULING: NavalAiSchedulingConfig = Object.freeze({
  evalIntervalS: 0.2,
  alertIntervalScale: 0.5,
  staggerSlots: 4,
});

export interface NavalAiSystemConfig {
  readonly visual: NavalVisualConfig;
  readonly smoke: NavalSmokeConfig;
  readonly explosions: NavalExplosionStimulusConfig;
  readonly sonar: NavalSonarConfig;
  readonly contacts: NavalContactConfig;
  readonly targeting: TargetingSystemConfig;
  readonly depthCharges: DepthChargeConfig;
  readonly scheduling: NavalAiSchedulingConfig;
}

export const DEFAULT_NAVAL_AI_CONFIG: NavalAiSystemConfig = Object.freeze({
  visual: DEFAULT_NAVAL_VISUAL_CONFIG,
  smoke: DEFAULT_NAVAL_SMOKE_CONFIG,
  explosions: DEFAULT_NAVAL_EXPLOSION_CONFIG,
  sonar: DEFAULT_NAVAL_SONAR_CONFIG,
  contacts: DEFAULT_NAVAL_CONTACT_CONFIG,
  targeting: DEFAULT_TARGETING_CONFIG,
  depthCharges: DEFAULT_DEPTH_CHARGE_CONFIG,
  scheduling: DEFAULT_NAVAL_AI_SCHEDULING,
});

export function isWeatherConditionId(value: string): value is WeatherConditionId {
  return (WEATHER_CONDITION_IDS as readonly string[]).includes(value);
}

export function getWeatherProfile(weather: WeatherConditionId): WeatherProfile {
  return WEATHER_PROFILES[weather];
}

const DEFAULT_LIGHTING_VISIBILITY_PROFILE: LightingVisibilityProfile = Object.freeze({
  ambientFactor: 0.82,
  fogDensityAir: 0.00062,
  defaultWeather: 'overcast',
});

export function getLightingVisibilityProfile(preset: string): LightingVisibilityProfile {
  return LIGHTING_VISIBILITY_PROFILES[preset] ?? DEFAULT_LIGHTING_VISIBILITY_PROFILE;
}

/** Computes exponential atmospheric fog visibility factor in [0.05, 1] at `distanceM`. */
export function computeFogAttenuation(
  distanceM: number,
  fogDensityAir: number,
  attenuationScale: number,
): number {
  if (distanceM <= 0 || fogDensityAir <= 0) return 1;
  return clamp(Math.exp(-fogDensityAir * distanceM * attenuationScale), 0.05, 1);
}
