import type { PackBoatId } from '../../simulation/packConfig.ts';

type Srgb = readonly [number, number, number];

/** Paint scheme of one Type VIIC, applied over the shared weathered paint atlas. */
export interface Livery {
  /** Base coat and, for camouflage, the second tone (sRGB 0-255). */
  readonly base: Srgb;
  readonly second: Srgb;
  readonly pattern: 'plain' | 'bands' | 'blotches';
  /** Added rust, sea salt and dirt runs in [0, 1], on top of what the atlas already carries. */
  readonly rust: number;
  readonly salt: number;
  readonly grime: number;
  /** Overall fading of the paint toward a chalky tone in [0, 1]. */
  readonly fade: number;
  /** Column of the emblem atlas. */
  readonly emblem: number;
  readonly seed: number;
}

/**
 * Original schemes in the greys of 1939-1941 photographs: matt, worn and close in tone. Emblems
 * are small and personal, as crews painted them. No hull numbers and no political markings.
 */
export const LIVERIES: Readonly<Record<PackBoatId, Livery>> = {
  nachtwolf: {
    base: [82, 88, 92],
    second: [82, 88, 92],
    pattern: 'plain',
    rust: 0.5,
    salt: 0.3,
    grime: 0.6,
    fade: 0.12,
    emblem: 0,
    seed: 3.1,
  },
  seefalke: {
    base: [151, 157, 158],
    second: [92, 99, 104],
    pattern: 'bands',
    rust: 0.3,
    salt: 0.65,
    grime: 0.4,
    fade: 0.25,
    emblem: 1,
    seed: 11.7,
  },
  nordstern: {
    base: [111, 126, 138],
    second: [111, 126, 138],
    pattern: 'plain',
    rust: 0.22,
    salt: 0.85,
    grime: 0.3,
    fade: 0.4,
    emblem: 2,
    seed: 23.9,
  },
  eisenhai: {
    base: [128, 134, 134],
    second: [78, 85, 89],
    pattern: 'blotches',
    rust: 0.75,
    salt: 0.35,
    grime: 0.75,
    fade: 0.18,
    emblem: 3,
    seed: 37.3,
  },
};

export const EMBLEM_ATLAS = 'assets/emblems/pack-emblems.svg';
export const EMBLEM_COLUMNS = 4;

/** Emblem on each side of the bridge bulwark: centre and size in hull metres. */
export const EMBLEM_SPOT = { z: 3.25, y: 3.98, sizeM: 1.18, minX: 0.45 } as const;
