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
