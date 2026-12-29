import { clamp } from '../simulation/math.ts';
import type { ShipClass } from '../simulation/types.ts';

/**
 * Centralized, pure-TypeScript configuration and profile registry for naval artillery
 * audiovisual presentation (no Babylon.js, DOM, or Web Audio dependencies).
 *
 * Shared by `src/audio/` and `src/rendering/` so every destroyer class (G-class, Tribal-class,
 * future escorts/cruisers) and the Type VIIC 8.8 cm deck gun use one common, data-driven
 * pipeline without duplicated class-specific code.
 *
 * Dedicated real-recording folders (relative to `public/assets/audio/`; registered in
 * `DEDICATED_ARTILLERY_VARIANTS`):
 * - `sfx/artillery/crack/`         — dry, punchy initial muzzle blast crack variants
 * - `sfx/artillery/main-blast/`    — full-bodied heavy naval cannon detonation variants
 * - `sfx/artillery/low-end/`       — deep sub-bass concussive pressure punch variants
 * - `sfx/artillery/mechanical/`    — close-range breech / hydro-pneumatic recoil slam variants
 * - `sfx/artillery/distant-tail/`  — open-sea rolling acoustic decay (no indoor reverb)
 */

export const ARTILLERY_AUDIO_LAYER_IDS = [
  'crack',
  'mainBlast',
  'lowEnd',
  'mechanical',
  'distantTail',
] as const;

export type ArtilleryAudioLayerId = (typeof ARTILLERY_AUDIO_LAYER_IDS)[number];

export const ARTILLERY_AUDIO_BANK_IDS = [
  'destroyer-4.7in',
  'destroyer-tribal-4.7in',
  'destroyer-4in-hala',
  'uboat-8.8cm',
] as const;

export type ArtilleryAudioBankId = (typeof ARTILLERY_AUDIO_BANK_IDS)[number];

/** Distance-based gain envelope for one artillery audio layer (metres). */
export interface ArtilleryLayerDistanceCurve {
  /** Weight multiplier at close range (`distanceM <= transitionStartM`). */
  readonly near: number;
  /** Weight multiplier at long range (`distanceM >= transitionEndM`). */
  readonly far: number;
  readonly transitionStartM: number;
  readonly transitionEndM: number;
}

/**
 * Configuration of one acoustic layer inside an artillery sound bank.
 *
 * When `dedicatedVariants` contains loaded recordings, they are used exclusively; if they fail
 * to load, verified local recordings listed in `provisionalVariants` act as fallback.
 */
export interface ArtilleryLayerSlotConfig {
  readonly id: ArtilleryAudioLayerId;
  /** Target directory under `public/assets/audio/` for dedicated real recordings. */
  readonly targetDirectory: string;
  /**
   * Dedicated real artillery / Foley recordings (relative to `public/assets/audio/`).
   * Every clip must be recorded in `docs/ASSETS.md`.
   */
  readonly dedicatedVariants: readonly string[];
  /**
   * Verified local real recordings already shipped in `public/assets/audio/` used only while
   * `dedicatedVariants` has no loaded clips. Zero procedural synthesis.
   */
  readonly provisionalVariants: readonly string[];
  /** Relative layer mix gain before distance & perspective shaping. */
  readonly gain: number;
  /** Per-shot organic volume variation [min, max]. */
  readonly volumeVariation: readonly [number, number];
  /** Per-shot organic playback-rate range [min, max]. */
  readonly pitchRange: readonly [number, number];
  /** Optional onset offset after acoustic arrival time, seconds. */
  readonly delayS: number;
  /** Optional reference distance override (metres) for inverse-distance rolloff. */
  readonly refDistanceM?: number;
  /** Maximum distance (m) beyond which this layer is culled (saves voices at long range). */
  readonly maxDistanceM: number;
  /** Layer low-pass ceiling, Hz. */
  readonly cutoffHz: number;
  /** Optional high-pass filter frequency (Hz) to keep transient crack clean & prevent mud. */
  readonly highpassHz?: number;
  /** Optional low-shelf frequency & boost (dB) to convey heavy naval caliber weight. */
  readonly lowShelfHz?: number;
  readonly lowShelfGainDb?: number;
  /** Optional smooth distance-dependent mix weight (e.g. distant tail grows with range). */
  readonly distanceCurve?: ArtilleryLayerDistanceCurve;
  /** Underwater layer gain multiplier (low-end dominates underwater, sharp crack attenuates). */
  readonly underwaterGain: number;
  /** Periscope-exposed layer gain multiplier (directional awareness with mild mast damping). */
  readonly periscopeGain: number;
  /** Interior pressure-hull layer gain multiplier (muffled exterior, strong low-end/mechanical). */
  readonly interiorGain: number;
}

/** Distance attenuation, atmospheric absorption and speed-of-sound propagation parameters. */
export interface ArtilleryAttenuationConfig {
  /** Inverse-distance reference distance, m. */
  readonly refDistanceM: number;
  /** Maximum audible distance in air/water, m. */
  readonly maxDistanceM: number;
  /** Inverse-distance rolloff factor. */
  readonly rolloff: number;
  /** Distance constant (m) for progressive exponential high-frequency air absorption. */
  readonly airAbsorptionM: number;
  /** Ceiling and floor low-pass cutoffs for open-air distance absorption, Hz. */
  readonly maxCutoffHz: number;
  readonly minCutoffHz: number;
  /** Enable physically realistic flash-to-sound arrival delay. */
  readonly propagationDelayEnabled: boolean;
  /** Speed of sound in air and seawater, m/s. */
  readonly airSoundSpeedMps: number;
  readonly waterSoundSpeedMps: number;
  /** Maximum propagation delay clamp (s) so extreme range shots do not hold voices indefinitely. */
  readonly maxPropagationDelayS: number;
}

