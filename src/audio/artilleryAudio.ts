import type { NavalGunfireAudioClip, NavalImpactAudioCue, TorpedoAudioCue } from './audioConfig.ts';

/**
 * Spatial audio layering definitions for naval artillery (Type VIIC 8.8 cm SK C/35 deck gun,
 * enemy destroyer 4.7-in guns, mechanical breech/reload cycle, shell water columns, hull &
 * superstructure impacts).
 *
 * All layers use verified Public Domain / CC BY 3.0 / CC BY 4.0 field, naval gunfire and
 * industrial recordings shipped locally in `public/assets/audio/sfx/` (`docs/ASSETS.md`).
 */

export const ARTILLERY_SOUND_KINDS = [
  'gunFire',
  'deckGunFire',
  'deckGunReloadOpen',
  'deckGunReloadLock',
  'deckGunDeploy',
  'deckGunDryClick',
  'shellSplash',
  'shellHit',
  'shellHitSuperstructure',
] as const;

export type ArtillerySoundKind = (typeof ARTILLERY_SOUND_KINDS)[number];

export interface ArtilleryAudioLayer {
  /** Buffer pool: `'impact'` (includes gunfire clips) or `'torpedo'` (mechanical steel clips). */
  readonly bank: 'impact' | 'torpedo';
  readonly clip: NavalImpactAudioCue | NavalGunfireAudioClip | TorpedoAudioCue;
  /** Played only when none of the cue's primary (`!fallback`) layers is loaded. */
  readonly fallback?: boolean;
  readonly gain: number;
  /** Playback-rate range for subtle organic shot-to-shot variation. */
  readonly rate: readonly [number, number];
  /** Low-pass frequency ceiling for this layer, Hz. */
  readonly cutoffHz: number;
  /** Optional refDistance override (metres) for local mechanical layers like breech recoil. */
  readonly refDistanceM?: number;
}

export const ARTILLERY_AUDIO_LAYERS: Readonly<
  Record<ArtillerySoundKind, readonly ArtilleryAudioLayer[]>
> = Object.freeze({
  /** Enemy 4.7-inch destroyer deck gun fire (recorded naval gun report, fallback if unloaded). */
  gunFire: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'gunReport',
      gain: 1.0,
      rate: [0.9, 1.06],
      cutoffHz: 16_000,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosion',
      fallback: true,
      gain: 1.0,
      rate: [1.18, 1.34],
      cutoffHz: 14_000,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosionRumble',
      fallback: true,
      gain: 0.55,
      rate: [1.08, 1.22],
      cutoffHz: 1200,
    }),
  ]),

  /**
   * Player 8.8 cm SK C/35 close-range cannon blast:
   * - recorded naval gun report (`gunReport`), slightly punchier 88 mm pitch
   * - local heavy steel recoil slam at the breech (`openComplete`, WWS Forgepress)
   */
  deckGunFire: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'gunReport',
      gain: 1.15,
      rate: [1.02, 1.12],
      cutoffHz: 16_000,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'torpedo',
      clip: 'torpedoOpenComplete',
      gain: 0.58,
      rate: [1.14, 1.26],
      cutoffHz: 4200,
      refDistanceM: 28,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosion',
      fallback: true,
      gain: 1.15,
      rate: [1.04, 1.14],
      cutoffHz: 15_500,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosionRumble',
      fallback: true,
      gain: 0.72,
      rate: [0.88, 0.98],
      cutoffHz: 980,
    }),
  ]),

  /** Breech opening & spent 88 mm brass casing ejection clatter. */
  deckGunReloadOpen: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'torpedo',
      clip: 'torpedoUnlock',
      gain: 0.85,
      rate: [1.12, 1.24],
      cutoffHz: 6800,
      refDistanceM: 18,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosionMetal',
      gain: 0.42,
      rate: [1.75, 1.95],
      cutoffHz: 7500,
      refDistanceM: 16,
    }),
  ]),

  /** Fresh 8.8 cm round rammed home & sliding-wedge breech slamming locked (READY cue). */
  deckGunReloadLock: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'torpedo',
      clip: 'torpedoCloseComplete',
      gain: 0.95,
      rate: [1.32, 1.46],
      cutoffHz: 5600,
      refDistanceM: 20,
    }),
  ]),

  /** Gun crew manning & unsecuring the pedestal/gearing. */
  deckGunDeploy: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'torpedo',
      clip: 'torpedoUnlock',
      gain: 0.65,
      rate: [0.88, 0.96],
      cutoffHz: 3800,
      refDistanceM: 18,
    }),
  ]),

  /** Blocked fire attempt / empty firing pin click. */
  deckGunDryClick: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'torpedo',
      clip: 'torpedoUnlock',
      gain: 0.48,
      rate: [1.45, 1.6],
      cutoffHz: 4500,
      refDistanceM: 14,
    }),
  ]),

  /** Shell water column splashdown: erupting column + heavy secondary droplets. */
  shellSplash: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'waterDisplacement',
      gain: 0.82,
      rate: [1.22, 1.44],
      cutoffHz: 6200,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'splash',
      gain: 0.78,
      rate: [0.92, 1.12],
      cutoffHz: 7400,
    }),
  ]),

  /** HE shell strike on steel hull plating / waterline (unmistakably distinct from water splashes). */
  shellHit: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosionMetal',
      gain: 1.18,
      rate: [1.02, 1.18],
      cutoffHz: 6800,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosion',
      gain: 0.94,
      rate: [1.22, 1.42],
      cutoffHz: 12_500,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosionRumble',
      gain: 0.62,
      rate: [0.92, 1.08],
      cutoffHz: 1100,
    }),
  ]),

  /** Lighter, sharper metallic burst on bridge / funnel / upper superstructure plating. */
  shellHitSuperstructure: Object.freeze([
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosionMetal',
      gain: 0.92,
      rate: [1.32, 1.54],
      cutoffHz: 8500,
    }),
    Object.freeze<ArtilleryAudioLayer>({
      bank: 'impact',
      clip: 'explosion',
      gain: 0.68,
      rate: [1.42, 1.62],
      cutoffHz: 13_500,
    }),
  ]),
});

export function isArtillerySoundKind(kind: string): kind is ArtillerySoundKind {
  return (ARTILLERY_SOUND_KINDS as readonly string[]).includes(kind);
}
