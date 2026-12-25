import { clamp } from '../simulation/math.ts';

/**
 * Centralized audiovisual registry and profile configuration for Grey Wolves naval impacts.
 *
 * Pure TypeScript (no Babylon.js, DOM, or Web Audio references). Shared by `src/audio/` and
 * `src/rendering/naval/` so the developer can register new WAV/OGG/MP3 sound variants or
 * PNG/WEBP/KTX2 visual textures and tune intensities in one place without touching effect logic.
 *
 * Phase 2 asset folders (relative to `public/assets/`):
 * - Audio:    `public/assets/audio/sfx/impacts/<category>/<variant>.(wav|ogg|mp3)`
 * - Textures: `public/assets/textures/impacts/<category>/<texture>.(png|webp|ktx2)`
 *
 * Empty `variants` / `textures` arrays are valid and intentional: missing or unregistered
 * optional assets stay silently inactive (audio) or fall back to built-in procedural atlases
 * (visuals) with zero runtime errors.
 */

export const IMPACT_AUDIO_CATEGORIES = [
  'hull-impact',
  'metal-impact',
  'structural-resonance',
  'component-vibration',
  'metal-debris',
  'water-impact',
  'near-miss-blast',
  'underwater-explosion',
  'underwater-bubble-collapse',
  'interior-hull-reverb',
  'hull-creak',
  'water-ingress',
  'electrical-fault',
  'damage-alarm',
  'depth-charge-drop',
  'depth-charge-splash',
] as const;

export type ImpactAudioCategory = (typeof IMPACT_AUDIO_CATEGORIES)[number];

export const IMPACT_TEXTURE_CATEGORIES = [
  'impact-flash',
  'explosion-smoke',
  'metal-sparks',
  'water-splash',
  'hull-damage',
] as const;

export type ImpactTextureCategory = (typeof IMPACT_TEXTURE_CATEGORIES)[number];

export type ImpactAssetCategory = ImpactAudioCategory | ImpactTextureCategory;

export type ImpactEnvironment = 'air' | 'waterSurface' | 'underwater';

export type ImpactPerspectiveKey = 'aboveWater' | 'underwater' | 'interior';

export interface ImpactPerspectiveShaping {
  readonly gain: number;
  readonly cutoffHz: number;
}

export interface ImpactAudioCategoryConfig {
  readonly id: ImpactAudioCategory;
  /** Target subfolder under `public/assets/audio/` for Phase 2 external clips. */
  readonly targetDirectory: string;
  /**
   * Registered audio files relative to `public/assets/audio/` (WAV, OGG or MP3).
   * Multiple entries enable non-repeating random selection per impact.
   * Leave empty (`[]`) to keep a category prepared and silent until assets are added.
   */
  readonly variants: readonly string[];
  /** Base output gain before distance attenuation and perspective shaping. */
  readonly volume: number;
  /** Per-trigger random volume multiplier range [min, max]. */
  readonly volumeVariation: readonly [number, number];
  /** Per-trigger random playback-rate (pitch) range [min, max]. */
  readonly pitchRange: readonly [number, number];
  /** Reference distance (m) for inverse-distance 3D attenuation. */
  readonly refDistanceM: number;
  /** Maximum simultaneous active voices for this category (prevents clipping/stacking). */
  readonly maxConcurrent: number;
  /** Minimum seconds before the same category can re-trigger at virtually the same spot. */
  readonly dedupeWindowS: number;
  /** Default low-pass frequency ceiling, Hz. */
  readonly baseCutoffHz: number;
  /** True when the sound is conducted directly through the player submarine hull. */
  readonly hullConducted?: boolean;
  /** Per-camera/listening perspective gain and filter shaping. */
  readonly perspective: Readonly<Record<ImpactPerspectiveKey, ImpactPerspectiveShaping>>;
}

export interface ImpactTextureCategoryConfig {
  readonly id: ImpactTextureCategory;
  /** Target subfolder under `public/assets/textures/` for Phase 2 external textures. */
  readonly targetDirectory: string;
  /**
   * Optional texture files relative to `public/assets/textures/` (PNG, WEBP, JPG, KTX2).
   * When empty or unavailable, the renderer seamlessly uses its built-in procedural atlas.
   */
  readonly textures: readonly string[];
  /** Sprite atlas grid layout (e.g. 2 = 2x2 cells, 1 = single full frame). */
  readonly atlasGrid: 1 | 2 | 4;
  /** Visual scale multiplier applied on top of profile sizing. */
  readonly scale: number;
  /** Visual intensity/opacity multiplier. */
  readonly intensity: number;
}

/**
 * Master audio category registry.
 *
 * Provisional mapping reuses existing verified local recordings from `public/assets/audio/sfx/`
 * where compatible, and leaves categories without suitable clips empty (`[]`) for Phase 2.
 */
export const IMPACT_AUDIO_REGISTRY: Readonly<
  Record<ImpactAudioCategory, ImpactAudioCategoryConfig>
