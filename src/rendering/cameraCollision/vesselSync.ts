/**
 * Babylon.js vessel transform synchronization adapter for `CameraCollisionSolver`.
 *
 * Reads the live world matrices of the playable Type VIIC (`Uboat`), every active ship view
 * in `NavalFleetRenderer` (`MerchantShip`, `DestroyerShip`, or future vessel classes),
 * including wave heave/pitch/roll, diving, sinking tilt, two-body hull fracture splits and
 * collapsing funnels/masts. Zero per-frame heap allocations in steady state, and automatic
 * cleanup whenever a vessel is removed or disposed.
 */

import type { MerchantPartId } from '../ships/merchantGeometry.ts';
import type { NavalFleetRenderer } from '../ships/fleetRenderer.ts';
import type { NavalEntityView } from '../ships/merchantShip.ts';
import type { PackRenderer } from '../uboat/packRenderer.ts';
import type { Uboat } from '../uboat/uboat.ts';
import {
  syncAccessPointFromMatrix,
  syncCapsuleFromMatrix,
  syncObbFromMatrix,
  updateGroupBounds,
} from './math.ts';
import type { CameraCollisionSolver } from './solver.ts';
import type { VesselCameraCollisionTarget } from './targetTypes.ts';
import {
  createWorldShape,
  type LocalColliderSpec,
  type LocalObbSpec,
  type VesselColliderGroup,
  type VesselColliderKind,
  type WorldAccessPoint,
  type WorldColliderShape,
} from './types.ts';
import {
  createGenericHullColliders,
  DESTROYER_EXTERIOR_COLLIDERS,
  MERCHANT_EXTERIOR_COLLIDERS,
  UBOAT_EXTERIOR_COLLIDERS,
  UBOAT_INTERIOR_ACCESS_POINTS,
  type DestroyerColliderEntry,
} from './vesselShapes.ts';

export type { VesselCameraCollisionTarget };

interface SyncedDestroyerSlot {
  readonly kind: 'destroyer';
  readonly group: VesselColliderGroup;
  readonly colliders: readonly DestroyerColliderEntry[];
  /** Pairs of [aftShape, foreShape] for splittable entries, or [singleShape, null]. */
  readonly pairs: readonly (readonly [WorldColliderShape, WorldColliderShape | null])[];
  /** Reusable mutable local OBB spec for split-at-breakZ clipping (zero per-frame allocs). */
  readonly tmpObb: {
    readonly kind: 'obb';
    readonly label: string;
    cx: number;
    cy: number;
    cz: number;
    hx: number;
    hy: number;
    hz: number;
    rakeRad: number;
  };
}

interface SyncedMerchantEntry {
  readonly partId: MerchantPartId;
  readonly localSpec: LocalColliderSpec;
  readonly shipSpec: LocalColliderSpec;
  readonly shape: WorldColliderShape;
}

interface SyncedMerchantSlot {
  readonly kind: 'merchant';
  readonly group: VesselColliderGroup;
  readonly entries: readonly SyncedMerchantEntry[];
}

interface SyncedGenericSlot {
  readonly kind: 'generic' | 'submarine';
  readonly group: VesselColliderGroup;
  readonly specs: readonly LocalColliderSpec[];
}

type SyncedVesselSlot = SyncedDestroyerSlot | SyncedMerchantSlot | SyncedGenericSlot;

const SUBMARINE_GROUP_ID = 'submarine';

