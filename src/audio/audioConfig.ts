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

/** Spatial naval sound cues (explosions, falling water, creaking, fire, bubbles and torpedoes). */
export const NAVAL_SOUNDS = [
  'explosion',
  'waterFall',
  'splash',
  'creak',
  'plunge',
  'steam',
  'torpedoDoorOpen',
  'torpedoDoorClose',
  'torpedoLaunch',
] as const;
export type NavalSound = (typeof NAVAL_SOUNDS)[number];

export const NAVAL_AUDIO = {
  /** Per-cue level and distance where attenuation starts, metres (inverse distance model). */
  cues: {
    explosion: { level: 1, refDistanceM: 70 },
    waterFall: { level: 0.75, refDistanceM: 40 },
    splash: { level: 0.32, refDistanceM: 14 },
    creak: { level: 0.8, refDistanceM: 45 },
    plunge: { level: 0.9, refDistanceM: 50 },
    steam: { level: 0.45, refDistanceM: 18 },
    torpedoDoorOpen: { level: 0.82, refDistanceM: 34 },
    torpedoDoorClose: { level: 0.86, refDistanceM: 34 },
    torpedoLaunch: { level: 1.0, refDistanceM: 45 },
  },
  rolloff: 1,
  maxDistanceM: 8000,
  /** Concurrent spatial one-shots; extra cues are dropped (splashes first). */
  maxVoices: 12,
  /** Speed of sound in air and sea water, m/s (delays the cue by distance). */
  airSoundSpeedMps: 343,
  waterSoundSpeedMps: 1480,
  /** Air absorption: low-pass cutoff falls with distance, never below `minCutoffHz`. */
  airAbsorptionM: 900,
  maxCutoffHz: 16_000,
  minCutoffHz: 700,
  /** Explosions are felt more than heard underwater. */
  underwaterExplosionBoost: 0.8,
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
