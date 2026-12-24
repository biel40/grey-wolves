/**
 * Leaf type contracts for reading live Babylon TransformNodes from vessel views
 * without creating circular imports between `src/rendering/ships/` and `cameraCollision/`.
 */

import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { MerchantPartId } from '../ships/merchantGeometry.ts';
import type { DestroyerColliderEntry } from './vesselShapes.ts';

/** Read-only transform snapshot exposed by a `DestroyerShip` view for camera collision sync. */
export interface DestroyerCollisionTarget {
  readonly kind: 'destroyer';
  readonly aftBody: TransformNode;
  readonly foreBody: TransformNode;
  /** Class-specific exterior collider layout (defaults to G-class when omitted). */
  readonly colliders?: readonly DestroyerColliderEntry[];
  broken: boolean;
  breakZ: number;
}

/** Read-only transform snapshot exposed by a `MerchantShip` view for camera collision sync. */
export interface MerchantCollisionTarget {
  readonly kind: 'merchant';
  readonly variant: 'coaster' | 'freighter' | 'tanker' | undefined;
  readonly root: TransformNode;
  distant: boolean;
  getPartNode(id: MerchantPartId): TransformNode | undefined;
  getPartWorldPivot(id: MerchantPartId): readonly [number, number, number] | undefined;
}

/** Read-only transform snapshot for a future AI submarine view. */
export interface SubmarineCollisionTarget {
  readonly kind: 'submarine';
  readonly root: TransformNode;
}

export type VesselCameraCollisionTarget =
  DestroyerCollisionTarget | MerchantCollisionTarget | SubmarineCollisionTarget;
