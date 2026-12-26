import {
  shipPaint,
  type DestroyerPaint,
  type DestroyerTextureBundle,
} from './destroyerTextures.ts';
import { TRIBAL_DIMENSIONS, TRIBAL_SECTION_PROFILE } from './tribalGeometry.ts';

const cossack: DestroyerPaint = {
  dimensions: TRIBAL_DIMENSIONS,
  profile: TRIBAL_SECTION_PROFILE,
  pennant: 'G03',
  centre: 26,
  hawseZ: 51,
};
const cache = new Map<number, DestroyerTextureBundle>();
export function getTribalTextures(size: number): DestroyerTextureBundle {
  return shipPaint(size, cossack, cache);
}