> = Object.freeze({
  'hull-impact': Object.freeze({
    id: 'hull-impact',
    targetDirectory: 'sfx/impacts/hull-impact/',
    variants: Object.freeze(['sfx/impact/impact-transient.mp3', 'sfx/impact/impact-explosion.mp3']),
    volume: 1.35,
    volumeVariation: [0.92, 1.08] as const,
    pitchRange: [0.9, 1.1] as const,
    refDistanceM: 72,
    maxConcurrent: 5,
    dedupeWindowS: 0.04,
    baseCutoffHz: 13_500,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 1.0, cutoffHz: 13_500 }),
      underwater: Object.freeze({ gain: 0.82, cutoffHz: 1600 }),
      interior: Object.freeze({ gain: 0.9, cutoffHz: 1450 }),
    }),
  }),

  'metal-impact': Object.freeze({
    id: 'metal-impact',
    targetDirectory: 'sfx/impacts/metal-impact/',
    variants: Object.freeze(['sfx/impact/impact-metal.mp3', 'sfx/impact/metal-plate-hit.mp3']),
    volume: 1.28,
    volumeVariation: [0.9, 1.1] as const,
    pitchRange: [0.92, 1.14] as const,
    refDistanceM: 58,
    maxConcurrent: 5,
    dedupeWindowS: 0.035,
    baseCutoffHz: 8600,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 1.0, cutoffHz: 8600 }),
      underwater: Object.freeze({ gain: 0.78, cutoffHz: 1850 }),
      interior: Object.freeze({ gain: 1.18, cutoffHz: 2400 }),
    }),
  }),

  'structural-resonance': Object.freeze({
    id: 'structural-resonance',
    targetDirectory: 'sfx/impacts/structural-resonance/',
    variants: Object.freeze(['sfx/torpedo/interior-resonance.mp3', 'sfx/submarine/hull-creak.mp3']),
    volume: 1.12,
    volumeVariation: [0.88, 1.08] as const,
    pitchRange: [0.76, 0.96] as const,
    refDistanceM: 55,
    maxConcurrent: 4,
    dedupeWindowS: 0.08,
    baseCutoffHz: 1650,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.58, cutoffHz: 1450 }),
      underwater: Object.freeze({ gain: 0.95, cutoffHz: 950 }),
      interior: Object.freeze({ gain: 1.42, cutoffHz: 1250 }),
    }),
  }),

  'component-vibration': Object.freeze({
    id: 'component-vibration',
    targetDirectory: 'sfx/impacts/component-vibration/',
    // Prepared for Phase 2: interior valve/gauge/bulkhead metallic rattle recordings.
    variants: Object.freeze([]),
    volume: 0.95,
    volumeVariation: [0.88, 1.1] as const,
    pitchRange: [0.92, 1.12] as const,
    refDistanceM: 32,
    maxConcurrent: 3,
    dedupeWindowS: 0.09,
    baseCutoffHz: 5200,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.35, cutoffHz: 4200 }),
      underwater: Object.freeze({ gain: 0.45, cutoffHz: 1600 }),
      interior: Object.freeze({ gain: 1.35, cutoffHz: 4800 }),
    }),
  }),

  'metal-debris': Object.freeze({
    id: 'metal-debris',
    targetDirectory: 'sfx/impacts/metal-debris/',
    variants: Object.freeze(['sfx/impact/metal-plate-hit.mp3']),
    volume: 0.88,
    volumeVariation: [0.85, 1.12] as const,
    pitchRange: [0.88, 1.18] as const,
    refDistanceM: 44,
    maxConcurrent: 4,
    dedupeWindowS: 0.07,
    baseCutoffHz: 9200,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 1.0, cutoffHz: 9200 }),
      underwater: Object.freeze({ gain: 0.38, cutoffHz: 1100 }),
      interior: Object.freeze({ gain: 0.52, cutoffHz: 1500 }),
    }),
  }),

  'water-impact': Object.freeze({
    id: 'water-impact',
    targetDirectory: 'sfx/impacts/water-impact/',
    variants: Object.freeze([
      'sfx/impact/water-displacement.mp3',
      'sfx/impact/water-splash.mp3',
      'sfx/impact/water-fall.mp3',
    ]),
    volume: 1.24,
    volumeVariation: [0.9, 1.1] as const,
    pitchRange: [0.92, 1.14] as const,
    refDistanceM: 68,
    maxConcurrent: 6,
    dedupeWindowS: 0.04,
    baseCutoffHz: 7800,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 1.0, cutoffHz: 7800 }),
      underwater: Object.freeze({ gain: 0.62, cutoffHz: 920 }),
      interior: Object.freeze({ gain: 0.48, cutoffHz: 840 }),
    }),
  }),

  'near-miss-blast': Object.freeze({
    id: 'near-miss-blast',
    targetDirectory: 'sfx/impacts/near-miss-blast/',
    variants: Object.freeze(['sfx/impact/water-displacement.mp3', 'sfx/impact/impact-rumble.mp3']),
    volume: 1.32,
    volumeVariation: [0.92, 1.08] as const,
    pitchRange: [0.88, 1.06] as const,
    refDistanceM: 82,
    maxConcurrent: 5,
    dedupeWindowS: 0.05,
    baseCutoffHz: 6400,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 1.0, cutoffHz: 6400 }),
      underwater: Object.freeze({ gain: 1.15, cutoffHz: 950 }),
      interior: Object.freeze({ gain: 1.05, cutoffHz: 1100 }),
    }),
  }),

  'underwater-explosion': Object.freeze({
    id: 'underwater-explosion',
    targetDirectory: 'sfx/impacts/underwater-explosion/',
    variants: Object.freeze([
      'sfx/impact/impact-rumble.mp3',
      'sfx/torpedo/underwater-turbulence.mp3',
    ]),
    volume: 1.56,
    volumeVariation: [0.94, 1.08] as const,
    pitchRange: [0.76, 0.94] as const,
    refDistanceM: 125,
    maxConcurrent: 4,
    dedupeWindowS: 0.06,
    baseCutoffHz: 900,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.78, cutoffHz: 860 }),
      underwater: Object.freeze({ gain: 1.52, cutoffHz: 620 }),
      interior: Object.freeze({ gain: 1.48, cutoffHz: 520 }),
    }),
  }),

  'underwater-bubble-collapse': Object.freeze({
    id: 'underwater-bubble-collapse',
    targetDirectory: 'sfx/impacts/underwater-bubble-collapse/',
    // Prepared slot awaiting licensed CC0/CC-BY secondary gas-bubble pulsation & boil recording.
    variants: Object.freeze([]),
    volume: 1.05,
    volumeVariation: [0.9, 1.1] as const,
    pitchRange: [0.85, 1.08] as const,
    refDistanceM: 92,
    maxConcurrent: 4,
    dedupeWindowS: 0.14,
    baseCutoffHz: 1100,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.32, cutoffHz: 720 }),
      underwater: Object.freeze({ gain: 1.25, cutoffHz: 1050 }),
      interior: Object.freeze({ gain: 0.96, cutoffHz: 780 }),
    }),
  }),

  'interior-hull-reverb': Object.freeze({
    id: 'interior-hull-reverb',
    targetDirectory: 'sfx/impacts/interior-hull-reverb/',
    // Prepared slot awaiting licensed CC0/CC-BY long metallic pressure-hull compartment reverberation tail.
    variants: Object.freeze([]),
    volume: 1.12,
    volumeVariation: [0.92, 1.08] as const,
    pitchRange: [0.86, 1.04] as const,
    refDistanceM: 50,
    maxConcurrent: 3,
    dedupeWindowS: 0.18,
    baseCutoffHz: 1850,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.08, cutoffHz: 900 }),
      underwater: Object.freeze({ gain: 0.35, cutoffHz: 1100 }),
      interior: Object.freeze({ gain: 1.4, cutoffHz: 1800 }),
    }),
  }),

  'hull-creak': Object.freeze({
    id: 'hull-creak',
    targetDirectory: 'sfx/impacts/hull-creak/',
    variants: Object.freeze(['sfx/submarine/hull-creak.mp3', 'sfx/submarine/hull-deform.mp3']),
    volume: 1.08,
    volumeVariation: [0.88, 1.1] as const,
    pitchRange: [0.84, 1.06] as const,
    refDistanceM: 42,
    maxConcurrent: 3,
    dedupeWindowS: 0.45,
    baseCutoffHz: 2400,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.42, cutoffHz: 1800 }),
      underwater: Object.freeze({ gain: 0.92, cutoffHz: 1400 }),
      interior: Object.freeze({ gain: 1.35, cutoffHz: 2200 }),
    }),
  }),

  'water-ingress': Object.freeze({
    id: 'water-ingress',
    targetDirectory: 'sfx/impacts/water-ingress/',
    // Prepared slot awaiting licensed CC0/CC-BY pressurized hull leak / spraying water recording.
    variants: Object.freeze([]),
    volume: 1.0,
    volumeVariation: [0.9, 1.08] as const,
    pitchRange: [0.92, 1.08] as const,
    refDistanceM: 28,
    maxConcurrent: 2,
    dedupeWindowS: 1.2,
    baseCutoffHz: 5600,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.25, cutoffHz: 3200 }),
      underwater: Object.freeze({ gain: 0.55, cutoffHz: 1800 }),
      interior: Object.freeze({ gain: 1.28, cutoffHz: 5200 }),
    }),
  }),

  'electrical-fault': Object.freeze({
    id: 'electrical-fault',
    targetDirectory: 'sfx/impacts/electrical-fault/',
    // Prepared slot awaiting licensed CC0/CC-BY electrical arc / breaker trip recording.
    variants: Object.freeze([]),
    volume: 0.96,
    volumeVariation: [0.9, 1.1] as const,
    pitchRange: [0.9, 1.12] as const,
    refDistanceM: 26,
    maxConcurrent: 2,
    dedupeWindowS: 0.9,
    baseCutoffHz: 6800,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.18, cutoffHz: 3400 }),
      underwater: Object.freeze({ gain: 0.4, cutoffHz: 1600 }),
      interior: Object.freeze({ gain: 1.25, cutoffHz: 6400 }),
    }),
  }),

  'damage-alarm': Object.freeze({
    id: 'damage-alarm',
    targetDirectory: 'sfx/impacts/damage-alarm/',
    variants: Object.freeze(['sfx/submarine/alarm.mp3']),
    volume: 0.82,
    volumeVariation: [0.96, 1.04] as const,
    pitchRange: [0.98, 1.02] as const,
    refDistanceM: 35,
    maxConcurrent: 1,
    dedupeWindowS: 6.0,
    baseCutoffHz: 5200,
    hullConducted: true,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 0.45, cutoffHz: 3800 }),
      underwater: Object.freeze({ gain: 0.72, cutoffHz: 1900 }),
      interior: Object.freeze({ gain: 1.12, cutoffHz: 4800 }),
    }),
  }),

  'depth-charge-drop': Object.freeze({
    id: 'depth-charge-drop',
    targetDirectory: 'sfx/impacts/depth-charge-drop/',
    // Prepared slot awaiting licensed CC0/CC-BY steel rack roll / K-gun mortar thump recording.
    variants: Object.freeze([]),
    volume: 1.05,
    volumeVariation: [0.92, 1.08] as const,
    pitchRange: [0.92, 1.08] as const,
    refDistanceM: 80,
    maxConcurrent: 4,
    dedupeWindowS: 0.12,
    baseCutoffHz: 5800,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 1.0, cutoffHz: 5800 }),
      underwater: Object.freeze({ gain: 0.65, cutoffHz: 1200 }),
      interior: Object.freeze({ gain: 0.48, cutoffHz: 950 }),
    }),
  }),

  'depth-charge-splash': Object.freeze({
    id: 'depth-charge-splash',
    targetDirectory: 'sfx/impacts/depth-charge-splash/',
    variants: Object.freeze(['sfx/impact/water-splash.mp3', 'sfx/impact/water-displacement.mp3']),
    volume: 1.08,
    volumeVariation: [0.88, 1.1] as const,
    pitchRange: [0.86, 1.08] as const,
    refDistanceM: 75,
    maxConcurrent: 6,
    dedupeWindowS: 0.08,
    baseCutoffHz: 6200,
    perspective: Object.freeze({
      aboveWater: Object.freeze({ gain: 1.0, cutoffHz: 6200 }),
      underwater: Object.freeze({ gain: 0.88, cutoffHz: 1150 }),
      interior: Object.freeze({ gain: 0.68, cutoffHz: 980 }),
    }),
  }),
});