export interface ArtilleryAudioBankConfig {
  readonly id: ArtilleryAudioBankId;
  /** Overall bank master level before perspective & salvo headroom scaling. */
  readonly masterGain: number;
  readonly attenuation: ArtilleryAttenuationConfig;
  readonly layers: readonly ArtilleryLayerSlotConfig[];
}

/** 4-stage hydro-pneumatic gun barrel recoil profile. */
export interface ArtilleryRecoilProfile {
  /** Peak backward travel along the local barrel bore axis (-Z), metres. */
  readonly recoilM: number;
  /** Rapid recoil kick duration (detonation -> peak stroke), seconds. */
  readonly recoilKickS: number;
  /** Mechanical hydraulic arrest / cushioning dwell at full recoil, seconds. */
  readonly recoilDampS: number;
  /** Progressive smooth hydro-pneumatic run-out return into battery, seconds. */
  readonly recoilReturnS: number;
}

export interface ArtilleryFlashProfile {
  /** Total flash visibility duration, seconds (design range: 0.08 - 0.15 s). */
  readonly durationS: number;
  /** Visual brightness multiplier. */
  readonly intensity: number;
  /** Forward irregular flame plume length along the bore, metres. */
  readonly lengthM: number;
  /** Flame plume lateral width, metres. */
  readonly widthM: number;
  /** Incandescent muzzle throat core size, metres. */
  readonly coreSizeM: number;
  /** Lateral blast shock-collar diameter right at the muzzle, metres. */
  readonly collarSizeM: number;
  /** Number of hot transition gas puffs spawned at full quality. */
  readonly hotGasCount: number;
  /** Number of short-lived incandescent sparks ejected along the bore at full quality. */
  readonly sparkCount: number;
  /** Spark ejection speed range along bore, m/s. */
  readonly sparkSpeedMps: readonly [number, number];
}

export interface ArtillerySmokeProfile {
  /** Cordite smoke puffs per shot at full quality. */
  readonly count: number;
  /** Puff lifetime range, seconds (persists several seconds while dispersing downwind). */
  readonly lifeS: readonly [number, number];
  /** Initial puff diameter near the muzzle, metres. */
  readonly startSizeM: number;
  /** Expanded dissipated puff diameter, metres. */
  readonly endSizeM: number;
  /** Initial forward ejection velocity range along bore, m/s (rapidly decelerated by drag). */
  readonly ejectionSpeedMps: readonly [number, number];
  /** Aerodynamic velocity drag rate (1/s) arresting blast jet into billowing cloud. */
  readonly dragPerS: number;
  /** Gentle upward thermal buoyancy after blast deceleration, m/s. */
  readonly buoyancyMps: number;
  /** Fraction of the firing destroyer's world velocity inherited by the detached smoke cloud. */
  readonly shipVelocityInherit: number;
  /** Peak opacity of cordite smoke puffs in [0, 1]. */
  readonly opacity: number;
  /** Overall scale multiplier for smoke cloud size. */
  readonly scale: number;
}

export interface ArtilleryLightProfile {
  /** Dynamic PointLight peak intensity in daylight. */
  readonly intensityDay: number;
  /** Dynamic PointLight peak intensity at sunset / overcast dusk. */
  readonly intensityDusk: number;
  /** Dynamic PointLight peak intensity at night (local turret/deck/superstructure illumination). */
  readonly intensityNight: number;
  /** Local PointLight attenuation range, metres (kept tight to avoid lighting the whole scene). */
  readonly rangeM: number;
  /** Ocean shader local water-flash reflection strength at night (scaled down by day). */
  readonly waterFlashIntensity: number;
}

/** Per-class (and caliber-resolved) audiovisual artillery presentation profile. */
export interface ArtilleryClassProfile {
  readonly id: ShipClass | 'uboatDeckGun';
  readonly audioBank: ArtilleryAudioBankId;
  readonly particleScale: number;
  readonly flash: ArtilleryFlashProfile;
  readonly smoke: ArtillerySmokeProfile;
  readonly light: ArtilleryLightProfile;
  readonly recoil: ArtilleryRecoilProfile;
}

/** Voice-budget, salvo anti-clipping and LOD thresholds shared across audio and rendering. */
export const ARTILLERY_SYSTEM_LIMITS = Object.freeze({
  /** Maximum simultaneous multi-layer artillery shot groups in Web Audio. */
  maxConcurrentShots: 8,
  /** Hard ceiling on total active Web Audio layer voices owned by ArtilleryAudioController. */
  maxTotalVoices: 28,
  /** Minimum interval (s) before an identical muzzle position can re-trigger audio. */
  dedupeWindowS: 0.025,
  /** Spatial radius (m) for same-muzzle audio deduplication. */
  dedupeRadiusM: 2.5,
  /** Distance (m) where muzzle sparks & hot gas begin LOD reduction. */
  fxLodNearM: 320,
  /** Distance (m) where secondary fine particles reach minimum LOD scale. */
  fxLodFarM: 2400,
  /** Maximum active PointLights dedicated to artillery flashes per quality tier. */
  maxLightsByQuality: Object.freeze({
    low: 1,
    medium: 2,
    high: 2,
  }),
  /** Smoke pool fill ratio above which per-shot smoke count tapers to cap multi-salvo density. */
  smokeThrottleStartRatio: 0.58,
});

