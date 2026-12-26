import type { ShipClass } from '../../simulation/types.ts';
import {
  DESTROYER_EXTERIOR_COLLIDERS,
  TRIBAL_EXTERIOR_COLLIDERS,
  type DestroyerColliderEntry,
} from '../cameraCollision/vesselShapes.ts';
import type { SurfaceWakeConfig } from '../wake.ts';
import {
  buildDestroyerBreakup,
  buildDestroyerModel,
  DESTROYER_DIMENSIONS,
  DESTROYER_FRACTURE_AMPLITUDE_M,
  DESTROYER_FUNNELS,
  DESTROYER_INTERIOR_SPEC,
  DESTROYER_SECTION_PROFILE,
  splitDestroyerLod,
  type DestroyerBreakupModel,
  type DestroyerDimensions,
  type DestroyerFunnelSpec,
  type DestroyerHalfLod,
  type DestroyerLodData,
  type DestroyerModelData,
} from './destroyerGeometry.ts';
import { getDestroyerTextures, type DestroyerTextureBundle } from './destroyerTextures.ts';
import type { HullSectionProfile } from './hullFracture.ts';
import type { ShipInteriorSpec } from './shipInteriors.ts';
import {
  buildTribalBreakup,
  buildTribalModel,
  splitTribalLod,
  TRIBAL_DIMENSIONS,
  TRIBAL_FRACTURE_AMPLITUDE_M,
  TRIBAL_FUNNELS,
  TRIBAL_INTERIOR_SPEC,
  TRIBAL_SECTION_PROFILE,
} from './tribalGeometry.ts';
import { getTribalTextures } from './tribalTextures.ts';

