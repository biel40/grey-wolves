/**
 * Simplified, silhouette-fitted camera collision volumes for every vessel archetype in
 * GREY WOLVES. Coordinates match the procedural geometry tables in `typeVIIC.ts`,
 * `towerGeometry.ts`, `destroyerGeometry.ts`, and `merchantGeometry.ts` so the camera can
 * approach close to decks, bows, sterns, conning towers and superstructures without
 * giant bounding-box walls or near-plane clipping.
 *
 * Pure TypeScript (no Babylon imports).
 */

import {
  G_CLASS_DESTROYER_ARTILLERY,
  TRIBAL_CLASS_DESTROYER_ARTILLERY,
  type ArtilleryLayout,
} from '../../simulation/vesselClasses.ts';
import type { ShipCollisionHull } from '../../simulation/types.ts';
import type { MerchantPartId } from '../ships/merchantGeometry.ts';
import type {
  InteriorAccessPoint,
  LocalCapsuleSpec,
  LocalColliderSpec,
  LocalObbSpec,
} from './types.ts';

function obb(
  label: string,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zMin: number,
  zMax: number,
  rakeRad?: number,
): LocalObbSpec {
  const cx = (xMin + xMax) * 0.5;
  const cy = (yMin + yMax) * 0.5;
  const cz = (zMin + zMax) * 0.5;
  const hx = Math.abs(xMax - xMin) * 0.5;
  const hy = Math.abs(yMax - yMin) * 0.5;
  const hz = Math.abs(zMax - zMin) * 0.5;
  return rakeRad !== undefined
    ? Object.freeze({ kind: 'obb', label, cx, cy, cz, hx, hy, hz, rakeRad })
    : Object.freeze({ kind: 'obb', label, cx, cy, cz, hx, hy, hz });
}

function capsule(
  label: string,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radiusM: number,
): LocalCapsuleSpec {
  return Object.freeze({ kind: 'capsule', label, ax, ay, az, bx, by, bz, radiusM });
}

// ---------------------------------------------------------------------------
// Type VIIC Submarine (U 96, 67.1 m LOA, 6.2 m beam, -4.74 m keel, +4.86 m bridge)
// Local origin = design waterline at midships, +Z bow, +X starboard, +Y up.
// ---------------------------------------------------------------------------

export const UBOAT_EXTERIOR_COLLIDERS: readonly LocalColliderSpec[] = Object.freeze([
  // Midships pressure hull + saddle tank blisters.
  obb('uboat_midshipsLower', -3.05, 3.05, -4.74, -0.35, -18.0, 16.0),
  // Midships upper casing & wooden main deck (narrower than saddle tanks so camera hugs flanks).
  obb('uboat_midshipsCasing', -1.68, 1.68, -0.5, 1.28, -20.0, 18.0),
  // Tapered forward hull section.
  obb('uboat_foreHull', -1.78, 1.78, -4.55, 1.98, 16.0, 26.5),
  // Fine bow stem & torpedo shutter nose.
  obb('uboat_bowStem', -1.02, 1.02, -3.65, 2.75, 26.5, 32.65),
  // Tapered aft hull section.
  obb('uboat_aftHull', -1.74, 1.74, -4.3, 1.15, -27.0, -18.0),
  // Stern tail, screws, planes & rudder assembly.
  obb('uboat_sternTail', -1.25, 1.25, -3.55, 1.08, -33.4, -27.0),
  // Turm 0 main conning tower fairing & bridge bulwark.
  obb('uboat_conningTower', -1.48, 1.48, 1.12, 4.92, 0.35, 5.65),
  // Aft Wintergarten flak platform & fairing.
  obb('uboat_wintergarten', -1.5, 1.5, 1.12, 3.38, -2.35, 0.55),
  // 8.8 cm SK C/35 deck gun pedestal & carriage envelope.
  obb('uboat_deckGun', -0.85, 0.85, 1.12, 3.05, 6.95, 9.45),
]);

/**
 * Architectural transition hooks for the future explorable Type VII-C interior.
 * Coordinates align with `TOWER.hatchZ` and `TOWER.floorY` in `typeVIIC.ts`.
 */
export const UBOAT_INTERIOR_ACCESS_POINTS: readonly InteriorAccessPoint[] = Object.freeze([
  Object.freeze({
    id: 'uboat_conning_tower_hatch',
    vesselId: 'submarine',
    kind: 'hatch',
    exteriorLocalX: 0,
    exteriorLocalY: 4.95,
    exteriorLocalZ: 3.05,
    interiorLocalX: 0,
    interiorLocalY: 1.6,
    interiorLocalZ: 3.05,
    radiusM: 2.2,
    compartmentId: 'conningTower',
  }),
  Object.freeze({
    id: 'uboat_fore_deck_hatch',
    vesselId: 'submarine',
    kind: 'hatch',
    exteriorLocalX: 0,
    exteriorLocalY: 1.85,
    exteriorLocalZ: 14.5,
    interiorLocalX: 0,
    interiorLocalY: -1.4,
    interiorLocalZ: 14.5,
    radiusM: 2.0,
    compartmentId: 'foreTorpedoRoom',
  }),
]);