const DEFAULT_DESTROYER_ATTENUATION: ArtilleryAttenuationConfig = Object.freeze({
  refDistanceM: 135,
  maxDistanceM: 9500,
  rolloff: 0.92,
  airAbsorptionM: 1050,
  maxCutoffHz: 15_500,
  minCutoffHz: 480,
  propagationDelayEnabled: true,
  airSoundSpeedMps: 343,
  waterSoundSpeedMps: 1480,
  maxPropagationDelayS: 14,
});

const TRIBAL_DESTROYER_ATTENUATION: ArtilleryAttenuationConfig = Object.freeze({
  ...DEFAULT_DESTROYER_ATTENUATION,
  refDistanceM: 145,
});

const DESTROYER_4IN_ATTENUATION: ArtilleryAttenuationConfig = Object.freeze({
  ...DEFAULT_DESTROYER_ATTENUATION,
  refDistanceM: 122,
  airAbsorptionM: 960,
});

const UBOAT_DECK_GUN_ATTENUATION: ArtilleryAttenuationConfig = Object.freeze({
  refDistanceM: 96,
  maxDistanceM: 7500,
  rolloff: 0.96,
  airAbsorptionM: 920,
  maxCutoffHz: 16_000,
  minCutoffHz: 520,
  propagationDelayEnabled: true,
  airSoundSpeedMps: 343,
  waterSoundSpeedMps: 1480,
  maxPropagationDelayS: 12,
});

/**
 * Dedicated real-recording variants per layer (CC0; origin and processing in
 * `docs/ASSETS.md`). Shared by every bank; per-bank pitch/gain shape the caliber.
 */
const DEDICATED_ARTILLERY_VARIANTS: Readonly<Record<ArtilleryAudioLayerId, readonly string[]>> =
  Object.freeze({
    crack: Object.freeze([
      'sfx/artillery/crack/crack-01.mp3',
      'sfx/artillery/crack/crack-02.mp3',
      'sfx/artillery/crack/crack-03.mp3',
    ]),
    mainBlast: Object.freeze([
      'sfx/artillery/main-blast/main-blast-01.mp3',
      'sfx/artillery/main-blast/main-blast-02.mp3',
      'sfx/artillery/main-blast/main-blast-03.mp3',
      'sfx/artillery/main-blast/main-blast-04.mp3',
    ]),
    lowEnd: Object.freeze([
      'sfx/artillery/low-end/low-end-01.mp3',
      'sfx/artillery/low-end/low-end-02.mp3',
      'sfx/artillery/low-end/low-end-03.mp3',
      'sfx/artillery/low-end/low-end-04.mp3',
    ]),
    mechanical: Object.freeze([
      'sfx/artillery/mechanical/mechanical-01.mp3',
      'sfx/artillery/mechanical/mechanical-02.mp3',
      'sfx/artillery/mechanical/mechanical-03.mp3',
      'sfx/artillery/mechanical/mechanical-04.mp3',
    ]),
    distantTail: Object.freeze([
      'sfx/artillery/distant-tail/distant-tail-01.mp3',
      'sfx/artillery/distant-tail/distant-tail-02.mp3',
      'sfx/artillery/distant-tail/distant-tail-03.mp3',
      'sfx/artillery/distant-tail/distant-tail-04.mp3',
    ]),
  });