/** Navigation light placement in ship-local metres (stbd green, port red, mast white, stern white). */
export interface DestroyerNavLightSpec {
  readonly suffix: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Extensible visual & physical archetype for any rendered surface warship driven by `DestroyerShip`.
 * Centralizes class-specific 3D geometry, PBR textures, funnels, nav lights, wave buoyancy arms,
 * wake dimensions, fracture geometry, interior compartments and camera colliders so adding new
 * destroyer, corvette or frigate classes requires registering one archetype — never duplicating
 * `DestroyerShip` runtime code.
 */
export interface DestroyerVisualArchetype {
  readonly shipClass: DestroyerShipClass;
  readonly materialPrefix: string;
  readonly dimensions: DestroyerDimensions;
  readonly funnels: readonly DestroyerFunnelSpec[];
  readonly navLights: readonly DestroyerNavLightSpec[];
  readonly buoyancyHalfLengthM: number;
  readonly buoyancyHalfBeamM: number;
  readonly wakeConfig: (id: string) => SurfaceWakeConfig;
  readonly sectionProfile: HullSectionProfile;
  readonly fractureAmplitudeM: number;
  readonly interiorSpec: ShipInteriorSpec;
  readonly colliders: readonly DestroyerColliderEntry[];
  /** Longitudinal range [zMin, zMax] of boiler/engine rooms (emits boiler steam on fracture). */
  readonly machineryBreakZRange: readonly [number, number];
  readonly buildModel: () => DestroyerModelData;
  readonly buildBreakup: (breakZ: number, seed: number) => DestroyerBreakupModel;
  readonly splitLod: (lod: DestroyerLodData, breakZ: number, seed: number) => DestroyerHalfLod;
  readonly getTextures: (size: number) => DestroyerTextureBundle;
}

export type DestroyerShipClass = 'gClassDestroyer' | 'tribalClassDestroyer';

function gClassWakeConfig(id: string): SurfaceWakeConfig {
  return Object.freeze({
    namePrefix: `dd_${id}`,
    sternWakeOffsetM: -48.0,
    wakeNodeSpacingM: 5.2,
    bowStartZ: 48.8,
    bowEndZ: 12.0,
    bowHalfBeamM: 4.85,
    bowBandWidthM: 3.4,
    sternStartHalfW: 2.9,
    sternEndHalfW: 11.5,
    wakeSpreadMps: 0.8,
    minSpeedMps: 0.35,
    fullEffectSpeedMps: 12.5,
    wakeDecayPerS: 0.055,
    washFullRpm: 0,
    washShare: 0,
  });
}

function tribalWakeConfig(id: string): SurfaceWakeConfig {
  return Object.freeze({
    namePrefix: `tribal_${id}`,
    sternWakeOffsetM: -56.0,
    wakeNodeSpacingM: 5.6,
    bowStartZ: 56.8,
    bowEndZ: 14.0,
    bowHalfBeamM: 5.35,
    bowBandWidthM: 3.8,
    sternStartHalfW: 3.25,
    sternEndHalfW: 12.8,
    wakeSpreadMps: 0.85,
    minSpeedMps: 0.35,
    fullEffectSpeedMps: 13.0,
    wakeDecayPerS: 0.052,
    washFullRpm: 0,
    washShare: 0,
  });
}

export const DESTROYER_VISUAL_ARCHETYPES: Readonly<
  Record<DestroyerShipClass, DestroyerVisualArchetype>
> = Object.freeze({
  gClassDestroyer: Object.freeze<DestroyerVisualArchetype>({
    shipClass: 'gClassDestroyer',
    materialPrefix: 'destroyer',
    dimensions: DESTROYER_DIMENSIONS,
    funnels: DESTROYER_FUNNELS,
    navLights: Object.freeze([
      { suffix: 'navStbd', x: 3.88, y: 9.91, z: 22.1 },
      { suffix: 'navPort', x: -3.88, y: 9.91, z: 22.1 },
      { suffix: 'navMast', x: 0, y: 18.85, z: 15.52 },
      { suffix: 'navStern', x: 0, y: 3.1, z: -48.6 },
    ]),
    buoyancyHalfLengthM: 36,
    buoyancyHalfBeamM: 4.6,
    wakeConfig: gClassWakeConfig,
    sectionProfile: DESTROYER_SECTION_PROFILE,
    fractureAmplitudeM: DESTROYER_FRACTURE_AMPLITUDE_M,
    interiorSpec: DESTROYER_INTERIOR_SPEC,
    colliders: DESTROYER_EXTERIOR_COLLIDERS,
    machineryBreakZRange: [-17.5, 15.0],
    buildModel: buildDestroyerModel,
    buildBreakup: buildDestroyerBreakup,
    splitLod: splitDestroyerLod,
    getTextures: getDestroyerTextures,
  }),
  tribalClassDestroyer: Object.freeze<DestroyerVisualArchetype>({
    shipClass: 'tribalClassDestroyer',
    materialPrefix: 'tribal',
    dimensions: TRIBAL_DIMENSIONS,
    funnels: TRIBAL_FUNNELS,
    navLights: Object.freeze([
      { suffix: 'navStbd', x: 4.26, y: 10.48, z: 25.1 },
      { suffix: 'navPort', x: -4.26, y: 10.48, z: 25.1 },
      { suffix: 'navMast', x: 0, y: 19.85, z: 16.22 },
      { suffix: 'navStern', x: 0, y: 3.2, z: -56.6 },
    ]),
    buoyancyHalfLengthM: 43,
    buoyancyHalfBeamM: 5.1,
    wakeConfig: tribalWakeConfig,
    sectionProfile: TRIBAL_SECTION_PROFILE,
    fractureAmplitudeM: TRIBAL_FRACTURE_AMPLITUDE_M,
    interiorSpec: TRIBAL_INTERIOR_SPEC,
    colliders: TRIBAL_EXTERIOR_COLLIDERS,
    machineryBreakZRange: [-20.5, 17.0],
    buildModel: buildTribalModel,
    buildBreakup: buildTribalBreakup,
    splitLod: splitTribalLod,
    getTextures: getTribalTextures,
  }),
});

export function isDestroyerArchetype(shipClass: ShipClass): shipClass is DestroyerShipClass {
  return Object.prototype.hasOwnProperty.call(DESTROYER_VISUAL_ARCHETYPES, shipClass);
}

export function getDestroyerArchetype(shipClass: ShipClass): DestroyerVisualArchetype {
  return isDestroyerArchetype(shipClass)
    ? DESTROYER_VISUAL_ARCHETYPES[shipClass]
    : DESTROYER_VISUAL_ARCHETYPES.gClassDestroyer;
}