// ---------------------------------------------------------------------------
// Royal Navy G-Class Destroyer (98.5 m LOA, 10.1 m beam, -3.8 m draught)
// Tagged with [zMin, zMax] so girder-failure splits automatically clip/route each
// shape onto the aft (`bodies[0]`) and fore (`bodies[1]`) sinking bodies!
// ---------------------------------------------------------------------------

export interface DestroyerColliderEntry {
  readonly spec: LocalColliderSpec;
  readonly zMin: number;
  readonly zMax: number;
  /** True when this longitudinal hull shape can be clipped cleanly at `breakZ`. */
  readonly splittable: boolean;
}

function destObb(
  label: string,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zMin: number,
  zMax: number,
  splittable: boolean,
  rakeRad?: number,
): DestroyerColliderEntry {
  return Object.freeze({
    spec: obb(label, xMin, xMax, yMin, yMax, zMin, zMax, rakeRad),
    zMin,
    zMax,
    splittable,
  });
}

/** Bound the trainable shield around the pivot. Thin moving barrels stay outside the solver. */
function gunEnvelopes(prefix: string, layout: ArtilleryLayout): DestroyerColliderEntry[] {
  return layout.mounts.map((m) => {
    const r = m.barrels === 2 ? (m.caliberMm === 102 ? 1.55 : 1.88) : 1.23;
    return destObb(
      prefix + '_mount' + m.id,
      -r,
      r,
      m.baseHeightM,
      m.baseHeightM + layout.trunnionHeightM + 1,
      m.localZ - r,
      m.localZ + r,
      false,
    );
  });
}

export const DESTROYER_EXTERIOR_COLLIDERS: readonly DestroyerColliderEntry[] = Object.freeze([
  // Hull envelope (6 tapered longitudinal sections).
  destObb('dest_sternHull', -3.6, 3.6, -3.15, 2.58, -49.25, -34.0, true),
  destObb('dest_aftWaistHull', -4.78, 4.78, -3.78, 2.65, -34.0, -14.0, true),
  destObb('dest_midshipsHull', -5.05, 5.05, -3.82, 2.78, -14.0, 15.2, true),
  destObb('dest_forecastleHull', -4.5, 4.5, -3.75, 4.92, 15.2, 34.0, true),
  destObb('dest_bowTaperHull', -2.6, 2.6, -3.25, 5.28, 34.0, 45.5, true),
  destObb('dest_bowTipHull', -1.05, 1.05, -1.25, 5.48, 45.5, 49.25, true),
  // Superstructure, bridge, funnels, deckhouses & tripod foremast.
  ...gunEnvelopes('dest', G_CLASS_DESTROYER_ARTILLERY),
  destObb('dest_bGunBarbette', -2.55, 2.55, 4.45, 6.7, 24.0, 29.8, false),
  destObb('dest_bridgeHouse', -2.9, 2.9, 4.45, 9.15, 16.3, 24.65, false),
  destObb('dest_bridgeWings', -3.9, 3.9, 8.5, 10.35, 18.5, 24.62, false),
  destObb('dest_directorTower', -1.25, 1.25, 10.0, 11.95, 19.2, 21.85, false),
  destObb('dest_foreBoilerCasing', -2.0, 2.0, 2.55, 4.05, 5.4, 13.0, false),
  destObb('dest_foreFunnel', -1.28, 1.28, 3.8, 13.32, 6.1, 10.1, false, 0.105),
  destObb('dest_aftBoilerCasing', -1.78, 1.78, 2.5, 3.72, -6.7, -0.5, false),
  destObb('dest_aftFunnel', -1.12, 1.12, 3.45, 12.35, -5.85, -2.68, false, 0.105),
  destObb('dest_searchlightTower', -2.25, 2.25, 2.5, 6.95, -14.6, -10.6, false),
  destObb('dest_aftDeckhouse', -2.42, 2.42, 2.48, 5.08, -32.3, -24.5, false),
  Object.freeze({
    spec: capsule('dest_foremast', 0, 6.2, 16.3, 0, 22.8, 15.0, 0.48),
    zMin: 15.0,
    zMax: 16.3,
    splittable: false,
  }),
]);