/**
 * Master visual texture registry for impact VFX.
 * Leave `textures` empty (`[]`) to use the procedural high-contrast atlases until Phase 2.
 */
export const IMPACT_TEXTURE_REGISTRY: Readonly<
  Record<ImpactTextureCategory, ImpactTextureCategoryConfig>
> = Object.freeze({
  'impact-flash': Object.freeze({
    id: 'impact-flash',
    targetDirectory: 'textures/impacts/impact-flash/',
    textures: Object.freeze([]),
    atlasGrid: 2,
    scale: 1,
    intensity: 1,
  }),
  'explosion-smoke': Object.freeze({
    id: 'explosion-smoke',
    targetDirectory: 'textures/impacts/explosion-smoke/',
    textures: Object.freeze([]),
    atlasGrid: 2,
    scale: 1,
    intensity: 1,
  }),
  'metal-sparks': Object.freeze({
    id: 'metal-sparks',
    targetDirectory: 'textures/impacts/metal-sparks/',
    textures: Object.freeze([]),
    atlasGrid: 1,
    scale: 1,
    intensity: 1,
  }),
  'water-splash': Object.freeze({
    id: 'water-splash',
    targetDirectory: 'textures/impacts/water-splash/',
    textures: Object.freeze([]),
    atlasGrid: 2,
    scale: 1,
    intensity: 1,
  }),
  'hull-damage': Object.freeze({
    id: 'hull-damage',
    targetDirectory: 'textures/impacts/hull-damage/',
    textures: Object.freeze([]),
    atlasGrid: 1,
    scale: 1,
    intensity: 1,
  }),
});