function buildDestroyerLayers(opts: {
  readonly crackPitch: readonly [number, number];
  readonly blastPitch: readonly [number, number];
  readonly lowPitch: readonly [number, number];
  readonly mechPitch: readonly [number, number];
  readonly tailPitch: readonly [number, number];
  readonly bodyGain: number;
  readonly lowGain: number;
  readonly mechGain: number;
  readonly tailGain: number;
}): readonly ArtilleryLayerSlotConfig[] {
  return Object.freeze([
    // 1. Crack: dry, sharp muzzle shockwave snap.
    Object.freeze<ArtilleryLayerSlotConfig>({
      id: 'crack',
      targetDirectory: 'sfx/artillery/crack/',
      dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.crack,
      provisionalVariants: Object.freeze([
        'sfx/gunfire/gun-report.mp3',
        'sfx/impact/impact-transient.mp3',
      ]),
      gain: 0.92,
      volumeVariation: [0.92, 1.08] as const,
      pitchRange: opts.crackPitch,
      delayS: 0,
      maxDistanceM: 4200,
      cutoffHz: 15_000,
      highpassHz: 320,
      distanceCurve: Object.freeze({
        near: 1.08,
        far: 0.28,
        transitionStartM: 180,
        transitionEndM: 2200,
      }),
      underwaterGain: 0.14,
      periscopeGain: 0.84,
      interiorGain: 0.42,
    }),

    // 2. Main blast: authoritative heavy naval cannon detonation body.
    Object.freeze<ArtilleryLayerSlotConfig>({
      id: 'mainBlast',
      targetDirectory: 'sfx/artillery/main-blast/',
      dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.mainBlast,
      provisionalVariants: Object.freeze([
        'sfx/gunfire/gun-report.mp3',
        'sfx/impact/impact-explosion.mp3',
      ]),
      gain: opts.bodyGain,
      volumeVariation: [0.93, 1.07] as const,
      pitchRange: opts.blastPitch,
      delayS: 0.008,
      maxDistanceM: 8000,
      cutoffHz: 8600,
      lowShelfHz: 185,
      lowShelfGainDb: 3.5,
      distanceCurve: Object.freeze({
        near: 1.0,
        far: 0.72,
        transitionStartM: 250,
        transitionEndM: 3200,
      }),
      underwaterGain: 0.56,
      periscopeGain: 0.9,
      interiorGain: 0.68,
    }),

    // 3. Low-end: deep concussive sub-bass chest punch that carries across sea & water.
    Object.freeze<ArtilleryLayerSlotConfig>({
      id: 'lowEnd',
      targetDirectory: 'sfx/artillery/low-end/',
      dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.lowEnd,
      provisionalVariants: Object.freeze([
        'sfx/impact/impact-explosion.mp3',
        'sfx/impact/impact-rumble.mp3',
      ]),
      gain: opts.lowGain,
      volumeVariation: [0.94, 1.06] as const,
      pitchRange: opts.lowPitch,
      delayS: 0.014,
      refDistanceM: 190,
      maxDistanceM: 9500,
      cutoffHz: 460,
      lowShelfHz: 115,
      lowShelfGainDb: 6.0,
      distanceCurve: Object.freeze({
        near: 0.95,
        far: 1.15,
        transitionStartM: 200,
        transitionEndM: 2400,
      }),
      underwaterGain: 1.28,
      periscopeGain: 0.96,
      interiorGain: 0.95,
    }),

    // 4. Mechanical layer: heavy steel breech & hydro-pneumatic recoil arrest (close range only).
    Object.freeze<ArtilleryLayerSlotConfig>({
      id: 'mechanical',
      targetDirectory: 'sfx/artillery/mechanical/',
      dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.mechanical,
      provisionalVariants: Object.freeze([
        'sfx/torpedo/open-complete.mp3',
        'sfx/torpedo/launch-impact.mp3',
      ]),
      gain: opts.mechGain,
      volumeVariation: [0.9, 1.08] as const,
      pitchRange: opts.mechPitch,
      delayS: 0.022,
      refDistanceM: 36,
      maxDistanceM: 420,
      cutoffHz: 4400,
      highpassHz: 110,
      distanceCurve: Object.freeze({
        near: 1.0,
        far: 0.0,
        transitionStartM: 60,
        transitionEndM: 360,
      }),
      underwaterGain: 0.18,
      periscopeGain: 0.55,
      interiorGain: 0.35,
    }),

    // 5. Distant tail: open-sea rolling acoustic decay over water (zero indoor room reverb).
    Object.freeze<ArtilleryLayerSlotConfig>({
      id: 'distantTail',
      targetDirectory: 'sfx/artillery/distant-tail/',
      dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.distantTail,
      provisionalVariants: Object.freeze(['sfx/impact/impact-rumble.mp3']),
      gain: opts.tailGain,
      volumeVariation: [0.92, 1.08] as const,
      pitchRange: opts.tailPitch,
      delayS: 0.075,
      refDistanceM: 210,
      maxDistanceM: 9500,
      cutoffHz: 1150,
      highpassHz: 42,
      distanceCurve: Object.freeze({
        near: 0.52,
        far: 1.22,
        transitionStartM: 180,
        transitionEndM: 1800,
      }),
      underwaterGain: 0.78,
      periscopeGain: 0.88,
      interiorGain: 0.72,
    }),
  ]);
}

/** Master multi-layer naval artillery sound banks (pure data, zero runtime synthesis). */
export const ARTILLERY_AUDIO_BANKS: Readonly<
  Record<ArtilleryAudioBankId, ArtilleryAudioBankConfig>
