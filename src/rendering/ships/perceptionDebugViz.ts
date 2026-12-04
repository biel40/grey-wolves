import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLines } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import { getSubmarineColliderBoxes } from '../../simulation/artilleryProjectiles.ts';
import { DEG_TO_RAD } from '../../simulation/math.ts';
import type { ShipArtilleryState } from '../../simulation/navalArtillery.ts';
import type { NavalShipState, SubmarineState } from '../../simulation/types.ts';
import type { AwarenessLevel } from '../../simulation/vesselPerception.ts';

const RING_SEGMENTS = 48;
const VIZ_Y = 0.45;

const LEVEL_COLORS: Readonly<Record<AwarenessLevel, Color3>> = Object.freeze({
  UNAWARE: new Color3(0.45, 0.56, 0.62),
  SUSPICIOUS: new Color3(0.95, 0.86, 0.32),
  ALERTED: new Color3(0.98, 0.56, 0.16),
  TRACKING: new Color3(0.96, 0.24, 0.18),
});

const VISUAL_RING_COLOR = new Color3(0.32, 0.78, 0.96);
const ACOUSTIC_RING_COLOR = new Color3(0.28, 0.88, 0.56);
const SONAR_RING_COLOR = new Color3(0.56, 0.42, 0.96);
const SEARCH_RING_COLOR = new Color3(0.88, 0.64, 0.96);
const DISPERSION_RING_COLOR = new Color3(1.0, 0.35, 0.25);
const COLLIDER_ACTIVE_COLOR = new Color3(0.25, 1.0, 0.55);
const COLLIDER_INACTIVE_COLOR = new Color3(0.45, 0.55, 0.62);

interface VesselVizRig {
  readonly visualRing: LinesMesh;
  readonly acousticRing: LinesMesh;
  readonly sonarRing: LinesMesh;
  readonly uncertaintyRing: LinesMesh;
  readonly dispersionRing: LinesMesh;
  readonly datumCross: LinesMesh;
  readonly sightRay: LinesMesh;
  readonly searchMarker: LinesMesh;
}

/**
 * Development-only 3D perception debug visualization (`?destroyer` / `?enemysandbox`).
 * Dynamically imported strictly inside `import.meta.env.DEV` so production builds drop it.
 *
 * Pre-allocates unit rings and unit rays per vessel so per-frame updates perform zero heap
 * allocations: updates position, uniform scale, rotation and color in place.
 */
export class PerceptionDebugVisualizer implements Disposable {
  readonly #scene: Scene;
  readonly #rigs = new Map<string, VesselVizRig>();
  readonly #seen = new Set<string>();
  readonly #subHullBox: LinesMesh;
  readonly #subTowerBox: LinesMesh;
  #visible = true;
  #disposed = false;

  constructor(scene: Scene, visible = true) {
    this.#scene = scene;
    this.#visible = visible;
    this.#subHullBox = createUnitWireBox('combatViz_subHull', scene, COLLIDER_ACTIVE_COLOR);
    this.#subTowerBox = createUnitWireBox('combatViz_subTower', scene, COLLIDER_ACTIVE_COLOR);
  }

  get visible(): boolean {
    return this.#visible;
  }

  get vesselCount(): number {
    return this.#rigs.size;
  }