/** Audio layer entry triggered as part of a composite naval impact profile. */
export interface ImpactProfileAudioLayer {
  readonly category: ImpactAudioCategory;
  /** Optional explicit variant index (undefined = non-repeating random selection). */
  readonly variantIndex?: number;
  /** Additional stagger delay after arrival time, seconds. */
  readonly delayS: number;
  /** Relative gain multiplier for this layer inside the profile. */
  readonly gain: number;
  /** Relative playback-rate multiplier applied on top of category pitch range. */
  readonly pitchScale: number;
  /** Optional low-pass cutoff override, Hz. */
  readonly cutoffHz?: number;
}

export const IMPACT_PROFILE_IDS = [
  'shell-hull-light',
  'shell-hull-heavy',
  'shell-deck',
  'shell-water',
  'near-miss-water',
  'torpedo-hull',
  'underwater-explosion',
] as const;

export type ImpactProfileId = (typeof IMPACT_PROFILE_IDS)[number];

/** Reusable multi-domain audiovisual profile decoupled from any single vessel class. */
export interface NavalImpactProfile {
  readonly id: ImpactProfileId;
  readonly environment: ImpactEnvironment;
  /** Phase 1: flash scale, duration (s), point-light intensity and range (m). */
  readonly flashScale: number;
  readonly flashDurationS: number;
  readonly lightIntensity: number;
  readonly lightRangeM: number;
  /** Phase 1-2: blast fireball puffs & expansion speed (0 = sparks/smoke only). */
  readonly fireballCount: number;
  readonly fireballScale: number;
  /** Phase 1: high-velocity metal spark burst count and speed scale. */
  readonly sparkCount: number;
  readonly sparkSpeedMps: readonly [number, number];
  /** Phase 1-2: tumbling 3D steel fragment shard count and speed scale. */
  readonly fragmentCount: number;
  readonly fragmentSpeedMps: readonly [number, number];
  /** Phase 2: irregular dark blast smoke puff count, darkness [0=grey, 1=soot black], life (s). */
  readonly smokeCount: number;
  readonly smokeDarkness: number;
  readonly smokeScale: number;
  readonly smokeLifeS: readonly [number, number];
  /** Water column & splash parameters (for water impacts & waterline/near-miss blasts). */
  readonly waterColumnHeightM: number;
  readonly waterColumnRadiusM: number;
  readonly waterJetCount: number;
  readonly waterDropletCount: number;
  readonly oceanFoamScale: number;
  /** Underwater explosion parameters (bubbles, cavitation turbulence, suspended grit, shock shell). */
  readonly bubbleCount: number;
  readonly turbulenceCount: number;
  readonly sedimentCount: number;
  readonly shockShellRadiusM: number;
  readonly shockShellDurationS: number;
  /** Structural hull response & camera shockwave impulses. */
  readonly hullImpulse: number;
  readonly cameraShake: number;
  /** Persistent hull scorch/breach radius scale (0 for water/underwater events). */
  readonly damageMarkScale: number;
  /** Multi-layer audio cues triggered by this profile. */
  readonly audioLayers: readonly ImpactProfileAudioLayer[];
}

