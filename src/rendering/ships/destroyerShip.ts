import '@babylonjs/core/Meshes/instancedMesh';
import { convoyLoad } from './convoyLod.ts';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import {
  resolveArtilleryClassProfile,
  resolveArtilleryRecoilM,
} from '../../core/navalArtilleryProfiles.ts';
import type { ShipDamageZone } from '../../simulation/artilleryImpacts.ts';
import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import type { ShipArtilleryState } from '../../simulation/navalArtillery.ts';
import {
  componentStatus,
  deriveStructuralMetrics,
  sectionIndexAt,
  type HullBreachSite,
  type ShipStructureState,
  type StructuralMetrics,
} from '../../simulation/structuralDamage.ts';
import type { NavalShipState, ShipClass, ShipDamageState } from '../../simulation/types.ts';
import { getVesselClassConfig } from '../../simulation/vesselClasses.ts';
import { HullSinkingView, type HullBodyPose } from '../naval/hullSinkingDynamics.ts';
import type { HullMotionState } from '../../simulation/hullSinkingDynamics.ts';
import { NAVAL_FX_CONFIG, visualDestructionTierOf } from '../naval/navalFxConfig.ts';
import type {
  DestroyerCollisionTarget,
  VesselCameraCollisionTarget,
} from '../cameraCollision/targetTypes.ts';
import type { LightingConfig } from '../lighting.ts';
import type { NavalEffects, ShipEffectsEmitter } from '../naval/navalEffects.ts';
import type { ShipClassProfile, SinkingVariant } from '../naval/shipProfiles.ts';
import {
  SinkingController,
  hashSeed,
  pivotRootOffset,
  type SinkingInput,
  type SinkingPhase,
} from '../naval/sinkingController.ts';
import type { Ocean } from '../ocean.ts';
import type { QualityProfile } from '../quality.ts';
import { attachUnderwaterOptics } from '../underwaterOpticsPlugin.ts';
import type { MeshData } from '../uboat/meshBuilder.ts';
import { SurfaceWake, type WakePose } from '../wake.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import { getDestroyerArchetype, type DestroyerVisualArchetype } from './destroyerArchetypes.ts';
import {
  DESTROYER_MATERIAL_SLOTS,
  destroyerFunnelMouth,
  type DestroyerLodData,
  type DestroyerMaterialSlot,
} from './destroyerGeometry.ts';
import {
  damageDestroyerLod,
  geometryDamageSeverity,
  type DestroyerGeometryDamage,
  type GeometryDamageSeverity,
} from './destroyerDamageGeometry.ts';
import { buildBreachEmberCluster } from './hullFracture.ts';
import type { NavalEntityView, PreviewDamage } from './merchantShip.ts';
import { G_PENNANTS } from './destroyerConstruction.ts';
import { hullPaintStrip } from './destroyerTextures.ts';
import type { MerchantTextureLayer } from './merchantTextures.ts';
import { ScorchWaterline } from './scorchWaterline.ts';
import type { ShipDebrisPool } from './shipDebris.ts';
import {
  createInteriorMaterial,
  ShipInteriorView,
  type InteriorPlacement,
} from './shipInteriorView.ts';
import { buildShipInterior, exposedCompartments, type InteriorOpening } from './shipInteriors.ts';

const MAX_WAVE_PITCH_RAD = 0.055;
const MAX_WAVE_ROLL_RAD = 0.11;
const FRAGMENT_WAVE_BLEND_S = 2;
const WAVE_COUPLING_DEPTH_M = 5;
const MAX_IMPACT_SCARS = 6;
const MAX_RUDDER_RAD = 0.56;
const BORE_AXIS = new Vector3(0, 0, 1);
const EMBER_DURATION_S = 18;
const DEBRIS_LOD_SCALE = [1, 0.65, 0.35] as const;

const PREVIEW_DAMAGE: Readonly<Record<ShipDamageState, readonly [number, number]>> = {
  intact: [0, 0],
  damaged: [8.5, 1.2],
  heavilyDamaged: [13.5, 2.1],
  sunk: [13.5, 2.1],
};

/** Shared GPU PBR materials for one destroyer archetype in one Babylon Scene. */
export class DestroyerMaterialSet {
  readonly bySlot: Readonly<Record<DestroyerMaterialSlot, PBRMaterial>>;
  readonly scorchMaterial: StandardMaterial;
  readonly emberMaterial: StandardMaterial;
  /** Exposed compartments, machinery and passages (shared by every ship of this class). */
  readonly interiorMaterial: PBRMaterial;
  readonly #textures: RawTexture[] = [];
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    isHeadless: boolean,
    ocean: Ocean,
    archetype: DestroyerVisualArchetype = getDestroyerArchetype('gClassDestroyer'),
  ) {
    const texSize = isHeadless ? 64 : profile.id === 'low' ? 512 : 1024;
    const bundle = archetype.getTextures(texSize);
    const pfx = archetype.materialPrefix;

    const hullDetailTex = this.#makeTex(
      `${pfx}HullDetailMap`,
      bundle.detail.data,
      bundle.detail.size,
      scene,
      false,
      Texture.WRAP_ADDRESSMODE,
      profile,
    );
    hullDetailTex.uScale = 16;
    hullDetailTex.vScale = archetype.shipClass === 'gClassDestroyer' ? 8 * G_PENNANTS.length : 8;

    const panelDetailTex = this.#makeTex(
      `${pfx}PanelDetailMap`,
      bundle.detail.data,
      bundle.detail.size,
      scene,
      false,
      Texture.WRAP_ADDRESSMODE,
      profile,
    );
    panelDetailTex.uScale = 5;
    panelDetailTex.vScale = 5;

    const hull = this.#createSlotMaterial(`${pfx}HullMat`, scene, bundle.hull, false, profile);
    const superstructure = this.#createSlotMaterial(
      `${pfx}SuperMat`,
      scene,
      bundle.superstructure,
      true,
      profile,
    );
    const deck = this.#createSlotMaterial(`${pfx}DeckMat`, scene, bundle.deck, true, profile);
    const palette = this.#createSlotMaterial(
      `${pfx}PaletteMat`,
      scene,
      bundle.palette,
      false,
      profile,
    );
    const damage = this.#createSlotMaterial(`${pfx}DamageMat`, scene, bundle.damage, true, profile);
    damage.environmentIntensity = 0.55;

    this.#attachDetail(hull, hullDetailTex, 0.22, 0.32, 0.22);
    this.#attachDetail(superstructure, panelDetailTex, 0.2, 0.26, 0.18);
    this.#attachDetail(deck, panelDetailTex, 0.2, 0.28, 0.2);

    for (const mat of [hull, deck]) {
      mat.clearCoat.indexOfRefraction = 1.33;
      mat.clearCoat.roughness = 0.15;
      mat.clearCoat.intensity = 0.09;
    }

    this.bySlot = { hull, superstructure, deck, palette, damage };
    for (const mat of Object.values(this.bySlot)) {
      attachUnderwaterOptics(mat, ocean.optics);
    }

    const scorchTex = this.#makeTex(
      `${pfx}ScorchTex`,
      bundle.scorch.data,
      bundle.scorch.size,
      scene,
      true,
      Texture.CLAMP_ADDRESSMODE,
      profile,
    );
    scorchTex.hasAlpha = true;

    const scorch = new StandardMaterial(`${pfx}ScorchMat`, scene);
    scorch.diffuseTexture = scorchTex;
    scorch.useAlphaFromDiffuseTexture = true;
    scorch.diffuseColor = Color3.White();
    scorch.specularColor = Color3.Black();
    scorch.emissiveColor = new Color3(0.015, 0.01, 0.008);
    scorch.disableDepthWrite = true;
    scorch.zOffset = -2;
    const waterline = new ScorchWaterline(scorch, ocean);
    waterline.enable();
    attachUnderwaterOptics(scorch, ocean.optics);
    this.scorchMaterial = scorch;

    const ember = new StandardMaterial(`${pfx}EmberMat`, scene);
    ember.disableLighting = true;
    ember.diffuseColor = Color3.Black();
    ember.specularColor = Color3.Black();
    ember.emissiveColor = new Color3(0.95, 0.34, 0.06);
    attachUnderwaterOptics(ember, ocean.optics);
    this.emberMaterial = ember;
    this.interiorMaterial = createInteriorMaterial(
      `${pfx}InteriorMat`,
      scene,
      panelDetailTex,
      ocean.optics,
    );

    this.setQuality(profile);
  }

  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    for (const tex of this.#textures) {
      tex.anisotropicFilteringLevel = profile.anisotropy;
    }
    for (const slot of ['hull', 'superstructure', 'deck'] as const) {
      this.bySlot[slot].detailMap.isEnabled = profile.detailMap;
    }
    this.bySlot.hull.clearCoat.isEnabled = profile.wetnessClearCoat;
    this.bySlot.deck.clearCoat.isEnabled = profile.wetnessClearCoat;
    this.interiorMaterial.detailMap.isEnabled = profile.detailMap;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const mat of Object.values(this.bySlot)) mat.dispose(false, false);
    this.scorchMaterial.dispose(false, false);
    this.emberMaterial.dispose(false, false);
    this.interiorMaterial.dispose(false, false);
    for (const tex of this.#textures) tex.dispose();
    this.#textures.length = 0;
  }

  #attachDetail(
    mat: PBRMaterial,
    tex: RawTexture,
    diffuse: number,
    bump: number,
    rough: number,
  ): void {
    mat.detailMap.texture = tex;
    mat.detailMap.diffuseBlendLevel = diffuse;
    mat.detailMap.bumpLevel = bump;
    mat.detailMap.roughnessBlendLevel = rough;
  }

  #createSlotMaterial(
    name: string,
    scene: Scene,
    layer: MerchantTextureLayer,
    wrap: boolean,
    profile: QualityProfile,
  ): PBRMaterial {
    const mat = new PBRMaterial(name, scene);
    mat.albedoColor = Color3.White();
    mat.metallic = 1;
    mat.roughness = 1;
    mat.useAmbientOcclusionFromMetallicTextureRed = true;
    mat.useRoughnessFromMetallicTextureGreen = true;
    mat.useMetallnessFromMetallicTextureBlue = true;
    mat.useRoughnessFromMetallicTextureAlpha = false;
    mat.ambientTextureStrength = 0.85;
    mat.environmentIntensity = 0.85;
    // Sky, sun, explosion flash, persistent ship-fire light and 2 artillery muzzle flash lights.
    mat.maxSimultaneousLights = 6;

    const addr = wrap ? Texture.WRAP_ADDRESSMODE : Texture.CLAMP_ADDRESSMODE;
    const albedo = this.#makeTex(
      `${name}_alb`,
      layer.albedo,
      layer.size,
      scene,
      true,
      addr,
      profile,
    );
    const orm = this.#makeTex(`${name}_orm`, layer.orm, layer.size, scene, false, addr, profile);
    mat.albedoTexture = albedo;
    mat.metallicTexture = orm;
    if (layer.normal) {
      const normal = this.#makeTex(
        `${name}_nrm`,
        layer.normal,
        layer.size,
        scene,
        false,
        addr,
        profile,
      );
      normal.level = 0.72;
      mat.bumpTexture = normal;
    }
    return mat;
  }

  #makeTex(
    name: string,
    data: Uint8Array,
    size: number,
    scene: Scene,
    gammaSpace: boolean,
    addressMode: number,
    profile: QualityProfile,
  ): RawTexture {
    const tex = RawTexture.CreateRGBATexture(
      data,
      size,
      size,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    tex.name = name;
    tex.gammaSpace = gammaSpace;
    tex.wrapU = addressMode;
    tex.wrapV = addressMode;
    tex.anisotropicFilteringLevel = profile.anisotropy;
    this.#textures.push(tex);
    return tex;
  }
}