function shiftSpecByPivot(
  spec: LocalColliderSpec,
  pivot: readonly [number, number, number],
): LocalColliderSpec {
  const px = pivot[0];
  const py = pivot[1];
  const pz = pivot[2];
  if (spec.kind === 'obb') {
    return spec.rakeRad !== undefined
      ? {
          kind: 'obb',
          label: spec.label,
          cx: spec.cx - px,
          cy: spec.cy - py,
          cz: spec.cz - pz,
          hx: spec.hx,
          hy: spec.hy,
          hz: spec.hz,
          rakeRad: spec.rakeRad,
        }
      : {
          kind: 'obb',
          label: spec.label,
          cx: spec.cx - px,
          cy: spec.cy - py,
          cz: spec.cz - pz,
          hx: spec.hx,
          hy: spec.hy,
          hz: spec.hz,
        };
  }
  return {
    kind: 'capsule',
    label: spec.label,
    ax: spec.ax - px,
    ay: spec.ay - py,
    az: spec.az - pz,
    bx: spec.bx - px,
    by: spec.by - py,
    bz: spec.bz - pz,
    radiusM: spec.radiusM,
  };
}

/**
 * Keeps `CameraCollisionSolver` synchronized with the live Babylon world matrices of the
 * player submarine and every vessel in `NavalFleetRenderer`.
 */
export class VesselColliderSync {
  readonly #solver: CameraCollisionSolver;
  readonly #subGroup: VesselColliderGroup;
  readonly #allies = new Map<string, VesselColliderGroup>();
  readonly #shipSlots = new Map<
    string,
    { readonly view: NavalEntityView; readonly slot: SyncedVesselSlot }
  >();
  readonly #seenIds = new Set<string>();

  constructor(solver: CameraCollisionSolver) {
    this.#solver = solver;
    const subShapes = UBOAT_EXTERIOR_COLLIDERS.map((s) => createWorldShape(s));
    const subAccessPoints: WorldAccessPoint[] = UBOAT_INTERIOR_ACCESS_POINTS.map((spec) => ({
      spec,
      worldX: spec.exteriorLocalX,
      worldY: spec.exteriorLocalY,
      worldZ: spec.exteriorLocalZ,
    }));
    this.#subGroup = {
      id: SUBMARINE_GROUP_ID,
      kind: 'submarine',
      domain: 'exterior',
      enabled: true,
      boundCenterX: 0,
      boundCenterY: 0,
      boundCenterZ: 0,
      boundRadiusM: 36,
      shapes: subShapes,
      accessPoints: subAccessPoints,
    };
    solver.registerGroup(this.#subGroup);
    solver.setHostVessel(SUBMARINE_GROUP_ID);
  }

  /** Syncs the player submarine and all rendered surface/subsurface fleet vessels. Allocation-free. */
  sync(uboat: Uboat, fleet: NavalFleetRenderer, pack?: PackRenderer): void {
    this.syncSubmarine(uboat);
    this.syncFleet(fleet);
    if (pack) this.#syncPack(pack);
  }

  /** Syncs the player Type VIIC collider group from `uboat.visualRoot`. */
  syncSubmarine(uboat: Uboat): void {
    this.#syncBoat(this.#subGroup, uboat);
  }

  #syncPack(pack: PackRenderer): void {
    this.#seenIds.clear();
    pack.forEachHull(this.#syncAlly);
    for (const id of this.#allies.keys()) {
      if (this.#seenIds.has(id)) continue;
      this.#allies.delete(id);
      this.#solver.unregisterGroup(id);
    }
  }

  readonly #syncAlly = (id: string, uboat: Uboat): void => {
    this.#seenIds.add(id);
    let group = this.#allies.get(id);
    if (!group) {
      group = {
        ...this.#subGroup,
        id,
        shapes: UBOAT_EXTERIOR_COLLIDERS.map((spec) => createWorldShape(spec)),
        accessPoints: [],
      };
      this.#allies.set(id, group);
      this.#solver.registerGroup(group);
    }
    this.#syncBoat(group, uboat);
  };