// ---------------------------------------------------------------------------
// Royal Navy Tribal-Class Destroyer (114.9 m LOA, 11.13 m beam, -3.96 m draught, 1941 HMS Cossack G03)
// Fitted to `tribalGeometry.ts` and split-ready across girder fractures.
// ---------------------------------------------------------------------------

export const TRIBAL_EXTERIOR_COLLIDERS: readonly DestroyerColliderEntry[] = Object.freeze([
  // Tapered hull envelope (6 longitudinal sections matching 114.9 m x 11.13 m hull).
  destObb('tribal_sternHull', -4.0, 4.0, -3.35, 2.68, -57.45, -39.5, true),
  destObb('tribal_aftWaistHull', -5.25, 5.25, -3.95, 2.75, -39.5, -16.0, true),
  destObb('tribal_midshipsHull', -5.565, 5.565, -3.98, 2.9, -16.0, 16.5, true),
  destObb('tribal_forecastleHull', -5.0, 5.0, -3.92, 5.35, 16.5, 40.0, true),
  destObb('tribal_bowTaperHull', -2.95, 2.95, -3.35, 5.95, 40.0, 53.0, true),
  destObb('tribal_bowTipHull', -1.15, 1.15, -1.35, 6.18, 53.0, 57.45, true),
  // Superstructure, bridge, twin barbettes, differentiated funnels, pom-pom, searchlight & masts.
  ...gunEnvelopes('tribal', TRIBAL_CLASS_DESTROYER_ARTILLERY),
  destObb('tribal_bTurretBarbette', -3.25, 3.25, 4.75, 7.25, 29.4, 36.3, false),
  destObb('tribal_lowerBridge', -3.25, 3.25, 4.6, 7.42, 16.5, 29.6, false),
  destObb('tribal_upperBridge', -2.9, 2.9, 7.3, 9.6, 19.5, 29.3, false),
  destObb('tribal_bridgeWings', -4.25, 4.25, 9.2, 10.9, 19.4, 29.36, false),
  destObb('tribal_directorTower', -1.35, 1.35, 10.6, 13.55, 21.4, 24.2, false),
  destObb('tribal_foreBoilerCasing', -2.25, 2.25, 2.6, 4.55, 4.8, 16.5, false),
  destObb('tribal_foreFunnel', -1.61, 1.61, 4.3, 14.24, 6.35, 11.52, false, 0.095),
  destObb('tribal_pomPomHouse', -1.95, 1.95, 2.55, 5.65, -1.6, 4.8, false),
  destObb('tribal_aftBoilerCasing', -1.85, 1.85, 2.5, 3.98, -10.5, -1.6, false),
  destObb('tribal_aftFunnel', -1.03, 1.03, 3.75, 11.6, -8.13, -5.02, false, 0.095),
  destObb('tribal_searchlightTower', -2.35, 2.35, 2.5, 7.3, -24.5, -19.9, false),
  destObb('tribal_aftDeckhouse', -2.6, 2.6, 2.45, 5.3, -37.3, -27.3, false),
  Object.freeze({
    spec: capsule('tribal_foremast', 0, 7.2, 17.4, 0, 23.8, 15.8, 0.5),
    zMin: 15.8,
    zMax: 17.4,
    splittable: false,
  }),
  Object.freeze({
    spec: capsule('tribal_aftMainmast', 0, 5.1, -27.5, 0, 15.4, -28.45, 0.35),
    zMin: -28.45,
    zMax: -27.5,
    splittable: false,
  }),
]);

// ---------------------------------------------------------------------------
// WWII Merchant Cargo Ship / Tanker / Coaster (118.0 m LOA, 16.8 m beam)
// Each entry is bound to a modular MerchantShip part (`bow`, `midships`, `stern`,
// `funnel`, `foremast`, `mainmast`) in ship coordinates; converted to part-local space
// using the part's world pivot so every collider tracks fracture splits, collapsing
// funnels/masts and variant scaling automatically!
// ---------------------------------------------------------------------------

export interface MerchantColliderEntry {
  readonly partId: MerchantPartId;
  /** Defined in ship-space coordinates; shifted by `-partWorldPivot` when synced. */
  readonly shipSpec: LocalColliderSpec;
  /** Optional variant filter (e.g. raised pipe manifolds on `'tanker'`). */
  readonly onlyVariant?: 'coaster' | 'freighter' | 'tanker';
}

function merchObb(
  partId: MerchantPartId,
  label: string,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  zMin: number,
  zMax: number,
  onlyVariant?: 'coaster' | 'freighter' | 'tanker',
  rakeRad?: number,
): MerchantColliderEntry {
  const shipSpec = obb(label, xMin, xMax, yMin, yMax, zMin, zMax, rakeRad);
  return onlyVariant !== undefined
    ? Object.freeze({ partId, shipSpec, onlyVariant })
    : Object.freeze({ partId, shipSpec });
}