> = Object.freeze({
  'destroyer-4.7in': Object.freeze({
    id: 'destroyer-4.7in',
    masterGain: 1.38,
    attenuation: DEFAULT_DESTROYER_ATTENUATION,
    layers: buildDestroyerLayers({
      crackPitch: [0.92, 1.06] as const,
      blastPitch: [0.76, 0.88] as const,
      lowPitch: [0.64, 0.76] as const,
      mechPitch: [0.92, 1.06] as const,
      tailPitch: [0.82, 0.96] as const,
      bodyGain: 1.15,
      lowGain: 0.92,
      mechGain: 0.44,
      tailGain: 0.68,
    }),
  }),

  'destroyer-tribal-4.7in': Object.freeze({
    id: 'destroyer-tribal-4.7in',
    masterGain: 1.44,
    attenuation: TRIBAL_DESTROYER_ATTENUATION,
    layers: buildDestroyerLayers({
      crackPitch: [0.89, 1.03] as const,
      blastPitch: [0.73, 0.85] as const,
      lowPitch: [0.61, 0.73] as const,
      mechPitch: [0.86, 1.0] as const,
      tailPitch: [0.79, 0.93] as const,
      bodyGain: 1.2,
      lowGain: 0.98,
      mechGain: 0.5,
      tailGain: 0.72,
    }),
  }),

  'destroyer-4in-hala': Object.freeze({
    id: 'destroyer-4in-hala',
    masterGain: 1.24,
    attenuation: DESTROYER_4IN_ATTENUATION,
    layers: buildDestroyerLayers({
      crackPitch: [1.02, 1.16] as const,
      blastPitch: [0.88, 1.0] as const,
      lowPitch: [0.76, 0.88] as const,
      mechPitch: [1.04, 1.18] as const,
      tailPitch: [0.92, 1.06] as const,
      bodyGain: 1.02,
      lowGain: 0.76,
      mechGain: 0.42,
      tailGain: 0.56,
    }),
  }),

  'uboat-8.8cm': Object.freeze({
    id: 'uboat-8.8cm',
    masterGain: 1.32,
    attenuation: UBOAT_DECK_GUN_ATTENUATION,
    layers: Object.freeze([
      Object.freeze<ArtilleryLayerSlotConfig>({
        id: 'crack',
        targetDirectory: 'sfx/artillery/crack/',
        dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.crack,
        provisionalVariants: Object.freeze([
          'sfx/gunfire/gun-report.mp3',
          'sfx/impact/impact-transient.mp3',
        ]),
        gain: 1.02,
        volumeVariation: [0.94, 1.06] as const,
        pitchRange: [1.04, 1.16] as const,
        delayS: 0,
        maxDistanceM: 3600,
        cutoffHz: 16_000,
        highpassHz: 340,
        underwaterGain: 0.16,
        periscopeGain: 0.85,
        interiorGain: 0.55,
      }),
      Object.freeze<ArtilleryLayerSlotConfig>({
        id: 'mainBlast',
        targetDirectory: 'sfx/artillery/main-blast/',
        dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.mainBlast,
        provisionalVariants: Object.freeze([
          'sfx/gunfire/gun-report.mp3',
          'sfx/impact/impact-explosion.mp3',
        ]),
        gain: 1.05,
        volumeVariation: [0.94, 1.06] as const,
        pitchRange: [0.94, 1.06] as const,
        delayS: 0.006,
        maxDistanceM: 6500,
        cutoffHz: 10_500,
        lowShelfHz: 210,
        lowShelfGainDb: 2.5,
        underwaterGain: 0.48,
        periscopeGain: 0.88,
        interiorGain: 0.76,
      }),
      Object.freeze<ArtilleryLayerSlotConfig>({
        id: 'lowEnd',
        targetDirectory: 'sfx/artillery/low-end/',
        dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.lowEnd,
        provisionalVariants: Object.freeze([
          'sfx/impact/impact-explosion.mp3',
          'sfx/impact/impact-rumble.mp3',
        ]),
        gain: 0.72,
        volumeVariation: [0.94, 1.06] as const,
        pitchRange: [0.78, 0.9] as const,
        delayS: 0.012,
        refDistanceM: 120,
        maxDistanceM: 7500,
        cutoffHz: 520,
        lowShelfHz: 125,
        lowShelfGainDb: 4.5,
        underwaterGain: 1.15,
        periscopeGain: 0.9,
        interiorGain: 0.95,
      }),
      Object.freeze<ArtilleryLayerSlotConfig>({
        id: 'mechanical',
        targetDirectory: 'sfx/artillery/mechanical/',
        dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.mechanical,
        provisionalVariants: Object.freeze(['sfx/torpedo/open-complete.mp3']),
        gain: 0.64,
        volumeVariation: [0.94, 1.06] as const,
        pitchRange: [1.12, 1.26] as const,
        delayS: 0.015,
        refDistanceM: 28,
        maxDistanceM: 240,
        cutoffHz: 4600,
        underwaterGain: 0.3,
        periscopeGain: 0.75,
        interiorGain: 0.88,
      }),
      Object.freeze<ArtilleryLayerSlotConfig>({
        id: 'distantTail',
        targetDirectory: 'sfx/artillery/distant-tail/',
        dedicatedVariants: DEDICATED_ARTILLERY_VARIANTS.distantTail,
        provisionalVariants: Object.freeze(['sfx/impact/impact-rumble.mp3']),
        gain: 0.48,
        volumeVariation: [0.92, 1.08] as const,
        pitchRange: [0.94, 1.08] as const,
        delayS: 0.06,
        refDistanceM: 145,
        maxDistanceM: 7500,
        cutoffHz: 1350,
        highpassHz: 50,
        underwaterGain: 0.65,
        periscopeGain: 0.82,
        interiorGain: 0.64,
      }),
    ]),
  }),
});

/** Per-class configurable artillery visual, recoil and audio profiles. */
export const ARTILLERY_CLASS_PROFILES: Readonly<
  Record<ShipClass | 'uboatDeckGun', ArtilleryClassProfile>