  #syncBoat(group: VesselColliderGroup, uboat: Uboat): void {
    uboat.mesh.computeWorldMatrix(true);
    uboat.visualRoot.computeWorldMatrix(true);
    const m = uboat.visualRoot.getWorldMatrix().m;
    const shapes = group.shapes;
    for (let i = 0; i < UBOAT_EXTERIOR_COLLIDERS.length; i++) {
      const spec = UBOAT_EXTERIOR_COLLIDERS[i]!;
      const sh = shapes[i]!;
      sh.enabled = true;
      if (spec.kind === 'obb' && sh.kind === 'obb') {
        syncObbFromMatrix(spec, m, sh);
      } else if (spec.kind === 'capsule' && sh.kind === 'capsule') {
        syncCapsuleFromMatrix(spec, m, sh);
      }
    }
    const aps = group.accessPoints;
    for (let i = 0; i < aps.length; i++) {
      syncAccessPointFromMatrix(aps[i]!, m);
    }
    updateGroupBounds(group, this.#solver.config.broadphasePaddingM);
  }

  /** Syncs all active fleet vessels and unregisters any vessels that were removed or recreated. */
  syncFleet(fleet: NavalFleetRenderer): void {
    this.#seenIds.clear();
    fleet.forEachView(this.#syncOneView);
    for (const [id] of this.#shipSlots) {
      if (!this.#seenIds.has(id)) {
        this.#shipSlots.delete(id);
        this.#solver.unregisterGroup(id);
      }
    }
  }

  dispose(): void {
    for (const id of this.#shipSlots.keys()) {
      this.#solver.unregisterGroup(id);
    }
    this.#shipSlots.clear();
    for (const id of this.#allies.keys()) this.#solver.unregisterGroup(id);
    this.#allies.clear();
    this.#solver.unregisterGroup(SUBMARINE_GROUP_ID);
  }

  readonly #syncOneView = (view: NavalEntityView): void => {
    this.#seenIds.add(view.id);
    let record = this.#shipSlots.get(view.id);
    if (!record || record.view !== view) {
      if (record) this.#solver.unregisterGroup(view.id);
      const slot = this.#createSlotForView(view);
      this.#solver.registerGroup(slot.group);
      record = { view, slot };
      this.#shipSlots.set(view.id, record);
    }
    this.#updateSlot(view, record.slot);
  };

  #createSlotForView(view: NavalEntityView): SyncedVesselSlot {
    const target = view.getCameraCollisionTarget?.();

    if (target?.kind === 'destroyer') {
      const colliders = target.colliders ?? DESTROYER_EXTERIOR_COLLIDERS;
      const shapes: WorldColliderShape[] = [];
      const pairs: [WorldColliderShape, WorldColliderShape | null][] = [];
      for (let i = 0; i < colliders.length; i++) {
        const entry = colliders[i]!;
        const aftShape = createWorldShape(entry.spec);
        shapes.push(aftShape);
        if (entry.splittable) {
          const foreShape = createWorldShape(entry.spec);
          foreShape.enabled = false;
          shapes.push(foreShape);
          pairs.push([aftShape, foreShape]);
        } else {
          pairs.push([aftShape, null]);
        }
      }
      const group: VesselColliderGroup = {
        id: view.id,
        kind: 'destroyer',
        domain: 'exterior',
        enabled: true,
        boundCenterX: 0,
        boundCenterY: 0,
        boundCenterZ: 0,
        boundRadiusM: Math.max(55, view.profile.hull.lengthM * 0.56),
        shapes,
        accessPoints: [],
      };
      return {
        kind: 'destroyer',
        group,
        colliders,
        pairs,
        tmpObb: { kind: 'obb', label: '', cx: 0, cy: 0, cz: 0, hx: 1, hy: 1, hz: 1, rakeRad: 0 },
      };
    }

    if (target?.kind === 'merchant') {
      const shapes: WorldColliderShape[] = [];
      const entries: SyncedMerchantEntry[] = [];
      const variant = target.variant;
      for (let i = 0; i < MERCHANT_EXTERIOR_COLLIDERS.length; i++) {
        const def = MERCHANT_EXTERIOR_COLLIDERS[i]!;
        if (def.onlyVariant !== undefined && def.onlyVariant !== variant) continue;
        const pivot = target.getPartWorldPivot(def.partId) ?? [0, 0, 0];
        const localSpec = shiftSpecByPivot(def.shipSpec, pivot);
        const shape = createWorldShape(localSpec);
        shapes.push(shape);
        entries.push({ partId: def.partId, localSpec, shipSpec: def.shipSpec, shape });
      }
      const kind: VesselColliderKind = variant === 'tanker' ? 'tanker' : 'merchant';
      const group: VesselColliderGroup = {
        id: view.id,
        kind,
        domain: 'exterior',
        enabled: true,
        boundCenterX: 0,
        boundCenterY: 0,
        boundCenterZ: 0,
        boundRadiusM: 65,
        shapes,
        accessPoints: [],
      };
      return { kind: 'merchant', group, entries };
    }

    if (target?.kind === 'submarine') {
      const shapes = UBOAT_EXTERIOR_COLLIDERS.map((s) => createWorldShape(s));
      const group: VesselColliderGroup = {
        id: view.id,
        kind: 'submarine',
        domain: 'exterior',
        enabled: true,
        boundCenterX: 0,
        boundCenterY: 0,
        boundCenterZ: 0,
        boundRadiusM: 36,
        shapes,
        accessPoints: [],
      };
      return { kind: 'submarine', group, specs: UBOAT_EXTERIOR_COLLIDERS };
    }

    // Generic fallback for any future vessel class without a custom collider layout.
    const hull = view.profile.hull;
    const specs = createGenericHullColliders(
      {
        halfBeamM: hull.beamM * 0.5,
        halfLengthM: hull.lengthM * 0.5,
        draughtM: hull.draughtM,
        freeboardM: hull.deckM,
      },
      hull.airDraftM,
    );
    const shapes = specs.map((s) => createWorldShape(s));
    const group: VesselColliderGroup = {
      id: view.id,
      kind: 'generic',
      domain: 'exterior',
      enabled: true,
      boundCenterX: 0,
      boundCenterY: 0,
      boundCenterZ: 0,
      boundRadiusM: Math.hypot(hull.lengthM * 0.5, hull.beamM * 0.5, hull.airDraftM),
      shapes,
      accessPoints: [],
    };
    return { kind: 'generic', group, specs };
  }

