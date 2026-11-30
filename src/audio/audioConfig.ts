export const AUDIO_STORAGE_KEY = 'grey-wolves.audio.v1';

export const DEFAULT_AUDIO_SETTINGS = {
  volume: 0.7,
  muted: false,
} as const;

export const AUDIO_MIX = {
  submergedBelowTrimM: 1,
  dieselMinSpeedMps: 0.2,
  fadeS: 0.25,
  /** Camera water blend (0 air, 1 underwater) that swaps the sea bed, with hysteresis. */
  listenerEnterWaterBlend: 0.6,
  listenerExitWaterBlend: 0.4,
  /** Low-pass on outside sounds (sea surface, diesel) as the camera goes under. */
  airCutoffHz: 20_000,
  underwaterCutoffHz: 600,
  cutoffTimeS: 0.08,
  /** Smallest blend change that retargets the filter (avoids per-frame automation events). */
  blendEpsilon: 0.01,
} as const;

export const AUDIO_CUES = {
  opening: { file: 'music/the-long-watch.mp3', level: 0.48, loop: false, muffled: false },
  patrol: { file: 'music/beneath-the-atlantic.mp3', level: 0.48, loop: true, muffled: false },
  descent: { file: 'music/iron-descent.mp3', level: 0.48, loop: true, muffled: false },
  surface: { file: 'sfx/atlantic-surface.mp3', level: 0.36, loop: true, muffled: true },
  submerged: { file: 'sfx/submerged-hull.mp3', level: 0.5, loop: true, muffled: false },
  diesel: { file: 'sfx/diesel-idle.mp3', level: 0.26, loop: true, muffled: true },
  alarm: { file: 'sfx/dive-alarm.mp3', level: 0.7, loop: false, muffled: false },
  creak: { file: 'sfx/hull-creak.mp3', level: 0.66, loop: false, muffled: false },
} as const;

export type AudioCue = keyof typeof AUDIO_CUES;

/** Title-screen theme, streamed (not decoded) because it is long. Credit in docs/ASSETS.md. */
export const MENU_THEME = {
  file: 'music/legionnaire-main-theme.mp3',
  level: 0.8,
  fadeInS: 4.4,
  /** Fade when the player leaves the menu for a patrol. */
  fadeOutS: 2.6,
} as const;

/** Title-screen atmospheric ambience & mechanical transition cues (existing local assets). */
export const MENU_AUDIO = {
  periscopeAmbience: {
    file: 'sfx/submerged-hull.mp3',
    level: 0.24,
    fadeInS: 1.8,
    fadeOutS: 0.9,
  },
  surfaceAmbience: {
    file: 'sfx/atlantic-surface.mp3',
    level: 0.24,
    fadeInS: 1.6,
    fadeOutS: 2.2,
  },
  periscopeTransition: {
    file: 'sfx/torpedo/unlock.mp3',
    level: 0.26,
  },
} as const;

/** Listening perspective for torpedo & hull-conducted spatial audio shaping. */
export type AudioPerspective = 'aboveWater' | 'underwater' | 'interior';

/** Spatial emitter binding distinguishing submarine-bound, water-column, and torpedo-bound cues. */
export type TorpedoAudioBinding = 'submarine' | 'water' | 'torpedo';