> = Object.freeze({
  gClassDestroyer: Object.freeze({
    id: 'gClassDestroyer',
    audioBank: 'destroyer-4.7in',
    particleScale: 1.0,
    flash: Object.freeze({
      durationS: 0.125,
      intensity: 1.0,
      lengthM: 5.8,
      widthM: 2.35,
      coreSizeM: 1.95,
      collarSizeM: 2.15,
      hotGasCount: 8,
      sparkCount: 22,
      sparkSpeedMps: [16, 36] as const,
    }),
    smoke: Object.freeze({
      count: 26,
      lifeS: [5.5, 9.5] as const,
      startSizeM: 1.45,
      endSizeM: 10.2,
      ejectionSpeedMps: [9, 19] as const,
      dragPerS: 3.1,
      buoyancyMps: 0.48,
      shipVelocityInherit: 0.45,
      opacity: 0.56,
      scale: 1.0,
    }),
    light: Object.freeze({
      intensityDay: 6.5,
      intensityDusk: 11.5,
      intensityNight: 18.5,
      rangeM: 42,
      waterFlashIntensity: 0.92,
    }),
    recoil: Object.freeze({
      recoilM: 0.58,
      recoilKickS: 0.052,
      recoilDampS: 0.055,
      recoilReturnS: 0.72,
    }),
  }),

  tribalClassDestroyer: Object.freeze({
    id: 'tribalClassDestroyer',
    audioBank: 'destroyer-tribal-4.7in',
    particleScale: 1.08,
    flash: Object.freeze({
      durationS: 0.135,
      intensity: 1.08,
      lengthM: 6.2,
      widthM: 2.5,
      coreSizeM: 2.1,
      collarSizeM: 2.3,
      hotGasCount: 9,
      sparkCount: 24,
      sparkSpeedMps: [17, 38] as const,
    }),
    smoke: Object.freeze({
      count: 29,
      lifeS: [5.8, 10.2] as const,
      startSizeM: 1.55,
      endSizeM: 11.0,
      ejectionSpeedMps: [9.5, 20] as const,
      dragPerS: 3.0,
      buoyancyMps: 0.5,
      shipVelocityInherit: 0.45,
      opacity: 0.58,
      scale: 1.06,
    }),
    light: Object.freeze({
      intensityDay: 7.0,
      intensityDusk: 12.5,
      intensityNight: 20.5,
      rangeM: 46,
      waterFlashIntensity: 1.0,
    }),
    recoil: Object.freeze({
      recoilM: 0.62,
      recoilKickS: 0.05,
      recoilDampS: 0.058,
      recoilReturnS: 0.76,
    }),
  }),

  merchantCargo: Object.freeze({
    id: 'merchantCargo',
    audioBank: 'destroyer-4in-hala',
    particleScale: 0.86,
    flash: Object.freeze({
      durationS: 0.105,
      intensity: 0.88,
      lengthM: 4.8,
      widthM: 1.95,
      coreSizeM: 1.65,
      collarSizeM: 1.8,
      hotGasCount: 6,
      sparkCount: 16,
      sparkSpeedMps: [14, 30] as const,
    }),
    smoke: Object.freeze({
      count: 20,
      lifeS: [4.8, 8.2] as const,
      startSizeM: 1.25,
      endSizeM: 8.6,
      ejectionSpeedMps: [8, 16] as const,
      dragPerS: 3.2,
      buoyancyMps: 0.45,
      shipVelocityInherit: 0.42,
      opacity: 0.52,
      scale: 0.88,
    }),
    light: Object.freeze({
      intensityDay: 5.2,
      intensityDusk: 9.2,
      intensityNight: 14.5,
      rangeM: 36,
      waterFlashIntensity: 0.72,
    }),
    recoil: Object.freeze({
      recoilM: 0.48,
      recoilKickS: 0.05,
      recoilDampS: 0.048,
      recoilReturnS: 0.64,
    }),
  }),

  uboatDeckGun: Object.freeze({
    id: 'uboatDeckGun',
    audioBank: 'uboat-8.8cm',
    particleScale: 0.78,
    flash: Object.freeze({
      durationS: 0.098,
      intensity: 0.9,
      lengthM: 4.1,
      widthM: 1.65,
      coreSizeM: 1.4,
      collarSizeM: 1.55,
      hotGasCount: 6,
      sparkCount: 16,
      sparkSpeedMps: [14, 32] as const,
    }),
    smoke: Object.freeze({
      count: 18,
      lifeS: [4.2, 7.6] as const,
      startSizeM: 1.1,
      endSizeM: 7.4,
      ejectionSpeedMps: [7.5, 15.5] as const,
      dragPerS: 3.3,
      buoyancyMps: 0.46,
      shipVelocityInherit: 0.45,
      opacity: 0.52,
      scale: 0.82,
    }),
    light: Object.freeze({
      intensityDay: 4.8,
      intensityDusk: 8.8,
      intensityNight: 13.5,
      rangeM: 32,
      waterFlashIntensity: 0.62,
    }),
    recoil: Object.freeze({
      recoilM: 0.42,
      recoilKickS: 0.055,
      recoilDampS: 0.045,
      recoilReturnS: 0.68,
    }),
  }),
});

/** Pre-resolved Tribal-class 4-inch (102 mm) X-mount profile (allocation-free reuse). */
const TRIBAL_4IN_PROFILE: ArtilleryClassProfile = Object.freeze({
  ...ARTILLERY_CLASS_PROFILES.tribalClassDestroyer,
  audioBank: 'destroyer-4in-hala',
  particleScale: 0.88,
  flash: Object.freeze({
    durationS: 0.108,
    intensity: 0.92,
    lengthM: 4.9,
    widthM: 2.0,
    coreSizeM: 1.68,
    collarSizeM: 1.85,
    hotGasCount: 7,
    sparkCount: 18,
    sparkSpeedMps: [15, 33] as const,
  }),
  smoke: Object.freeze({
    ...ARTILLERY_CLASS_PROFILES.tribalClassDestroyer.smoke,
    count: 22,
    startSizeM: 1.3,
    endSizeM: 8.8,
    scale: 0.88,
  }),
  light: Object.freeze({
    intensityDay: 5.5,
    intensityDusk: 9.8,
    intensityNight: 15.8,
    rangeM: 38,
    waterFlashIntensity: 0.78,
  }),
  recoil: Object.freeze({
    recoilM: 0.48,
    recoilKickS: 0.046,
    recoilDampS: 0.046,
    recoilReturnS: 0.62,
  }),
});

