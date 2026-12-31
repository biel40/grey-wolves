import { resolveArtilleryClassProfile } from '../../core/navalArtilleryProfiles.ts';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateDisc } from '@babylonjs/core/Meshes/Builders/discBuilder';
import type { Geometry } from '@babylonjs/core/Meshes/geometry';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { DEFAULT_FLAK_CONFIG, type ArtilleryMountState } from '../../simulation/artilleryMount.ts';
import { DEG_TO_RAD, clamp, shortestHeadingDeltaDeg } from '../../simulation/math.ts';
import { depthToWorldY, type InterpolatedPose } from '../coordinates.ts';
import {
  DEFAULT_DIVE_VISUAL_CONFIG,
  hullSubmergenceM,
  waveCoupling,
  wakeFactor,
  type DiveVisualConfig,
} from '../diveVisuals.ts';
import type { LightingConfig } from '../lighting.ts';
import { DECK_GUN_RECOIL_PROFILE, recoilOffsetM } from '../naval/artilleryFxConfig.ts';
import type { QualityProfile } from '../quality.ts';
import { tubeBoreRadialScale } from '../torpedoKinematics.ts';
import { attachUnderwaterOptics, type OceanOpticsUniforms } from '../underwaterOpticsPlugin.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import { splashBandM } from './hullWetnessPlugin.ts';
import { swatchUv } from './atlas.ts';
import {
  deckGunBreechOpen,
  flakBoltTravel,
  flakMagazineOut,
  GUN_ANIMATION,
} from './gunAnimation.ts';
import { GunCasings } from './gunCasings.ts';
import {
  DECK_GUN_GUNNER_EYE_LOCAL,
  DECK_GUN_MUZZLE_Z,
  DECK_GUN_SIGHT_EYE_LOCAL,
  PERISCOPE_TRAVEL_M,
} from './fittingsGeometry.ts';
import { box, cylinder, lathe, MeshBuilder, type MeshData } from './meshBuilder.ts';
import {
  DEFAULT_PROPELLER_VISUAL,
  advancePropellerAngle,
  propellerAheadSpin,
  propellerBlurOpacity,
} from './propellerMotion.ts';
import {
  DEFAULT_TORPEDO_TUBE_ANIM_CONFIG,
  bowShutterSlideProfile,
  bowShutterUnseatProfile,
  type TorpedoTubeSnapshot,
} from './torpedoTubeStateMachine.ts';
import { towerNavLightPositions } from './towerGeometry.ts';
import {
  BOW_TORPEDO_DOORS,
  BOW_TORPEDO_ROWS,
  KEEL_Y,
  PROPELLERS,
  smoothstep,
  STERN_TORPEDO_SHUTTER,
  STERN_TORPEDO_SHUTTER_TRAVEL_RAD,
  torpedoShutterAngle,
} from './typeVIIC.ts';
import {
  createHullImpactVisualOffset,
  HullImpactResponse,
  type HullImpactVisualOffset,
} from './hullImpactResponse.ts';
import type { PackBoatId } from '../../simulation/packConfig.ts';
import { UboatMaterials, type LiveryPaint } from './uboatMaterials.ts';
import { buildUboatModel, type ModelMesh } from './uboatModel.ts';

/** Wave sampling arm lengths along the hull (m) for realistic buoyancy pitch and roll. */
const BUOYANCY_HALF_LENGTH_M = 25;
/** Full plane deflection (normalized 1) in radians; matches the planes' hull clearance. */
const MAX_PLANE_RAD = 0.4;

/**
 * Playable Type VIIC (U 96, 4th patrol, Apr–May 1941) rendered in Babylon.js.
 * Owns four distance-switched LODs, pivoted animated fittings (propellers, rudders,
 * hydroplanes, periscopes, guns), progressive PBR textures, wave floating and wetness.
 */
export class Uboat {
  /** Root mesh named 'submarine' (target for CameraRig and scene tests). */
  readonly mesh: Mesh;
  /**
   * Visual-only hull sub-root parented to `mesh`. Carries damped steel impact shudder and
   * heavy-mass micro-oscillations without ever touching simulation navigation or diving poses.
   */
  readonly visualRoot: TransformNode;
  readonly #scene: Scene;
  readonly #materials: UboatMaterials;
  readonly #lodRoots: TransformNode[] = [];
  readonly #lodDistances: number[] = [];
  readonly #parts = new Map<string, TransformNode>();
  readonly #lod1Parts = new Map<string, TransformNode>();
  readonly #partRestY = new Map<string, number>();
  readonly #partRestPos = new Map<
    string,
    { readonly x: number; readonly y: number; readonly z: number }
  >();
  readonly #lod1RestPos = new Map<
    string,
    { readonly x: number; readonly y: number; readonly z: number }
  >();
  readonly #casings: GunCasings | null;
  readonly #paint: PBRMaterial;
  /** Set on allied boats, which borrow geometry and textures from the player's. */
  readonly #livery: LiveryPaint | null;
  #flakShots = -1;
  #deckGunShots = -1;
  #deckCasePending = false;
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #muzzleStarboard: TransformNode;
  readonly #muzzlePort: TransformNode;
  readonly #muzzleLowerStarboard: TransformNode;
  readonly #muzzleLowerPort: TransformNode;
  readonly #muzzleStern: TransformNode;
  readonly #loadedNoseMeshes: Mesh[] = [];
  readonly #warheadBrassMat: PBRMaterial;
  readonly #bowSoundAnchor: TransformNode;
  readonly #waves: readonly WaveComponent[];
  readonly #visual: DiveVisualConfig;
  /** Shared blur-disc material and the two discs (LOD0 screws only). */
  readonly #blurMat: StandardMaterial;
  readonly #blurDiscs: Mesh[] = [];
  readonly #impactResponse = new HullImpactResponse();
  readonly #impactOffset: HullImpactVisualOffset = createHullImpactVisualOffset();