/** Separate recorded audio assets for the torpedo tube & launch overhaul (10 clips). */
export const TORPEDO_AUDIO_CUES = {
  torpedoUnlock: {
    file: 'sfx/torpedo/unlock.mp3',
    level: 0.78,
    refDistanceM: 28,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
    fallback: 'torpedoDoorOpen' as const,
  },
  torpedoDoorOpening: {
    file: 'sfx/torpedo/door-opening.mp3',
    level: 0.62,
    refDistanceM: 32,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
    fallback: 'torpedoDoorOpen' as const,
  },
  torpedoOpenComplete: {
    file: 'sfx/torpedo/open-complete.mp3',
    level: 0.82,
    refDistanceM: 34,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
    fallback: 'torpedoDoorOpen' as const,
  },
  torpedoLaunchImpact: {
    file: 'sfx/torpedo/launch-impact.mp3',
    level: 0.96,
    refDistanceM: 48,
    loop: false,
    category: 'launch' as const,
    binding: 'submarine' as TorpedoAudioBinding,
    fallback: 'torpedoLaunch' as const,
  },
  torpedoLaunchTransient: {
    file: 'sfx/torpedo/launch-transient.mp3',
    level: 0.92,
    refDistanceM: 44,
    loop: false,
    category: 'waterTransient' as const,
    binding: 'water' as TorpedoAudioBinding,
    fallback: 'torpedoLaunch' as const,
  },
  torpedoTurbulence: {
    file: 'sfx/torpedo/underwater-turbulence.mp3',
    level: 0.85,
    refDistanceM: 38,
    loop: false,
    category: 'water' as const,
    binding: 'water' as TorpedoAudioBinding,
    fallback: 'bubbleLoop' as const,
  },
  torpedoInteriorResonance: {
    file: 'sfx/torpedo/interior-resonance.mp3',
    level: 0.88,
    refDistanceM: 40,
    loop: false,
    category: 'interiorResonance' as const,
    binding: 'submarine' as TorpedoAudioBinding,
    fallback: 'torpedoDoorClose' as const,
  },
  torpedoPropulsion: {
    file: 'sfx/torpedo/propulsion-loop.mp3',
    level: 0.54,
    refDistanceM: 36,
    loop: true,
    category: 'propulsion' as const,
    binding: 'torpedo' as TorpedoAudioBinding,
    fallback: 'bubbleLoop' as const,
  },
  torpedoDoorClosing: {
    file: 'sfx/torpedo/door-closing.mp3',
    level: 0.62,
    refDistanceM: 32,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
    fallback: 'torpedoDoorClose' as const,
  },
  torpedoCloseComplete: {
    file: 'sfx/torpedo/close-complete.mp3',
    level: 0.88,
    refDistanceM: 34,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
    fallback: 'torpedoDoorClose' as const,
  },
} as const;

export type TorpedoAudioCue = keyof typeof TORPEDO_AUDIO_CUES;
export type TorpedoAudioCategory = (typeof TORPEDO_AUDIO_CUES)[TorpedoAudioCue]['category'];

/** Configurable acoustic shaping per listening perspective (underwater, above-water, interior). */
export const TORPEDO_PERSPECTIVE_MIX: Readonly<
  Record<
    AudioPerspective,
    Readonly<Record<TorpedoAudioCategory, { readonly gain: number; readonly cutoffHz: number }>>
  >
> = Object.freeze({
  underwater: Object.freeze({
    mechanical: Object.freeze({ gain: 1.0, cutoffHz: 2400 }),
    launch: Object.freeze({ gain: 1.05, cutoffHz: 2800 }),
    waterTransient: Object.freeze({ gain: 1.08, cutoffHz: 1150 }),
    water: Object.freeze({ gain: 1.05, cutoffHz: 2400 }),
    interiorResonance: Object.freeze({ gain: 0, cutoffHz: 600 }),
    propulsion: Object.freeze({ gain: 1.0, cutoffHz: 2200 }),
  }),
  aboveWater: Object.freeze({
    mechanical: Object.freeze({ gain: 0.46, cutoffHz: 1050 }),
    launch: Object.freeze({ gain: 0.58, cutoffHz: 1250 }),
    waterTransient: Object.freeze({ gain: 0.36, cutoffHz: 540 }),
    water: Object.freeze({ gain: 0.34, cutoffHz: 920 }),
    interiorResonance: Object.freeze({ gain: 0, cutoffHz: 600 }),
    propulsion: Object.freeze({ gain: 0.24, cutoffHz: 820 }),
  }),
  interior: Object.freeze({
    mechanical: Object.freeze({ gain: 0.92, cutoffHz: 1550 }),
    launch: Object.freeze({ gain: 0.94, cutoffHz: 1750 }),
    waterTransient: Object.freeze({ gain: 0.54, cutoffHz: 500 }),
    water: Object.freeze({ gain: 0.44, cutoffHz: 740 }),
    interiorResonance: Object.freeze({ gain: 0.92, cutoffHz: 1850 }),
    propulsion: Object.freeze({ gain: 0.4, cutoffHz: 700 }),
  }),
});