export const IMPACT_PROFILES: Readonly<Record<ImpactProfileId, NavalImpactProfile>> = Object.freeze(
  {
    'shell-hull-light': Object.freeze({
      id: 'shell-hull-light',
      environment: 'air',
      flashScale: 0.72,
      flashDurationS: 0.14,
      lightIntensity: 18,
      lightRangeM: 48,
      fireballCount: 6,
      fireballScale: 0.55,
      sparkCount: 44,
      sparkSpeedMps: [8, 22] as const,
      fragmentCount: 7,
      fragmentSpeedMps: [5, 14] as const,
      smokeCount: 16,
      smokeDarkness: 0.55,
      smokeScale: 0.68,
      smokeLifeS: [2.4, 4.8] as const,
      waterColumnHeightM: 0,
      waterColumnRadiusM: 0,
      waterJetCount: 0,
      waterDropletCount: 0,
      oceanFoamScale: 0,
      bubbleCount: 0,
      turbulenceCount: 0,
      sedimentCount: 0,
      shockShellRadiusM: 0,
      shockShellDurationS: 0,
      hullImpulse: 0.45,
      cameraShake: 0.36,
      damageMarkScale: 0.72,
      audioLayers: Object.freeze([
        Object.freeze({
          category: 'metal-impact',
          delayS: 0,
          gain: 0.95,
          pitchScale: 1.14,
        }),
        Object.freeze({
          category: 'hull-impact',
          delayS: 0.01,
          gain: 0.65,
          pitchScale: 1.24,
        }),
        Object.freeze({
          category: 'structural-resonance',
          delayS: 0.025,
          gain: 0.58,
          pitchScale: 1.08,
        }),
        Object.freeze({
          category: 'component-vibration',
          delayS: 0.04,
          gain: 0.65,
          pitchScale: 1.05,
        }),
        Object.freeze({
          category: 'metal-debris',
          delayS: 0.09,
          gain: 0.55,
          pitchScale: 1.1,
        }),
      ]),
    }),

    'shell-hull-heavy': Object.freeze({
      id: 'shell-hull-heavy',
      environment: 'air',
      flashScale: 1.45,
      flashDurationS: 0.24,
      lightIntensity: 38,
      lightRangeM: 92,
      fireballCount: 28,
      fireballScale: 1.18,
      sparkCount: 92,
      sparkSpeedMps: [11, 30] as const,
      fragmentCount: 18,
      fragmentSpeedMps: [8, 22] as const,
      smokeCount: 42,
      smokeDarkness: 0.92,
      smokeScale: 1.18,
      smokeLifeS: [4.2, 8.6] as const,
      waterColumnHeightM: 0,
      waterColumnRadiusM: 0,
      waterJetCount: 0,
      waterDropletCount: 0,
      oceanFoamScale: 0,
      bubbleCount: 0,
      turbulenceCount: 0,
      sedimentCount: 0,
      shockShellRadiusM: 0,
      shockShellDurationS: 0,
      hullImpulse: 1.05,
      cameraShake: 0.92,
      damageMarkScale: 1.25,
      audioLayers: Object.freeze([
        Object.freeze({
          category: 'hull-impact',
          delayS: 0,
          gain: 1.22,
          pitchScale: 0.96,
        }),
        Object.freeze({
          category: 'metal-impact',
          delayS: 0.012,
          gain: 1.18,
          pitchScale: 0.94,
        }),
        Object.freeze({
          category: 'structural-resonance',
          delayS: 0.03,
          gain: 1.15,
          pitchScale: 0.88,
        }),
        Object.freeze({
          category: 'component-vibration',
          delayS: 0.055,
          gain: 1.05,
          pitchScale: 0.96,
        }),
        Object.freeze({
          category: 'metal-debris',
          delayS: 0.14,
          gain: 0.95,
          pitchScale: 0.94,
        }),
      ]),
    }),

    'shell-deck': Object.freeze({
      id: 'shell-deck',
      environment: 'air',
      flashScale: 1.05,
      flashDurationS: 0.18,
      lightIntensity: 26,
      lightRangeM: 68,
      fireballCount: 14,
      fireballScale: 0.82,
      sparkCount: 74,
      sparkSpeedMps: [10, 27] as const,
      fragmentCount: 13,
      fragmentSpeedMps: [7, 19] as const,
      smokeCount: 28,
      smokeDarkness: 0.78,
      smokeScale: 0.92,
      smokeLifeS: [3.4, 6.8] as const,
      waterColumnHeightM: 0,
      waterColumnRadiusM: 0,
      waterJetCount: 0,
      waterDropletCount: 0,
      oceanFoamScale: 0,
      bubbleCount: 0,
      turbulenceCount: 0,
      sedimentCount: 0,
      shockShellRadiusM: 0,
      shockShellDurationS: 0,
      hullImpulse: 0.72,
      cameraShake: 0.62,
      damageMarkScale: 0.95,
      audioLayers: Object.freeze([
        Object.freeze({
          category: 'metal-impact',
          delayS: 0,
          gain: 1.12,
          pitchScale: 1.22,
        }),
        Object.freeze({
          category: 'hull-impact',
          delayS: 0.01,
          gain: 0.92,
          pitchScale: 1.12,
        }),
        Object.freeze({
          category: 'structural-resonance',
          delayS: 0.025,
          gain: 0.85,
          pitchScale: 1.0,
        }),
        Object.freeze({
          category: 'component-vibration',
          delayS: 0.045,
          gain: 0.92,
          pitchScale: 1.08,
        }),
        Object.freeze({
          category: 'metal-debris',
          delayS: 0.11,
          gain: 0.85,
          pitchScale: 1.06,
        }),
      ]),
    }),

    'shell-water': Object.freeze({
      id: 'shell-water',
      environment: 'waterSurface',
      flashScale: 0,
      flashDurationS: 0,
      lightIntensity: 0,
      lightRangeM: 0,
      fireballCount: 0,
      fireballScale: 0,
      sparkCount: 0,
      sparkSpeedMps: [0, 0] as const,
      fragmentCount: 0,
      fragmentSpeedMps: [0, 0] as const,
      smokeCount: 0,
      smokeDarkness: 0,
      smokeScale: 0,
      smokeLifeS: [0, 0] as const,
      waterColumnHeightM: 18.5,
      waterColumnRadiusM: 2.15,
      waterJetCount: 3,
      waterDropletCount: 115,
      oceanFoamScale: 0.34,
      bubbleCount: 18,
      turbulenceCount: 0,
      sedimentCount: 0,
      shockShellRadiusM: 0,
      shockShellDurationS: 0,
      hullImpulse: 0.08,
      cameraShake: 0.24,
      damageMarkScale: 0,
      audioLayers: Object.freeze([
        Object.freeze({
          category: 'water-impact',
          variantIndex: 0,
          delayS: 0,
          gain: 0.95,
          pitchScale: 1.24,
        }),
        Object.freeze({
          category: 'water-impact',
          variantIndex: 1,
          delayS: 0.055,
          gain: 0.85,
          pitchScale: 1.02,
        }),
        Object.freeze({
          category: 'water-impact',
          variantIndex: 2,
          delayS: 0.72,
          gain: 0.65,
          pitchScale: 1.15,
        }),
      ]),
    }),

    'near-miss-water': Object.freeze({
      id: 'near-miss-water',
      environment: 'waterSurface',
      flashScale: 0.85,
      flashDurationS: 0.16,
      lightIntensity: 22,
      lightRangeM: 65,
      fireballCount: 8,
      fireballScale: 0.65,
      sparkCount: 16,
      sparkSpeedMps: [8, 20] as const,
      fragmentCount: 5,
      fragmentSpeedMps: [6, 15] as const,
      smokeCount: 14,
      smokeDarkness: 0.68,
      smokeScale: 0.82,
      smokeLifeS: [2.8, 5.4] as const,
      waterColumnHeightM: 28,
      waterColumnRadiusM: 3.1,
      waterJetCount: 4,
      waterDropletCount: 180,
      oceanFoamScale: 0.56,
      bubbleCount: 42,
      turbulenceCount: 18,
      sedimentCount: 0,
      shockShellRadiusM: 7.5,
      shockShellDurationS: 0.55,
      hullImpulse: 0.62,
      cameraShake: 0.74,
      damageMarkScale: 0,
      audioLayers: Object.freeze([
        Object.freeze({
          category: 'near-miss-blast',
          delayS: 0,
          gain: 1.15,
          pitchScale: 0.96,
        }),
        Object.freeze({
          category: 'water-impact',
          variantIndex: 0,
          delayS: 0.03,
          gain: 1.12,
          pitchScale: 1.06,
        }),
        Object.freeze({
          category: 'structural-resonance',
          delayS: 0.05,
          gain: 0.82,
          pitchScale: 0.92,
        }),
        Object.freeze({
          category: 'component-vibration',
          delayS: 0.07,
          gain: 0.76,
          pitchScale: 1.0,
        }),
        Object.freeze({
          category: 'water-impact',
          variantIndex: 2,
          delayS: 1.05,
          gain: 0.92,
          pitchScale: 0.98,
        }),
      ]),
    }),

    'torpedo-hull': Object.freeze({
      id: 'torpedo-hull',
      environment: 'waterSurface',
      flashScale: 2.2,
      flashDurationS: 0.38,
      lightIntensity: 48,
      lightRangeM: 180,
      fireballCount: 48,
      fireballScale: 1.85,
      sparkCount: 110,
      sparkSpeedMps: [14, 34] as const,
      fragmentCount: 24,
      fragmentSpeedMps: [10, 28] as const,
      smokeCount: 64,
      smokeDarkness: 0.96,
      smokeScale: 1.65,
      smokeLifeS: [6.0, 12.0] as const,
      waterColumnHeightM: 58,
      waterColumnRadiusM: 5.8,
      waterJetCount: 5,
      waterDropletCount: 280,
      oceanFoamScale: 1.0,
      bubbleCount: 180,
      turbulenceCount: 38,
      sedimentCount: 0,
      shockShellRadiusM: 16,
      shockShellDurationS: 0.8,
      hullImpulse: 1.35,
      cameraShake: 1.3,
      damageMarkScale: 1.6,
      audioLayers: Object.freeze([
        Object.freeze({
          category: 'hull-impact',
          delayS: 0,
          gain: 1.4,
          pitchScale: 0.85,
        }),
        Object.freeze({
          category: 'underwater-explosion',
          variantIndex: 0,
          delayS: 0.01,
          gain: 1.25,
          pitchScale: 0.9,
        }),
        Object.freeze({
          category: 'metal-impact',
          delayS: 0.03,
          gain: 1.05,
          pitchScale: 0.86,
        }),
        Object.freeze({
          category: 'water-impact',
          variantIndex: 0,
          delayS: 0.08,
          gain: 1.25,
          pitchScale: 0.95,
        }),
        Object.freeze({
          category: 'water-impact',
          variantIndex: 2,
          delayS: 1.45,
          gain: 1.15,
          pitchScale: 0.92,
        }),
      ]),
    }),

    'underwater-explosion': Object.freeze({
      id: 'underwater-explosion',
      environment: 'underwater',
      flashScale: 0.45,
      flashDurationS: 0.14,
      lightIntensity: 18,
      lightRangeM: 55,
      fireballCount: 0,
      fireballScale: 0,
      sparkCount: 0,
      sparkSpeedMps: [0, 0] as const,
      fragmentCount: 0,
      fragmentSpeedMps: [0, 0] as const,
      smokeCount: 0,
      smokeDarkness: 0,
      smokeScale: 0,
      smokeLifeS: [0, 0] as const,
      waterColumnHeightM: 12,
      waterColumnRadiusM: 4.8,
      waterJetCount: 0,
      waterDropletCount: 40,
      oceanFoamScale: 0.62,
      bubbleCount: 280,
      turbulenceCount: 84,
      sedimentCount: 95,
      shockShellRadiusM: 18.5,
      shockShellDurationS: 0.85,
      hullImpulse: 1.15,
      cameraShake: 1.12,
      damageMarkScale: 0,
      audioLayers: Object.freeze([
        Object.freeze({
          category: 'underwater-explosion',
          variantIndex: 0,
          delayS: 0,
          gain: 1.45,
          pitchScale: 0.8,
          cutoffHz: 540,
        }),
        Object.freeze({
          category: 'hull-impact',
          variantIndex: 0,
          delayS: 0.006,
          gain: 0.88,
          pitchScale: 0.72,
          cutoffHz: 420,
        }),
        Object.freeze({
          category: 'underwater-explosion',
          variantIndex: 1,
          delayS: 0.09,
          gain: 1.08,
          pitchScale: 0.88,
          cutoffHz: 840,
        }),
        Object.freeze({
          category: 'structural-resonance',
          delayS: 0.035,
          gain: 1.22,
          pitchScale: 0.82,
          cutoffHz: 980,
        }),
        Object.freeze({
          category: 'interior-hull-reverb',
          delayS: 0.075,
          gain: 1.15,
          pitchScale: 0.92,
        }),
        Object.freeze({
          category: 'component-vibration',
          delayS: 0.055,
          gain: 1.12,
          pitchScale: 0.92,
        }),
        Object.freeze({
          category: 'underwater-bubble-collapse',
          delayS: 0.42,
          gain: 0.95,
          pitchScale: 0.94,
        }),
      ]),
    }),
  },
);