const baseFlak = ARTILLERY_CLASS_PROFILES.uboatDeckGun;
const FLAK_PROFILE: ArtilleryClassProfile = Object.freeze({
  ...baseFlak,
  particleScale: 0.35,
  flash: {
    ...baseFlak.flash,
    durationS: 0.052,
    intensity: 0.55,
    lengthM: 0.85,
    widthM: 0.33,
    coreSizeM: 0.29,
    collarSizeM: 0.38,
    hotGasCount: 3,
    sparkCount: 6,
  },
  smoke: { ...baseFlak.smoke, count: 6, lifeS: [0.5, 1.2] as const, scale: 0.22, opacity: 0.25 },
  light: {
    ...baseFlak.light,
    intensityDay: 1.1,
    intensityDusk: 1.8,
    intensityNight: 3.1,
    rangeM: 9,
    waterFlashIntensity: 0.08,
  },
  recoil: { recoilM: 0.065, recoilKickS: 0.018, recoilDampS: 0.02, recoilReturnS: 0.13 },
});

/** Resolves the configured artillery profile for a vessel class and optional mount caliber. */
export function resolveArtilleryClassProfile(
  shipClass: ShipClass | 'uboatDeckGun' | undefined,
  caliberMm?: number,
): ArtilleryClassProfile {
  if (caliberMm === 20) return FLAK_PROFILE;
  if (shipClass === 'uboatDeckGun') return ARTILLERY_CLASS_PROFILES.uboatDeckGun;
  if (shipClass === 'tribalClassDestroyer') {
    if (caliberMm !== undefined && caliberMm <= 105) return TRIBAL_4IN_PROFILE;
    return ARTILLERY_CLASS_PROFILES.tribalClassDestroyer;
  }
  if (shipClass === 'merchantCargo') return ARTILLERY_CLASS_PROFILES.merchantCargo;
  if (caliberMm !== undefined && caliberMm <= 92) return ARTILLERY_CLASS_PROFILES.uboatDeckGun;
  return ARTILLERY_CLASS_PROFILES.gClassDestroyer;
}

/**
 * 4-stage hydro-pneumatic recoil displacement (metres, positive = back into mount) `ageS`
 * after detonation:
 * 1. `0 .. kickS`: rapid high-impulse barrel kick (smooth sine-out acceleration to peak).
 * 2. `kickS .. kickS + dampS`: brief hydraulic buffer arrest & mechanical cushioning.
 * 3. `kickS + dampS .. + returnS`: progressive critically-damped run-out into battery.
 */
export function resolveArtilleryRecoilM(ageS: number, profile: ArtilleryRecoilProfile): number {
  if (!(ageS >= 0) || !(profile.recoilM > 0)) return 0;
  const kickS = Math.max(1e-3, profile.recoilKickS);
  if (ageS < kickS) {
    const u = ageS / kickS;
    return profile.recoilM * Math.sin(u * Math.PI * 0.5);
  }
  const dampS = Math.max(0, profile.recoilDampS);
  const afterKick = ageS - kickS;
  if (dampS > 0 && afterKick < dampS) {
    // Cushioned hydraulic arrest: holds near peak then eases into the return stroke.
    const u = afterKick / dampS;
    return profile.recoilM * (1 - 0.06 * u * u);
  }
  const returnS = Math.max(1e-3, profile.recoilReturnS);
  const r = (afterKick - dampS) / returnS;
  if (r >= 1) return 0;
  // Smooth critically-damped hydro-pneumatic run-out back to zero with zero snap.
  const inv = 1 - r;
  const startFraction = dampS > 0 ? 0.94 : 1;
  return profile.recoilM * startFraction * inv * inv * (1 + 0.65 * r);
}

/** Smooth distance-curve weight multiplier for an artillery audio layer. */
export function artilleryLayerDistanceMix(
  distanceM: number,
  curve: ArtilleryLayerDistanceCurve | undefined,
): number {
  if (!curve) return 1;
  if (distanceM <= curve.transitionStartM) return curve.near;
  if (distanceM >= curve.transitionEndM) return curve.far;
  const t =
    (distanceM - curve.transitionStartM) /
    Math.max(1, curve.transitionEndM - curve.transitionStartM);
  const s = t * t * (3 - 2 * t);
  return curve.near + (curve.far - curve.near) * s;
}

/** Progressive high-frequency air absorption cutoff (Hz) at `distanceM`. */
export function artilleryAirAbsorptionHz(
  distanceM: number,
  attenuation: ArtilleryAttenuationConfig,
): number {
  const hz =
    attenuation.maxCutoffHz *
    Math.exp(-Math.max(0, distanceM) / Math.max(1, attenuation.airAbsorptionM));
  return clamp(hz, attenuation.minCutoffHz, attenuation.maxCutoffHz);
}

/** Speed-of-sound acoustic arrival delay (seconds) for a shot at `distanceM`. */
export function artilleryPropagationDelayS(
  distanceM: number,
  waterBlend: number,
  attenuation: ArtilleryAttenuationConfig,
): number {
  if (!attenuation.propagationDelayEnabled) return 0;
  const w = clamp(waterBlend, 0, 1);
  const speed =
    attenuation.airSoundSpeedMps +
    (attenuation.waterSoundSpeedMps - attenuation.airSoundSpeedMps) * w;
  return clamp(Math.max(0, distanceM) / Math.max(1, speed), 0, attenuation.maxPropagationDelayS);
}