export const TORPEDO_AUDIO_CONFIG = Object.freeze({
  /** Minimum interval (s) before an identical cue can re-trigger on the same tube. */
  dedupeWindowS: 0.12,
  /** Fade-out time (s) when stopping an interrupted door-movement or propulsion emitter. */
  emitterStopFadeS: 0.14,
  /** Maximum concurrent tracked torpedo propulsion loops. */
  maxPropulsionEmitters: 6,
  /** Max audible range (m) for continuous torpedo propulsion tracking. */
  propulsionMaxDistanceM: 700,
});

/** Spatial naval sound cues (explosions, falling water, creaking, fire, bubbles and torpedoes). */
export const NAVAL_SOUNDS = [
  'explosion',
  'explosionRumble',
  'explosionMetal',
  'waterDisplacement',
  'waterFall',
  'splash',
  'creak',
  'plunge',
  'steam',
  'torpedoDoorOpen',
  'torpedoDoorClose',
  'torpedoLaunch',
  'hullStressDeform',
  'seabedImpact',
  'hullImplosion',
] as const;
export type NavalSound = (typeof NAVAL_SOUNDS)[number];

/** Recorded local audio clips for the layered torpedo impact & water explosion overhaul. */
export const NAVAL_IMPACT_AUDIO_CUES = {
  explosion: 'sfx/impact/impact-transient.mp3',
  explosionRumble: 'sfx/impact/impact-rumble.mp3',
  explosionMetal: 'sfx/impact/impact-metal.mp3',
  waterDisplacement: 'sfx/impact/water-displacement.mp3',
  waterFall: 'sfx/impact/water-fall.mp3',
  splash: 'sfx/impact/water-splash.mp3',
} as const satisfies Partial<Record<NavalSound, string>>;

export type NavalImpactAudioCue = keyof typeof NAVAL_IMPACT_AUDIO_CUES;

/** Perspective-based acoustic shaping for layered torpedo impact sounds. */
export const NAVAL_IMPACT_PERSPECTIVE_MIX: Readonly<
  Record<
    AudioPerspective,
    Readonly<Record<NavalImpactAudioCue, { readonly gain: number; readonly cutoffHz: number }>>
  >
> = Object.freeze({
  aboveWater: Object.freeze({
    explosion: Object.freeze({ gain: 1.55, cutoffHz: 12_000 }),
    explosionRumble: Object.freeze({ gain: 1.62, cutoffHz: 860 }),
    explosionMetal: Object.freeze({ gain: 0.96, cutoffHz: 2100 }),
    waterDisplacement: Object.freeze({ gain: 1.52, cutoffHz: 4600 }),
    waterFall: Object.freeze({ gain: 1.55, cutoffHz: 8200 }),
    splash: Object.freeze({ gain: 1.25, cutoffHz: 6800 }),
  }),
  underwater: Object.freeze({
    explosion: Object.freeze({ gain: 1.75, cutoffHz: 2400 }),
    explosionRumble: Object.freeze({ gain: 1.9, cutoffHz: 520 }),
    explosionMetal: Object.freeze({ gain: 1.08, cutoffHz: 1350 }),
    waterDisplacement: Object.freeze({ gain: 1.62, cutoffHz: 1450 }),
    waterFall: Object.freeze({ gain: 0.72, cutoffHz: 780 }),
    splash: Object.freeze({ gain: 0.52, cutoffHz: 660 }),
  }),
  interior: Object.freeze({
    explosion: Object.freeze({ gain: 1.25, cutoffHz: 1150 }),
    explosionRumble: Object.freeze({ gain: 1.65, cutoffHz: 420 }),
    explosionMetal: Object.freeze({ gain: 0.85, cutoffHz: 920 }),
    waterDisplacement: Object.freeze({ gain: 1.05, cutoffHz: 720 }),
    waterFall: Object.freeze({ gain: 0.55, cutoffHz: 560 }),
    splash: Object.freeze({ gain: 0.36, cutoffHz: 480 }),
  }),
});