  #updateSlot(view: NavalEntityView, slot: SyncedVesselSlot): void {
    const padding = this.#solver.config.broadphasePaddingM;
    const target = view.getCameraCollisionTarget?.();

    if (slot.kind === 'destroyer' && target?.kind === 'destroyer') {
      target.aftBody.computeWorldMatrix(true);
      const aftM = target.aftBody.getWorldMatrix().m;
      const broken = target.broken && target.foreBody.isEnabled();
      if (broken) target.foreBody.computeWorldMatrix(true);
      const foreM = broken ? target.foreBody.getWorldMatrix().m : aftM;
      const breakZ = target.breakZ;
      const tmp = slot.tmpObb;
      const colliders = slot.colliders;

      for (let i = 0; i < colliders.length; i++) {
        const entry = colliders[i]!;
        const pair = slot.pairs[i]!;
        const primary = pair[0];
        const secondary = pair[1];
        const spec = entry.spec;

        if (!broken) {
          primary.enabled = true;
          if (secondary) secondary.enabled = false;
          if (spec.kind === 'obb' && primary.kind === 'obb') {
            syncObbFromMatrix(spec, aftM, primary);
          } else if (spec.kind === 'capsule' && primary.kind === 'capsule') {
            syncCapsuleFromMatrix(spec, aftM, primary);
          }
          continue;
        }

        // Hull is split into two independently sinking bodies at `breakZ`!
        if (
          entry.splittable &&
          spec.kind === 'obb' &&
          primary.kind === 'obb' &&
          secondary?.kind === 'obb'
        ) {
          if (entry.zMax <= breakZ) {
            primary.enabled = true;
            secondary.enabled = false;
            syncObbFromMatrix(spec, aftM, primary);
          } else if (entry.zMin >= breakZ) {
            primary.enabled = false;
            secondary.enabled = true;
            syncObbFromMatrix(spec, foreM, secondary);
          } else {
            // Section straddles the break seam: clip into aft [zMin..breakZ] and fore [breakZ..zMax].
            const aftLen = breakZ - entry.zMin;
            const foreLen = entry.zMax - breakZ;
            if (aftLen > 0.25) {
              primary.enabled = true;
              tmp.cx = spec.cx;
              tmp.cy = spec.cy;
              tmp.cz = (entry.zMin + breakZ) * 0.5;
              tmp.hx = spec.hx;
              tmp.hy = spec.hy;
              tmp.hz = aftLen * 0.5;
              tmp.rakeRad = spec.rakeRad ?? 0;
              syncObbFromMatrix(tmp as LocalObbSpec, aftM, primary);
            } else {
              primary.enabled = false;
            }
            if (foreLen > 0.25) {
              secondary.enabled = true;
              tmp.cx = spec.cx;
              tmp.cy = spec.cy;
              tmp.cz = (breakZ + entry.zMax) * 0.5;
              tmp.hx = spec.hx;
              tmp.hy = spec.hy;
              tmp.hz = foreLen * 0.5;
              tmp.rakeRad = spec.rakeRad ?? 0;
              syncObbFromMatrix(tmp as LocalObbSpec, foreM, secondary);
            } else {
              secondary.enabled = false;
            }
          }
        } else {
          const midZ = (entry.zMin + entry.zMax) * 0.5;
          const m = midZ > breakZ ? foreM : aftM;
          primary.enabled = true;
          if (secondary) secondary.enabled = false;
          if (spec.kind === 'obb' && primary.kind === 'obb') {
            syncObbFromMatrix(spec, m, primary);
          } else if (spec.kind === 'capsule' && primary.kind === 'capsule') {
            syncCapsuleFromMatrix(spec, m, primary);
          }
        }
      }
      updateGroupBounds(slot.group, padding);
      return;
    }

