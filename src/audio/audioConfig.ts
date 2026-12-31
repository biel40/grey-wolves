export const AUDIO_STORAGE_KEY = 'grey-wolves.audio.v1';

export interface AudioSettings {
  readonly volume: number;
  readonly musicVolume: number;
  readonly sfxVolume: number;
  readonly ambienceVolume: number;
  readonly muted: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = Object.freeze({
  volume: 0.7,
  musicVolume: 1,
  sfxVolume: 1,
  ambienceVolume: 1,
  muted: false,
});

export const AUDIO_MIX = {
  fadeS: 0.25,
  /** Low-pass on outside sounds (sea surface, diesel) as the camera goes under. */
  airCutoffHz: 20_000,
  underwaterCutoffHz: 600,
  cutoffTimeS: 0.08,
  /** Smallest blend change that retargets the filter (avoids per-frame automation events). */
  blendEpsilon: 0.01,
} as const;

export const COMMAND_VOICE_MIX = {
  level: 0.85,
  repeatDelayS: 1.5,
  interruptFadeS: 0.04,
} as const;

export const AUDIO_CUES = {
  surface: { file: 'sfx/submarine/surface.mp3', level: 0.4, loop: true, muffled: true },
  submerged: { file: 'sfx/submarine/submerged.mp3', level: 0.27, loop: true, muffled: false },
  diesel: { file: 'sfx/submarine/diesel.mp3', level: 0.39, loop: true, muffled: false },
  electric: { file: 'sfx/submarine/electric.mp3', level: 0.29, loop: true, muffled: false },
  pulses: { file: 'sfx/submarine/diesel-pulses.mp3', level: 0.26, loop: true, muffled: false },
  armature: {
    file: 'sfx/submarine/electric-armature.mp3',
    level: 0.16,
    loop: true,
    muffled: false,
  },
  propeller: { file: 'sfx/submarine/propeller.mp3', level: 0.31, loop: true, muffled: false },
  flood: { file: 'sfx/submarine/ballast-flood.mp3', level: 0.52, loop: true, muffled: false },
  blow: { file: 'sfx/submarine/ballast-blow.mp3', level: 0.57, loop: true, muffled: false },
  alarm: { file: 'sfx/submarine/alarm.mp3', level: 0.72, loop: false, muffled: false },
  hatch: { file: 'sfx/submarine/hatch.mp3', level: 0.56, loop: false, muffled: false },
  valve: { file: 'sfx/submarine/valve.mp3', level: 0.55, loop: false, muffled: false },
  motorStart: { file: 'sfx/submarine/motor-start.mp3', level: 0.27, loop: false, muffled: false },
  creak: { file: 'sfx/submarine/hull-creak.mp3', level: 0.47, loop: false, muffled: false },
  deform: { file: 'sfx/submarine/hull-deform.mp3', level: 0.63, loop: false, muffled: false },
  collapse: { file: 'sfx/submarine/hull-collapse.mp3', level: 0.85, loop: false, muffled: false },
} as const;

export type AudioCue = keyof typeof AUDIO_CUES;
export const SUBMARINE_LOOPS = [
  'surface',
  'submerged',
  'diesel',
  'electric',
  'pulses',
  'armature',
  'propeller',
  'flood',
  'blow',
] as const;
export const SUBMARINE_TRANSIENTS = ['alarm', 'hatch', 'valve', 'motorStart'] as const;
export type SubmarineLoop = (typeof SUBMARINE_LOOPS)[number];
export type SubmarineTransient = (typeof SUBMARINE_TRANSIENTS)[number];
export const SUBMARINE_AUDIO = {
  /** Shaft rpm below which the engines are stopped (silent) / fully engaged. */
  runningRpm: 2,
  engagedRpm: 40,
  minBallastFlowPerS: 0.002,
  minGain: 0.003,
  rateEpsilon: 0.003,
  fadeTimeS: 0.16,
  retireAfterS: 0.95,
  cueReleaseS: 0.18,
  hatchDelayS: 0.46,
  electricNearSurfaceShare: 0.42,
  propulsionIdleShare: 0.36,
  dieselRate: [0.66, 1.08],
  electricRate: [0.76, 1.04],
  armatureRate: [0.48, 1.35],
  propellerRate: [0.74, 1.16],
  // The stereo edit has 180 and 181 firing pulses in 12 s, three per crank revolution.
  pulseReferenceRpm: 300,
  minimumPulseRpm: 110,
  loadSpanRpm: 90,
  accelerationBoost: 0.28,
  coastReduction: 0.76,
  /** Extra water and wave ambience at full surfaced speed (flow past the hull). */
  flowNoiseGain: 0.25,
  cueRateVariation: 0.045,
  perspective: {
    aboveWater: {
      surface: 1,
      water: 0.78,
      hull: 0.8,
      propeller: 0.83,
      depthShare: 0.75,
      airHz: 10_000,
      wetHz: 1350,
    },
    underwater: {
      surface: 1,
      water: 1,
      hull: 0.7,
      propeller: 1,
      depthShare: 0.75,
      airHz: 10_000,
      wetHz: 1350,
    },
    interior: {
      surface: 0.35,
      water: 0.5,
      hull: 1,
      propeller: 0.43,
      depthShare: 0.92,
      airHz: 4300,
      wetHz: 2350,
    },
    periscope: {
      surface: 0.66,
      water: 0.67,
      hull: 0.86,
      propeller: 0.57,
      depthShare: 0.77,
      airHz: 6300,
      wetHz: 2750,
    },
  },
} as const;

/** Title-screen theme, streamed (not decoded) because it is long. Credit in docs/ASSETS.md. */
export const MENU_THEME = {
  file: 'music/legionnaire-main-theme.mp3',
  level: 0.92,
  fadeInS: 4.4,
  /** Fade when the player leaves the menu for a patrol. */
  fadeOutS: 2.6,
} as const;

/**
 * Official soundtrack (Scott Buckley, CC BY 4.0; credits in docs/ASSETS.md). Streamed, not
 * decoded. `level` roughly evens out each track's integrated loudness (measured EBU R128) so
 * cues sit at a similar level under the effects; quiet ambient pieces stay a little softer.
 */
export const SOUNDTRACK = {
  theGreatSea: { file: 'music/the-great-sea.mp3', level: 0.5 },
  pathThroughTheMountains: { file: 'music/path-through-the-mountains.mp3', level: 0.55 },
  aphelion: { file: 'music/aphelion.mp3', level: 0.5 },
  sanctuary: { file: 'music/sanctuary.mp3', level: 0.54 },
  hyperion: { file: 'music/hyperion.mp3', level: 0.75 },
  hunted: { file: 'music/hunted.mp3', level: 0.41 },
  simulacra: { file: 'music/simulacra.mp3', level: 0.49 },
  juggernaut: { file: 'music/juggernaut.mp3', level: 0.55 },
  intoTheWilds: { file: 'music/into-the-wilds.mp3', level: 0.5 },
  terminus: { file: 'music/terminus.mp3', level: 0.51 },
  vanguard: { file: 'music/vanguard.mp3', level: 0.51 },
  uprising: { file: 'music/uprising.mp3', level: 0.5 },
  songOfTheForge: { file: 'music/song-of-the-forge.mp3', level: 0.5 },
  escapeVelocity: { file: 'music/escape-velocity.mp3', level: 0.49 },
  icarus: { file: 'music/icarus.mp3', level: 0.51 },
  goliath: { file: 'music/goliath.mp3', level: 0.52 },
  riseAbove: { file: 'music/rise-above.mp3', level: 0.9 },
} as const;

export type SoundtrackTrack = keyof typeof SOUNDTRACK;

/**
 * How a mood plays its tracks: `sequence` rotates through the pool track after track, `loop`
 * repeats one track, `once` plays one track and then leaves silence until the mood changes.
 */
export type MusicMode = 'sequence' | 'loop' | 'once';

export interface MusicMoodConfig {
  readonly tracks: readonly SoundtrackTrack[];
  readonly mode: MusicMode;
  readonly fadeInS: number;
  readonly fadeOutS: number;
}

/** Patrol music moods, in the order the director ranks them (see `MusicDirector`). */
export const MUSIC_MOODS = {
  lost: { tracks: ['riseAbove'], mode: 'once', fadeInS: 4, fadeOutS: 3 },
  hullDanger: { tracks: ['goliath'], mode: 'loop', fadeInS: 2, fadeOutS: 5 },
  victory: { tracks: ['icarus'], mode: 'once', fadeInS: 1.5, fadeOutS: 6 },
  destroyerCombat: { tracks: ['goliath'], mode: 'loop', fadeInS: 2, fadeOutS: 5 },
  attack: { tracks: ['escapeVelocity'], mode: 'loop', fadeInS: 1.5, fadeOutS: 5 },
  crashDive: { tracks: ['simulacra'], mode: 'once', fadeInS: 0.6, fadeOutS: 5 },
  dive: { tracks: ['hunted'], mode: 'once', fadeInS: 1, fadeOutS: 5 },
  contact: { tracks: ['juggernaut'], mode: 'once', fadeInS: 2, fadeOutS: 5 },
  tension: {
    tracks: ['vanguard', 'uprising', 'songOfTheForge'],
    mode: 'sequence',
    fadeInS: 3,
    fadeOutS: 5,
  },
  chase: { tracks: ['intoTheWilds', 'terminus'], mode: 'sequence', fadeInS: 3, fadeOutS: 5 },
  withdrawal: { tracks: ['terminus', 'intoTheWilds'], mode: 'sequence', fadeInS: 5, fadeOutS: 4 },
  submergedCalm: { tracks: ['sanctuary', 'hyperion'], mode: 'sequence', fadeInS: 6, fadeOutS: 6 },
  surfaceCalm: {
    tracks: ['theGreatSea', 'pathThroughTheMountains', 'aphelion'],
    mode: 'sequence',
    fadeInS: 6,
    fadeOutS: 6,
  },
} as const satisfies Record<string, MusicMoodConfig>;

export type MusicMood = keyof typeof MUSIC_MOODS;

/** Provisional thresholds that pick the patrol music mood (real seconds, metres, m/s). */
export const MUSIC_DIRECTOR = {
  /** How long a one-off cue (stinger) holds before the music settles again. */
  holdS: { victory: 110, crashDive: 90, dive: 80, contact: 60 },
  /** How long a situation must be over before its music lets go (avoids flip-flopping). */
  releaseS: { hullDanger: 12, destroyerCombat: 20, attack: 10, tension: 15, chase: 20 },
  /** A live ship seen through the raised periscope within this range is a contact. */
  contactRangeM: 6000,
  contactCooldownS: 180,
  /** Closing on a live ship within this range at this rate is a chase. */
  /** Pack missions: events further off than this leave the score alone, m. */
  packRangeM: 3500,
  chaseRangeM: 8000,
  chaseMinClosingMps: 2.5,
  /** Largest frame step counted, so a hidden tab does not expire every cue at once. */
  maxStepS: 0.25,
} as const;

/** Menu Credits panel music ("Age of Wonder"), crossfaded with the main theme. */
export const MENU_CREDITS_THEME = {
  file: 'music/age-of-wonder.mp3',
  level: 0.77,
  fadeInS: 2.5,
  fadeOutS: 2,
} as const;

/** Title-screen atmospheric ambience & mechanical transition cues (existing local assets). */
export const MENU_AUDIO = {
  periscopeAmbience: {
    file: AUDIO_CUES.submerged.file,
    level: 0.24,
    fadeInS: 1.8,
    fadeOutS: 0.9,
  },
  surfaceAmbience: {
    file: AUDIO_CUES.surface.file,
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
  },
  torpedoDoorOpening: {
    file: 'sfx/torpedo/door-opening.mp3',
    level: 0.62,
    refDistanceM: 32,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
  },
  torpedoOpenComplete: {
    file: 'sfx/torpedo/open-complete.mp3',
    level: 0.82,
    refDistanceM: 34,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
  },
  torpedoLaunchImpact: {
    file: 'sfx/torpedo/launch-impact.mp3',
    level: 0.96,
    refDistanceM: 48,
    loop: false,
    category: 'launch' as const,
    binding: 'submarine' as TorpedoAudioBinding,
  },
  torpedoLaunchTransient: {
    file: 'sfx/torpedo/launch-transient.mp3',
    level: 0.92,
    refDistanceM: 44,
    loop: false,
    category: 'waterTransient' as const,
    binding: 'water' as TorpedoAudioBinding,
  },
  torpedoTurbulence: {
    file: 'sfx/torpedo/underwater-turbulence.mp3',
    level: 0.85,
    refDistanceM: 38,
    loop: false,
    category: 'water' as const,
    binding: 'water' as TorpedoAudioBinding,
  },
  torpedoInteriorResonance: {
    file: 'sfx/torpedo/interior-resonance.mp3',
    level: 0.88,
    refDistanceM: 40,
    loop: false,
    category: 'interiorResonance' as const,
    binding: 'submarine' as TorpedoAudioBinding,
  },
  torpedoPropulsion: {
    file: 'sfx/torpedo/propulsion-loop.mp3',
    level: 0.54,
    refDistanceM: 36,
    loop: true,
    category: 'propulsion' as const,
    binding: 'torpedo' as TorpedoAudioBinding,
  },
  torpedoDoorClosing: {
    file: 'sfx/torpedo/door-closing.mp3',
    level: 0.62,
    refDistanceM: 32,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
  },
  torpedoCloseComplete: {
    file: 'sfx/torpedo/close-complete.mp3',
    level: 0.88,
    refDistanceM: 34,
    loop: false,
    category: 'mechanical' as const,
    binding: 'submarine' as TorpedoAudioBinding,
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
  maxPropulsionEmitters: 6,
  /** Max audible range (m) for continuous torpedo propulsion tracking. */
  propulsionMaxDistanceM: 700,
});

export type TorpedoFeedbackCue =
  | 'reloadStart'
  | 'reloadComplete'
  | 'noTubeReady'
  | 'ammoDepleted'
  | 'depthBlocked'
  | 'doorsNotOpen'
  | 'tubesDisabled';

export interface TorpedoFeedbackLayer {
  readonly bank: 'submarine' | 'torpedo';
  readonly cue: AudioCue | TorpedoAudioCue;
  readonly level: number;
  readonly playbackRate: number;
  readonly delayS?: number;
}

export interface TorpedoFeedbackSpec {
  readonly cooldownS: number;
  readonly layers: readonly TorpedoFeedbackLayer[];
}

/**
 * Differentiated non-launch torpedo armament feedback using only existing recorded `.mp3`
 * assets (zero runtime synthesis, zero unverified external assets).
 */
export const TORPEDO_FEEDBACK_AUDIO: Readonly<Record<TorpedoFeedbackCue, TorpedoFeedbackSpec>> =
  Object.freeze({
    reloadStart: Object.freeze({
      cooldownS: 0.25,
      layers: Object.freeze([
        Object.freeze({ bank: 'submarine', cue: 'valve', level: 0.34, playbackRate: 1.14 }),
      ]),
    }),
    reloadComplete: Object.freeze({
      cooldownS: 0.25,
      layers: Object.freeze([
        Object.freeze({
          bank: 'torpedo',
          cue: 'torpedoCloseComplete',
          level: 0.56,
          playbackRate: 1.16,
        }),
      ]),
    }),
    noTubeReady: Object.freeze({
      cooldownS: 1.1,
      layers: Object.freeze([
        Object.freeze({ bank: 'torpedo', cue: 'torpedoUnlock', level: 0.44, playbackRate: 0.86 }),
      ]),
    }),
    ammoDepleted: Object.freeze({
      cooldownS: 1.4,
      layers: Object.freeze([
        Object.freeze({ bank: 'submarine', cue: 'hatch', level: 0.52, playbackRate: 0.78 }),
      ]),
    }),
    depthBlocked: Object.freeze({
      cooldownS: 1.5,
      layers: Object.freeze([
        Object.freeze({ bank: 'submarine', cue: 'creak', level: 0.46, playbackRate: 0.94 }),
        Object.freeze({
          bank: 'torpedo',
          cue: 'torpedoUnlock',
          level: 0.34,
          playbackRate: 0.72,
          delayS: 0.04,
        }),
      ]),
    }),
    doorsNotOpen: Object.freeze({
      cooldownS: 1.0,
      layers: Object.freeze([
        Object.freeze({ bank: 'torpedo', cue: 'torpedoUnlock', level: 0.36, playbackRate: 1.06 }),
      ]),
    }),
    tubesDisabled: Object.freeze({
      cooldownS: 1.4,
      layers: Object.freeze([
        Object.freeze({ bank: 'submarine', cue: 'hatch', level: 0.48, playbackRate: 0.68 }),
      ]),
    }),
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
  'hullBreak',
  'debrisHit',
  'plunge',
  'steam',
  'torpedoDoorOpen',
  'torpedoDoorClose',
  'torpedoLaunch',
  'seabedImpact',
  'hullImplosion',
  'gunFire',
  'deckGunFire',
  'deckGunReloadOpen',
  'deckGunReloadLock',
  'deckGunDeploy',
  'deckGunDryClick',
  'shellSplash',
  'shellHit',
  'shellHitSuperstructure',
  'impactHullLight',
  'impactHullHeavy',
  'impactDeck',
  'impactWater',
  'impactNearMiss',
  'impactUnderwater',
  'collisionImpact',
  'collisionScrape',
  'collisionGroan',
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

/** Additional verified local `.mp3` destruction layers (heavy blast body & metallic debris). */
export const NAVAL_DESTRUCTION_AUDIO_CLIPS = {
  explosionBody: 'sfx/impact/impact-explosion.mp3',
  metalDebris: 'sfx/impact/metal-plate-hit.mp3',
} as const;

export type NavalDestructionAudioClip = keyof typeof NAVAL_DESTRUCTION_AUDIO_CLIPS;

/** Perspective shaping for catastrophic structural break and metallic fragment clatter cues. */
export const NAVAL_DESTRUCTION_PERSPECTIVE_MIX: Readonly<
  Record<
    AudioPerspective,
    Readonly<
      Record<'hullBreak' | 'debrisHit', { readonly gain: number; readonly cutoffHz: number }>
    >
  >
> = Object.freeze({
  aboveWater: Object.freeze({
    hullBreak: Object.freeze({ gain: 1.15, cutoffHz: 4800 }),
    debrisHit: Object.freeze({ gain: 0.95, cutoffHz: 6200 }),
  }),
  underwater: Object.freeze({
    hullBreak: Object.freeze({ gain: 1.45, cutoffHz: 1150 }),
    debrisHit: Object.freeze({ gain: 0.72, cutoffHz: 1400 }),
  }),
  interior: Object.freeze({
    hullBreak: Object.freeze({ gain: 0.92, cutoffHz: 860 }),
    debrisHit: Object.freeze({ gain: 0.55, cutoffHz: 950 }),
  }),
});

/**
 * Optional recorded `.mp3` clips for ship-sinking & ambience cues that previously used runtime
 * synthesis. Set an entry to a path relative to `public/assets/audio/` (e.g.
 * `'sfx/naval/fire-loop.mp3'`) once a real free-licence recording is added; `null` stays silent.
 */
export const NAVAL_EXTRA_AUDIO_CUES: Readonly<
  Record<
    | 'plunge'
    | 'steam'
    | 'fireLoop'
    | 'bubbleLoop'
    | 'hullCollision'
    | 'hullScrape'
    | 'radial'
    | 'twin',
    string | null
  >
> = Object.freeze({
  plunge: null,
  radial: 'sfx/aviation/radial.mp3',
  twin: 'sfx/aviation/twin.mp3',
  steam: null,
  fireLoop: null,
  bubbleLoop: null,
  /** Dedicated recordings of hulls colliding and scraping replace `COLLISION_AUDIO_LAYERS`. */
  hullCollision: null,
  hullScrape: null,
});

export type NavalExtraAudioCue = keyof typeof NAVAL_EXTRA_AUDIO_CUES;
export const AIRCRAFT_AUDIO = { rangeM: 5600, refM: 260, level: 0.72, fadeS: 0.35 };

export type CollisionSound = 'collisionImpact' | 'collisionScrape' | 'collisionGroan';

interface CollisionAudioLayer {
  readonly bank: 'submarine' | 'impact';
  readonly clip: 'creak' | 'deform' | 'collapse' | 'metalDebris' | 'explosionMetal';
  readonly gain: number;
  readonly rate: readonly [number, number];
  readonly cutoffHz: number;
  readonly delayS: number;
}

/** Hull contacts built from the licensed steel recordings, slowed down to the mass of a ship. */
export const COLLISION_AUDIO_LAYERS: Readonly<
  Record<
    CollisionSound,
    {
      readonly recorded: NavalExtraAudioCue | null;
      readonly layers: readonly CollisionAudioLayer[];
    }
  >
> = Object.freeze({
  collisionImpact: {
    recorded: 'hullCollision',
    layers: [
      {
        bank: 'impact',
        clip: 'metalDebris',
        gain: 0.9,
        rate: [0.42, 0.52],
        cutoffHz: 1100,
        delayS: 0,
      },
      {
        bank: 'impact',
        clip: 'explosionMetal',
        gain: 0.55,
        rate: [0.48, 0.56],
        cutoffHz: 700,
        delayS: 0.02,
      },
      {
        bank: 'submarine',
        clip: 'deform',
        gain: 0.6,
        rate: [0.6, 0.72],
        cutoffHz: 2400,
        delayS: 0.18,
      },
    ],
  },
  collisionScrape: {
    recorded: 'hullScrape',
    layers: [
      {
        bank: 'submarine',
        clip: 'deform',
        gain: 0.6,
        rate: [0.85, 1.05],
        cutoffHz: 3200,
        delayS: 0,
      },
      {
        bank: 'submarine',
        clip: 'creak',
        gain: 0.5,
        rate: [0.65, 0.85],
        cutoffHz: 2600,
        delayS: 0.25,
      },
    ],
  },
  collisionGroan: {
    recorded: null,
    layers: [
      {
        bank: 'submarine',
        clip: 'collapse',
        gain: 0.55,
        rate: [0.5, 0.6],
        cutoffHz: 900,
        delayS: 0.45,
      },
      {
        bank: 'submarine',
        clip: 'creak',
        gain: 0.7,
        rate: [0.5, 0.62],
        cutoffHz: 1800,
        delayS: 1.1,
      },
    ],
  },
});

/** Contacts under water lose their high frequencies before reaching any listener, Hz. */
export const COLLISION_UNDERWATER_CUTOFF_HZ = 750;

/**
 * Optional recorded `.mp3` clips for mechanical interface sounds (`UiSounds`). Set an entry to a
 * path relative to `public/assets/audio/` (e.g. `'sfx/ui/click.mp3'`) once a real free-licence
 * recording is added; `null` stays silent (zero runtime synthesis).
 */
export const UI_AUDIO_CUES: Readonly<
  Record<'click' | 'relay' | 'rotary' | 'lever', string | null>
> = Object.freeze({
  click: null,
  relay: null,
  rotary: null,
  lever: null,
});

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
    hullBreak: { level: 1.95, refDistanceM: 120 },
    debrisHit: { level: 0.92, refDistanceM: 68 },
    plunge: { level: 1.25, refDistanceM: 90 },
    steam: { level: 0.65, refDistanceM: 30 },
    torpedoDoorOpen: { level: 0.82, refDistanceM: 34 },
    torpedoDoorClose: { level: 0.86, refDistanceM: 34 },
    torpedoLaunch: { level: 1.0, refDistanceM: 45 },
    seabedImpact: { level: 0.76, refDistanceM: 60 },
    hullImplosion: { level: AUDIO_CUES.collapse.level, refDistanceM: 120 },
    gunFire: { level: 1.6, refDistanceM: 110 },
    deckGunFire: { level: 1.75, refDistanceM: 95 },
    deckGunReloadOpen: { level: 0.72, refDistanceM: 18 },
    deckGunReloadLock: { level: 0.84, refDistanceM: 20 },
    deckGunDeploy: { level: 0.65, refDistanceM: 18 },
    deckGunDryClick: { level: 0.52, refDistanceM: 14 },
    shellSplash: { level: 1.2, refDistanceM: 60 },
    shellHit: { level: 1.5, refDistanceM: 50 },
    shellHitSuperstructure: { level: 1.38, refDistanceM: 50 },
    impactHullLight: { level: 1.25, refDistanceM: 62 },
    impactHullHeavy: { level: 1.6, refDistanceM: 76 },
    impactDeck: { level: 1.38, refDistanceM: 64 },
    impactWater: { level: 1.25, refDistanceM: 68 },
    impactNearMiss: { level: 1.48, refDistanceM: 84 },
    impactUnderwater: { level: 1.65, refDistanceM: 120 },
    collisionImpact: { level: 1.5, refDistanceM: 75 },
    collisionScrape: { level: 0.95, refDistanceM: 50 },
    collisionGroan: { level: 1.1, refDistanceM: 90 },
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

/** Recorded naval gunfire clips (see docs/ASSETS.md, "Naval gunfire audio manifest"). */
export const NAVAL_GUNFIRE_AUDIO_CUES = {
  gunReport: 'sfx/gunfire/gun-report.mp3',
} as const;

export type NavalGunfireAudioClip = keyof typeof NAVAL_GUNFIRE_AUDIO_CUES;

/** Perspective shaping shared by the gunfire cues (heard through water or the pressure hull). */
export const NAVAL_GUNFIRE_PERSPECTIVE_MIX: Readonly<
  Record<AudioPerspective, { readonly gain: number; readonly cutoffHz: number }>
> = Object.freeze({
  aboveWater: Object.freeze({ gain: 1, cutoffHz: 16_000 }),
  underwater: Object.freeze({ gain: 0.5, cutoffHz: 700 }),
  interior: Object.freeze({ gain: 0.6, cutoffHz: 1100 }),
});

/**
 * Naval gunfire cues from recorded clips (no synthesis): the recorded destroyer gun report; if
 * it is not loaded, the `fallback` layers (a sped-up blast transient for the crack, the rumble
 * for its body). Smaller water displacement for shell columns; metal plus transient for a hit on
 * the casing. Gains are relative to the cue.
 */
export interface GunfireAudioLayer {
  readonly clip: NavalImpactAudioCue | NavalGunfireAudioClip;
  /** Played only when none of the cue's primary layers is loaded. */
  readonly fallback?: boolean;
  readonly gain: number;
  /** Playback-rate range (pitch/size variation). */
  readonly rate: readonly [number, number];
  readonly cutoffHz: number;
}

export const GUNFIRE_AUDIO_LAYERS: Readonly<
  Record<'gunFire' | 'shellSplash' | 'shellHit', readonly GunfireAudioLayer[]>
> = Object.freeze({
  gunFire: Object.freeze([
    Object.freeze<GunfireAudioLayer>({
      clip: 'gunReport',
      gain: 1,
      rate: [0.9, 1.06],
      cutoffHz: 16_000,
    }),
    Object.freeze<GunfireAudioLayer>({
      clip: 'explosion',
      fallback: true,
      gain: 1,
      rate: [1.18, 1.34],
      cutoffHz: 14_000,
    }),
    Object.freeze<GunfireAudioLayer>({
      clip: 'explosionRumble',
      fallback: true,
      gain: 0.55,
      rate: [1.08, 1.22],
      cutoffHz: 1200,
    }),
  ]),
  shellSplash: Object.freeze([
    Object.freeze<GunfireAudioLayer>({
      clip: 'waterDisplacement',
      gain: 0.8,
      rate: [1.25, 1.45],
      cutoffHz: 6000,
    }),
    Object.freeze<GunfireAudioLayer>({
      clip: 'splash',
      gain: 0.7,
      rate: [0.9, 1.1],
      cutoffHz: 7000,
    }),
  ]),
  shellHit: Object.freeze([
    Object.freeze<GunfireAudioLayer>({
      clip: 'explosionMetal',
      gain: 1,
      rate: [1.05, 1.2],
      cutoffHz: 6000,
    }),
    Object.freeze<GunfireAudioLayer>({
      clip: 'explosion',
      gain: 0.75,
      rate: [1.3, 1.5],
      cutoffHz: 12_000,
    }),
  ]),
});

/** Non-looping randomized cadence (seconds) for escalating pressure-hull structural stress sounds. */
export const PRESSURE_AUDIO_CONFIG = Object.freeze({
  escalationDelayS: 0.35,
  warningGain: 0.48,
  dangerousGain: 0.65,
  criticalGain: 0.85,
  stressGain: 0.28,
  warningIntervalS: [3.0, 5.8] as readonly [number, number],
  dangerousIntervalS: [1.6, 3.4] as readonly [number, number],
  criticalIntervalS: [0.65, 1.45] as readonly [number, number],
  seabedImpactCooldownS: 0.85,
});

/**
 * Dedicated licensed-recording slots for WWII destroyer ASDIC active sonar emissions
 * (relative to `public/assets/audio/`).
 *
 * Priority #1: when a licensed CC0/CC-BY recording is placed in a slot (e.g.
 * `'sfx/asdic/asdic-ping-primary.mp3'`), `AsdicAudioController` loads and plays it directly.
 * Priority #2: while `null` (pending licensed recordings documented in `docs/ASSETS.md`),
 * `AsdicAudioController` falls back to a pre-baked physically modeled metallic quartz-transducer
 * pulse with ocean reverberation so players still receive spatial underwater ASDIC audio cues.
 */
export const ASDIC_AUDIO_SLOTS: Readonly<
  Record<'pingPrimary' | 'pingReturn' | 'pingReverbTail', string | null>
> = Object.freeze({
  pingPrimary: null,
  pingReturn: null,
  pingReverbTail: null,
});

export type AsdicAudioSlot = keyof typeof ASDIC_AUDIO_SLOTS;

/** Spatialization, perspective filtering and voice-budget tuning for active ASDIC pings. */
export const ASDIC_AUDIO_CONFIG = Object.freeze({
  /** Dedicated sub-bus master level relative to SFX bus (kept separate from explosions). */
  busLevel: 0.68,
  /** Reference distance (m) for inverse-distance underwater attenuation. */
  refDistanceM: 185,
  /** Roll-off exponent for underwater ASDIC propagation. */
  rolloff: 0.92,
  maxDistanceM: 2800,
  /** Maximum simultaneous spatial ASDIC ping voices across multiple escorts. */
  maxVoices: 4,
  /** Per-ping subtle playback-rate variation to prevent mechanical/artificial repetition. */
  pitchRange: [0.965, 1.035] as readonly [number, number],
  volumeVariation: [0.9, 1.08] as readonly [number, number],
  waterSoundSpeedMps: 1480,
  /** Distance scale (m) for progressive underwater high-frequency absorption. */
  underwaterAbsorptionM: 1650,
  /** Perspective-based acoustic shaping (barely audible above water, eerie & resonant underwater/interior). */
  perspective: Object.freeze({
    aboveWater: Object.freeze({ gain: 0.14, cutoffHz: 740 }),
    underwater: Object.freeze({ gain: 1.08, cutoffHz: 2950 }),
    interior: Object.freeze({ gain: 1.24, cutoffHz: 2150 }),
  }) as Readonly<Record<AudioPerspective, { readonly gain: number; readonly cutoffHz: number }>>,
});

/** Inverse-distance gain (Web Audio `inverse` model) for a cue at `distanceM`. */
export function navalDistanceGain(distanceM: number, refDistanceM: number): number {
  const d = Math.max(refDistanceM, Math.min(NAVAL_AUDIO.maxDistanceM, distanceM));
  return refDistanceM / (refDistanceM + NAVAL_AUDIO.rolloff * (d - refDistanceM));
}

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