interface ImpactBreachSlot {
  readonly root: TransformNode;
  readonly cavity: Mesh;
  readonly scorch: Mesh;
  readonly ember: Mesh;
  active: boolean;
  ageS: number;
  sectionIndex: number;
}

/** Trainable gun mount nodes: training (yaw) -> elevation (pitch) -> per-barrel recoil & muzzle. */
interface GunNodes {
  readonly id: string;
  readonly caliberMm: number | undefined;
  readonly facingRad: number;
  readonly train: TransformNode;
  readonly elevation: TransformNode;
  readonly recoils: readonly TransformNode[];
  readonly muzzles: readonly TransformNode[];
  lastBarrel: number;
}

/**
 * Data-driven rendered fleet destroyer (supports G-class, Tribal-class and future warship archetypes).
 * Combines 3 distance-switched LODs, spinning twin propellers, steering rudder,
 * dynamic wave-conforming bow foam & stern wake, shared ocean wave buoyancy,
 * outward turn heel, jagged torpedo breaches and full `SinkingController` / `HullSinkingView` integration.
 */
export class DestroyerShip implements NavalEntityView {
  readonly id: string;
  readonly shipClass: ShipClass;
  readonly root: Mesh;
  readonly #scene: Scene;
  readonly #archetype: DestroyerVisualArchetype;
  readonly #materials: DestroyerMaterialSet;
  readonly #paintOffsetV: number;
  readonly #naval: NavalEffects | null;
  readonly #debris: ShipDebrisPool | null;
  readonly #waves: readonly WaveComponent[];
  readonly #emitter: ShipEffectsEmitter | null;
  readonly #wake: SurfaceWake;
  readonly #lodRoots: TransformNode[] = [];
  readonly #lodMeshes = new WeakMap<
    TransformNode,
    Map<DestroyerMaterialSlot, { mesh: Mesh; data: MeshData }>
  >();
  readonly #geometrySites: (readonly HullBreachSite[] | undefined)[] = [];
  readonly #geometrySeverity: (GeometryDamageSeverity | undefined)[] = [];
  #geometryJoint = -1;
  readonly #animatedNodes = new Map<'propellerStbd' | 'propellerPort' | 'rudder', TransformNode>();
  readonly #guns: GunNodes[] = [];
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #baseSoot: number;
  readonly #breaches: ImpactBreachSlot[] = [];
  /** Hull bodies under the root: [whole ship / aft half, fore half after a girder failure]. */
  readonly #bodies: readonly [TransformNode, TransformNode];
  readonly #collisionTarget: DestroyerCollisionTarget;
  /** Section-driven sinking & breakup (null for classes without a structural layout). */
  readonly #dynamics: HullSinkingView | null;
  /** Split LOD roots once broken: index lod * 2 + half (0 aft, 1 fore). */
  readonly #splitRoots: TransformNode[] = [];
  readonly #bodyMatrix = new Matrix();
  readonly #funnelZ: number[] = [];
  readonly #funnelSection: number[] = [];
  /** Structural component of each gun mount (aligned with #guns), null when unmapped. */
  readonly #gunComponents: ({ section: number; component: number } | null)[] = [];
  readonly #maxSpeedMps: number;
  /** Dev markers at the funnel smoke emitters (created on first use). */
  readonly #funnelMarkers: Mesh[] = [];
  #funnelMarkerMat: StandardMaterial | null = null;
  readonly #offset = { x: 0, y: 0, z: 0 };
  readonly #tmpVec = new Vector3();
  readonly #wakePose: { x: number; z: number; headingRad: number; speedMps: number } = {
    x: 0,
    z: 0,
    headingRad: 0,
    speedMps: 0,
  };
  readonly #input: {
    damage: ShipDamageState;
    listDeg: number;
    sinkM: number;
    founderRemainingS: number | undefined;
  } = { damage: 'intact', listDeg: 0, sinkM: 0, founderRemainingS: undefined };

  #profile: ShipClassProfile;
  #quality: QualityProfile;
  #controller: SinkingController;
  #seedSalt = 0;
  #forcedVariant: SinkingVariant | undefined;
  #preview: PreviewDamage = null;
  #previewSide = 1;
  #timeScale = 1;
  #activeLod = -1;
  #navLightsLit = false;
  #scarCount = 0;
  #heaveM = 0;
  #pitchRad = 0;
  #rollRad = 0;
  #velX = 0;
  #velZ = 0;
  #propAngleRad = 0;
  #anchored = false;
  #anchorX = 0;
  #anchorZ = 0;
  #disposed = false;
  /** Damage effects follow the sectional structure (not the legacy impact points). */
  #structured = false;
  #structure: ShipStructureState | undefined;
  #metricsOf: ShipStructureState | null = null;
  #metrics: StructuralMetrics | null = null;
  #seenBreaks = 0;
  readonly #interior: ShipInteriorView;
  readonly #interiorOpenings: InteriorOpening[] = [];
  readonly #exposure: boolean[] = [];
  #foamFade = 0;
  #breachSplashCooldownS = 0;
  #damageState: ShipDamageState = 'intact';
  /** Delayed after-blast of a torpedo hit: tearing steel (and boiler steam), model space. */
  readonly #afterBlast = { inS: -1, x: 0, y: 0, z: 0, steam: false };

  constructor(
    scene: Scene,
    state: NavalShipState,
    materials: DestroyerMaterialSet,
    quality: QualityProfile,
    lighting: LightingConfig,
    naval: NavalEffects | null,
    profile: ShipClassProfile,
    meshName = `destroyer_${state.id}`,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    debris: ShipDebrisPool | null = null,
  ) {
    this.id = state.id;
    this.shipClass = state.shipClass;
    this.#scene = scene;
    const archetype = getDestroyerArchetype(state.shipClass);
    this.#archetype = archetype;
    this.#materials = materials;
    this.#paintOffsetV = hullPaintStrip(state) / G_PENNANTS.length;
    this.#quality = quality;
    this.#naval = naval;
    this.#debris = debris;
    this.#waves = waves;
    this.#profile = profile;
    const seed = hashSeed(state.id, state.spawnGeneration ?? 0);
    this.#controller = new SinkingController(profile, seed);
    const cls = getVesselClassConfig(state.shipClass);
    this.#maxSpeedMps = cls.navigation.maxSpeedMps;
    this.#dynamics = cls.structure ? new HullSinkingView(cls.structure) : null;
    this.#emitter = naval ? naval.createShipEmitter(profile) : null;
    const mouths = archetype.funnels.map((f) => {
      const m = destroyerFunnelMouth(f);
      return [m[0], m[1] + 0.25, m[2]] as const;
    });
    this.#emitter?.setFunnels(mouths, Math.min(...archetype.funnels.map((f) => f.rx)) * 0.8);
    for (const m of mouths) {
      this.#funnelZ.push(m[2]);
      this.#funnelSection.push(cls.structure ? sectionIndexAt(cls.structure, m[2]) : -1);
    }
    this.#wake = new SurfaceWake(scene, quality, lighting, waves, archetype.wakeConfig(state.id));

    const root = new Mesh(meshName, scene);
    root.isPickable = false;
    root.rotationQuaternion = null;
    this.root = root;
    if (state.convoyType === 'flower') root.scaling.y = convoyLoad(state.convoyType, seed).height;
    const aftBody = new TransformNode(`${meshName}_bodyAft`, scene);
    aftBody.rotationQuaternion = null;
    aftBody.parent = root;
    const foreBody = new TransformNode(`${meshName}_bodyFore`, scene);
    foreBody.rotationQuaternion = null;
    foreBody.parent = root;
    foreBody.setEnabled(false);
    this.#bodies = [aftBody, foreBody];
    this.#collisionTarget = {
      kind: 'destroyer',
      aftBody,
      foreBody,
      colliders: archetype.colliders,
      broken: false,
      breakZ: 0,
    };

    this.#buildLods(meshName);
    for (const gun of this.#guns) {
      let found: { section: number; component: number } | null = null;
      const sections = cls.structure?.sections ?? [];
      for (let si = 0; si < sections.length && !found; si++) {
        const ci = sections[si]!.components.findIndex((c) => c.id === `gun${gun.id}`);
        if (ci >= 0) found = { section: si, component: ci };
      }
      this.#gunComponents.push(found);
    }
    this.#baseSoot = lighting.blackout ? 0.64 : 0.06;
    if (!lighting.blackout) this.#buildNavLights();
    this.#buildBreaches();
    // Interiors are built at load (cached per class), never at the first hit.
    this.#interior = new ShipInteriorView(
      scene,
      meshName,
      buildShipInterior(archetype.interiorSpec),
      materials.interiorMaterial,
      this.#interiorPlacement,
    );
    this.applyLighting(lighting);
    this.#setActiveLod(0);
    this.update(state, 0, 0);
  }

  get profile(): ShipClassProfile {
    return this.#profile;
  }

  get phase(): SinkingPhase {
    const dyn = this.#dynamics;
    if (!this.#structured || !dyn) return this.#controller.phase;
    // Structured hulls report the phase of their sectional sinking.
    if (dyn.allSubmerged) return 'SUBMERGED';
    if (
      dyn.broken ||
      ((this.#damageState === 'heavilyDamaged' || this.#damageState === 'sunk') &&
        dyn.sinkRateMps > 0.05)
    ) {
      return 'SINKING';
    }
    if (this.#damageState === 'heavilyDamaged' || this.#damageState === 'sunk') return 'UNSTABLE';
    return this.#damageState === 'damaged' ? 'DAMAGED' : 'AFLOAT';
  }

  /** Section-driven sinking & breakup state (null for classes without a structure). */
  get hullDynamics(): HullSinkingView | null {
    return this.#dynamics;
  }

  get activeLod(): number {
    return this.#activeLod;
  }

  get presentation(): SinkingController {
    return this.#controller;
  }

  getCameraCollisionTarget(): VesselCameraCollisionTarget {
    const dyn = this.#dynamics;
    this.#collisionTarget.broken = Boolean(dyn?.broken && dyn.fore.active);
    this.#collisionTarget.breakZ = dyn?.broken ? dyn.breakZ : 0;
    return this.#collisionTarget;
  }

  applyLighting(lighting: LightingConfig): void {
    if (this.#disposed) return;
    this.#navLightsLit = lighting.navLightIntensity > 0.01;
    const s = lighting.navLightIntensity;
    this.#navLightMats[0]?.emissiveColor.set(0.15 * s, 0.92 * s, 0.32 * s); // starboard green
    this.#navLightMats[1]?.emissiveColor.set(0.98 * s, 0.16 * s, 0.12 * s); // port red
    this.#navLightMats[2]?.emissiveColor.set(0.95 * s, 0.9 * s, 0.74 * s); // foremast white
    this.#navLightMats[3]?.emissiveColor.set(0.9 * s, 0.88 * s, 0.78 * s); // stern white
    this.#wake.applyLighting(lighting);
    this.#syncNavLights();
  }

  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    this.#quality = profile;
    this.#wake.setQuality(profile);
  }

  registerImpact(localX: number, localZ: number, depthM: number, power = 1): void {
    if (this.#disposed) return;
    const pwr = clamp(power, 0.25, 1.5);
    const slot = this.#breaches[this.#scarCount % MAX_IMPACT_SCARS];
    this.#scarCount++;
    const halfLen = this.#archetype.dimensions.halfLengthM;
    const scarZLimit = halfLen - 0.75;
    const tangentLimit = halfLen - 2.25;
    const halfWidth = this.#archetype.sectionProfile.halfWidth;
    const clampedZ = clamp(localZ, -scarZLimit, scarZLimit);
    const side: 1 | -1 = localX >= 0 ? 1 : -1;

    if (slot) {
      const scarY = clamp(-depthM * 0.35 + 0.55, -1.8, 1.9);
      const hullW = halfWidth(clampedZ, scarY);
      const wFore = halfWidth(clamp(clampedZ + 1.5, -tangentLimit, tangentLimit), scarY);
      const wAft = halfWidth(clamp(clampedZ - 1.5, -tangentLimit, tangentLimit), scarY);
      const tangentYaw = Math.atan2(wFore - wAft, 3.0) * side;

      slot.root.parent = this.#bodyAt(clampedZ);
      slot.root.position.set(side * hullW, scarY, clampedZ);
      slot.root.rotation.set(0, (side > 0 ? 0 : Math.PI) - tangentYaw, 0);
      slot.root.setEnabled(true);
      slot.cavity.setEnabled(!this.#structured);
      slot.ember.setEnabled(!this.#structured);
      slot.active = true;
      slot.ageS = 0;
      slot.sectionIndex = this.#dynamics ? sectionIndexAt(this.#dynamics.layout, clampedZ) : -1;
    }

    // Structured ships take their fires & smoke from the damaged sections instead.
    if (!this.#structured) {
      this.#emitter?.addDamagePoint(side * 2.2, this.#profile.hull.deckM + 0.4, clampedZ);
    }
    this.#controller.applyImpact(localX, localZ, pwr);
    this.#previewSide = side;
    if (this.#structured && this.#dynamics) {
      // Rending steel follows the blast; boiler and engine rooms vent steam.
      const sIdx = sectionIndexAt(this.#dynamics.layout, clampedZ);
      const comps = this.#dynamics.layout.sections[sIdx]?.components ?? [];
      const ab = this.#afterBlast;
      ab.inS = 0.7 + 0.5 * pwr;
      ab.x = side * halfWidth(clampedZ, 1.2);
      ab.y = 1.4;
      ab.z = clampedZ;
      ab.steam = comps.some((c) => c.chain === 'steam' || c.chain === 'drive');
    }

    if (this.#debris) {
      const m = this.#bodyAt(clampedZ).getWorldMatrix();
      Vector3.TransformCoordinatesFromFloatsToRef(
        side * halfWidth(clampedZ, 1.8),
        2.0,
        clampedZ,
        m,
        this.#tmpVec,
      );
      const outX = (m.m[0] ?? 1) * side;
      const outZ = (m.m[2] ?? 0) * side;
      const detail = DEBRIS_LOD_SCALE[this.#activeLod] ?? 1;
      const total = Math.round(22 * detail * this.#profile.explosion.scale * pwr);
      const woodTotal = Math.round(total * this.#profile.explosion.woodRatio);
      const crateCount = Math.max(0, Math.round(woodTotal * 0.25));
      const woodCount = Math.max(0, woodTotal - crateCount);
      const steelCount = Math.max(6, total - woodTotal);
      this.#debris.spawnBurst(
        this.#tmpVec.x,
        this.#tmpVec.y,
        this.#tmpVec.z,
        outX,
        outZ,
        woodCount,
        crateCount,
        steelCount,
        1.15 * Math.sqrt(this.#profile.explosion.scale * pwr),
      );
    }
  }

  registerShellImpact(
    localX: number,
    localY: number,
    localZ: number,
    zone: ShipDamageZone,
    fireIgnited: boolean,
    power = 1,
  ): void {
    if (this.#disposed) return;
    const pwr = clamp(power, 0.25, 2.0);
    const scarZLimit = this.#archetype.dimensions.halfLengthM - 0.75;
    const clampedZ = clamp(localZ, -scarZLimit, scarZLimit);
    const side: 1 | -1 = localX >= 0 ? 1 : -1;

    if (
      !this.#structured &&
      (fireIgnited || zone === 'machinery' || zone === 'superstructure' || zone === 'deck')
    ) {
      const smokeY = Math.max(this.#profile.hull.deckM + 0.4, localY + 0.5);
      const beamCap = this.#archetype.dimensions.halfBeamM * 0.9;
      this.#emitter?.addDamagePoint(clamp(localX, -beamCap, beamCap), smokeY, clampedZ);
    }
    this.#controller.applyImpact(localX, clampedZ, pwr * 0.22);
    if (this.#debris) {
      const m = this.#bodyAt(clampedZ).getWorldMatrix();
      Vector3.TransformCoordinatesFromFloatsToRef(localX, localY, clampedZ, m, this.#tmpVec);
      const outX = (m.m[0] ?? 1) * side;
      const outZ = (m.m[2] ?? 0) * side;
      this.#debris.spawnBurst(
        this.#tmpVec.x,
        this.#tmpVec.y,
        this.#tmpVec.z,
        outX,
        outZ,
        0,
        0,
        Math.max(1, Math.round(4 * pwr * (DEBRIS_LOD_SCALE[this.#activeLod] ?? 1))),
        0.72 * Math.sqrt(pwr),
      );
    }
  }

  setPresentation(profile: ShipClassProfile, variant: SinkingVariant | undefined): void {
    this.#profile = profile;
    this.#forcedVariant = variant;
    if (this.#emitter) this.#emitter.profile = profile;
    this.resetPresentation();
  }

  setDebugMarkers(visible: boolean): void {
    if (this.#disposed) return;
    if (visible && this.#funnelMarkers.length === 0 && this.#emitter) {
      const mat = new StandardMaterial(`${this.id}_funnelMarkerMat`, this.#scene);
      mat.disableLighting = true;
      mat.emissiveColor.set(0.1, 1, 0.35);
      mat.wireframe = true;
      this.#funnelMarkerMat = mat;
      for (let i = 0; i < this.#emitter.funnelCount; i++) {
        const z = this.#funnelZ[i] ?? 0;
        const marker = CreateBox(`${this.id}_funnelMarker_${i}`, { size: 1.1 }, this.#scene);
        marker.material = mat;
        marker.isPickable = false;
        marker.parent = this.#bodyAt(z);
        marker.position.set(
          this.#emitter.funnels[i * 3] ?? 0,
          this.#emitter.funnels[i * 3 + 1] ?? 0,
          z,
        );
        this.#funnelMarkers.push(marker);
      }
    }
    for (const marker of this.#funnelMarkers) marker.setEnabled(visible);
  }

  setPreviewDamage(damage: PreviewDamage): void {
    this.#preview = damage;
  }

  setTimeScale(scale: number): void {
    this.#timeScale = clamp(scale, 0.1, 50);
  }

  resetPresentation(): void {
    this.#seedSalt++;
    const seed = hashSeed(this.id, this.#seedSalt);
    this.#controller = new SinkingController(this.#profile, seed, this.#forcedVariant);
    this.#emitter?.resetDamage();
    this.#wake.reset();
    this.#anchored = false;
    this.#resetStructure();
  }

  /** Updates wave buoyancy, turn heel, LODs, props, rudder, wake & sinking pose. Allocation-free. */
  update(
    state: NavalShipState,
    timeS: number,
    dtS: number,
    cameraPos?: Vector3,
    previousMotion?: HullMotionState,
    alpha = 1,
    zoom = 1,
  ): void {
    if (this.#disposed) return;
    const dt = Math.max(0, dtS);
    const scaledDt = dt * this.#timeScale;
    const c = this.#controller;
    c.update(this.#sinkingInput(state), scaledDt);

    // Structured hulls sink and break from their sections; previews & forced variants keep the
    // canned SinkingController pose (dev sandbox comparisons).
    const structure = state.structure;
    if (this.#structure?.hits && structure?.hits === 0) this.resetPresentation();
    this.#structure = structure;
    this.#damageState = state.damageState;
    const dyn =
      this.#dynamics &&
      structure &&
      (state.damageState !== 'sunk' || state.hullMotion !== undefined) &&
      this.#preview === null &&
      this.#forcedVariant === undefined
        ? this.#dynamics
        : null;
    this.#structured = dyn !== null;
    if (dyn && structure) {
      this.#stepDynamics(dyn, state.hullMotion, previousMotion, alpha, timeS);
      this.#syncDamageGeometry(structure, dyn.brokenJoint, dyn.breakZ);
    }
    const metrics = structure ? this.#metricsFor(structure) : null;

    const headingRad = state.headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);

    const sinkMax = dyn ? Math.max(dyn.aft.sinkM, dyn.fore.active ? dyn.fore.sinkM : 0) : 0;
    const submerged = dyn ? dyn.allSubmerged : c.phase === 'SUBMERGED';
    // Mortally hit destroyers lose way smoothly instead of snapping.
    const fatal = dyn
      ? state.damageState === 'heavilyDamaged' || state.damageState === 'sunk' || dyn.broken
      : c.phase === 'UNSTABLE' || c.phase === 'SINKING' || c.phase === 'SUBMERGED';
    if (dyn || !fatal || !this.#anchored) {
      this.#anchorX = state.positionM.x;
      this.#anchorZ = state.positionM.z;
      this.#anchored = !dyn && fatal;
    } else {
      const coast = state.speedMps * c.speedFactor * dt;
      this.#anchorX += sinH * coast;
      this.#anchorZ += cosH * coast;
    }
    const x = this.#anchorX;
    const z = this.#anchorZ;

    // 4-point ocean wave buoyancy tailored to this destroyer archetype's hull dimensions.
    const buoyHalfL = this.#archetype.buoyancyHalfLengthM;
    const buoyHalfB = this.#archetype.buoyancyHalfBeamM;
    const hBow = sampleWaveHeight(x + sinH * buoyHalfL, z + cosH * buoyHalfL, timeS, this.#waves);
    const hStern = sampleWaveHeight(x - sinH * buoyHalfL, z - cosH * buoyHalfL, timeS, this.#waves);
    const hStbd = sampleWaveHeight(x + cosH * buoyHalfB, z - sinH * buoyHalfB, timeS, this.#waves);
    const hPort = sampleWaveHeight(x - cosH * buoyHalfB, z + sinH * buoyHalfB, timeS, this.#waves);

    const targetHeave = (hBow + hStern + hStbd + hPort) * 0.24;
    const targetPitch = clamp(
      Math.atan2(hStern - hBow, buoyHalfL * 2) * 0.85,
      -MAX_WAVE_PITCH_RAD,
      MAX_WAVE_PITCH_RAD,
    );
    const targetRoll = clamp(
      Math.atan2(hStbd - hPort, buoyHalfB * 2) * 0.82,
      -MAX_WAVE_ROLL_RAD,
      MAX_WAVE_ROLL_RAD,
    );

    const heaveBlend = dt > 0 ? 1 - Math.exp(-dt * 2.1) : 1;
    const rotBlend = dt > 0 ? 1 - Math.exp(-dt * 1.75) : 1;
    this.#heaveM += (targetHeave - this.#heaveM) * heaveBlend;
    this.#pitchRad += (targetPitch - this.#pitchRad) * rotBlend;
    this.#rollRad += (targetRoll - this.#rollRad) * rotBlend;

    if (dyn) {
      this.root.position.set(x, 0, z);
      this.root.rotation.set(0, headingRad, 0);
      const turnHeelRad =
        ((state.turnHeelDeg ?? 0) + (state.contactMotion?.rollDeg ?? 0)) * DEG_TO_RAD;
      const alongBody = clamp(
        (state.hullMotion?.secondsSinceBreak ?? 0) / FRAGMENT_WAVE_BLEND_S,
        0,
        1,
      );
      this.#applyBody(
        this.#bodies[0],
        dyn.aft,
        turnHeelRad,
        x,
        z,
        sinH,
        cosH,
        timeS,
        alongBody,
        -dyn.layout.halfLengthM,
        dyn.broken ? dyn.breakZ : dyn.layout.halfLengthM,
      );
      if (dyn.fore.active) {
        this.#applyBody(
          this.#bodies[1],
          dyn.fore,
          turnHeelRad,
          x,
          z,
          sinH,
          cosH,
          timeS,
          alongBody,
          dyn.breakZ,
          dyn.layout.halfLengthM,
        );
      }
    } else {
      // Combine wave motion, simulated outward turn heel, and sinking/shudder attitude.
      const coupling = c.waveCoupling;
      const turnHeelRad =
        ((state.turnHeelDeg ?? 0) + (state.contactMotion?.rollDeg ?? 0)) * DEG_TO_RAD * coupling;
      const pitch =
        (this.#pitchRad + (state.contactMotion?.pitchDeg ?? 0) * DEG_TO_RAD) * coupling +
        c.pitchRad +
        c.vibrationPitchRad;
      const roll = this.#rollRad * coupling - turnHeelRad - c.rollRad - c.vibrationRollRad;
      pivotRootOffset(pitch, headingRad, c.pivotZ, this.#offset);
      this.root.position.set(
        x + this.#offset.x,
        this.#heaveM * coupling - c.sinkM + this.#offset.y + c.vibrationY,
        z + this.#offset.z,
      );
      this.root.rotation.set(pitch, headingRad, roll);
      this.#bodies[0].position.setAll(0);
      this.#bodies[0].rotation.setAll(0);
    }
    this.root.computeWorldMatrix(true);
    this.#bodies[0].computeWorldMatrix(true);
    if (dyn?.fore.active) this.#bodies[1].computeWorldMatrix(true);

    // Distance-based LOD selection (reusing QualityProfile LOD thresholds).
    if (cameraPos) {
      const dist =
        Math.hypot(cameraPos.x - x, cameraPos.y - this.root.position.y, cameraPos.z - z) / zoom;
      const lod0Max = this.#quality.id === 'low' ? 120 : this.#quality.id === 'medium' ? 190 : 250;
      const lod1Max = this.#quality.id === 'low' ? 360 : this.#quality.id === 'medium' ? 520 : 680;
      const desiredLod = dist < lod0Max ? 0 : dist < lod1Max ? 1 : 2;
      if (desiredLod !== this.#activeLod) this.#setActiveLod(desiredLod);
    }

    // Animate twin bronze screws & balanced rudder when afloat/operational.
    const effectiveSpeed = !dyn && fatal ? state.speedMps * c.speedFactor : state.speedMps;
    this.#velX = sinH * effectiveSpeed;
    this.#velZ = cosH * effectiveSpeed;
    if (dt > 0 && effectiveSpeed > 0.05 && !submerged) {
      this.#propAngleRad = (this.#propAngleRad + effectiveSpeed * dt * 2.4) % (Math.PI * 2);
    }
    const propStbd = this.#animatedNodes.get('propellerStbd');
    const propPort = this.#animatedNodes.get('propellerPort');
    if (propStbd) propStbd.rotation.z = this.#propAngleRad;
    if (propPort) propPort.rotation.z = -this.#propAngleRad;

    const rudder = this.#animatedNodes.get('rudder');
    if (rudder) rudder.rotation.y = -(state.rudderAngle ?? 0) * MAX_RUDDER_RAD;

    // Dynamic bow foam & curved stern propeller wake (fades smoothly when sinking).
    const wakePose: WakePose = this.#wakePose;
    this.#wakePose.x = x;
    this.#wakePose.z = z;
    this.#wakePose.headingRad = headingRad;
    this.#wakePose.speedMps = effectiveSpeed;
    const surfaceFactor = dyn
      ? clamp(1 - sinkMax / 3, 0, 1)
      : c.phase === 'SUBMERGED'
        ? 0
        : clamp(1 - c.immersion * 1.45, 0, 1);
    this.#wake.update(wakePose, surfaceFactor, timeS, dt);

    this.#updateBreachEmbers(timeS, scaledDt, submerged);
    this.#updateAfterBlast(scaledDt);

    const e = this.#emitter;
    if (e) {
      e.world.copyFrom(this.#bodies[0].getWorldMatrix());
      if (dyn?.fore.active) e.worldB.copyFrom(this.#bodies[1].getWorldMatrix());
      else e.worldB.copyFrom(e.world);
      e.headingRad = headingRad;
      if (dyn && structure) {
        this.#emitStructureEffects(e, dyn, structure, state, metrics, sinkMax, scaledDt, timeS);
        const centre = dyn.broken ? dyn.breakZ : 0;
        e.foamX = x + sinH * centre;
        e.foamZ = z + cosH * centre;
      } else {
        const artFire = state.artilleryDamage?.fireIntensity ?? 0;
        e.visualTier = visualDestructionTierOf({
          damageState: state.damageState,
          maxFire: Math.max(c.fire, artFire),
          survivalState: state.survivalState,
        });
        e.smoke = Math.min(1, Math.max(c.smoke, artFire * 0.85));
        e.fire = Math.min(1, Math.max(c.fire, artFire * 0.9));
        e.bubbles = c.bubbles;
        e.foam = c.foam;
        e.foamX = x + sinH * c.pivotZ;
        e.foamZ = z + cosH * c.pivotZ;
        e.creaks = c.creakCount;
        e.plunges = c.plungeCount;
      }
      this.#updateFunnels(e, state, metrics, dyn, effectiveSpeed, sinH, cosH, submerged);
    }
    this.#syncNavLights();
  }

  /**
   * Poses the gun mounts from the simulation battery: training, elevation and independent
   * per-barrel hydro-pneumatic recoil along each barrel's local longitudinal bore axis (-Z).
   * Driven by simulated time so pause freezes recoil cleanly. Allocation-free.
   */
  applyArtillery(battery: ShipArtilleryState | undefined, timeS: number): void {
    if (this.#disposed) return;
    const mounts = battery?.mounts;
    for (let i = 0; i < this.#guns.length; i++) {
      const gun = this.#guns[i]!;
      let train = 0;
      let elevation = 0;
      let activeBarrel = 0;
      let mountState: ShipArtilleryState['mounts'][number] | undefined;
      if (mounts) {
        for (let j = 0; j < mounts.length; j++) {
          const m = mounts[j]!;
          if (m.id !== gun.id) continue;
          mountState = m;
          train = m.trainOffsetDeg;
          elevation = m.elevationDeg;
          if (m.shotsFired > 0) activeBarrel = (m.shotsFired - 1) % gun.recoils.length;
          break;
        }
      }
      gun.lastBarrel = activeBarrel;
      // A mount wrecked by structural damage is left slewed and drooping on its ring.
      const comp = this.#gunComponents[i];
      const st = this.#structure;
      const wrecked =
        comp && st
          ? componentStatus(st.sections[comp.section]?.components[comp.component] ?? 1) ===
            'destroyed'
          : false;
      if (wrecked) {
        train = (i % 2 === 0 ? 1 : -1) * 23;
        elevation = -7;
      }
      gun.train.rotation.z = wrecked ? (i % 2 === 0 ? 0.13 : -0.11) : 0;
      gun.train.rotation.y = gun.facingRad + train * DEG_TO_RAD;
      // Babylon's +X rotation dips +Z: negate so positive elevation raises the bore.
      gun.elevation.rotation.x = -elevation * DEG_TO_RAD;

      const recoilProfile = resolveArtilleryClassProfile(this.shipClass, gun.caliberMm).recoil;
      const perBarrel = mountState?.barrelLastFiredAtS;
      for (let bi = 0; bi < gun.recoils.length; bi++) {
        if (wrecked) {
          gun.recoils[bi]!.position.z = 0;
          continue;
        }
        const firedAt =
          perBarrel && bi < perBarrel.length
            ? perBarrel[bi]
            : bi === activeBarrel
              ? (mountState?.lastFiredAtS ?? null)
              : null;
        gun.recoils[bi]!.position.z =
          firedAt !== null && firedAt !== undefined
            ? -resolveArtilleryRecoilM(timeS - firedAt, recoilProfile)
            : 0;
      }
    }
  }

  /**
   * World muzzle point, bore direction and optional ship velocity of a mount/barrel
   * (false if unknown). Allocation-free.
   */
  getMuzzleWorld(
    mountId: string,
    outPos: Vector3,
    outDir: Vector3,
    barrelIndex?: number,
    outVel?: Vector3,
  ): boolean {
    if (this.#disposed) return false;
    for (let i = 0; i < this.#guns.length; i++) {
      const gun = this.#guns[i]!;
      if (gun.id !== mountId) continue;
      const bIdx =
        barrelIndex !== undefined
          ? ((barrelIndex % gun.muzzles.length) + gun.muzzles.length) % gun.muzzles.length
          : gun.lastBarrel % gun.muzzles.length;
      gun.train.computeWorldMatrix(true);
      gun.elevation.computeWorldMatrix(true);
      gun.recoils[bIdx]!.computeWorldMatrix(true);
      const world = gun.muzzles[bIdx]!.computeWorldMatrix(true);
      world.getTranslationToRef(outPos);
      gun.elevation.getDirectionToRef(BORE_AXIS, outDir);
      outDir.normalize();
      if (outVel) outVel.set(this.#velX, 0, this.#velZ);
      return true;
    }
    return false;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#naval && this.#emitter) this.#naval.releaseShipEmitter(this.#emitter);
    this.#wake.dispose();
    this.#funnelMarkerMat?.dispose();
    this.#funnelMarkers.length = 0;
    for (const mat of this.#navLightMats) mat.dispose();
    this.#navLightMats.length = 0;
    this.#navLightMeshes.length = 0;
    this.#lodRoots.length = 0;
    this.#animatedNodes.clear();
    this.#guns.length = 0;
    this.root.dispose(false, false);
  }

  // --- model setup -------------------------------------------------------------------------

  #buildLods(meshName: string): void {
    const body = this.#bodies[0];
    const model = this.#archetype.buildModel();
    for (let i = 0; i < model.lods.length; i++) {
      const lodData = model.lods[i]!;
      const lodNode = new TransformNode(`${meshName}_lod${i}`, this.#scene);
      lodNode.parent = body;
      this.#lodRoots.push(lodNode);

      this.#syncLodMeshes(lodNode, lodData);
    }

    // Only immutable parts are instanced. Plating and deck meshes must remain editable
    // per ship so a breach or fracture cannot change another ship's geometry.
    const sources = new Map<MeshData, Mesh>();
    const fitting = (
      name: string,
      data: MeshData,
      material: PBRMaterial,
      parent: TransformNode,
    ) => {
      const source = sources.get(data);
      if (source) {
        const copy = source.createInstance(name);
        copy.parent = parent;
        copy.isPickable = false;
      } else {
        sources.set(data, this.#makeLodMesh(name, data, material, parent));
      }
    };
    // Animated stern fittings (visible at LOD0 and LOD1).
    for (const part of model.animatedParts) {
      const node = new TransformNode(`${meshName}_${part.id}`, this.#scene);
      node.rotationQuaternion = null;
      node.parent = body;
      node.position.set(part.pivot[0], part.pivot[1], part.pivot[2]);
      fitting(
        `${meshName}_${part.id}_mesh`,
        part.data,
        this.#materials.bySlot[part.material],
        node,
      );
      this.#animatedNodes.set(part.id, node);
    }

    // Trainable main-battery mounts (single or twin turrets): visible at every LOD.
    for (const gun of model.gunMounts) {
      const name = `${meshName}_gun${gun.id}`;
      const train = new TransformNode(name, this.#scene);
      train.rotationQuaternion = null;
      train.parent = body;
      train.position.set(gun.mount.localX, gun.mount.baseHeightM, gun.mount.localZ);
      const facingRad = gun.mount.facingDeg * DEG_TO_RAD;
      train.rotation.y = facingRad;
      fitting(`${name}_shield`, gun.shield, this.#materials.bySlot.superstructure, train);
      const elevation = new TransformNode(`${name}_elevation`, this.#scene);
      elevation.rotationQuaternion = null;
      elevation.parent = train;
      elevation.position.set(gun.trunnion[0], gun.trunnion[1], gun.trunnion[2]);

      const offsets = gun.barrelOffsetsX ?? [0];
      const recoils: TransformNode[] = [];
      const muzzles: TransformNode[] = [];
      for (let bi = 0; bi < offsets.length; bi++) {
        const bx = offsets[bi] ?? 0;
        const suffix = offsets.length > 1 ? `_${bi}` : '';
        const recoil = new TransformNode(`${name}_recoil${suffix}`, this.#scene);
        recoil.parent = elevation;
        recoil.position.set(bx, 0, 0);
        fitting(`${name}_barrel${suffix}`, gun.barrel, this.#materials.bySlot.palette, recoil);
        const muzzle = new TransformNode(`${name}_muzzle${suffix}`, this.#scene);
        muzzle.parent = recoil;
        muzzle.position.set(0, 0, gun.muzzleZ);
        recoils.push(recoil);
        muzzles.push(muzzle);
      }
      this.#guns.push({
        id: gun.id,
        caliberMm: gun.mount.caliberMm,
        facingRad,
        train,
        elevation,
        recoils,
        muzzles,
        lastBarrel: 0,
      });
    }
  }

  #setActiveLod(lod: number): void {
    this.#activeLod = lod;
    const split = this.#splitRoots.length > 0;
    for (let i = 0; i < this.#lodRoots.length; i++) {
      this.#lodRoots[i]?.setEnabled(!split && i === lod);
    }
    for (let i = 0; i < this.#splitRoots.length; i++) {
      this.#splitRoots[i]?.setEnabled(i >> 1 === lod);
    }
    const showAnimated = lod <= 1;
    for (const node of this.#animatedNodes.values()) {
      node.setEnabled(showAnimated);
    }
  }

  #buildNavLights(): void {
    for (const spec of this.#archetype.navLights) {
      const name = `${this.id}_${spec.suffix}`;
      const mat = new StandardMaterial(`${name}_mat`, this.#scene);
      mat.disableLighting = true;
      mat.diffuseColor = Color3.Black();
      mat.specularColor = Color3.Black();
      const lamp = CreateBox(name, { size: 0.32 }, this.#scene);
      lamp.parent = this.#bodies[0];
      lamp.position.set(spec.x, spec.y, spec.z);
      lamp.material = mat;
      lamp.isPickable = false;
      this.#navLightMats.push(mat);
      this.#navLightMeshes.push(lamp);
    }
  }

  #buildBreaches(): void {
    const model = this.#archetype.buildModel();
    for (let i = 0; i < MAX_IMPACT_SCARS; i++) {
      const slotRoot = new TransformNode(`${this.id}_breach_${i}`, this.#scene);
      slotRoot.rotationQuaternion = null;
      slotRoot.parent = this.#bodies[0];

      const cavity = new Mesh(`${this.id}_breachCavity_${i}`, this.#scene);
      applyMeshData(cavity, model.breachMesh);
      cavity.material = this.#materials.bySlot.damage;
      cavity.parent = slotRoot;
      cavity.isPickable = false;

      const scorch = new Mesh(`${this.id}_breachScorch_${i}`, this.#scene);
      applyMeshData(scorch, model.scorchQuadMesh);
      scorch.material = this.#materials.scorchMaterial;
      scorch.parent = slotRoot;
      scorch.isPickable = false;
      scorch.renderingGroupId = 0;
      scorch.alphaIndex = 0;

      const ember = new Mesh(`${this.id}_breachEmber_${i}`, this.#scene);
      applyMeshData(ember, buildBreachEmberCluster(2.3, 1.45, 0.95, i * 19 + 11));
      ember.material = this.#materials.emberMaterial;
      ember.parent = slotRoot;
      ember.isPickable = false;

      slotRoot.setEnabled(false);
      this.#breaches.push({
        root: slotRoot,
        cavity,
        scorch,
        ember,
        active: false,
        ageS: 0,
        sectionIndex: -1,
      });
    }
  }

  #updateBreachEmbers(timeS: number, dtS: number, submerged: boolean): void {
    const structure = this.#structure;
    for (let i = 0; i < this.#breaches.length; i++) {
      const slot = this.#breaches[i]!;
      if (!slot.active) continue;
      slot.ageS += dtS;
      let alive = false;
      let intensity = 1;
      if (this.#structured && structure) {
        const sec = slot.sectionIndex >= 0 ? structure.sections[slot.sectionIndex] : undefined;
        const fire = sec ? sec.fire : 0;
        alive = !submerged && fire > 0.08;
        intensity = clamp(0.45 + fire * 0.85, 0.4, 1.3);
      } else {
        alive = !submerged && slot.ageS < EMBER_DURATION_S;
      }
      slot.ember.setEnabled(alive);
      if (alive) {
        const flicker = (0.76 + 0.24 * Math.sin(timeS * 14 + i * 3.1)) * intensity;
        slot.ember.scaling.set(0.95 + 0.12 * intensity, flicker, 0.88 + 0.14 * flicker);
      }
    }
  }

  // --- structural damage presentation ------------------------------------------------------

  /** Structure snapshots change every flooding tick; the meshes change only at damage transitions. */
  #syncDamageGeometry(structure: ShipStructureState | undefined, joint = -1, breakZ = 0): void {
    let changed = this.#geometryJoint !== joint;
    this.#geometryJoint = joint;
    const count = Math.max(this.#geometrySites.length, structure?.sections.length ?? 0);
    for (let i = 0; i < count; i++) {
      const sec = structure?.sections[i];
      const sites = sec?.breachSites?.length ? sec.breachSites : undefined;
      const severity =
        sites && sec ? geometryDamageSeverity(sec.visualDamage, sec.breaches) : undefined;
      if (this.#geometrySites[i] === sites && this.#geometrySeverity[i] === severity) continue;
      this.#geometrySites[i] = sites;
      this.#geometrySeverity[i] = severity;
      changed = true;
    }
    if (!changed) return;

    const wounds: DestroyerGeometryDamage[] = [];
    for (let i = 0; i < this.#geometrySites.length; i++) {
      const sites = this.#geometrySites[i];
      const severity = this.#geometrySeverity[i];
      if (sites && severity) for (const site of sites) wounds.push({ site, severity });
    }
    this.#syncInteriorExposure(wounds, joint >= 0 ? breakZ : null);
    const arch = this.#archetype;
    const model = arch.buildModel();
    const split = this.#splitRoots.length > 0;
    const baseSplit = split ? arch.buildBreakup(breakZ, joint + 1) : null;
    for (let lod = 0; lod < model.lods.length; lod++) {
      const intact = model.lods[lod]!;
      const damaged =
        wounds.length > 0
          ? damageDestroyerLod(intact, wounds, arch.sectionProfile, arch.dimensions.halfLengthM)
          : null;
      if (baseSplit) {
        const halves = damaged ? arch.splitLod(damaged, breakZ, joint + 1) : baseSplit.lods[lod]!;
        this.#syncLodMeshes(this.#splitRoots[lod * 2]!, halves.aft);
        this.#syncLodMeshes(this.#splitRoots[lod * 2 + 1]!, halves.fore);
      }
      this.#syncLodMeshes(this.#lodRoots[lod]!, split ? intact : (damaged ?? intact));
    }
  }

  #syncLodMeshes(node: TransformNode, lod: DestroyerLodData): void {
    let meshes = this.#lodMeshes.get(node);
    if (!meshes) {
      meshes = new Map();
      this.#lodMeshes.set(node, meshes);
    }
    for (const slot of DESTROYER_MATERIAL_SLOTS) {
      const sub = lod.meshes.find((m) => m.material === slot);
      const previous = meshes.get(slot);
      const offsetV = slot === 'hull' ? this.#paintOffsetV : 0;
      if (!sub) {
        if (previous) {
          previous.mesh.dispose(false, false);
          meshes.delete(slot);
        }
      } else if (previous) {
        if (previous.data === sub.data) continue;
        applyMeshData(previous.mesh, sub.data, offsetV);
        previous.data = sub.data;
      } else {
        const mesh = this.#makeLodMesh(
          `${node.name}_${slot}`,
          sub.data,
          this.#materials.bySlot[slot],
          node,
          offsetV,
        );
        meshes.set(slot, { mesh, data: sub.data });
      }
    }
  }

  #updateAfterBlast(dtS: number): void {
    const ab = this.#afterBlast;
    if (ab.inS < 0) return;
    ab.inS -= dtS;
    if (ab.inS >= 0 || !this.#naval) return;
    ab.inS = -1;
    Vector3.TransformCoordinatesFromFloatsToRef(
      ab.x,
      ab.y,
      ab.z,
      this.#bodyAt(ab.z).getWorldMatrix(),
      this.#tmpVec,
    );
    const { x, y, z } = this.#tmpVec;
    this.#naval.spawnStructuralBurst(x, y, z, 'crack', 1.3);
    if (ab.steam) this.#naval.spawnStructuralBurst(x, y + 0.5, z, 'boilerSteam', 1.2);
  }

  /** Hull body carrying model Z `z` (the fore half only exists after a break). */
  #bodyAt(z: number): TransformNode {
    return this.#dynamics?.isForeAt(z) ? this.#bodies[1] : this.#bodies[0];
  }

  /** Structural metrics, derived once per immutable structure state. */
  #metricsFor(structure: ShipStructureState): StructuralMetrics | null {
    const layout = this.#dynamics?.layout;
    if (!layout) return null;
    if (this.#metricsOf !== structure || !this.#metrics) {
      this.#metrics = deriveStructuralMetrics(layout, structure);
      this.#metricsOf = structure;
    }
    return this.#metrics;
  }

  #stepDynamics(
    dyn: HullSinkingView,
    motion: HullMotionState | undefined,
    previous: HullMotionState | undefined,
    alpha: number,
    timeS: number,
  ): void {
    if (dyn.broken && !motion?.fore) {
      this.#resetStructure();
    }
    dyn.update(motion, previous, alpha, timeS);
    if (dyn.breakCount > this.#seenBreaks) {
      this.#seenBreaks = dyn.breakCount;
      this.#splitHull(dyn);
    }
  }

  /**
   * The girder failed: swaps the whole-hull LODs for the two prepared halves with fracture
   * faces, moves the fittings forward of the break onto the fore body and fires the break FX.
   */
  #splitHull(dyn: HullSinkingView): void {
    if (this.#splitRoots.length > 0) return;
    const arch = this.#archetype;
    const breakZ = dyn.breakZ;
    const model = arch.buildBreakup(breakZ, dyn.brokenJoint + 1);
    const mats = this.#materials.bySlot;
    for (let lod = 0; lod < model.lods.length; lod++) {
      const halves = model.lods[lod]!;
      for (let half = 0; half < 2; half++) {
        const node = new TransformNode(`${this.id}_split${lod}_${half}`, this.#scene);
        node.parent = this.#bodies[half]!;
        const data = half === 0 ? halves.aft : halves.fore;
        this.#syncLodMeshes(node, data);
        const face = half === 0 ? model.aftFace : model.foreFace;
        this.#makeLodMesh(`${node.name}_fractureInterior`, face.interior, mats.damage, node);
        if (lod <= 1) {
          this.#makeLodMesh(`${node.name}_fracturePlating`, face.plating, mats.hull, node);
        }
        this.#splitRoots.push(node);
      }
    }
    const fore = this.#bodies[1];
    fore.setEnabled(true);
    for (const gun of this.#guns) if (gun.train.position.z > breakZ) gun.train.parent = fore;
    for (const lamp of this.#navLightMeshes) if (lamp.position.z > breakZ) lamp.parent = fore;
    for (const marker of this.#funnelMarkers) {
      if (marker.position.z > breakZ) marker.parent = fore;
    }
    for (const slot of this.#breaches) if (slot.root.position.z > breakZ) slot.root.parent = fore;
    // Compartments are cut with the hull; the open fracture shows them.
    this.#interior.splitAt(
      breakZ,
      arch.fractureAmplitudeM,
      dyn.brokenJoint + 1,
      { parent: this.#bodies[0], origin: [0, 0, 0] },
      { parent: fore, origin: [0, 0, 0] },
    );
    this.#interiorOpenings.push({ zM: breakZ, radiusM: arch.fractureAmplitudeM + 1 });
    this.#interior.setExposed(
      exposedCompartments(arch.interiorSpec.compartments, this.#interiorOpenings, this.#exposure),
    );
    this.#setActiveLod(Math.max(0, this.#activeLod));

    // Break FX at the joint: rending steel, a burst of fragments and spray, boiler steam when
    // the machinery spaces open to the sea.
    const m = this.#bodies[0].getWorldMatrix();
    Vector3.TransformCoordinatesFromFloatsToRef(0, 1.5, breakZ, m, this.#tmpVec);
    const wx = this.#tmpVec.x;
    const wy = this.#tmpVec.y;
    const wz = this.#tmpVec.z;
    if (this.#naval) {
      this.#naval.spawnStructuralBurst(wx, wy, wz, 'snap', 1.8);
      this.#naval.spawnStructuralBurst(wx, wy + 1, wz, 'crack', 1.4);
      if (breakZ > arch.machineryBreakZRange[0] && breakZ < arch.machineryBreakZRange[1]) {
        this.#naval.spawnStructuralBurst(wx, wy, wz, 'boilerSteam', 1.6);
      }
      if (wy > -this.#profile.hull.draughtM) this.#naval.spawnSplash(wx, wz, 2.2);
    }
    if (this.#debris) {
      const outX = m.m[0] ?? 1;
      const outZ = m.m[2] ?? 0;
      const detail = DEBRIS_LOD_SCALE[this.#activeLod] ?? 1;
      for (const side of [1, -1] as const) {
        this.#debris.spawnBurst(
          wx,
          wy,
          wz,
          outX * side,
          outZ * side,
          Math.round(6 * detail),
          Math.round(3 * detail),
          Math.round(14 * detail),
          1.3,
        );
      }
    }
  }

  /** Compartments currently drawn (diagnostics, tests). */
  get exposedInteriorCount(): number {
    return this.#interior.exposedCount;
  }

  readonly #interiorPlacement = (): InteriorPlacement => ({
    parent: this.#bodies[0],
    origin: [0, 0, 0],
  });

  /** Shows the compartments behind every opening and, once broken, at the fracture. */
  #syncInteriorExposure(wounds: readonly DestroyerGeometryDamage[], breakZ: number | null): void {
    const list = this.#interiorOpenings;
    list.length = 0;
    for (const { site } of wounds) {
      list.push({ zM: site.localZ, radiusM: site.kind === 'torpedo' ? 4.2 : 0.8 });
    }
    if (breakZ !== null && this.#splitRoots.length > 0) {
      list.push({ zM: breakZ, radiusM: this.#archetype.fractureAmplitudeM + 1 });
    }
    this.#interior.setExposed(
      exposedCompartments(this.#archetype.interiorSpec.compartments, list, this.#exposure),
    );
  }

  #makeLodMesh(
    name: string,
    data: MeshData,
    material: PBRMaterial,
    parent: TransformNode,
    offsetV = 0,
  ): Mesh {
    const mesh = new Mesh(name, this.#scene);
    applyMeshData(mesh, data, offsetV);
    mesh.material = material;
    mesh.parent = parent;
    mesh.isPickable = false;
    mesh.receiveShadows = false;
    return mesh;
  }

  /** Whole hull again (respawn / repair / presentation reset). */
  #resetStructure(): void {
    this.#dynamics?.reset();
    this.#afterBlast.inS = -1;
    // Break counters are monotonic (audio cue semantics): only a new break splits again.
    this.#seenBreaks = this.#dynamics?.breakCount ?? 0;
    this.#foamFade = 0;
    this.#metricsOf = null;
    this.#metrics = null;
    if (this.#splitRoots.length > 0) {
      for (const node of this.#splitRoots) node.dispose(false, false);
      this.#splitRoots.length = 0;
      const aft = this.#bodies[0];
      for (const gun of this.#guns) gun.train.parent = aft;
      for (const lamp of this.#navLightMeshes) lamp.parent = aft;
      for (const marker of this.#funnelMarkers) marker.parent = aft;
      for (const slot of this.#breaches) slot.root.parent = aft;
      this.#setActiveLod(Math.max(0, this.#activeLod));
    }
    for (const body of this.#bodies) {
      body.position.setAll(0);
      body.rotation.setAll(0);
    }
    for (const slot of this.#breaches) {
      slot.root.setEnabled(false);
      slot.active = false;
      slot.ageS = 0;
    }
    this.#scarCount = 0;
    this.#interior.reset(this.#interiorPlacement);
    this.#syncDamageGeometry(undefined);
    this.#bodies[1].setEnabled(false);
  }

  /** Poses one hull body: sinkage, pitch & roll about its pivot, drift of a broken half. */
  #applyBody(
    node: TransformNode,
    pose: HullBodyPose,
    turnHeelRad: number,
    worldX: number,
    worldZ: number,
    sinH: number,
    cosH: number,
    timeS: number,
    fragmentBlend: number,
    lo: number,
    hi: number,
  ): void {
    const coupling = pose.resting ? 0 : clamp(1 - pose.sinkM / WAVE_COUPLING_DEPTH_M, 0, 1);
    let heave = this.#heaveM;
    let wavePitch = this.#pitchRad;
    let waveRoll = this.#rollRad;
    if (fragmentBlend > 0 && coupling > 0) {
      const middle = (lo + hi) / 2 + pose.zShift;
      const span = (hi - lo) * 0.42;
      const bow = sampleWaveHeight(
        worldX + sinH * (middle + span),
        worldZ + cosH * (middle + span),
        timeS,
        this.#waves,
      );
      const stern = sampleWaveHeight(
        worldX + sinH * (middle - span),
        worldZ + cosH * (middle - span),
        timeS,
        this.#waves,
      );
      const cx = worldX + sinH * middle;
      const cz = worldZ + cosH * middle;
      const buoyHalfB = this.#archetype.buoyancyHalfBeamM;
      const stbd = sampleWaveHeight(
        cx + cosH * buoyHalfB,
        cz - sinH * buoyHalfB,
        timeS,
        this.#waves,
      );
      const port = sampleWaveHeight(
        cx - cosH * buoyHalfB,
        cz + sinH * buoyHalfB,
        timeS,
        this.#waves,
      );
      const localHeave = (bow + stern + stbd + port) * 0.24;
      const localPitch = clamp(
        Math.atan2(stern - bow, 2 * span) * 0.85,
        -MAX_WAVE_PITCH_RAD,
        MAX_WAVE_PITCH_RAD,
      );
      const localRoll = clamp(
        Math.atan2(stbd - port, 2 * buoyHalfB) * 0.82,
        -MAX_WAVE_ROLL_RAD,
        MAX_WAVE_ROLL_RAD,
      );
      heave += (localHeave - heave) * fragmentBlend;
      wavePitch += (localPitch - wavePitch) * fragmentBlend;
      waveRoll += (localRoll - waveRoll) * fragmentBlend;
    }
    const pitch = pose.pitchRad + wavePitch * coupling;
    const roll = -pose.rollRad + (waveRoll - turnHeelRad) * coupling;
    Matrix.RotationYawPitchRollToRef(pose.yawRad, pitch, roll, this.#bodyMatrix);
    Vector3.TransformCoordinatesFromFloatsToRef(0, 0, pose.pivotZ, this.#bodyMatrix, this.#tmpVec);
    node.position.set(
      -this.#tmpVec.x,
      -pose.sinkM - this.#tmpVec.y + heave * coupling,
      pose.pivotZ + pose.zShift - this.#tmpVec.z,
    );
    node.rotation.set(pitch, pose.yawRad, roll);
  }

  /**
   * Persistent fires and smoke from each damaged section (riding the body it belongs to),
   * bubbles and foam from the actual descent of the hull bodies.
   */
  #emitStructureEffects(
    e: ShipEffectsEmitter,
    dyn: HullSinkingView,
    structure: ShipStructureState,
    state: NavalShipState,
    metrics: StructuralMetrics | null,
    sinkMax: number,
    dtS: number,
    timeS: number,
  ): void {
    const sections = dyn.layout.sections;
    const halfWidth = this.#archetype.sectionProfile.halfWidth;
    const deckY = this.#archetype.sectionProfile.deckY;
    e.beginPoints();
    let maxFire = 0;
    let maxLevel = 0;
    let totalBreaches = 0;
    this.#breachSplashCooldownS = Math.max(0, this.#breachSplashCooldownS - dtS);
    for (let i = 0; i < sections.length; i++) {
      const lay = sections[i]!;
      const sec = structure.sections[i];
      if (!sec) continue;
      totalBreaches += sec.breaches;

      // Localized wave-on-breach spray when ocean crests wash into open hull wounds.
      const primarySite = sec.breachSites?.[0];
      if (
        primarySite &&
        sec.breaches > 0 &&
        !dyn.allSubmerged &&
        this.#naval &&
        this.#breachSplashCooldownS <= 0
      ) {
        const bodyNode = this.#bodyAt(primarySite.localZ);
        const sideSign = primarySite.localX >= 0 ? 1 : -1;
        const rimX = sideSign * halfWidth(primarySite.localZ, Math.max(-1.2, primarySite.localY));
        Vector3.TransformCoordinatesFromFloatsToRef(
          rimX,
          primarySite.localY,
          primarySite.localZ,
          bodyNode.getWorldMatrix(),
          this.#tmpVec,
        );
        const wx = this.#tmpVec.x;
        const wy = this.#tmpVec.y;
        const wz = this.#tmpVec.z;
        const waveY = sampleWaveHeight(wx, wz, timeS, this.#waves);
        if (waveY > wy - 1.35 && wy > -3.2) {
          const splashScale = clamp(
            0.62 + sec.flooding * 0.55 + Math.max(0, waveY - wy) * 0.2,
            0.55,
            1.35,
          );
          this.#naval.spawnSplash(wx, wz, splashScale);
          this.#breachSplashCooldownS = 1.45 + ((i * 7 + totalBreaches * 3) % 5) * 0.28;
        }
      }

      const level = Math.max(sec.fire, 0.18 * sec.visualDamage);
      if (level < 0.03) continue;
      const zMid = (lay.zMinM + lay.zMaxM) * 0.5;
      const body: 0 | 1 = dyn.isForeAt(zMid) ? 1 : 0;
      if (primarySite && sec.fire > 0.12) {
        // Vent flames & dense smoke out of the recessed interior breach cavity.
        const siteSide = primarySite.localX >= 0 ? 1 : -1;
        const siteBody: 0 | 1 = dyn.isForeAt(primarySite.localZ) ? 1 : 0;
        e.addDamagePoint(
          siteSide * Math.max(1.0, halfWidth(primarySite.localZ, 1.2) - 0.95),
          clamp(primarySite.localY + 0.65, 0.35, deckY(primarySite.localZ) + 0.3),
          primarySite.localZ,
          level,
          siteBody,
        );
        // Strong fires also vent a secondary column through the collapsed deck edge above.
        if (sec.fire > 0.35) {
          e.addDamagePoint(
            siteSide * Math.max(0.6, halfWidth(primarySite.localZ, 2.2) * 0.45),
            deckY(primarySite.localZ) + 0.55,
            primarySite.localZ + (i % 2 === 0 ? 1.4 : -1.4),
            clamp(sec.fire * 0.9, 0.25, 1),
            siteBody,
          );
        }
      } else {
        e.addDamagePoint(clamp(sec.floodSide, -1, 1) * 1.6, deckY(zMid) + 0.7, zMid, level, body);
      }
      if (sec.fire > maxFire) maxFire = sec.fire;
      if (level > maxLevel) maxLevel = level;
    }
    e.visualTier = visualDestructionTierOf({
      damageState: state.damageState,
      hullIntegrity: metrics?.hullIntegrity,
      brokenJoint: dyn.broken ? dyn.brokenJoint : -1,
      openBreaches: totalBreaches,
      maxFire,
      survivalState: state.survivalState,
    });
    e.smoke = maxLevel > 0 ? clamp(0.55 + 0.45 * maxFire, 0, 1) : 0;
    e.fire = maxFire > 0.05 ? clamp(0.45 + 0.55 * maxFire, 0, 1) : 0;

    const { aft, fore } = dyn;
    const aftBubbleRate = aft.sinkM > 1 && aft.sinkM < 60 && !aft.resting ? aft.sinkRateMps : 0;
    const foreBubbleRate =
      fore.active && fore.sinkM > 1 && fore.sinkM < 60 && !fore.resting ? fore.sinkRateMps : 0;
    e.bubbles = clamp(Math.max(aftBubbleRate, foreBubbleRate) / 1.2, 0, 1);
    const rate = dyn.sinkRateMps;
    if (!dyn.allSubmerged && (rate > 0.02 || sinkMax > 0.5 || totalBreaches > 0)) {
      const breachFoam = totalBreaches > 0 ? 0.32 + Math.min(0.45, totalBreaches * 0.16) : 0;
      this.#foamFade = clamp(Math.max(0.35 + rate, breachFoam), 0, 1);
    } else {
      this.#foamFade = Math.max(0, this.#foamFade - dtS / 25);
    }
    e.foam = this.#foamFade;
    e.creaks = dyn.creakCount;
    e.plunges = dyn.plungeCount;
  }

  /**
   * Funnel exhaust: idle haze to full-power smoke with speed and surviving propulsion, darker
   * when the funnel's section burns or the plant is crippled; none once drowned or sunk.
   */
  #updateFunnels(
    e: ShipEffectsEmitter,
    state: NavalShipState,
    metrics: StructuralMetrics | null,
    dyn: HullSinkingView | null,
    speedMps: number,
    sinH: number,
    cosH: number,
    submerged: boolean,
  ): void {
    const cfg = NAVAL_FX_CONFIG.funnel;
    const speedFrac = clamp(speedMps / Math.max(1, this.#maxSpeedMps), 0, 1);
    const propulsion = metrics
      ? metrics.propulsion
      : state.damageState === 'heavilyDamaged' || state.damageState === 'sunk'
        ? 0
        : 1;
    const crippled = propulsion < 0.5 && (metrics !== null || state.damageState !== 'intact');
    const alive = state.damageState !== 'sunk' && !submerged;
    const structure = this.#structure;
    for (let i = 0; i < e.funnelCount; i++) {
      const sIdx = this.#funnelSection[i] ?? -1;
      const sec = sIdx >= 0 ? structure?.sections[sIdx] : undefined;
      const drowned = sec ? sec.flooding >= 0.55 : false;
      e.funnelExhaust[i] =
        alive && !drowned
          ? (cfg.idleExhaust + (1 - cfg.idleExhaust) * speedFrac) * (0.3 + 0.7 * propulsion)
          : 0;
      const damage = sec ? clamp(sec.fire * 1.2 + sec.visualDamage * 0.6, 0, 1) : 0;
      e.funnelSoot[i] = clamp(
        this.#baseSoot + 0.18 * speedFrac + damage + (crippled ? 0.25 : 0),
        0,
        1,
      );
      e.funnelBody[i] = dyn?.isForeAt(this.#funnelZ[i] ?? 0) ? 1 : 0;
    }
    e.velX = sinH * speedMps;
    e.velZ = cosH * speedMps;
  }

  #syncNavLights(): void {
    const alive = this.#structured
      ? this.#damageState !== 'heavilyDamaged' && this.#damageState !== 'sunk'
      : this.#controller.lightsOn;
    const on = this.#navLightsLit && alive;
    for (let i = 0; i < this.#navLightMeshes.length; i++) {
      this.#navLightMeshes[i]?.setEnabled(on);
    }
  }

  #sinkingInput(state: NavalShipState): SinkingInput {
    const i = this.#input;
    if (this.#preview !== null) {
      const [list, sink] = PREVIEW_DAMAGE[this.#preview];
      i.damage = this.#preview;
      i.listDeg = list * this.#previewSide;
      i.sinkM = sink;
      i.founderRemainingS = undefined;
    } else {
      i.damage = state.damageState;
      i.listDeg = state.damageListDeg;
      i.sinkM = state.damageSinkM;
      i.founderRemainingS =
        state.damageState === 'heavilyDamaged' || state.damageState === 'sunk'
          ? Math.max(0, state.founderS - state.founderingS)
          : undefined;
    }
    return i;
  }
}

function applyMeshData(mesh: Mesh, data: MeshData, offsetV = 0): void {
  const vd = new VertexData();
  vd.positions = data.positions;
  vd.normals = data.normals;
  vd.uvs = offsetV ? data.uvs.map((v, i) => (i % 2 === 1 ? v + offsetV : v)) : data.uvs;
  vd.colors = data.colors;
  vd.indices = data.indices;
  vd.applyToMesh(mesh, false);
}