export const NAVAL_AUDIO = {
  /** Per-cue level and distance where attenuation starts, metres (inverse distance model). */
  cues: {
    explosion: { level: 2.3, refDistanceM: 95 },
    explosionRumble: { level: 2.4, refDistanceM: 145 },
    explosionMetal: { level: 1.15, refDistanceM: 75 },
    waterDisplacement: { level: 2.2, refDistanceM: 90 },
    waterFall: { level: 2.1, refDistanceM: 85 },
    splash: { level: 1.0, refDistanceM: 42 },
    creak: { level: 0.9, refDistanceM: 65 },
    plunge: { level: 1.25, refDistanceM: 90 },
    steam: { level: 0.65, refDistanceM: 30 },
    torpedoDoorOpen: { level: 0.82, refDistanceM: 34 },
    torpedoDoorClose: { level: 0.86, refDistanceM: 34 },
    torpedoLaunch: { level: 1.0, refDistanceM: 45 },
    hullStressDeform: { level: 0.92, refDistanceM: 55 },
    seabedImpact: { level: 1.15, refDistanceM: 60 },
    hullImplosion: { level: 2.35, refDistanceM: 120 },
  },
  rolloff: 1,
  maxDistanceM: 8000,
  /** Concurrent spatial one-shots; extra cues are dropped (splashes first). */
  maxVoices: 18,
  /** Minimum interval (s) before an identical cue at nearly the same spot can stack. */
  dedupeWindowS: 0.045,
  /** Speed of sound in air and sea water, m/s (delays the cue by distance). */
  airSoundSpeedMps: 343,
  waterSoundSpeedMps: 1480,
  /** Air absorption: low-pass cutoff falls with distance, never below `minCutoffHz`. */
  airAbsorptionM: 900,
  maxCutoffHz: 16_000,
  minCutoffHz: 700,
  /** Explosions are felt more than heard underwater. */
  underwaterExplosionBoost: 0.5,
  /** Submerged tube mechanisms and pneumatic launches conduct strongly through seawater. */
  underwaterTorpedoBoost: 0.55,
  /** Metal groans reuse the hull creak at a lower pitch for a larger structure. */
  creakPlaybackRate: [0.5, 0.75] as readonly [number, number],
  /** Ambience loops: fire and escaping air (bubbles are mostly heard underwater). */
  fireLevel: 0.55,
  fireRefDistanceM: 25,
  bubbleLevel: 0.6,
  bubbleRefDistanceM: 30,
  bubbleInAirShare: 0.25,
  ambienceTimeS: 0.4,
} as const;

/** Non-looping randomized cadence (seconds) for escalating pressure-hull structural stress sounds. */
export const PRESSURE_AUDIO_CONFIG = Object.freeze({
  warningIntervalS: [3.0, 5.8] as readonly [number, number],
  dangerousIntervalS: [1.6, 3.4] as readonly [number, number],
  criticalIntervalS: [0.65, 1.45] as readonly [number, number],
  seabedImpactCooldownS: 0.85,
});

/** Inverse-distance gain (Web Audio `inverse` model) for a cue at `distanceM`. */
export function navalDistanceGain(distanceM: number, refDistanceM: number): number {
  const d = Math.max(refDistanceM, Math.min(NAVAL_AUDIO.maxDistanceM, distanceM));
  return refDistanceM / (refDistanceM + NAVAL_AUDIO.rolloff * (d - refDistanceM));
}

/** Air-absorption cutoff for a cue at `distanceM`. */
export function navalAbsorptionHz(distanceM: number): number {
  const hz =
    NAVAL_AUDIO.maxCutoffHz * Math.exp(-Math.max(0, distanceM) / NAVAL_AUDIO.airAbsorptionM);
  return Math.max(NAVAL_AUDIO.minCutoffHz, hz);
}

/** Seconds before a cue `distanceM` away is heard, for a listener `waterBlend` under water. */
export function navalArrivalDelayS(distanceM: number, waterBlend: number): number {
  const w = Math.min(1, Math.max(0, waterBlend));
  const speed =
    NAVAL_AUDIO.airSoundSpeedMps +
    (NAVAL_AUDIO.waterSoundSpeedMps - NAVAL_AUDIO.airSoundSpeedMps) * w;
  return Math.max(0, distanceM) / speed;
}