  setVisible(visible: boolean): void {
    if (this.#disposed || this.#visible === visible) return;
    this.#visible = visible;
    if (!visible) {
      for (const rig of this.#rigs.values()) setRigEnabled(rig, false);
      this.#subHullBox.setEnabled(false);
      this.#subTowerBox.setEnabled(false);
    }
  }

  /** Synchronizes 3D sensor envelopes, dispersion ellipses, sightlines & submarine colliders. Allocation-free. */
  update(
    ships: readonly NavalShipState[],
    submarine?: SubmarineState,
    artillery?: readonly ShipArtilleryState[],
  ): void {
    if (this.#disposed) return;
    this.#seen.clear();

    // Submarine 3D combat colliders (hull + conning tower from exact physics geometry).
    if (submarine && this.#visible) {
      const col = getSubmarineColliderBoxes(submarine);
      const hull = col.boxes[0]!;
      const tower = col.boxes[1]!;
      const hRad = col.headingDeg * DEG_TO_RAD;
      const sinH = Math.sin(hRad);
      const cosH = Math.cos(hRad);
      const boxCol = col.active ? COLLIDER_ACTIVE_COLOR : COLLIDER_INACTIVE_COLOR;
      placeWireBox(
        this.#subHullBox,
        col.originX,
        col.originY,
        col.originZ,
        sinH,
        cosH,
        hRad,
        hull,
        boxCol,
      );
      placeWireBox(
        this.#subTowerBox,
        col.originX,
        col.originY,
        col.originZ,
        sinH,
        cosH,
        hRad,
        tower,
        boxCol,
      );
    } else {
      this.#subHullBox.setEnabled(false);
      this.#subTowerBox.setEnabled(false);
    }

    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i];
      if (!ship || !ship.perception || !ship.ai) continue;
      this.#seen.add(ship.id);
      let rig = this.#rigs.get(ship.id);
      if (!rig) {
        rig = createRig(this.#scene, ship.id);
        this.#rigs.set(ship.id, rig);
      }

      if (!this.#visible) {
        setRigEnabled(rig, false);
        continue;
      }

      const p = ship.perception;
      const sx = ship.positionM.x;
      const sz = ship.positionM.z;
      const alive =
        ship.damageState !== 'sunk' &&
        ship.ai.state !== 'DISABLED' &&
        ship.ai.state !== 'SINKING' &&
        ship.ai.state !== 'DESTROYED';

      // 1. Visual & acoustic effective envelope rings.
      const showVis = alive && p.effectiveVisualRangeM > 5;
      rig.visualRing.setEnabled(showVis);
      if (showVis) {
        rig.visualRing.position.set(sx, VIZ_Y, sz);
        rig.visualRing.scaling.set(p.effectiveVisualRangeM, 1, p.effectiveVisualRangeM);
      }

      const showAc = alive && p.effectiveAcousticRangeM > 5;
      rig.acousticRing.setEnabled(showAc);
      if (showAc) {
        rig.acousticRing.position.set(sx, VIZ_Y + 0.04, sz);
        rig.acousticRing.scaling.set(p.effectiveAcousticRangeM, 1, p.effectiveAcousticRangeM);
      }

      const showSonar = alive && p.effectiveSonarRangeM > 5;
      rig.sonarRing.setEnabled(showSonar);
      if (showSonar) {
        rig.sonarRing.position.set(sx, VIZ_Y + 0.06, sz);
        rig.sonarRing.scaling.set(p.effectiveSonarRangeM, 1, p.effectiveSonarRangeM);
      }

      // 2. Uncertain contact datum, uncertainty radius ring & sightline ray.
      const selTarget = ship.targeting?.selectedTarget ?? null;
      const datum = selTarget?.aimPositionM ?? p.estimatedDatumM;
      const uncR = selTarget?.uncertaintyRadiusM ?? p.uncertaintyRadiusM;
      const showDatum = alive && datum !== null && uncR > 1;
      rig.uncertaintyRing.setEnabled(showDatum);
      rig.datumCross.setEnabled(showDatum);
      rig.sightRay.setEnabled(showDatum);
      if (showDatum && datum) {
        const col = LEVEL_COLORS[p.level];
        rig.uncertaintyRing.color = col;
        rig.uncertaintyRing.position.set(datum.x, VIZ_Y + 0.08, datum.z);
        rig.uncertaintyRing.scaling.set(uncR, 1, uncR);

        rig.datumCross.color = col;
        rig.datumCross.position.set(datum.x, VIZ_Y + 0.1, datum.z);
        const crossSize = Math.min(24, Math.max(8, uncR * 0.18));
        rig.datumCross.scaling.set(crossSize, 1, crossSize);

        const dx = datum.x - sx;
        const dz = datum.z - sz;
        const dist = Math.hypot(dx, dz);
        rig.sightRay.color = col;
        rig.sightRay.position.set(sx, VIZ_Y + 0.12, sz);
        rig.sightRay.rotation.y = Math.atan2(dx, dz);
        rig.sightRay.scaling.set(1, 1, Math.max(1, dist));
      }

      // 2b. Live artillery 1-sigma dispersion ellipse around fire-control aim point.
      const bat = artillery?.find((b) => b.shipId === ship.id);
      const showDisp = alive && bat?.engaged && bat.targetM !== null && bat.accuracy !== null;
      rig.dispersionRing.setEnabled(Boolean(showDisp));
      if (showDisp && bat?.targetM && bat.accuracy) {
        const dx = bat.targetM.x - sx;
        const dz = bat.targetM.z - sz;
        rig.dispersionRing.position.set(bat.targetM.x, VIZ_Y + 0.14, bat.targetM.z);
        rig.dispersionRing.rotation.y = Math.atan2(dx, dz);
        rig.dispersionRing.scaling.set(
          Math.max(2, bat.accuracy.sigmaLateralM),
          1,
          Math.max(2, bat.accuracy.sigmaRangeApproxM),
        );
      }

      // 3. Active SEARCHING leg target ring.
      const search = ship.ai.state === 'SEARCHING' ? ship.ai.search : undefined;
      const searchWp = search?.waypoints[search.legIndex];
      const showSearch = alive && searchWp !== undefined;
      rig.searchMarker.setEnabled(showSearch);
      if (showSearch && searchWp) {
        rig.searchMarker.position.set(searchWp.x, VIZ_Y + 0.06, searchWp.z);
        rig.searchMarker.scaling.set(36, 1, 36);
      }
    }

    for (const [id, rig] of this.#rigs) {
      if (!this.#seen.has(id)) {
        disposeRig(rig);
        this.#rigs.delete(id);
      }
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#subHullBox.dispose();
    this.#subTowerBox.dispose();
    for (const rig of this.#rigs.values()) disposeRig(rig);
    this.#rigs.clear();
  }
}

function createUnitCircle(name: string, scene: Scene, color: Color3): LinesMesh {
  const pts: Vector3[] = [];
  for (let i = 0; i <= RING_SEGMENTS; i++) {
    const a = (i / RING_SEGMENTS) * Math.PI * 2;
    pts.push(new Vector3(Math.sin(a), 0, Math.cos(a)));
  }
  const mesh = CreateLines(name, { points: pts }, scene);
  mesh.color = color;
  mesh.isPickable = false;
  mesh.renderingGroupId = 1;
  mesh.setEnabled(false);
  return mesh;
}

function createUnitCross(name: string, scene: Scene): LinesMesh {
  const mesh = CreateLines(
    name,
    {
      points: [
        new Vector3(-1, 0, 0),
        new Vector3(1, 0, 0),
        new Vector3(0, 0, 0),
        new Vector3(0, 0, -1),
        new Vector3(0, 0, 1),
      ],
    },
    scene,
  );
  mesh.isPickable = false;
  mesh.renderingGroupId = 1;
  mesh.setEnabled(false);
  return mesh;
}

function createUnitRay(name: string, scene: Scene): LinesMesh {
  const mesh = CreateLines(name, { points: [new Vector3(0, 0, 0), new Vector3(0, 0, 1)] }, scene);
  mesh.isPickable = false;
  mesh.renderingGroupId = 1;
  mesh.setEnabled(false);
  return mesh;
}

function createUnitWireBox(name: string, scene: Scene, color: Color3): LinesMesh {
  const h = 0.5;
  const pts = [
    new Vector3(-h, -h, -h),
    new Vector3(h, -h, -h),
    new Vector3(h, -h, h),
    new Vector3(-h, -h, h),
    new Vector3(-h, -h, -h),
    new Vector3(-h, h, -h),
    new Vector3(h, h, -h),
    new Vector3(h, -h, -h),
    new Vector3(h, h, -h),
    new Vector3(h, h, h),
    new Vector3(h, -h, h),
    new Vector3(h, h, h),
    new Vector3(-h, h, h),
    new Vector3(-h, -h, h),
    new Vector3(-h, h, h),
    new Vector3(-h, h, -h),
  ];
  const mesh = CreateLines(name, { points: pts }, scene);
  mesh.color = color;
  mesh.isPickable = false;
  mesh.renderingGroupId = 1;
  mesh.setEnabled(false);
  return mesh;
}

function placeWireBox(
  mesh: LinesMesh,
  ox: number,
  oy: number,
  oz: number,
  sinH: number,
  cosH: number,
  headingRad: number,
  box: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number },
  color: Color3,
): void {
  const cx = (box.minX + box.maxX) * 0.5;
  const cy = (box.minY + box.maxY) * 0.5;
  const cz = (box.minZ + box.maxZ) * 0.5;
  mesh.setEnabled(true);
  mesh.color = color;
  mesh.position.set(ox + cx * cosH + cz * sinH, oy + cy, oz - cx * sinH + cz * cosH);
  mesh.rotation.y = headingRad;
  mesh.scaling.set(box.maxX - box.minX, box.maxY - box.minY, box.maxZ - box.minZ);
}

function createRig(scene: Scene, id: string): VesselVizRig {
  return {
    visualRing: createUnitCircle(`percViz_vis_${id}`, scene, VISUAL_RING_COLOR),
    acousticRing: createUnitCircle(`percViz_ac_${id}`, scene, ACOUSTIC_RING_COLOR),
    sonarRing: createUnitCircle(`percViz_sonar_${id}`, scene, SONAR_RING_COLOR),
    uncertaintyRing: createUnitCircle(`percViz_unc_${id}`, scene, LEVEL_COLORS.SUSPICIOUS),
    dispersionRing: createUnitCircle(`percViz_disp_${id}`, scene, DISPERSION_RING_COLOR),
    datumCross: createUnitCross(`percViz_cross_${id}`, scene),
    sightRay: createUnitRay(`percViz_ray_${id}`, scene),
    searchMarker: createUnitCircle(`percViz_search_${id}`, scene, SEARCH_RING_COLOR),
  };
}

function setRigEnabled(rig: VesselVizRig, enabled: boolean): void {
  rig.visualRing.setEnabled(enabled);
  rig.acousticRing.setEnabled(enabled);
  rig.sonarRing.setEnabled(enabled);
  rig.uncertaintyRing.setEnabled(enabled);
  rig.dispersionRing.setEnabled(enabled);
  rig.datumCross.setEnabled(enabled);
  rig.sightRay.setEnabled(enabled);
  rig.searchMarker.setEnabled(enabled);
}

function disposeRig(rig: VesselVizRig): void {
  rig.visualRing.dispose();
  rig.acousticRing.dispose();
  rig.sonarRing.dispose();
  rig.uncertaintyRing.dispose();
  rig.dispersionRing.dispose();
  rig.datumCross.dispose();
  rig.sightRay.dispose();
  rig.searchMarker.dispose();
}