export const MERCHANT_EXTERIOR_COLLIDERS: readonly MerchantColliderEntry[] = Object.freeze([
  // Midships section (z ∈ [-13.2, +13.8]).
  merchObb('midships', 'merch_midHull', -8.4, 8.4, -7.2, 4.75, -13.2, 13.8),
  merchObb('midships', 'merch_accommodationT1', -7.95, 7.95, 4.6, 7.82, -12.85, 13.9),
  merchObb('midships', 'merch_officersHouseT2', -5.4, 5.4, 7.75, 10.65, 2.2, 12.6),
  merchObb('midships', 'merch_fidleyCasingT2', -3.9, 3.9, 7.75, 10.75, -11.2, 0.4),
  merchObb('midships', 'merch_bridgeWingsT3', -8.3, 8.3, 10.55, 12.1, 7.4, 12.2),
  merchObb('midships', 'merch_wheelhouseT3', -4.15, 4.15, 10.55, 14.35, 6.8, 11.7),

  // Bow section (z ∈ [+13.8, +59.0]).
  merchObb('bow', 'merch_foreWellHull', -8.4, 8.4, -7.2, 5.05, 13.8, 41.0),
  merchObb('bow', 'merch_forecastleHull', -6.9, 6.9, -6.8, 7.25, 41.0, 52.5),
  merchObb('bow', 'merch_bowStemTaper', -3.25, 3.25, -5.6, 7.65, 52.5, 59.0),
  merchObb('bow', 'merch_foreDeckStructures', -4.25, 4.25, 4.6, 6.85, 15.8, 37.6),
  merchObb('bow', 'merch_tankerForeManifold', -3.6, 3.6, 4.6, 7.7, 15.0, 45.0, 'tanker'),

  // Stern section (z ∈ [-59.0, -13.2]).
  merchObb('stern', 'merch_aftWellHull', -8.4, 8.4, -7.2, 5.05, -44.1, -13.2),
  merchObb('stern', 'merch_poopHull', -6.65, 6.65, -6.4, 7.05, -54.5, -44.1),
  merchObb('stern', 'merch_sternCounter', -3.25, 3.25, -5.1, 7.15, -59.0, -54.5),
  merchObb('stern', 'merch_aftDeckhouseGun', -3.45, 3.45, 6.75, 9.25, -54.8, -45.2),
  merchObb('stern', 'merch_aftDeckStructures', -4.25, 4.25, 4.6, 6.85, -37.8, -14.8),
  merchObb('stern', 'merch_tankerAftManifold', -3.6, 3.6, 4.6, 7.7, -45.0, -15.0, 'tanker'),

  // Detachable / collapsible funnel (world pivot [0, 10.4, -5.2], height 9.2 m, rake 0.105 rad).
  merchObb('funnel', 'merch_funnel', -1.78, 1.78, 10.4, 19.65, -8.1, -3.25, undefined, 0.105),

  // Foremast & mainmast capsules (automatically follow variant `scaling.y` and mast topple).
  Object.freeze({
    partId: 'foremast' as MerchantPartId,
    shipSpec: capsule('merch_foremast', 0, 6.7, 27.2, 0, 27.0, 27.2, 0.45),
  }),
  Object.freeze({
    partId: 'mainmast' as MerchantPartId,
    shipSpec: capsule('merch_mainmast', 0, 6.7, -26.8, 0, 26.2, -26.8, 0.45),
  }),
]);

/**
 * Fallback silhouette colliders for any future vessel class that does not supply a custom
 * multi-part collider layout. Uses its hull dimensions + approximate midships superstructure.
 */
export function createGenericHullColliders(
  hull: ShipCollisionHull,
  airDraftM: number,
): readonly LocalColliderSpec[] {
  const shapes: LocalColliderSpec[] = [
    obb(
      'generic_hull',
      -hull.halfBeamM,
      hull.halfBeamM,
      -hull.draughtM,
      hull.freeboardM,
      -hull.halfLengthM,
      hull.halfLengthM,
    ),
  ];
  const superTop = Math.max(
    hull.freeboardM + 1.5,
    Math.min(airDraftM * 0.72, hull.freeboardM + 10),
  );
  if (superTop > hull.freeboardM + 0.5) {
    shapes.push(
      obb(
        'generic_superstructure',
        -hull.halfBeamM * 0.65,
        hull.halfBeamM * 0.65,
        hull.freeboardM,
        superTop,
        -hull.halfLengthM * 0.22,
        hull.halfLengthM * 0.22,
      ),
    );
  }
  return shapes;
}