/** Centralized tuning parameters for impact performance budgets and LOD. */
export const IMPACT_PERFORMANCE_CONFIG = Object.freeze({
  /** Maximum concurrent direct impact sequences in the pool. */
  maxSurfaceImpacts: 6,
  /** Maximum concurrent shell water-column impacts in the pool. */
  maxWaterColumns: 8,
  /** Maximum concurrent underwater explosion sequences in the pool (covers full 4-6 charge stick). */
  maxUnderwaterExplosions: 6,
  /** Pooled 3D rotating metal fragment shards (drawn in 1 thin-instanced draw call). */
  maxMetalFragments: 64,
  /** Pooled underwater shockwave distortion & gas-expansion shells. */
  maxShockShells: 6,
  /** Particle pool capacities for the dedicated impact spark/fire/smoke/underwater layers. */
  capacities: Object.freeze({
    sparks: 320,
    blastFire: 220,
    blastSmoke: 320,
    waterDroplets: 560,
    underwaterBubbles: 640,
    underwaterTurbulence: 360,
    underwaterSediment: 260,
  }),
  /** Global maximum simultaneous voices across all impact audio categories. */
  maxImpactAudioVoices: 14,
});

/** True if `path` uses a supported Phase 2 external audio extension (WAV, OGG, MP3). */
export function isSupportedAudioAsset(path: string): boolean {
  return /\.(wav|ogg|mp3)$/i.test(path.trim());
}