    if (slot.kind === 'merchant' && target?.kind === 'merchant') {
      target.root.computeWorldMatrix(true);
      const rootM = target.root.getWorldMatrix().m;
      const useDistantRoot = target.distant;
      for (let i = 0; i < slot.entries.length; i++) {
        const entry = slot.entries[i]!;
        const sh = entry.shape;
        const partNode = useDistantRoot ? undefined : target.getPartNode(entry.partId);
        if (partNode) {
          partNode.computeWorldMatrix(true);
          const m = partNode.getWorldMatrix().m;
          sh.enabled = true;
          const spec = entry.localSpec;
          if (spec.kind === 'obb' && sh.kind === 'obb') {
            syncObbFromMatrix(spec, m, sh);
          } else if (spec.kind === 'capsule' && sh.kind === 'capsule') {
            syncCapsuleFromMatrix(spec, m, sh);
          }
        } else {
          sh.enabled = true;
          const spec = entry.shipSpec;
          if (spec.kind === 'obb' && sh.kind === 'obb') {
            syncObbFromMatrix(spec, rootM, sh);
          } else if (spec.kind === 'capsule' && sh.kind === 'capsule') {
            syncCapsuleFromMatrix(spec, rootM, sh);
          }
        }
      }
      updateGroupBounds(slot.group, padding);
      return;
    }

    if (slot.kind === 'generic' || slot.kind === 'submarine') {
      const node = target?.kind === 'submarine' ? target.root : view.root;
      node.computeWorldMatrix(true);
      const m = node.getWorldMatrix().m;
      const shapes = slot.group.shapes;
      for (let i = 0; i < slot.specs.length; i++) {
        const spec = slot.specs[i]!;
        const sh = shapes[i]!;
        sh.enabled = true;
        if (spec.kind === 'obb' && sh.kind === 'obb') {
          syncObbFromMatrix(spec, m, sh);
        } else if (spec.kind === 'capsule' && sh.kind === 'capsule') {
          syncCapsuleFromMatrix(spec, m, sh);
        }
      }
      updateGroupBounds(slot.group, padding);
    }
  }
}