  #profile: QualityProfile;
  #activeLod = -1;
  #heaveM = 0;
  #pitchRad = 0;
  #rollRad = 0;
  #propAngleRad = 0;
  #wetness = 0.25;
  #surfaceFactor = 1;
  #implosionDeform = 0;
  #impactSettled = true;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    isHeadless: boolean,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    visual: DiveVisualConfig = DEFAULT_DIVE_VISUAL_CONFIG,
    optics?: OceanOpticsUniforms,
    ally?: { readonly id: PackBoatId; readonly host: Uboat },
  ) {
    this.#scene = scene;
    this.#profile = profile;
    this.#waves = waves;
    this.#visual = visual;
    this.#materials = ally
      ? ally.host.#materials
      : new UboatMaterials(scene, profile, isHeadless, optics);
    this.#livery = ally ? this.#materials.liveryPaint(ally.id) : null;
    this.#paint = this.#livery?.material ?? this.#materials.paint;
    const prefixOf = (name: string): string => (ally ? `${ally.id}_${name}` : name);

    const root = new Mesh(prefixOf('submarine'), scene);
    root.isPickable = false;
    root.rotationQuaternion = null;
    this.mesh = root;

    const visualRoot = new TransformNode('uboatVisualRoot', scene);
    visualRoot.parent = root;
    visualRoot.rotationQuaternion = null;
    this.visualRoot = visualRoot;

    // Model-aligned torpedo launch attachment nodes (Tubes I-IV bow, Tube V stern).
    this.#muzzleStarboard = new TransformNode('uboat_torpedoMuzzleStarboard', scene);
    this.#muzzleStarboard.parent = root;
    this.#muzzleStarboard.position.set(
      BOW_TORPEDO_DOORS.muzzleLateralM,
      -BOW_TORPEDO_DOORS.muzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.muzzleForwardM,
    );
    this.#muzzlePort = new TransformNode('uboat_torpedoMuzzlePort', scene);
    this.#muzzlePort.parent = root;
    this.#muzzlePort.position.set(
      -BOW_TORPEDO_DOORS.muzzleLateralM,
      -BOW_TORPEDO_DOORS.muzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.muzzleForwardM,
    );
    this.#muzzleLowerStarboard = new TransformNode('uboat_torpedoMuzzleLowerStarboard', scene);
    this.#muzzleLowerStarboard.parent = root;
    this.#muzzleLowerStarboard.position.set(
      BOW_TORPEDO_DOORS.lowerMuzzleLateralM,
      -BOW_TORPEDO_DOORS.lowerMuzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.lowerMuzzleForwardM,
    );
    this.#muzzleLowerPort = new TransformNode('uboat_torpedoMuzzleLowerPort', scene);
    this.#muzzleLowerPort.parent = root;
    this.#muzzleLowerPort.position.set(
      -BOW_TORPEDO_DOORS.lowerMuzzleLateralM,
      -BOW_TORPEDO_DOORS.lowerMuzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.lowerMuzzleForwardM,
    );
    this.#muzzleStern = new TransformNode('uboat_torpedoMuzzleStern', scene);
    this.#muzzleStern.parent = root;
    this.#muzzleStern.position.set(0, STERN_TORPEDO_SHUTTER.y, STERN_TORPEDO_SHUTTER.z);

    if (ally) this.#warheadBrassMat = ally.host.#warheadBrassMat;
    else {
      this.#warheadBrassMat = new PBRMaterial('uboat_torpedoWarheadBrassMat', scene);
      this.#warheadBrassMat.albedoColor = new Color3(0.72, 0.54, 0.28);
      this.#warheadBrassMat.metallic = 0.92;
      this.#warheadBrassMat.roughness = 0.28;
      this.#warheadBrassMat.maxSimultaneousLights = 2;
      attachUnderwaterOptics(this.#warheadBrassMat, optics);
    }

    this.#buildLoadedWarheadNoses();

    this.#bowSoundAnchor = new TransformNode('uboat_bowSoundAnchor', scene);
    this.#bowSoundAnchor.parent = root;
    this.#bowSoundAnchor.position.set(0, -2.0, 29.3);

    const model = buildUboatModel();
    for (let i = 0; i < model.lods.length; i++) {
      const lod = model.lods[i];
      if (!lod) continue;
      const lodRoot = new TransformNode(prefixOf(`uboatLod${i}`), scene);
      lodRoot.parent = visualRoot;
      for (const partMesh of lod.meshes) {
        this.#buildBabylonMesh(prefixOf(`uboatLod${i}_${partMesh.material}`), partMesh, lodRoot);
      }
      this.#lodRoots.push(lodRoot);
      this.#lodDistances.push(lod.maxDistanceM);

      const parts = i === 0 ? this.#parts : this.#lod1Parts;
      const prefix = prefixOf(i === 0 ? 'uboat' : 'uboatLod1');
      const pivotsByName = new Map<string, { x: number; y: number; z: number }>();
      for (const part of lod.animated) {
        pivotsByName.set(part.name, part.pivot);
      }
      for (const part of lod.animated) {
        const node = new TransformNode(`${prefix}_${part.name}`, scene);
        node.rotationQuaternion = null;
        const parentNode = part.parent ? parts.get(part.parent) : undefined;
        const parentPivot = part.parent ? pivotsByName.get(part.parent) : undefined;
        if (parentNode && parentPivot) {
          node.parent = parentNode;
          node.position.set(
            part.pivot.x - parentPivot.x,
            part.pivot.y - parentPivot.y,
            part.pivot.z - parentPivot.z,
          );
        } else {
          node.parent = lodRoot;
          node.position.set(part.pivot.x, part.pivot.y, part.pivot.z);
        }
        node.rotation.x = part.restRotationX;
        node.rotation.y = part.restRotationY;
        for (const pm of part.meshes) {
          this.#buildBabylonMesh(`${prefix}_${part.name}_${pm.material}`, pm, node);
        }
        parts.set(part.name, node);
        const restMap = i === 0 ? this.#partRestPos : this.#lod1RestPos;
        restMap.set(part.name, { x: node.position.x, y: node.position.y, z: node.position.z });
        if (i === 0) this.#partRestY.set(part.name, node.position.y);
      }

      if (i === 0 && !ally) this.#buildNavLights(lodRoot);
    }

    this.#casings = ally ? null : new GunCasings(scene, this.#lodRoots[0]!);
    this.#blurMat = this.#buildPropellerBlur(optics);

    this.applyLighting(lighting);
    this.#setActiveLod(0);
  }

  /** Current active LOD index (0 = closest, 3 = farthest). */
  get activeLod(): number {
    return this.#activeLod;
  }

  /** Surface wake / bow foam strength: 1 surfaced, fading to 0 as casing and tower go under. */
  get surfaceFactor(): number {
    return this.#surfaceFactor;
  }

  /** Current surface wetness factor in [0, 1]. */
  get wetness(): number {
    return this.#wetness;
  }

  /** Injects a visual-only damped structural shock impulse into the hull and fittings. */
  applyImpactImpulse(
    intensity: number,
    localX = 0,
    localY = 0.5,
    localZ = 0,
    underwater = false,
  ): void {
    this.#impactResponse.applyImpulse(intensity, localX, localY, localZ, underwater);
  }

  /** Clears active visual structural vibrations immediately (dev reset). */
  resetImpactResponse(): void {
    this.#impactResponse.reset();
    this.visualRoot.position.set(0, 0, 0);
    this.visualRoot.rotation.set(0, 0, 0);
  }

  /** Current visual-only hull impact offset (diagnostics & tests). */
  get impactVisualOffset(): Readonly<HullImpactVisualOffset> {
    return this.#impactOffset;
  }

  /** Applies fast catastrophic pressure-hull collapse deformation in [0, 1] (0 = intact). */
  setImplosionDeformation(progress: number): void {
    const p = clamp(progress, 0, 1);
    if (Math.abs(p - this.#implosionDeform) < 1e-4) return;
    this.#implosionDeform = p;
    // Rapid inward crush of pressure hull beam & height with slight longitudinal buckling.
    const crush = p * p * (3 - 2 * p);
    const sx = 1 - crush * 0.34;
    const sy = 1 - crush * 0.28;
    const sz = 1 - crush * 0.08;
    for (let i = 0; i < this.#lodRoots.length; i++) {
      const root = this.#lodRoots[i];
      if (!root) continue;
      root.scaling.set(sx, sy, sz);
      root.rotation.z = crush * 0.16;
      root.rotation.x = crush * 0.09;
    }
    if (p > 0.01) {
      for (let i = 0; i < this.#navLightMeshes.length; i++) {
        this.#navLightMeshes[i]?.setEnabled(false);
      }
    }
  }

  /** Copies the model-aligned bow or stern torpedo tube world position into `out` (allocation-free). */
  getTorpedoMuzzleWorldPosition(
    tube: 1 | 2 | 3 | 4 | 5 | 'starboard' | 'port' | 'stern',
    out: Vector3,
  ): Vector3 {
    const node = this.#muzzleNodeFor(tube);
    this.mesh.computeWorldMatrix(true);
    node.computeWorldMatrix(true);
    out.copyFrom(node.getAbsolutePosition());
    return out;
  }

  /** Copies the world-space muzzle origin and unit firing direction into `outPos` and `outDir`. */
  getTorpedoMuzzleWorldPose(
    tube: 1 | 2 | 3 | 4 | 5 | 'starboard' | 'port' | 'stern',
    outPos: Vector3,
    outDir: Vector3,
  ): void {
    const node = this.#muzzleNodeFor(tube);
    const world = this.mesh.computeWorldMatrix(true);
    node.computeWorldMatrix(true);
    outPos.copyFrom(node.getAbsolutePosition());
    const dirZ = tube === 5 || tube === 'stern' ? -1 : 1;
    Vector3.TransformNormalFromFloatsToRef(0, 0, dirZ, world, outDir);
    outDir.normalize();
  }

  /** Copies the submarine's 3D world-space center into `out` (allocation-free). */
  getCenterWorldPosition(out: Vector3): Vector3 {
    out.copyFrom(this.mesh.position);
    return out;
  }

  /** Copies the bow torpedo compartment world position into `out` (allocation-free). */
  getBowWorldPosition(out: Vector3): Vector3 {
    this.mesh.computeWorldMatrix(true);
    this.#bowSoundAnchor.computeWorldMatrix(true);
    out.copyFrom(this.#bowSoundAnchor.getAbsolutePosition());
    return out;
  }

  /**
   * Poses the articulated 8.8 cm SK C/35 deck gun (traverse, elevation, hydraulic barrel recoil
   * and watertight muzzle tampion) from the simulation mount state. Allocation-free.
   */
  applyDeckGun(
    mount: ArtilleryMountState | undefined,
    timeS: number,
    prevMount?: ArtilleryMountState,
    alpha = 1,
  ): void {
    if (!mount) return;
    const a = clamp(alpha, 0, 1);
    const azDeg =
      prevMount !== undefined
        ? prevMount.azimuthDeg + (mount.azimuthDeg - prevMount.azimuthDeg) * a
        : mount.azimuthDeg;
    const elDeg =
      prevMount !== undefined
        ? prevMount.elevationDeg + (mount.elevationDeg - prevMount.elevationDeg) * a
        : mount.elevationDeg;
    const azRad = azDeg * DEG_TO_RAD;
    const elRad = elDeg * DEG_TO_RAD;
    const recoilM =
      mount.lastFiredAtS !== null
        ? recoilOffsetM(timeS - mount.lastFiredAtS, DECK_GUN_RECOIL_PROFILE)
        : 0;
    const showTampion = mount.deployProgress < 0.35;
    const ageS = mount.lastFiredAtS !== null ? timeS - mount.lastFiredAtS : Infinity;
    const breechM = deckGunBreechOpen(ageS, mount.reloadProgress) * GUN_ANIMATION.breechTravelM;
    if (mount.shotsFired !== this.#deckGunShots) {
      this.#deckCasePending = this.#deckGunShots >= 0 && mount.shotsFired > this.#deckGunShots;
      this.#deckGunShots = mount.shotsFired;
    }
    if (this.#deckCasePending && ageS >= GUN_ANIMATION.deckCaseEjectS) {
      this.#deckCasePending = false;
      const trav = this.#partRestPos.get('deckGunTraverse');
      const elev = this.#partRestPos.get('deckGunElevation');
      if (trav && elev) {
        this.#casings?.eject('deckGun', trav.x, trav.y + elev.y, trav.z, azRad, elRad, timeS);
      }
    }

    for (const [parts, rests] of [
      [this.#parts, this.#partRestPos],
      [this.#lod1Parts, this.#lod1RestPos],
    ] as const) {
      const trav = parts.get('deckGunTraverse');
      if (trav) trav.rotation.y = azRad;
      const elev = parts.get('deckGunElevation');
      if (elev) elev.rotation.x = -elRad;
      const rec = parts.get('deckGunRecoil');
      const recRest = rests.get('deckGunRecoil');
      if (rec && recRest) {
        rec.position.set(recRest.x, recRest.y, recRest.z - recoilM);
      }
      const breech = parts.get('deckGunBreech');
      if (breech) breech.position.x = breechM;
      const tamp = parts.get('deckGunTampion');
      if (tamp) tamp.setEnabled(showTampion);
    }
  }

  applyFlak(
    mount: ArtilleryMountState | undefined,
    prev: ArtilleryMountState | undefined,
    alpha: number,
    timeS: number,
  ) {
    if (!mount) return;
    const from = prev ?? mount;
    const az =
      (DEFAULT_FLAK_CONFIG.restFacingDeg +
        from.azimuthDeg +
        shortestHeadingDeltaDeg(from.azimuthDeg, mount.azimuthDeg) * alpha) *
      DEG_TO_RAD;
    const el = (from.elevationDeg + (mount.elevationDeg - from.elevationDeg) * alpha) * DEG_TO_RAD;
    const profile = resolveArtilleryClassProfile('uboatDeckGun', 20).recoil;
    const recoil =
      mount.lastFiredAtS === null ? 0 : recoilOffsetM(timeS - mount.lastFiredAtS, profile);
    const magazineSize = DEFAULT_FLAK_CONFIG.magazine.size;
    const changing =
      mount.state === 'RELOADING' && mount.shotsFired > 0 && mount.shotsFired % magazineSize === 0;
    const change = changing
      ? from.state === 'RELOADING'
        ? from.reloadProgress + (mount.reloadProgress - from.reloadProgress) * alpha
        : mount.reloadProgress
      : 1;
    const magazineOut = flakMagazineOut(change);
    const boltM = Math.max(recoil / profile.recoilM, flakBoltTravel(change));
    if (mount.shotsFired !== this.#flakShots) {
      const trav = this.#partRestPos.get('flakTraverse');
      if (this.#flakShots >= 0 && mount.shotsFired > this.#flakShots && trav) {
        this.#casings?.eject(
          'flak',
          trav.x,
          trav.y + DEFAULT_FLAK_CONFIG.trunnionHeightM,
          trav.z,
          az,
          el,
          timeS,
        );
      }
      this.#flakShots = mount.shotsFired;
    }
    this.#casings?.update(timeS);
    for (let i = 0; i < 2; i++) {
      const parts = i ? this.#lod1Parts : this.#parts;
      const trav = parts.get('flakTraverse'),
        elev = parts.get('flakElevation');
      if (trav) trav.rotation.y = az;
      if (elev) elev.rotation.x = -el;
      const barrel = parts.get('flakRecoil');
      if (barrel) barrel.position.z = -recoil;
      const bolt = parts.get('flakBolt');
      if (bolt) bolt.position.z = -boltM * GUN_ANIMATION.boltTravelM;
      const magazine = parts.get('flakMagazine');
      if (magazine) {
        magazine.position.x = -magazineOut * GUN_ANIMATION.magazineSideM;
        magazine.position.y = -magazineOut * magazineOut * GUN_ANIMATION.magazineDropM;
        magazine.rotation.z = magazineOut * GUN_ANIMATION.magazineTiltRad;
      }
    }
  }

  /**
   * Copies the 8.8 cm deck gun's exact world muzzle tip position and unit bore axis into
   * `outPos` and `outDir` (follows submarine heave/pitch/roll + traverse + elevation + recoil).
   */
  getDeckGunMuzzleWorld(outPos: Vector3, outDir: Vector3, flak = false): boolean {
    const rec = flak
      ? this.#parts.get('flakRecoil')
      : (this.#parts.get('deckGunRecoil') ?? this.#parts.get('deckGunElevation'));
    if (!rec) return false;
    this.mesh.computeWorldMatrix(true);
    const world = rec.computeWorldMatrix(true);
    Vector3.TransformCoordinatesFromFloatsToRef(
      0,
      flak ? DEFAULT_FLAK_CONFIG.boreHeightM : 0,
      flak ? DEFAULT_FLAK_CONFIG.barrelLengthM : DECK_GUN_MUZZLE_Z,
      world,
      outPos,
    );
    Vector3.TransformNormalFromFloatsToRef(0, 0, 1, world, outDir);
    outDir.normalize();
    return true;
  }

  /**
   * Copies the gunner or optical-sight eye position (riding the articulated gun and submarine
   * wave motion), the ordered laying direction, the hull up axis and the barrel's actual bore
   * axis. The camera looks along the order so the view answers the mouse at once while the
   * barrel slews to follow at its finite rate. Allocation-free.
   */
  getDeckGunCameraPose(
    optical: boolean,
    orderedAzimuthDeg: number,
    orderedElevationDeg: number,
    outPos: Vector3,
    outForward: Vector3,
    outUp: Vector3,
    outBore: Vector3,
    flak = false,
  ): boolean {
    const trav = this.#parts.get(flak ? 'flakTraverse' : 'deckGunTraverse');
    const elev = this.#parts.get(flak ? 'flakElevation' : 'deckGunElevation');
    if (!trav || !elev) return false;
    this.mesh.computeWorldMatrix(true);
    const travWorld = trav.computeWorldMatrix(true);
    const elevWorld = elev.computeWorldMatrix(true);
    const eye = optical ? DECK_GUN_SIGHT_EYE_LOCAL : DECK_GUN_GUNNER_EYE_LOCAL;
    Vector3.TransformCoordinatesFromFloatsToRef(
      flak ? 0.08 : eye.x,
      flak ? 0.23 : eye.y,
      flak ? -0.72 : eye.z,
      optical || flak ? elevWorld : travWorld,
      outPos,
    );
    // Ordered bore in the traverse pivot's unrotated (hull) frame, same convention as `applyDeckGun`.
    const az = (orderedAzimuthDeg + (flak ? DEFAULT_FLAK_CONFIG.restFacingDeg : 0)) * DEG_TO_RAD;
    const el = orderedElevationDeg * DEG_TO_RAD;
    const hull = trav.parent ? trav.parent.getWorldMatrix() : this.mesh.getWorldMatrix();
    Vector3.TransformNormalFromFloatsToRef(
      Math.sin(az) * Math.cos(el),
      Math.sin(el),
      Math.cos(az) * Math.cos(el),
      hull,
      outForward,
    );
    outForward.normalize();
    Vector3.TransformNormalFromFloatsToRef(0, 1, 0, hull, outUp);
    outUp.normalize();
    Vector3.TransformNormalFromFloatsToRef(0, 0, 1, elevWorld, outBore);
    outBore.normalize();
    return true;
  }

  #muzzleNodeFor(tube: 1 | 2 | 3 | 4 | 5 | 'starboard' | 'port' | 'stern'): TransformNode {
    if (tube === 1 || tube === 'starboard') return this.#muzzleStarboard;
    if (tube === 2 || tube === 'port') return this.#muzzlePort;
    if (tube === 3) return this.#muzzleLowerStarboard;
    if (tube === 4) return this.#muzzleLowerPort;
    return this.#muzzleStern;
  }

  setQuality(profile: QualityProfile, isHeadless: boolean): void {
    this.#profile = profile;
    if (!this.#livery) this.#materials.setQuality(profile, isHeadless);
  }

  applyLighting(lighting: LightingConfig): void {
    const navOn = lighting.navLightIntensity > 0.01;
    for (let i = 0; i < this.#navLightMeshes.length; i++) {
      const m = this.#navLightMeshes[i];
      if (m) m.setEnabled(navOn);
    }
    if (navOn) {
      const s = lighting.navLightIntensity;
      this.#navLightMats[0]?.emissiveColor.set(0.15 * s, 0.95 * s, 0.35 * s); // starboard green
      this.#navLightMats[1]?.emissiveColor.set(1.0 * s, 0.16 * s, 0.12 * s); // port red
      this.#navLightMats[2]?.emissiveColor.set(0.95 * s, 0.92 * s, 0.8 * s); // stern white
    }
  }

  /** Places the boat, updates wave floating, LOD, animations and wetness. Allocation-free. */
  update(
    pose: InterpolatedPose,
    timeS: number,
    frameDtS: number,
    cameraPos?: Vector3,
    tubes?: readonly TorpedoTubeSnapshot[],
  ): void {
    const dt = Math.max(0, frameDtS);
    const sinH = Math.sin(pose.headingRad);
    const cosH = Math.cos(pose.headingRad);

    // 1. Surface wave interaction: prefer authoritative simulation seaMotion when available
    //    so submarine hull, deck gun barrel, gunner camera and ballistic muzzles are locked
    //    without ever double-applying waves.
    const vis = this.#visual;
    const submergence = hullSubmergenceM(pose.depthM);
    const coupling = waveCoupling(submergence, vis);
    this.#surfaceFactor = wakeFactor(submergence, vis);

    if (pose.hasSimSeaMotion) {
      this.#heaveM = pose.seaHeaveM;
      this.#pitchRad = pose.seaPitchRad;
      this.#rollRad = pose.seaRollRad;
    } else {
      const maxWavePitch = vis.maxWavePitchDeg * DEG_TO_RAD;
      const maxWaveRoll = vis.maxWaveRollDeg * DEG_TO_RAD;
      const rollArm = vis.waveRollArmM;

      let targetHeave = 0;
      let targetWavePitch = 0;
      let targetWaveRoll = 0;

      if (coupling > 0) {
        const bowX = pose.x + sinH * BUOYANCY_HALF_LENGTH_M;
        const bowZ = pose.z + cosH * BUOYANCY_HALF_LENGTH_M;
        const sternX = pose.x - sinH * BUOYANCY_HALF_LENGTH_M;
        const sternZ = pose.z - cosH * BUOYANCY_HALF_LENGTH_M;
        const stbdX = pose.x + cosH * rollArm;
        const stbdZ = pose.z - sinH * rollArm;
        const portX = pose.x - cosH * rollArm;
        const portZ = pose.z + sinH * rollArm;

        const hBow = sampleWaveHeight(bowX, bowZ, timeS, this.#waves);
        const hStern = sampleWaveHeight(sternX, sternZ, timeS, this.#waves);
        const hStbd = sampleWaveHeight(stbdX, stbdZ, timeS, this.#waves);
        const hPort = sampleWaveHeight(portX, portZ, timeS, this.#waves);

        targetHeave = (hBow + hStern + hStbd + hPort) * 0.25 * coupling;
        targetWavePitch =
          clamp(
            Math.atan2(hStern - hBow, BUOYANCY_HALF_LENGTH_M * 2),
            -maxWavePitch,
            maxWavePitch,
          ) * coupling;
        targetWaveRoll =
          clamp(Math.atan2(hStbd - hPort, rollArm * 2), -maxWaveRoll, maxWaveRoll) * coupling;
      }

      const heaveBlend = dt > 0 ? 1 - Math.exp(-dt * vis.waveHeaveResponsePerS) : 1;
      const rotBlend = dt > 0 ? 1 - Math.exp(-dt * vis.waveAttitudeResponsePerS) : 1;
      this.#heaveM += (targetHeave - this.#heaveM) * heaveBlend;
      this.#pitchRad += (targetWavePitch - this.#pitchRad) * rotBlend;
      this.#rollRad += (targetWaveRoll - this.#rollRad) * rotBlend;
    }

    // Model origin y = 0 is the design waterline; the simulation tracks the keel (KEEL_Y).
    this.mesh.position.set(pose.x, depthToWorldY(pose.depthM) - KEEL_Y + this.#heaveM, pose.z);
    this.mesh.rotation.set(
      pose.pitchRad + this.#pitchRad,
      pose.headingRad,
      pose.rollRad + this.#rollRad,
    );

    // Visual-only damped hull impact shudder & heavy-mass oscillation (never alters navigation pose).
    if (this.#impactResponse.active || !this.#impactSettled) {
      const imp = this.#impactResponse.update(dt, this.#impactOffset);
      this.visualRoot.position.set(imp.offsetX, imp.offsetY, imp.offsetZ);
      this.visualRoot.rotation.set(imp.pitchRad, 0, imp.rollRad);
      this.#impactSettled = !this.#impactResponse.active;
    }

    if (cameraPos) {
      const dx = cameraPos.x - this.mesh.position.x;
      const dy = cameraPos.y - this.mesh.position.y;
      const dz = cameraPos.z - this.mesh.position.z;
      const dist = Math.hypot(dx, dy, dz) / Math.max(0.1, this.#profile.lodDistanceScale);
      let lodIndex = this.#lodDistances.length - 1;
      for (let i = 0; i < this.#lodDistances.length; i++) {
        if (dist <= (this.#lodDistances[i] ?? Number.POSITIVE_INFINITY)) {
          lodIndex = i;
          break;
        }
      }
      this.#setActiveLod(lodIndex);
    }

    // 3. Animate fittings at close range and keep the outer shutters moving at LOD1.
    if (this.#activeLod === 0) {
      this.#animateFittings(pose, dt);
    }
    if (this.#activeLod <= 1) {
      this.#animateTorpedoShutters(pose.torpedoDoorProgress, tubes);
    }
    this.#updateLoadedWarheads(tubes);

    // 4. Hull wetness (soaking when submerged, drying gradually after surfacing, spray at speed).
    const sprayWet = coupling * clamp(0.18 + Math.abs(pose.speedMps) * 0.045, 0.18, 0.55);
    const targetWet = submergence > 2.2 ? 1.0 : sprayWet;
    const wetRate = targetWet > this.#wetness ? 1.8 : 0.055;
    if (dt > 0) {
      this.#wetness += (targetWet - this.#wetness) * (1 - Math.exp(-dt * wetRate));
    }
    // Waterline film: soaked below the local waves and through a speed-dependent splash band.
    const seaY = sampleWaveHeight(pose.x, pose.z, timeS, this.#waves);
    const band = splashBandM(pose.speedMps);
    if (this.#livery) this.#livery.wet.wet.set(clamp(this.#wetness, 0, 1), seaY, band, timeS);
    else this.#materials.updateSurface(this.#wetness, seaY, band, timeS);
  }

  dispose(): void {
    this.#blurMat.dispose();
    if (this.#livery) {
      // Shared geometry, textures and paint outlive this hull.
      this.mesh.dispose(false, false);
      return;
    }
    this.#casings?.dispose();
    this.#warheadBrassMat.dispose();
    this.#materials.dispose();
  }

  #animateFittings(pose: InterpolatedPose, dt: number): void {
    // Twin outward-turning screws from the simulated shaft revolutions (never from speed).
    const cfg = DEFAULT_PROPELLER_VISUAL;
    this.#propAngleRad = advancePropellerAngle(this.#propAngleRad, pose.shaftRpm, dt, cfg);
    const propStbd = this.#parts.get('propellerStarboard');
    const propPort = this.#parts.get('propellerPort');
    if (propStbd) propStbd.rotation.z = propellerAheadSpin('starboard') * this.#propAngleRad;
    if (propPort) propPort.rotation.z = propellerAheadSpin('port') * this.#propAngleRad;
    const blur = this.#profile.id === 'low' ? 0 : propellerBlurOpacity(pose.shaftRpm, dt, cfg);
    if (this.#blurMat) this.#blurMat.alpha = blur;
    for (const disc of this.#blurDiscs) disc.isVisible = blur > 0.005;

    // Twin rudders on their stocks at the simulated rudder angle (+ = starboard: trailing
    // edge to +X, which is a negative Babylon yaw for an edge aft of the stock).
    const rudStbd = this.#parts.get('rudderStarboard');
    const rudPort = this.#parts.get('rudderPort');
    if (rudStbd) rudStbd.rotation.y = -pose.rudderAngleRad;
    if (rudPort) rudPort.rotation.y = -pose.rudderAngleRad;

    // Bow and stern planes at their simulated deflections (dive: bow leading edge down,
    // stern leading edge up) plus tiny localized mechanical rattle after an impact.
    const rattle = this.#impactOffset.componentRattle;
    const bowPlanes = this.#parts.get('bowPlanes');
    const sternPlanes = this.#parts.get('sternPlanes');
    if (bowPlanes) {
      bowPlanes.rotation.x = clamp(pose.bowPlaneAngle, -1, 1) * MAX_PLANE_RAD + rattle * 0.012;
    }
    if (sternPlanes) {
      sternPlanes.rotation.x = -clamp(pose.sternPlaneAngle, -1, 1) * MAX_PLANE_RAD - rattle * 0.01;
    }

    // Periscopes follow the manual simulation extension smoothly (with subtle mast whip on hit).
    const scopeFactor = smoothstep(0, 1, pose.periscopeExtension);
    const attackScope = this.#parts.get('attackPeriscope');
    const skyScope = this.#parts.get('skyPeriscope');
    if (attackScope) {
      attackScope.position.y =
        (this.#partRestY.get('attackPeriscope') ?? 0) + scopeFactor * PERISCOPE_TRAVEL_M.attack;
      attackScope.rotation.z = rattle * 0.008;
    }
    if (skyScope) {
      skyScope.position.y =
        (this.#partRestY.get('skyPeriscope') ?? 0) + scopeFactor * PERISCOPE_TRAVEL_M.sky;
      skyScope.rotation.z = -rattle * 0.0065;
    }
  }

  /**
   * Translucent bronze disc on each screw's plane: the localized rotational blur at high
   * revolutions (the hull is never blurred). Opacity is set per frame from the shaft rpm.
   */
  #buildPropellerBlur(optics: OceanOpticsUniforms | undefined): StandardMaterial {
    const mat = new StandardMaterial('uboat_propellerBlur', this.#scene);
    // Matches the tarnished propellerBronze swatch so the blur never brightens the screws.
    mat.diffuseColor.set(0.34, 0.27, 0.18);
    mat.specularColor.set(0.08, 0.07, 0.05);
    mat.backFaceCulling = false;
    mat.alpha = 0;
    attachUnderwaterOptics(mat, optics);
    for (const name of ['propellerStarboard', 'propellerPort']) {
      const node = this.#parts.get(name);
      if (!node) continue;
      const disc = CreateDisc(
        `uboat__blur`,
        { radius: PROPELLERS.radius * 0.97, tessellation: 40, sideOrientation: Mesh.DOUBLESIDE },
        this.#scene,
      );
      disc.parent = node;
      disc.position.z = -0.03;
      disc.material = mat;
      disc.isPickable = false;
      disc.isVisible = false;
      this.#blurDiscs.push(disc);
    }
    return mat;
  }

  #animateTorpedoShutters(progress: number, tubes?: readonly TorpedoTubeSnapshot[]): void {
    const isLod0 = this.#activeLod === 0;
    const parts = isLod0 ? this.#parts : this.#lod1Parts;
    const restPositions = isLod0 ? this.#partRestPos : this.#lod1RestPos;
    const clearance = DEFAULT_TORPEDO_TUBE_ANIM_CONFIG.bowOutwardClearanceM;

    const placeBowShutter = (
      name: string,
      sideSign: 1 | -1,
      rowIdx: 0 | 1,
      unseatFrac: number,
      slideFrac: number,
      cantRad: number,
    ): void => {
      const node = parts.get(name);
      const rest = restPositions.get(name);
      const row = BOW_TORPEDO_ROWS[rowIdx]!;
      if (!node || !rest) return;
      node.position.x = rest.x + sideSign * (unseatFrac * clearance + slideFrac * row.retractDxM);
      node.position.y = rest.y;
      node.position.z = rest.z + slideFrac * row.retractDzM;
      node.rotation.y = sideSign * cantRad;
    };

    if (tubes && tubes.length >= 5) {
      // Independent per-tube hull-hugging retraction (bow I-IV) + restrained circular swing (stern V).
      const t1 = tubes[0]!;
      const t2 = tubes[1]!;
      const t3 = tubes[2]!;
      const t4 = tubes[3]!;
      const t5 = tubes[4]!;
      const row0 = BOW_TORPEDO_ROWS[0]!;
      const row1 = BOW_TORPEDO_ROWS[1]!;

      placeBowShutter(
        row0.names.starboard,
        1,
        0,
        t1.outerUnseatFraction,
        t1.outerSlideFraction,
        t1.outerShutterAngleRad,
      );
      placeBowShutter(
        row0.names.port,
        -1,
        0,
        t2.outerUnseatFraction,
        t2.outerSlideFraction,
        t2.outerShutterAngleRad,
      );
      placeBowShutter(
        row1.names.starboard,
        1,
        1,
        t3.outerUnseatFraction,
        t3.outerSlideFraction,
        t3.outerShutterAngleRad,
      );
      placeBowShutter(
        row1.names.port,
        -1,
        1,
        t4.outerUnseatFraction,
        t4.outerSlideFraction,
        t4.outerShutterAngleRad,
      );

      const stern = parts.get(STERN_TORPEDO_SHUTTER.name);
      if (stern) stern.rotation.y = t5.outerShutterAngleRad;

      if (isLod0) {
        // Recessed top-hinged circular inner muzzle doors pivot upward strictly inside the bay.
        const setPitch = (name: string, pitchRad: number): void => {
          const node = parts.get(name);
          if (node) node.rotation.x = -pitchRad;
        };
        setPitch(row0.innerNames.starboard, t1.innerDoorAngleRad);
        setPitch(row0.innerNames.port, t2.innerDoorAngleRad);
        setPitch(row1.innerNames.starboard, t3.innerDoorAngleRad);
        setPitch(row1.innerNames.port, t4.innerDoorAngleRad);
      }
      return;
    }

    const unseat = bowShutterUnseatProfile(progress);
    const slide = bowShutterSlideProfile(progress, false);
    for (let row = 0; row < BOW_TORPEDO_ROWS.length; row++) {
      const { names } = BOW_TORPEDO_ROWS[row]!;
      const rIdx = row as 0 | 1;
      placeBowShutter(
        names.starboard,
        1,
        rIdx,
        unseat,
        slide,
        torpedoShutterAngle(progress, names.starboard),
      );
      placeBowShutter(
        names.port,
        -1,
        rIdx,
        unseat,
        slide,
        torpedoShutterAngle(progress, names.port),
      );
    }
    const stern = parts.get(STERN_TORPEDO_SHUTTER.name);
    if (stern) {
      stern.rotation.y = torpedoShutterAngle(
        progress,
        STERN_TORPEDO_SHUTTER.name,
        STERN_TORPEDO_SHUTTER_TRAVEL_RAD,
      );
    }
  }

  #updateLoadedWarheads(tubes?: readonly TorpedoTubeSnapshot[]): void {
    const showLod = this.#activeLod === 0;
    for (let i = 0; i < this.#loadedNoseMeshes.length; i++) {
      const mesh = this.#loadedNoseMeshes[i];
      if (!mesh) continue;
      const t = tubes?.[i];
      const revealed =
        i === 4 ? (t?.outerShutterFraction ?? 0) > 0.12 : (t?.innerDoorFraction ?? 0) > 0.06;
      const visible =
        showLod &&
        t !== undefined &&
        t.loaded &&
        t.state !== 'CLOSED' &&
        t.state !== 'FIRING' &&
        revealed;
      mesh.setEnabled(visible);
    }
  }

  #buildLoadedWarheadNoses(): void {
    const noseData = getLoadedWarheadGeometry();
    const specs: ReadonlyArray<{
      readonly node: TransformNode;
      readonly scale: number;
      readonly dirZ: 1 | -1;
    }> = [
      { node: this.#muzzleStarboard, scale: tubeBoreRadialScale(1), dirZ: 1 },
      { node: this.#muzzlePort, scale: tubeBoreRadialScale(2), dirZ: 1 },
      { node: this.#muzzleLowerStarboard, scale: tubeBoreRadialScale(3), dirZ: 1 },
      { node: this.#muzzleLowerPort, scale: tubeBoreRadialScale(4), dirZ: 1 },
      { node: this.#muzzleStern, scale: tubeBoreRadialScale(5), dirZ: -1 },
    ];
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      // Named without 'uboat' prefix so raycasts inspecting the bore liner hit uboatLod0_palette.
      // Seated so the warhead pistol tip sits at -0.03 m inside the bore (exact handoff to
      // TorpedoRenderer's recessOffsetM = 3.73 m, and cleanly behind the closed inner muzzle door).
      const mesh = new Mesh(`torpedoTubeLoaded_${i + 1}`, this.#scene);
      applyMeshData(mesh, noseData);
      mesh.material = this.#warheadBrassMat;
      mesh.parent = spec.node;
      mesh.position.set(0, 0, -spec.dirZ * 3.73);
      mesh.rotation.y = spec.dirZ === -1 ? Math.PI : 0;
      mesh.scaling.set(spec.scale, spec.scale, 1);
      mesh.isPickable = false;
      mesh.setEnabled(false);
      this.#loadedNoseMeshes.push(mesh);
    }
  }

  #setActiveLod(index: number): void {
    if (index === this.#activeLod) return;
    this.#activeLod = index;
    for (let i = 0; i < this.#lodRoots.length; i++) {
      this.#lodRoots[i]?.setEnabled(i === index);
    }
  }

  #buildBabylonMesh(name: string, modelMesh: ModelMesh, parent: TransformNode): Mesh {
    const mesh = new Mesh(name, this.#scene);
    shareMeshData(mesh, modelMesh);
    mesh.material =
      modelMesh.material === 'paint' ? this.#paint : this.#materials.bySlot[modelMesh.material];
    mesh.parent = parent;
    mesh.isPickable = false;
    mesh.receiveShadows = false;
    return mesh;
  }

  #buildNavLights(parent: TransformNode): void {
    const specs = towerNavLightPositions();
    for (const s of specs) {
      const m = CreateBox(s.name, { width: 0.09, height: 0.11, depth: 0.09 }, this.#scene);
      m.position.set(s.x, s.y, s.z);
      m.parent = parent;
      m.isPickable = false;
      const mat = new StandardMaterial(`${s.name}_mat`, this.#scene);
      mat.disableLighting = true;
      mat.diffuseColor = Color3.Black();
      mat.specularColor = Color3.Black();
      mat.emissiveColor = Color3.Black();
      m.material = mat;
      this.#navLightMats.push(mat);
      this.#navLightMeshes.push(m);
    }
  }
}

let cachedLoadedWarhead: MeshData | null = null;

function getLoadedWarheadGeometry(): MeshData {
  if (cachedLoadedWarhead) return cachedLoadedWarhead;
  // Exact same longitudinal ogive & contact pistol coordinates as TorpedoRenderer's moving
  // warhead mesh (+2.24..+3.70 m) so the launch handoff is millimeter-seamless with zero pop.
  const b = new MeshBuilder();
  const noseFirst = lathe(
    b,
    [
      [0.266, 2.24],
      [0.261, 2.86],
      [0.226, 3.24],
      [0.145, 3.49],
      [0.055, 3.59],
      [0, 3.61],
    ],
    16,
  );
  b.place({ rx: Math.PI / 2 }, noseFirst);
  const pistol = cylinder(b, 0.038, 3.54, 3.7, 10);
  b.place({ rx: Math.PI / 2 }, pistol);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const whisker = box(b, 0.012, 0.095, 0.012);
    b.place({ y: 0.04, rx: 0.45 }, whisker);
    b.place({ rz: a, z: 3.64 }, whisker);
  }
  const bronzeUv = swatchUv('bronze');
  b.mapUvs(() => bronzeUv, 0);
  cachedLoadedWarhead = b.toMeshData();
  return cachedLoadedWarhead;
}

const sharedGeometry = new WeakMap<Scene, Map<ModelMesh, Geometry>>();

/** Every Type VIIC in a scene draws the same vertex buffers. */
function shareMeshData(mesh: Mesh, modelMesh: ModelMesh): void {
  const scene = mesh.getScene();
  let known = sharedGeometry.get(scene);
  if (!known) sharedGeometry.set(scene, (known = new Map()));
  const geometry = known.get(modelMesh);
  if (geometry && !geometry.isDisposed()) {
    geometry.applyToMesh(mesh);
    return;
  }
  applyMeshData(mesh, modelMesh.data);
  if (mesh.geometry) known.set(modelMesh, mesh.geometry);
}

function applyMeshData(mesh: Mesh, data: MeshData): void {
  const vd = new VertexData();
  vd.positions = data.positions;
  vd.normals = data.normals;
  vd.uvs = data.uvs;
  vd.colors = data.colors;
  vd.indices = data.indices;
  vd.applyToMesh(mesh, false);
}