/** True if `path` uses a supported Phase 2 external texture extension. */
export function isSupportedTextureAsset(path: string): boolean {
  return /\.(png|webp|jpg|jpeg|ktx2)$/i.test(path.trim());
}

/**
 * Deterministic variant selector that avoids playing the same clip twice in a row when
 * `variantCount >= 2`. Returns -1 when no variants are registered.
 */
export function pickNonRepeatingIndex(
  variantCount: number,
  lastIndex: number,
  rand01: number,
): number {
  if (variantCount <= 0) return -1;
  if (variantCount === 1) return 0;
  const r = clamp(rand01, 0, 0.999999);
  if (lastIndex < 0 || lastIndex >= variantCount) {
    return Math.floor(r * variantCount);
  }
  const pick = Math.floor(r * (variantCount - 1));
  return pick >= lastIndex ? pick + 1 : pick;
}

export interface ImpactTextureCategoryStatus {
  readonly id: ImpactTextureCategory;
  readonly targetDirectory: string;
  readonly registeredTextures: number;
  readonly loadedExternal: boolean;
}

export type ImpactTestKind =
  'lightHull' | 'heavyHull' | 'deck' | 'water' | 'nearMiss' | 'underwater';

export type ImpactInspectView = 'closeup' | 'deck' | 'waterline' | 'underwater' | 'orbit';