/** Inverse-distance gain estimate matching Web Audio `PannerNode` (`distanceModel: 'inverse'`). */
export function artilleryDistanceGain(
  distanceM: number,
  refDistanceM: number,
  attenuation: ArtilleryAttenuationConfig,
): number {
  const d = Math.max(refDistanceM, Math.min(attenuation.maxDistanceM, Math.max(0, distanceM)));
  return refDistanceM / (refDistanceM + attenuation.rolloff * (d - refDistanceM));
}

/** Dynamic salvo headroom gain multiplier preventing volume saturation during broadsides. */
export function computeArtillerySalvoGain(activeShots: number): number {
  const extra = Math.max(0, activeShots);
  return 1 / Math.pow(1 + extra * 0.24, 0.58);
}

/**
 * Deterministic non-repeating variant selection: never picks `lastIndex` twice in a row
 * when `count >= 2`.
 */
export function pickNonRepeatingArtilleryVariant(
  count: number,
  lastIndex: number,
  rand01: number,
): number {
  if (count <= 1) return 0;
  const r = clamp(rand01, 0, 0.999999);
  if (lastIndex < 0 || lastIndex >= count) {
    return Math.floor(r * count);
  }
  const offset = 1 + Math.floor(r * (count - 1));
  return (lastIndex + offset) % count;
}

/** Distance-based LOD scale in [0.22, 1] for muzzle sparks, hot gas and smoke emission. */
export function computeArtilleryLodScale(distanceM: number, qualityScale: number): number {
  const limits = ARTILLERY_SYSTEM_LIMITS;
  const t = clamp(
    (distanceM - limits.fxLodNearM) / Math.max(1, limits.fxLodFarM - limits.fxLodNearM),
    0,
    1,
  );
  const distScale = 1 - 0.72 * (t * t * (3 - 2 * t));
  return clamp(distScale * clamp(qualityScale, 0.25, 1.5), 0.2, 1.25);
}

/** Listening regime resolved from submarine state + active station (coherent across cameras). */
export type ArtilleryListeningRegime = 'surface' | 'periscope' | 'submerged' | 'interior';

export interface ArtilleryPerceptionState {
  readonly regime: ArtilleryListeningRegime;
  /** Smooth water submersion factor in [0, 1] (0 = fully exposed to air, 1 = submerged). */
  readonly submersionBlend: number;
  /** Master artillery bus low-pass cutoff (Hz) reflecting air / periscope / hull / deep water. */
  readonly busCutoffHz: number;
  /** Master artillery bus gain multiplier reflecting surface vs periscope vs submerged attenuation. */
  readonly busGain: number;
  /** Low-shelf boost (dB) emphasizing muffled underwater low-end pressure thuds. */
  readonly underwaterLowShelfDb: number;
}

/**
 * Pure deterministic mapping from listening perspective, periscope flag and smooth water blend
 * to the artillery acoustic perception profile. Ensures smooth transitions when crossing the
 * water surface and coherent perception across surface, periscope depth and deep submersion.
 */
export function computeArtilleryPerception(
  perspective: 'aboveWater' | 'underwater' | 'interior',
  periscope: boolean,
  waterBlend: number,
): ArtilleryPerceptionState {
  const w = clamp(waterBlend, 0, 1);
  if (periscope) {
    // At periscope depth: optic head above waves gives clear directional gunfire with mild
    // mast/conning-tower damping; dipping beneath waves smoothly transitions to submerged muffle.
    const cutoffHz = 9200 * Math.pow(380 / 9200, w);
    return {
      regime: w >= 0.72 ? 'submerged' : 'periscope',
      submersionBlend: w,
      busCutoffHz: cutoffHz,
      busGain: 0.88 - 0.42 * w,
      underwaterLowShelfDb: 1.0 + 4.8 * w,
    };
  }
  if (perspective === 'interior') {
    // Control room / interior stations: steel pressure hull damps highs even on the surface,
    // and submerging deepens the muffle further into heavy low-frequency pressure thuds.
    const cutoffHz = 2400 * Math.pow(340 / 2400, w);
    return {
      regime: w >= 0.65 ? 'submerged' : 'interior',
      submersionBlend: w,
      busCutoffHz: cutoffHz,
      busGain: 0.68 - 0.24 * w,
      underwaterLowShelfDb: 2.2 + 4.2 * w,
    };
  }
  if (perspective === 'underwater' || w >= 0.5) {
    // Submerged external / underwater listening: strongly damped highs, dominant sub-bass.
    const cutoffHz = 15_500 * Math.pow(390 / 15_500, w);
    return {
      regime: 'submerged',
      submersionBlend: w,
      busCutoffHz: cutoffHz,
      busGain: 1.0 - 0.5 * w,
      underwaterLowShelfDb: 5.5 * w,
    };
  }
  // Surfaced / open air (bridge, deck gun, surfaced orbit/chase): crisp full-spectrum gunfire,
  // smoothly rolling off if waves wash over the eye (`w > 0`).
  const cutoffHz = 15_500 * Math.pow(390 / 15_500, w);
  return {
    regime: 'surface',
    submersionBlend: w,
    busCutoffHz: cutoffHz,
    busGain: 1.0 - 0.5 * w,
    underwaterLowShelfDb: 5.5 * w,
  };
}