export interface ImpactDiagnostics {
  readonly surfaceImpacts: number;
  readonly waterColumns: number;
  readonly underwaterExplosions: number;
  readonly metalFragments: number;
  readonly submarineScars: number;
  readonly textureCategories: readonly ImpactTextureCategoryStatus[];
}

export interface ShellImpactClassification {
  readonly profileId: ImpactProfileId;
  /** Severity scalar in [0.4, 1.45] driven by recorded damage and shell caliber. */
  readonly severity: number;
}

/**
 * Maps a simulated shell hit's damage, caliber and target zone into a reusable impact profile
 * so light glancing hits stay restrained while heavy direct hits deliver full punch.
 */
export function classifyShellImpact(input: {
  readonly damage?: number;
  readonly caliberMm?: number;
  readonly zone?: string;
  readonly fireIgnited?: boolean;
  readonly floodingAdded?: boolean;
}): ShellImpactClassification {
  const caliberFactor = clamp((input.caliberMm ?? 120) / 120, 0.55, 1.35);
  const damageFactor =
    input.damage !== undefined ? clamp(input.damage / 0.14, 0.35, 1.45) : caliberFactor;
  const severity = clamp(
    damageFactor * 0.68 +
      caliberFactor * 0.32 +
      (input.fireIgnited ? 0.14 : 0) +
      (input.floodingAdded ? 0.1 : 0),
    0.42,
    1.45,
  );
  const isDeckOrSuper =
    input.zone === 'conningTower' || input.zone === 'superstructure' || input.zone === 'deck';
  if (isDeckOrSuper && severity < 1.12) {
    return { profileId: 'shell-deck', severity };
  }
  if (severity >= 0.88 || input.fireIgnited) {
    return { profileId: 'shell-hull-heavy', severity };
  }
  return { profileId: 'shell-hull-light', severity };
}
