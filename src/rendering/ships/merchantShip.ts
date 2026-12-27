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
import type { ShipDamageZone } from '../../simulation/artilleryImpacts.ts';
import type { HullMotionState } from '../../simulation/hullSinkingDynamics.ts';
import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import {
  deriveStructuralMetrics,
  type ShipStructureState,
  type StructuralMetrics,
} from '../../simulation/structuralDamage.ts';
import type { NavalShipState, ShipDamageState } from '../../simulation/types.ts';
import { getVesselClassConfig } from '../../simulation/vesselClasses.ts';
import type {
  MerchantCollisionTarget,
  VesselCameraCollisionTarget,
} from '../cameraCollision/targetTypes.ts';
import type { LightingConfig } from '../lighting.ts';
import {
  BreakupController,
  type BreakupEvent,
  type PartTransform,
} from '../naval/breakupController.ts';
import { HullSinkingView, type HullBodyPose } from '../naval/hullSinkingDynamics.ts';
import type { NavalEffects, ShipEffectsEmitter } from '../naval/navalEffects.ts';
import { NAVAL_FX_CONFIG, visualDestructionTierOf } from '../naval/navalFxConfig.ts';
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
import { DEFAULT_UBOAT_WAKE_CONFIG, SurfaceWake } from '../wake.ts';
import { convoyLoad } from './convoyLod.ts';
import { attachUnderwaterOptics } from '../underwaterOpticsPlugin.ts';
import { box, MeshBuilder, type MeshData } from '../uboat/meshBuilder.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import {
  buildBreachEmberCluster,
  cutMeshOpening,
  mergeMeshData,
  type MeshOpening,
} from './hullFracture.ts';
import {
  buildMerchantModel,
  MERCHANT_DIMENSIONS,
  MERCHANT_BREAK_Z,
  MERCHANT_HATCH_Z,
  MERCHANT_INTERIOR_SPEC,
  merchantHalfWidth,
  type MerchantMaterialSlot,
  type MerchantPartId,
} from './merchantGeometry.ts';
import { getMerchantTextures, type MerchantTextureLayer } from './merchantTextures.ts';
import { ScorchWaterline } from './scorchWaterline.ts';
import type { ShipDebrisPool } from './shipDebris.ts';
import {
  createInteriorMaterial,
  ShipInteriorView,
  type InteriorPlacement,
} from './shipInteriorView.ts';
import { buildShipInterior, exposedCompartments, type InteriorOpening } from './shipInteriors.ts';

/** Wave sampling arms across the 118 m hull for heavy, weighty merchant ship buoyancy. */
const BUOYANCY_HALF_LENGTH_M = 42;
const BUOYANCY_HALF_BEAM_M = 7.2;
const MAX_WAVE_PITCH_RAD = 0.04;
const MAX_WAVE_ROLL_RAD = 0.065;
const MAX_IMPACT_SCARS = 6;
const GRAVITY = 9.81;
const MERCHANT_DETAIL_M = 1100;
type Variant = NonNullable<NavalShipState['variant']>;
const mastScale = { coaster: 0.72, freighter: 1, tanker: 0.47 };
const silhouettes = new Map<Variant, MeshData>();
/** Single material distant profile. Only intact hulls use this, without changing collision. */
function silhouette(variant: Variant): MeshData {
  const cached = silhouettes.get(variant);
  if (cached) return cached;
  const model = new MeshBuilder();
  const block = (w: number, h: number, l: number, y: number, z: number) =>
    model.place({ y, z }, box(model, w, h, l));
  block(16, 10, 102, 0, 0);
  block(10, 11, 114, 0, 0);
  block(6, 13, 16, 0, 51);
  block(13, 6, 24, 8, 0);
  block(12, 4, 10, 12, 6);
  block(4, 9, 4, 15, -5);
  const height = 21 * mastScale[variant];
  for (const z of [-27, 27]) block(0.8, height, 0.8, 5 + height / 2, z);
  if (variant === 'freighter') block(9, 3, 14, 6, 32);
  const data = model.toMeshData();
  silhouettes.set(variant, data);
  return data;
}

/**
 * Torn hull openings (provisional): persistent per ship, cut from the section's hull mesh.
 * Radii are transverse and longitudinal at power 1, m. Later hits beyond the cap still burn,
 * smoke and flood, without new holes.
 */
const MERCHANT_OPENINGS = Object.freeze({
  max: 10,
  torpedoM: [2.0, 3.6] as const,
  shellM: [0.32, 0.55] as const,
  foldDepthM: 1.2,
});

interface HullOpening {
  readonly part: MerchantPartId;
  readonly zM: number;
  readonly radiusM: number;
  /** In the part's pivot-local space. */
  readonly cut: MeshOpening;
}

/** Hull section carrying model z. */
function hullPartAt(z: number): MerchantPartId {
  return z > MERCHANT_BREAK_Z.fore ? 'bow' : z < MERCHANT_BREAK_Z.aft ? 'stern' : 'midships';
}

const HATCH_PART_IDS: readonly MerchantPartId[] = ['hatch1', 'hatch2', 'hatch3', 'hatch4'];
const LIFEBOAT_PART_IDS: readonly MerchantPartId[] = [
  'lifeboatStbdFore',
  'lifeboatStbdAft',
  'lifeboatPortFore',
  'lifeboatPortAft',
];

/** Dev preview damage stand-ins for gameplay list (degrees) and sinkage (metres). */
const PREVIEW_DAMAGE: Readonly<Record<ShipDamageState, readonly [number, number]>> = {
  intact: [0, 0],
  damaged: [9, 1.7],
  heavilyDamaged: [13, 2.6],
  sunk: [13, 2.6],
};

/** Presentation damage a developer can force on a vessel (null = follow gameplay). */
export type PreviewDamage = ShipDamageState | null;

/** Shared contract for any renderable naval surface vessel (reusable for merchant & warship classes). */
export interface NavalEntityView {
  readonly id: string;
  readonly root: Mesh;
  readonly profile: ShipClassProfile;
  readonly phase: SinkingPhase;
  readonly presentation: SinkingController;
  update(
    state: NavalShipState,
    timeS: number,
    dtS: number,
    cameraPos?: Vector3,
    previousMotion?: NavalShipState['hullMotion'],
    alpha?: number,
    zoom?: number,
  ): void;
  /** Hull hit: jagged breach, fire/smoke source, 3D debris and shudder. Never resets sinking. */
  registerImpact(localX: number, localZ: number, depthM: number, power?: number): void;
  /** Localized naval shell hit: scaled impact scar, zone fire/smoke, light splinters and shudder. */
  registerShellImpact?(
    localX: number,
    localY: number,
    localZ: number,
    zone: ShipDamageZone,
    fireIgnited: boolean,
    power?: number,
  ): void;
  applyLighting(lighting: LightingConfig): void;
  setQuality(profile: QualityProfile): void;
  setPresentation(profile: ShipClassProfile, variant: SinkingVariant | undefined): void;
  setPreviewDamage(damage: PreviewDamage): void;
  setTimeScale(scale: number): void;
  resetPresentation(): void;
  /** Dev inspection: markers at the funnel smoke emitters (views without funnels ignore it). */
  setDebugMarkers?(visible: boolean): void;
  /** Live transform nodes exposed for allocation-free camera collision volume sync. */
  getCameraCollisionTarget?(): VesselCameraCollisionTarget;
  dispose(): void;
}

/** Shared GPU PBR materials for merchant cargo ships in one Babylon Scene. */
export class MerchantMaterialSet {
  readonly curtainedWindow: StandardMaterial;
  readonly bySlot: Readonly<Record<MerchantMaterialSlot, PBRMaterial>>;
  readonly scorchMaterial: StandardMaterial;
  readonly emberMaterial: StandardMaterial;
  /** Exposed holds, machinery spaces and stores (shared by every merchant). */
  readonly interiorMaterial: PBRMaterial;
  readonly #textures: RawTexture[] = [];
  #disposed = false;

  constructor(scene: Scene, profile: QualityProfile, isHeadless: boolean, ocean: Ocean) {
    this.curtainedWindow = new StandardMaterial('curtainedWindow', scene);
    this.curtainedWindow.disableLighting = true;
    this.curtainedWindow.emissiveColor.set(0.46, 0.29, 0.12);
    const texSize = isHeadless ? 64 : profile.id === 'low' ? 512 : 1024;
    const bundle = getMerchantTextures(texSize);

    const hullDetailTex = this.#makeTex(
      'merchantHullDetailMap',
      bundle.detail.data,
      bundle.detail.size,
      scene,
      false,
      Texture.WRAP_ADDRESSMODE,
      profile,
    );
    hullDetailTex.uScale = 18;
    hullDetailTex.vScale = 6;

    const panelDetailTex = this.#makeTex(
      'merchantPanelDetailMap',
      bundle.detail.data,
      bundle.detail.size,
      scene,
      false,
      Texture.WRAP_ADDRESSMODE,
      profile,
    );
    panelDetailTex.uScale = 5;
    panelDetailTex.vScale = 5;

    const hull = this.#createSlotMaterial('merchantHullMat', scene, bundle.hull, false, profile);
    const superstructure = this.#createSlotMaterial(
      'merchantSuperMat',
      scene,
      bundle.superstructure,
      true,
      profile,
    );
    const deck = this.#createSlotMaterial('merchantDeckMat', scene, bundle.deck, true, profile);
    const palette = this.#createSlotMaterial(
      'merchantPaletteMat',
      scene,
      bundle.palette,
      false,
      profile,
    );
    const damage = this.#createSlotMaterial(
      'merchantDamageMat',
      scene,
      bundle.damage,
      true,
      profile,
    );
    damage.environmentIntensity = 0.55;

    // Bind tiling micro-detail maps with surface-appropriate UV scales.
    this.#attachDetail(hull, hullDetailTex, 0.26, 0.36, 0.24);
    this.#attachDetail(superstructure, panelDetailTex, 0.22, 0.28, 0.2);
    this.#attachDetail(deck, panelDetailTex, 0.2, 0.3, 0.2);

    // Subtle Atlantic damp hull clear-coat when quality enables it.
    for (const mat of [hull, deck]) {
      mat.clearCoat.indexOfRefraction = 1.33;
      mat.clearCoat.roughness = 0.16;
      mat.clearCoat.intensity = 0.22;
    }

    this.bySlot = { hull, superstructure, deck, palette, damage };
    for (const mat of Object.values(this.bySlot)) {
      attachUnderwaterOptics(mat, ocean.optics);
    }

    // Alpha-blended upward-fanning blast scorch & soot halo (no hard rectangular box edges!).
    const scorchTex = this.#makeTex(
      'merchantScorchTex',
      bundle.scorch.data,
      bundle.scorch.size,
      scene,
      true,
      Texture.CLAMP_ADDRESSMODE,
      profile,
    );
    scorchTex.hasAlpha = true;

    const scorch = new StandardMaterial('merchantScorchMat', scene);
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

    // Glowing smoldering ember core inside freshly blasted torpedo breaches.
    const ember = new StandardMaterial('merchantEmberMat', scene);
    ember.disableLighting = true;
    ember.diffuseColor = Color3.Black();
    ember.specularColor = Color3.Black();
    ember.emissiveColor = new Color3(0.95, 0.34, 0.06);
    attachUnderwaterOptics(ember, ocean.optics);
    this.emberMaterial = ember;
    this.interiorMaterial = createInteriorMaterial(
      'merchantInteriorMat',
      scene,
      panelDetailTex,
      ocean.optics,
    );

    this.setQuality(profile);
  }

  setQuality(profile: QualityProfile): void {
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
    this.curtainedWindow.dispose();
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
  readonly scorch: Mesh;
  readonly ember: Mesh;
  active: boolean;
  ageS: number;
}

/** World-space rigid/floating state for detached hatches & lifeboats (allocation-free). */
interface DetachedPartRuntime {
  readonly partId: MerchantPartId;
  readonly isLifeboat: boolean;
  active: boolean;
  inWater: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  phase: number;
}

/**
 * Rendered WWII merchant cargo ship. Ocean-driven heave/pitch/roll plus procedural sinking
 * (`SinkingController`) and progressive structural breakup (`BreakupController`): jagged 3D
 * torpedo breaches, blasted hatches, snapping rigging, collapsing funnel & masts, midships
 * hull fracture into two sinking halves, boiler steam eruptions and floating lifeboats/flotsam.
 */
export class MerchantShip implements NavalEntityView {
  readonly id: string;
  readonly root: Mesh;
  readonly #scene: Scene;
  readonly #materials: MerchantMaterialSet;
  readonly #distant?: Mesh;
  readonly #load?: ReturnType<typeof convoyLoad>;
  readonly #wearSeed: number;
  readonly #wake?: SurfaceWake;
  readonly #wakePose = { x: 0, z: 0, headingRad: 0, speedMps: 0 };
  #detailM = MERCHANT_DETAIL_M;
  #far = false;
  #shortMasts = false;
  readonly #naval: NavalEffects | null;
  readonly #debris: ShipDebrisPool | null;
  readonly #waves: readonly WaveComponent[];
  readonly #emitter: ShipEffectsEmitter | null;
  readonly #dynamics: HullSinkingView | null;
  readonly #bodies: readonly [TransformNode, TransformNode];
  readonly #bodyMatrix = new Matrix();
  readonly #maxSpeedMps: number;
  readonly #partNodes = new Map<MerchantPartId, TransformNode>();
  readonly #basePivots = new Map<MerchantPartId, readonly [number, number, number]>();
  readonly #worldPivots = new Map<MerchantPartId, readonly [number, number, number]>();
  readonly #baseParents = new Map<MerchantPartId, TransformNode>();
  readonly #collisionTarget: MerchantCollisionTarget;
  readonly #detachedParts: DetachedPartRuntime[] = [];
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #breaches: ImpactBreachSlot[] = [];
  /** Hull section meshes by material slot (rebuilt when an opening is cut). */
  readonly #partMeshes = new Map<MerchantPartId, Map<MerchantMaterialSlot, Mesh>>();
  readonly #openings: HullOpening[] = [];
  readonly #interior: ShipInteriorView;
  readonly #interiorOpenings: InteriorOpening[] = [];
  readonly #exposure: boolean[] = [];
  /** Exposure sources besides openings: fore/aft fracture (bits 0-1), blown hatches (2-5). */
  #exposureMask = 0;
  readonly #offset = { x: 0, y: 0, z: 0 };
  readonly #tmpVec = new Vector3();
  readonly #input: {
    damage: ShipDamageState;
    listDeg: number;
    sinkM: number;
    founderRemainingS: number | undefined;
  } = { damage: 'intact', listDeg: 0, sinkM: 0, founderRemainingS: undefined };
  readonly #breakupInput: {
    phase: SinkingPhase;
    progress: number;
    sinkM: number;
    pitchRad: number;
    rollRad: number;
    sinkRateMps: number;
    variant: SinkingVariant;
    immersion: number;
    allowHullBreak: boolean;
  } = {
    phase: 'AFLOAT',
    progress: 0,
    sinkM: 0,
    pitchRad: 0,
    rollRad: 0,
    sinkRateMps: 0,
    variant: 'bowFirst',
    immersion: 0,
    allowHullBreak: true,
  };

  #profile: ShipClassProfile;
  #controller: SinkingController;
  #breakup: BreakupController;
  #seedSalt = 0;
  #forcedVariant: SinkingVariant | undefined;
  #preview: PreviewDamage = null;
  #previewSide = 1;
  #timeScale = 1;
  #navLightsLit = false;
  #scarCount = 0;
  #heaveM = 0;
  #pitchRad = 0;
  #rollRad = 0;
  #anchored = false;
  #anchorX = 0;
  #anchorZ = 0;
  #funnelSplashed = false;
  #seenBreaks = 0;
  #splitSeam: 'none' | 'fore' | 'aft' = 'none';
  #structured = false;
  #structure: ShipStructureState | undefined;
  #metricsOf: ShipStructureState | null = null;
  #metrics: StructuralMetrics | null = null;
  #damageState: ShipDamageState = 'intact';
  #foamFade = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    state: NavalShipState,
    materials: MerchantMaterialSet,
    lighting: LightingConfig,
    naval: NavalEffects | null,
    profile: ShipClassProfile,
    meshName = 'merchantShip',
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    debris: ShipDebrisPool | null = null,
    quality?: QualityProfile,
  ) {
    this.id = state.id;
    this.#scene = scene;
    this.#materials = materials;
    this.#naval = naval;
    this.#debris = debris;
    this.#waves = waves;
    this.#profile = profile;
    const seed = hashSeed(state.id);
    this.#wearSeed = seed;
    if (state.convoyType) {
      this.#load = convoyLoad(state.convoyType, seed);
      if (quality)
        this.#wake = new SurfaceWake(scene, quality, lighting, waves, {
          ...DEFAULT_UBOAT_WAKE_CONFIG,
          namePrefix: state.id,
          sternWakeOffsetM: -55,
          bowStartZ: 58,
          bowEndZ: 18,
          bowHalfBeamM: 8.25,
          bowBandWidthM: 3,
          sternStartHalfW: 5,
          sternEndHalfW: 15,
          wakeNodeSpacingM: 6,
          fullEffectSpeedMps: 4.8,
          wakeDecayPerS: 0.025,
          washFullRpm: 0,
        });
    }
    const cls = getVesselClassConfig(state.shipClass);
    this.#maxSpeedMps = cls.navigation.maxSpeedMps;
    this.#dynamics = cls.structure ? new HullSinkingView(cls.structure) : null;
    this.#controller = new SinkingController(profile, seed);
    this.#breakup = new BreakupController(seed, this.#controller.variant);
    this.#emitter = naval ? naval.createShipEmitter(profile) : null;
    this.#emitter?.setFunnels([[0, 19.85, -5.2]], 1.35);

    const root = new Mesh(meshName, scene);
    root.isPickable = false;
    root.rotationQuaternion = null;
    this.root = root;
    this.#collisionTarget = {
      kind: 'merchant',
      variant: state.variant,
      root,
      distant: false,
      getPartNode: (id) => this.#partNodes.get(id),
      getPartWorldPivot: (id) => this.#worldPivots.get(id),
    };

    const aftBody = new TransformNode(`${meshName}_aftBody`, scene);
    const foreBody = new TransformNode(`${meshName}_foreBody`, scene);
    for (const body of [aftBody, foreBody]) {
      body.parent = root;
      body.rotationQuaternion = null;
    }
    foreBody.setEnabled(false);
    this.#bodies = [aftBody, foreBody];

    this.#buildModularParts(meshName, aftBody);
    if (this.#load && state.convoyType) {
      root.scaling.y = this.#load.height;
      const type = state.convoyType;
      if (type !== 'tanker') {
        for (const [i, id] of (['hatch1', 'hatch4'] as const).entries()) {
          const passenger = type === 'transport' || type === 'rescue';
          if (!passenger && type !== 'heavy' && ((seed >> i) & 1) === 0) continue;
          const h = passenger ? 3.5 : type === 'heavy' ? 2.6 : 1.55;
          const cargo = CreateBox(
            state.id + '_load' + i,
            { width: passenger ? 9 : 5.8, height: h, depth: passenger ? 11 : 6.4 },
            scene,
          );
          cargo.material = passenger ? materials.bySlot.superstructure : materials.bySlot.deck;
          cargo.parent = this.#partNodes.get(id)!;
          cargo.position.y = h * 0.5 + 0.35;
          cargo.isPickable = false;
        }
      }
      if (seed % 4 === 0) {
        const slit = CreateBox(
          state.id + '_curtain',
          { width: 0.72, height: 0.095, depth: 0.03 },
          scene,
        );
        slit.material = materials.curtainedWindow;
        slit.parent = this.#partNodes.get('midships')!;
        slit.position.set(1.34, MERCHANT_DIMENSIONS.midshipsFreeboardM + 7.5, 11.56);
        slit.isPickable = false;
      }
    }
    if (state.variant) {
      const variant = state.variant;
      this.#shortMasts = variant !== 'freighter';
      for (const id of ['foremast', 'mainmast'] as const)
        this.#partNodes.get(id)!.scaling.y = mastScale[variant];
      this.#partNodes.get('funnel')!.scaling.x =
        variant === 'coaster' ? 0.78 : variant === 'tanker' ? 1.25 : 1;
      if (variant === 'tanker') {
        // Raised pipe runs follow their respective sections through a fracture.
        for (const side of [-1, 1]) {
          const model = new MeshBuilder();
          for (const x of [-2, 0, 2]) model.place({ x }, box(model, 0.6, 0.6, 30, 0.25, 1));
          for (const z of [-12, 0, 12]) model.place({ z }, box(model, 7, 1.3, 1.5));
          const pipes = new Mesh(meshName + (side === 1 ? '_manifold' : '_aftManifold'), scene);
          applyMeshData(pipes, model.toMeshData());
          pipes.material = materials.bySlot.superstructure;
          const part = side === 1 ? 'bow' : 'stern';
          pipes.parent = this.#partNodes.get(part)!;
          const pivot = this.#basePivots.get(part)!;
          pipes.position.set(0, 7 - pivot[1], side * 30 - pivot[2]);
          pipes.isPickable = false;
        }
      }
      this.#distant = new Mesh(meshName + '_silhouette', scene);
      applyMeshData(this.#distant, silhouette(variant));
      this.#distant.material = materials.bySlot.hull;
      this.#distant.parent = root;
      this.#distant.isPickable = false;
      this.#distant.setEnabled(false);
    }
    // Interiors are built at load (cached per class), never at the first hit.
    this.#interior = new ShipInteriorView(
      scene,
      meshName,
      buildShipInterior(MERCHANT_INTERIOR_SPEC),
      materials.interiorMaterial,
      this.#interiorPlacement,
    );
    if (!lighting.blackout) this.#buildNavLights();
    this.#buildBreaches();
    this.applyLighting(lighting);
    this.update(state, 0, 0);
  }

  get profile(): ShipClassProfile {
    return this.#profile;
  }

  get phase(): SinkingPhase {
    const dyn = this.#dynamics;
    if (!this.#structured || !dyn) return this.#controller.phase;
    if (dyn.allSubmerged) return 'SUBMERGED';
    if (
      dyn.broken ||
      ((this.#damageState === 'heavilyDamaged' || this.#damageState === 'sunk') &&
        (dyn.sinkRateMps > 0.05 || dyn.aft.sinkM > 3.2))
    ) {
      return 'SINKING';
    }
    if (this.#damageState === 'heavilyDamaged' || this.#damageState === 'sunk') return 'UNSTABLE';
    return this.#damageState === 'damaged' ? 'DAMAGED' : 'AFLOAT';
  }

  /** Read-only view of the presentation state (diagnostics, dev sandbox, tests). */
  get presentation(): SinkingController {
    return this.#controller;
  }

  getCameraCollisionTarget(): VesselCameraCollisionTarget {
    this.#collisionTarget.distant = this.#far;
    return this.#collisionTarget;
  }

  /** Read-only view of structural breakup state (diagnostics, tests). */
  get breakup(): BreakupController {
    return this.#breakup;
  }

  /** Simulation-driven hull fracture seam once girder failure splits the merchant in two. */
  get splitSeam(): 'none' | 'fore' | 'aft' {
    return this.#splitSeam;
  }

  applyLighting(lighting: LightingConfig): void {
    this.#wake?.applyLighting(lighting);
    this.#navLightsLit = lighting.navLightIntensity > 0.01;
    const s = lighting.navLightIntensity;
    this.#navLightMats[0]?.emissiveColor.set(0.15 * s, 0.92 * s, 0.32 * s); // starboard green
    this.#navLightMats[1]?.emissiveColor.set(0.98 * s, 0.16 * s, 0.12 * s); // port red
    this.#navLightMats[2]?.emissiveColor.set(0.95 * s, 0.9 * s, 0.72 * s); // masthead white
    this.#syncNavLights();
  }

  setQuality(profile: QualityProfile): void {
    this.#detailM = MERCHANT_DETAIL_M * profile.lodDistanceScale;
    this.#wake?.setQuality(profile);
  }

  registerImpact(localX: number, localZ: number, depthM: number, power = 1): void {
    if (this.#disposed) return;
    const pwr = clamp(power, 0.25, 1.5);
    const slot = this.#breaches[this.#scarCount % MAX_IMPACT_SCARS];
    this.#scarCount++;
    const clampedZ = clamp(localZ, -50, 50);
    const side: 1 | -1 = localX >= 0 ? 1 : -1;

    if (slot) {
      const scarY = clamp(-depthM * 0.35 + 0.85, -2.2, 2.8);
      const hullW = merchantHalfWidth(clampedZ, scarY);
      // Estimate local hull longitudinal tangent slope so the breach hugs curved bow/stern plating.
      const wFore = merchantHalfWidth(clamp(clampedZ + 1.5, -55, 55), scarY);
      const wAft = merchantHalfWidth(clamp(clampedZ - 1.5, -55, 55), scarY);
      const tangentYaw = Math.atan2(wFore - wAft, 3.0) * side;

      // Parent breach to the struck hull section so it stays locked to that half if the hull splits!
      const sectionId = hullPartAt(clampedZ);
      const sectionNode = this.#partNodes.get(sectionId) ?? this.root;
      const sectionPivot = this.#basePivots.get(sectionId) ?? [0, 0, 0];

      slot.root.parent = sectionNode;
      slot.root.position.set(
        side * hullW - sectionPivot[0],
        scarY - sectionPivot[1],
        clampedZ - sectionPivot[2],
      );
      // Rotate 180 deg around Y for port hits so outward face (+X -> -X) keeps clean front winding.
      slot.root.rotation.set(0, (side > 0 ? 0 : Math.PI) - tangentYaw, 0);
      slot.root.scaling.set(1, 1, 1);
      slot.root.setEnabled(true);
      slot.ember.setEnabled(true);
      slot.active = true;
      slot.ageS = 0;
    }
    const breachY = clamp(-depthM * 0.35 + 0.85, -2.2, 2.8);
    this.#addOpening('torpedo', side, breachY, clampedZ, pwr);
    // Smoke from the torn hold above water; escaping air bubbles once it is submerged.
    this.#emitter?.addDamagePoint(
      side * (merchantHalfWidth(clampedZ, breachY) - 0.8),
      breachY,
      clampedZ,
    );

    // Fire and smoke break out across the struck hold and deckhouse above the breach.
    this.#emitter?.addDamagePoint(side * 3.4, this.#profile.hull.deckM + 0.5, clampedZ);
    this.#emitter?.addDamagePoint(
      side * 1.1,
      this.#profile.hull.deckM + 1.1,
      clamp(clampedZ + side * 4.5, -48, 48),
    );
    this.#controller.applyImpact(localX, localZ, pwr);
    this.#breakup.recordImpact(localX, clampedZ, pwr);
    this.#previewSide = side;

    // Launch a dramatic burst of 3D tumbling timber planks, crates & twisted steel hull plates.
    if (this.#debris) {
      const m = this.root.getWorldMatrix();
      Vector3.TransformCoordinatesFromFloatsToRef(
        side * merchantHalfWidth(clampedZ, 2.5),
        2.8,
        clampedZ,
        m,
        this.#tmpVec,
      );
      const outX = (m.m[0] ?? 1) * side;
      const outZ = (m.m[2] ?? 0) * side;
      const total = Math.round(28 * this.#profile.explosion.scale * pwr);
      const woodRatio = this.#profile.explosion.woodRatio;
      const woodTotal = Math.round(total * woodRatio);
      const crateCount = Math.max(1, Math.round(woodTotal * 0.34));
      const woodCount = Math.max(1, woodTotal - crateCount);
      const steelCount = Math.max(4, total - woodTotal);
      this.#debris.spawnBurst(
        this.#tmpVec.x,
        this.#tmpVec.y,
        this.#tmpVec.z,
        outX,
        outZ,
        woodCount,
        crateCount,
        steelCount,
        1.24 * Math.sqrt(this.#profile.explosion.scale * pwr),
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
    const clampedZ = clamp(localZ, -52, 52);
    const side: 1 | -1 = localX >= 0 ? 1 : -1;

    // Place a smaller localized shell scar on the hull plating (distinct from a torpedo breach).
    if (zone !== 'superstructure') {
      const slot = this.#breaches[this.#scarCount % MAX_IMPACT_SCARS];
      this.#scarCount++;
      if (slot) {
        const scarY = clamp(localY, -1.0, this.#profile.hull.deckM - 0.3);
        const hullW = merchantHalfWidth(clampedZ, scarY);
        const wFore = merchantHalfWidth(clamp(clampedZ + 1.5, -55, 55), scarY);
        const wAft = merchantHalfWidth(clamp(clampedZ - 1.5, -55, 55), scarY);
        const tangentYaw = Math.atan2(wFore - wAft, 3.0) * side;
        const sectionId = hullPartAt(clampedZ);
        const sectionNode = this.#partNodes.get(sectionId) ?? this.root;
        const sectionPivot = this.#basePivots.get(sectionId) ?? [0, 0, 0];

        slot.root.parent = sectionNode;
        slot.root.position.set(
          side * hullW - sectionPivot[0],
          scarY - sectionPivot[1],
          clampedZ - sectionPivot[2],
        );
        slot.root.rotation.set(0, (side > 0 ? 0 : Math.PI) - tangentYaw, 0);
        const s = clamp(0.36 + 0.1 * pwr, 0.32, 0.56);
        slot.root.scaling.set(s, s, s);
        slot.root.setEnabled(true);
        slot.ember.setEnabled(fireIgnited);
        slot.active = true;
        slot.ageS = 0;
      }
      this.#addOpening(
        'shell',
        side,
        clamp(localY, -1.0, this.#profile.hull.deckM - 0.3),
        clampedZ,
        pwr,
      );
    }

    // Localized fire/smoke source at the exact struck zone.
    if (fireIgnited || zone === 'machinery' || zone === 'deck' || zone === 'superstructure') {
      const smokeY =
        zone === 'superstructure'
          ? Math.max(this.#profile.hull.deckM + 2.5, localY)
          : Math.max(this.#profile.hull.deckM + 0.35, localY + 0.6);
      this.#emitter?.addDamagePoint(clamp(localX, -7.2, 7.2), smokeY, clampedZ);
    }

    // Subtle localized impact shudder (clearly lighter than a torpedo keel blast).
    this.#controller.applyImpact(localX, clampedZ, pwr * 0.24);
    this.#previewSide = side;

    if (this.#debris) {
      const m = this.root.getWorldMatrix();
      Vector3.TransformCoordinatesFromFloatsToRef(localX, localY, clampedZ, m, this.#tmpVec);
      const outX = (m.m[0] ?? 1) * side;
      const outZ = (m.m[2] ?? 0) * side;
      const splinters = Math.max(2, Math.round(4 * pwr));
      this.#debris.spawnBurst(
        this.#tmpVec.x,
        this.#tmpVec.y,
        this.#tmpVec.z,
        outX,
        outZ,
        zone === 'deck' ? splinters : 1,
        zone === 'deck' ? 1 : 0,
        splinters,
        0.72 * Math.sqrt(pwr),
      );
    }
  }

  /**
   * Dev sandbox: presentation profile and sinking variant (undefined = seeded). Restarts the
   * presentation from scratch with a fresh seed; gameplay state is untouched.
   */
  setPresentation(profile: ShipClassProfile, variant: SinkingVariant | undefined): void {
    this.#profile = profile;
    this.#forcedVariant = variant;
    if (this.#emitter) this.#emitter.profile = profile;
    this.resetPresentation();
  }

  /** Dev sandbox: forces a damage state for the presentation (null = follow gameplay). */
  setPreviewDamage(damage: PreviewDamage): void {
    this.#preview = damage;
  }

  /** Dev sandbox: speeds the sinking presentation up (1 = real time). */
  setTimeScale(scale: number): void {
    this.#timeScale = clamp(scale, 0.1, 50);
  }

  /** Dev sandbox: a fresh, intact-looking vessel (breaches, breakup, detached parts & pose cleared). */
  resetPresentation(): void {
    this.#seedSalt++;
    const seed = hashSeed(this.id, this.#seedSalt);
    this.#controller = new SinkingController(this.#profile, seed, this.#forcedVariant);
    this.#breakup.reset(seed, this.#controller.variant);
    this.#emitter?.resetDamage();

    // Restore every modular part back to its intact parent & pivot.
    for (const [id, node] of this.#partNodes) {
      const baseParent = this.#baseParents.get(id);
      const pivot = this.#basePivots.get(id) ?? [0, 0, 0];
      if (baseParent) node.parent = baseParent;
      node.position.set(pivot[0], pivot[1], pivot[2]);
      node.rotation.set(0, 0, 0);
      const isFrac =
        id === 'fractureForeOnMid' ||
        id === 'fractureForeOnBow' ||
        id === 'fractureAftOnMid' ||
        id === 'fractureAftOnStern';
      node.setEnabled(!isFrac);
    }
    for (const dp of this.#detachedParts) {
      dp.active = false;
      dp.inWater = false;
    }
    for (const slot of this.#breaches) {
      slot.root.parent = this.#partNodes.get('midships') ?? this.root;
      slot.root.setEnabled(false);
      slot.active = false;
      slot.ageS = 0;
    }
    this.#scarCount = 0;
    this.#anchored = false;
    this.#funnelSplashed = false;
    this.#splitSeam = 'none';
    this.#structured = false;
    this.#structure = undefined;
    this.#metricsOf = null;
    this.#metrics = null;
    this.#foamFade = 0;
    this.#dynamics?.reset();
    this.#seenBreaks = this.#dynamics?.breakCount ?? 0;
    for (const body of this.#bodies) {
      body.position.setAll(0);
      body.rotation.setAll(0);
    }
    this.#bodies[1].setEnabled(false);
    const opened = new Set(this.#openings.map((o) => o.part));
    this.#openings.length = 0;
    for (const part of opened) this.#rebuildHullPart(part);
    this.#exposureMask = 0;
    this.#interior.reset(this.#interiorPlacement);
  }

  /** Compartments currently drawn (diagnostics, tests). */
  get exposedInteriorCount(): number {
    return this.#interior.exposedCount;
  }

  /** Persistent hull openings cut so far (diagnostics, tests). */
  get hullOpeningCount(): number {
    return this.#openings.length;
  }

  readonly #interiorPlacement = (index: number): InteriorPlacement => {
    const c = MERCHANT_INTERIOR_SPEC.compartments[index]!;
    const part = hullPartAt((c.zMinM + c.zMaxM) / 2);
    return {
      parent: this.#partNodes.get(part) ?? this.root,
      origin: this.#basePivots.get(part) ?? [0, 0, 0],
    };
  };

  /**
   * Cuts a persistent torn opening into the struck hull section (event time only) and
   * exposes the compartments behind it.
   */
  #addOpening(kind: 'torpedo' | 'shell', side: 1 | -1, y: number, z: number, power: number): void {
    const cfg = MERCHANT_OPENINGS;
    if (this.#openings.length >= cfg.max) return;
    const part = hullPartAt(z);
    const pivot = this.#basePivots.get(part) ?? [0, 0, 0];
    const radii = kind === 'torpedo' ? cfg.torpedoM : cfg.shellM;
    const scale = clamp(Math.sqrt(power), 0.6, 1.3);
    this.#openings.push({
      part,
      zM: z,
      radiusM: radii[1] * scale,
      cut: {
        axis: 'x',
        side,
        transverseM: y - pivot[1],
        zM: z - pivot[2],
        transverseRadiusM: radii[0] * scale,
        longitudinalRadiusM: radii[1] * scale,
        depthM: cfg.foldDepthM * scale * (kind === 'torpedo' ? 1 : 0.2),
        seed: Math.round(z * 9 + y * 7 + side * 5) + this.#openings.length * 131 + this.#seedSalt,
      },
    });
    this.#rebuildHullPart(part);
    this.#syncInteriorExposure();
  }

  /** Rebuilds one hull section from its intact mesh and every opening it carries. */
  #rebuildHullPart(part: MerchantPartId): void {
    const data = buildMerchantModel().parts.find((p) => p.id === part);
    const meshes = this.#partMeshes.get(part);
    const node = this.#partNodes.get(part);
    if (!data || !meshes || !node) return;
    let shell: MeshData | null = data.meshes.find((m) => m.material === 'hull')?.data ?? null;
    const intactDamage = data.meshes.find((m) => m.material === 'damage')?.data;
    const damage: MeshData[] = intactDamage ? [intactDamage] : [];
    for (const o of this.#openings) {
      if (o.part !== part || !shell) continue;
      const result = cutMeshOpening(shell, o.cut);
      shell = result.shell;
      if (result.torn) damage.push(result.torn);
    }
    const hull = meshes.get('hull');
    if (hull) {
      if (shell) this.#paintHull(hull, shell);
      hull.setEnabled(shell !== null);
    }
    const merged = damage.length > 1 ? mergeMeshData(damage) : damage[0];
    const torn = meshes.get('damage');
    if (merged && torn) {
      applyMeshData(torn, merged);
      torn.setEnabled(true);
    } else if (merged) meshes.set('damage', this.#createPartMesh(part, 'damage', merged, node));
    else torn?.setEnabled(false);
  }

  #paintHull(mesh: Mesh, data: MeshData) {
    if (!this.#load) {
      applyMeshData(mesh, data);
      return;
    }
    // Keep the shared PBR textures and geometry cache immutable. Vary oxide streaks by station.
    const colors = data.colors.slice();
    const tint = 0.76 + (0.36 * ((this.#wearSeed >>> 16) & 255)) / 255;
    for (let i = 0; i < colors.length / 4; i++) {
      const z = data.positions[3 * i + 2]!;
      const rust = Math.max(0, Math.sin(0.73 * z + (this.#wearSeed % 31)) - 0.6) * 0.85;
      colors[i * 4] = colors[i * 4]! * (tint + rust);
      colors[i * 4 + 1] = colors[i * 4 + 1]! * (tint - rust * 0.44);
      colors[i * 4 + 2] = colors[i * 4 + 2]! * (tint - rust * 0.85);
    }
    applyMeshData(mesh, { ...data, colors });
  }

  #createPartMesh(
    part: MerchantPartId,
    slot: MerchantMaterialSlot,
    data: MeshData,
    parent: TransformNode,
  ): Mesh {
    const mesh = new Mesh(`${this.root.name}_${part}_${slot}`, this.#scene);
    if (slot === 'hull') this.#paintHull(mesh, data);
    else applyMeshData(mesh, data);
    mesh.material = this.#materials.bySlot[slot];
    mesh.parent = parent;
    mesh.isPickable = false;
    mesh.receiveShadows = false;
    return mesh;
  }

  /** Shows the compartments behind openings, open fractures and blown hatches. */
  #syncInteriorExposure(): void {
    const list = this.#interiorOpenings;
    list.length = 0;
    for (const o of this.#openings) list.push({ zM: o.zM, radiusM: o.radiusM });
    const mask = this.#exposureMask;
    if (mask & 1) list.push({ zM: MERCHANT_BREAK_Z.fore, radiusM: 1 });
    if (mask & 2) list.push({ zM: MERCHANT_BREAK_Z.aft, radiusM: 1 });
    for (let i = 0; i < MERCHANT_HATCH_Z.length; i++) {
      if (mask & (4 << i)) list.push({ zM: MERCHANT_HATCH_Z[i]!, radiusM: 2 });
    }
    this.#interior.setExposed(
      exposedCompartments(MERCHANT_INTERIOR_SPEC.compartments, list, this.#exposure),
    );
  }

  #setExposureBit(bit: number, on: boolean): void {
    const mask = on ? this.#exposureMask | bit : this.#exposureMask & ~bit;
    if (mask === this.#exposureMask) return;
    this.#exposureMask = mask;
    this.#syncInteriorExposure();
  }

  /** Updates wave buoyancy, sinking presentation and progressive structural breakup. Allocation-free. */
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
    if (this.#distant) {
      const distance = cameraPos
        ? Math.hypot(cameraPos.x - state.positionM.x, cameraPos.z - state.positionM.z, cameraPos.y)
        : 0;
      const far =
        distance > this.#detailM * zoom * (this.#far ? 0.9 : 1) &&
        state.damageState === 'intact' &&
        !this.#preview;
      if (far !== this.#far) {
        this.#far = far;
        this.#distant.setEnabled(far);
        this.#partNodes.get('midships')?.setEnabled(!far);
      }
    }
    const dt = Math.max(0, dtS);
    const scaledDt = dt * this.#timeScale;
    const c = this.#controller;
    c.update(this.#sinkingInput(state), scaledDt);

    const structure = state.structure;
    if (this.#structure?.hits && structure?.hits === 0) this.resetPresentation();
    this.#structure = structure;
    this.#damageState = state.damageState;
    const dyn =
      this.#dynamics &&
      structure &&
      state.hullMotion !== undefined &&
      this.#preview === null &&
      this.#forcedVariant === undefined
        ? this.#dynamics
        : null;
    this.#structured = dyn !== null;
    if (dyn) {
      if (dyn.broken && !state.hullMotion?.fore) {
        this.resetPresentation();
      }
      dyn.update(state.hullMotion, previousMotion, alpha, timeS);
    }
    const metrics = structure && this.#dynamics ? this.#metricsFor(structure) : null;

    const dynSinkM = dyn ? dyn.aft.sinkM : c.sinkM;
    const dynPitchRad = dyn ? dyn.aft.pitchRad : c.pitchRad;
    const dynRollRad = dyn ? dyn.aft.rollRad : c.rollRad;
    const dynPivotZ = dyn ? dyn.aft.pivotZ : c.pivotZ;
    const dynSinkRate = dyn ? dyn.sinkRateMps : c.sinkRateMps;
    const dynImmersion = dyn
      ? clamp(
          (dynSinkM + Math.abs(Math.sin(dynPitchRad)) * 18 + Math.abs(Math.sin(dynRollRad)) * 5) /
            Math.max(10, this.#profile.hull.airDraftM + 2),
          0,
          1,
        )
      : c.immersion;
    const dynProgress = dyn
      ? clamp(
          Math.max(
            dynSinkM / Math.max(8, this.#profile.hull.airDraftM * 0.85),
            dyn.broken ? 0.56 : 0,
          ),
          0,
          1,
        )
      : c.progress;
    const dynVariant: SinkingVariant = dyn
      ? Math.abs(dynRollRad) > 0.52
        ? 'capsize'
        : dynPitchRad > 0.05
          ? 'bowFirst'
          : dynPitchRad < -0.05
            ? 'sternFirst'
            : c.variant
      : c.variant;

    // Advance structural breakup controller driven by current sinking pose & progress.
    // In structured gameplay, cosmetic hull splitting is suppressed so the simulation's girder
    // failure (`dyn.broken`) exclusively triggers catastrophic two-section hull separation.
    const bi = this.#breakupInput;
    bi.phase = this.phase;
    bi.progress = dynProgress;
    bi.sinkM = dynSinkM;
    bi.pitchRad = dynPitchRad;
    bi.rollRad = dynRollRad;
    bi.sinkRateMps = dynSinkRate;
    bi.variant = dynVariant;
    bi.immersion = dynImmersion;
    bi.allowHullBreak = dyn === null;
    this.#breakup.update(bi, scaledDt);

    // Mortally hit ships lose way gradually instead of snapping.
    const headingRad = state.headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);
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

    const hBow = sampleWaveHeight(
      x + sinH * BUOYANCY_HALF_LENGTH_M,
      z + cosH * BUOYANCY_HALF_LENGTH_M,
      timeS,
      this.#waves,
    );
    const hStern = sampleWaveHeight(
      x - sinH * BUOYANCY_HALF_LENGTH_M,
      z - cosH * BUOYANCY_HALF_LENGTH_M,
      timeS,
      this.#waves,
    );
    const hStbd = sampleWaveHeight(
      x + cosH * BUOYANCY_HALF_BEAM_M,
      z - sinH * BUOYANCY_HALF_BEAM_M,
      timeS,
      this.#waves,
    );
    const hPort = sampleWaveHeight(
      x - cosH * BUOYANCY_HALF_BEAM_M,
      z + sinH * BUOYANCY_HALF_BEAM_M,
      timeS,
      this.#waves,
    );

    const targetHeave = (hBow + hStern + hStbd + hPort) * 0.22;
    const targetPitch = clamp(
      Math.atan2(hStern - hBow, BUOYANCY_HALF_LENGTH_M * 2) * 0.72,
      -MAX_WAVE_PITCH_RAD,
      MAX_WAVE_PITCH_RAD,
    );
    const targetRoll = clamp(
      Math.atan2(hStbd - hPort, BUOYANCY_HALF_BEAM_M * 2) * 0.72,
      -MAX_WAVE_ROLL_RAD,
      MAX_WAVE_ROLL_RAD,
    );

    const heaveBlend = dt > 0 ? 1 - Math.exp(-dt * 1.4) : 1;
    const rotBlend = dt > 0 ? 1 - Math.exp(-dt * 1.1) : 1;
    this.#heaveM += (targetHeave - this.#heaveM) * heaveBlend;
    this.#pitchRad += (targetPitch - this.#pitchRad) * rotBlend;
    this.#rollRad += (targetRoll - this.#rollRad) * rotBlend;

    if (dyn && dyn.breakCount > this.#seenBreaks) {
      this.#seenBreaks = dyn.breakCount;
      this.#splitMerchantHull(dyn);
    }

    // Waves move the hull less and less as it floods; the sinking pose takes over.
    const coupling = dyn
      ? dyn.allSubmerged || dyn.aft.resting
        ? 0
        : clamp(1 - dynSinkM / 6.5, 0, 1)
      : c.waveCoupling;
    if (dyn && dyn.broken && this.#splitSeam !== 'none') {
      // Catastrophic two-body split: each half pitches, rolls, drifts and sinks independently.
      this.root.position.set(x, 0, z);
      this.root.rotation.set(0, headingRad, 0);
      const alongBody = clamp((state.hullMotion?.secondsSinceBreak ?? 0) / 2.2, 0, 1);
      const seamZ = this.#splitSeam === 'fore' ? MERCHANT_BREAK_Z.fore : MERCHANT_BREAK_Z.aft;
      this.#applyBody(
        this.#bodies[0],
        dyn.aft,
        x,
        z,
        sinH,
        cosH,
        timeS,
        alongBody,
        -dyn.layout.halfLengthM,
        seamZ,
      );
      if (dyn.fore.active) {
        this.#applyBody(
          this.#bodies[1],
          dyn.fore,
          x,
          z,
          sinH,
          cosH,
          timeS,
          alongBody,
          seamZ,
          dyn.layout.halfLengthM,
        );
      }
    } else {
      const tilt = state.contactMotion;
      const pitch =
        this.#pitchRad * coupling +
        dynPitchRad +
        c.vibrationPitchRad +
        (tilt?.pitchDeg ?? 0) * DEG_TO_RAD;
      // Presentation roll is positive starboard down; Babylon +rz lifts starboard.
      const roll =
        this.#rollRad * coupling -
        dynRollRad -
        c.vibrationRollRad -
        (tilt?.rollDeg ?? 0) * DEG_TO_RAD;
      pivotRootOffset(pitch, headingRad, dynPivotZ, this.#offset);
      this.root.position.set(
        x + this.#offset.x,
        this.#heaveM * coupling - dynSinkM + this.#offset.y + c.vibrationY,
        z + this.#offset.z,
      );
      this.root.rotation.set(pitch, headingRad, roll);
      this.#bodies[0].position.setAll(0);
      this.#bodies[0].rotation.setAll(0);
    }

    if (this.#load) this.root.position.y -= this.#load.draft * coupling;
    if (this.#wake) {
      const pose = this.#wakePose;
      pose.x = x;
      pose.z = z;
      pose.speedMps = state.speedMps;
      pose.headingRad = headingRad;
      this.#wake.update(pose, coupling, timeS, dt);
    }
    // Apply modular hull section, funnel & mast transforms before refreshing world matrices.
    this.#applyBreakupPoses();
    this.root.computeWorldMatrix(true);
    this.#bodies[0].computeWorldMatrix(true);
    if (dyn?.fore.active && this.#splitSeam !== 'none') this.#bodies[1].computeWorldMatrix(true);

    // Process breakup events (world-space splashes, fracture bursts, detached hatches/lifeboats).
    this.#breakup.drainEvents(this.#handleBreakupEvent);
    this.#checkFunnelSplash();
    this.#updateDetachedParts(timeS, scaledDt);
    this.#updateBreachEmbers(timeS, scaledDt);

    const e = this.#emitter;
    if (e) {
      const submerged = dyn ? dyn.allSubmerged : c.phase === 'SUBMERGED';
      const artFire = state.artilleryDamage?.fireIntensity ?? 0;
      e.world.copyFrom(this.#bodies[0].getWorldMatrix());
      e.worldB.copyFrom(
        dyn?.fore.active && this.#splitSeam !== 'none' ? this.#bodies[1].getWorldMatrix() : e.world,
      );
      e.headingRad = headingRad;
      e.visualTier = visualDestructionTierOf({
        damageState: state.damageState,
        hullIntegrity: metrics?.hullIntegrity,
        brokenJoint: dyn?.broken ? dyn.brokenJoint : this.#breakup.breakState === 'broken' ? 1 : -1,
        openBreaches: this.#openings.length,
        maxFire: Math.max(metrics?.maxFire ?? 0, artFire, c.fire),
        survivalState: state.survivalState,
      });
      if (dyn && structure) {
        const secFire = metrics?.maxFire ?? 0;
        const maxDamage = 1 - (metrics?.hullIntegrity ?? 1);
        const fireLvl = Math.max(secFire, artFire * 0.9);
        if (e.pointCount === 0 && (fireLvl > 0.08 || maxDamage > 0.1)) {
          // Ensure off-screen / scripted damage still emits persistent compartment smoke & fire.
          for (let i = 0; i < structure.sections.length; i++) {
            const sec = structure.sections[i]!;
            const lay = dyn.layout.sections[i]!;
            if (sec.fire < 0.05 && sec.visualDamage < 0.2) continue;
            const zMid = (lay.zMinM + lay.zMaxM) * 0.5;
            e.addDamagePoint(
              clamp(sec.floodSide, -1, 1) * 2.5,
              this.#profile.hull.deckM + 0.7,
              zMid,
              Math.max(sec.fire, 0.25 * sec.visualDamage),
              this.#bodyIndexAt(zMid),
            );
          }
        } else if (this.#splitSeam !== 'none') {
          for (let k = 0; k < e.pointCount; k++) {
            e.pointBody[k] = this.#bodyIndexAt(e.points[k * 3 + 2] ?? 0);
          }
        }
        e.smoke =
          fireLvl > 0.03 || maxDamage > 0.08
            ? clamp(0.45 + 0.55 * Math.max(fireLvl, maxDamage), 0, 1)
            : 0;
        e.fire = fireLvl > 0.05 ? clamp(fireLvl * 1.15, 0, 1) : 0;
        const aftBubble =
          dyn.aft.sinkM > 1 && dyn.aft.sinkM < 75 && !dyn.aft.resting ? dyn.aft.sinkRateMps : 0;
        const foreBubble =
          dyn.fore.active && dyn.fore.sinkM > 1 && dyn.fore.sinkM < 75 && !dyn.fore.resting
            ? dyn.fore.sinkRateMps
            : 0;
        e.bubbles = clamp(Math.max(aftBubble, foreBubble) / 1.1, 0, 1);
        if (!submerged && (dynSinkRate > 0.02 || dynSinkM > 0.8)) {
          this.#foamFade = clamp(0.32 + dynSinkRate, 0, 1);
        } else {
          this.#foamFade = Math.max(0, this.#foamFade - scaledDt / 25);
        }
        e.foam = this.#foamFade;
        const foamZOff = dyn.broken ? dyn.breakZ : dynPivotZ;
        e.foamX = x + sinH * foamZOff;
        e.foamZ = z + cosH * foamZOff;
        e.creaks = dyn.creakCount;
        e.plunges = dyn.plungeCount;
      } else {
        e.smoke = Math.min(1, Math.max(c.smoke, artFire * 0.85));
        e.fire = Math.min(1, Math.max(c.fire, artFire * 0.9));
        e.bubbles = c.bubbles;
        e.foam = c.foam;
        e.foamX = x + sinH * c.pivotZ;
        e.foamZ = z + cosH * c.pivotZ;
        e.creaks = c.creakCount;
        e.plunges = c.plungeCount;
      }
      // Merchant funnel exhaust: alive while boilers steam, darker when burning, dead once drowned/sunk.
      const propulsion = metrics
        ? metrics.propulsion
        : state.damageState === 'heavilyDamaged' || state.damageState === 'sunk'
          ? 0
          : 1;
      const boilerSec = structure?.sections[3];
      const engineSec = structure?.sections[2];
      const drowned = (boilerSec?.flooding ?? 0) >= 0.55 || this.#breakup.funnelPose.detached;
      const alive = state.damageState !== 'sunk' && !submerged;
      const speedFrac = clamp(state.speedMps / Math.max(1, this.#maxSpeedMps), 0, 1);
      const funnelCfg = NAVAL_FX_CONFIG.funnel;
      e.funnelExhaust[0] =
        alive && !drowned && propulsion >= 0.12
          ? (funnelCfg.idleExhaust + (1 - funnelCfg.idleExhaust) * speedFrac) *
            (0.25 + 0.75 * propulsion) *
            (this.#load?.exhaust ?? 1)
          : 0;
      const machFire = Math.max(boilerSec?.fire ?? 0, engineSec?.fire ?? 0);
      e.funnelSoot[0] = clamp((this.#load ? 0.6 : 0.14) + 0.2 * speedFrac + machFire * 0.9, 0, 1);
      e.funnelBody[0] = this.#splitSeam === 'aft' ? 1 : 0;
      e.velX = sinH * state.speedMps;
      e.velZ = cosH * state.speedMps;
    }
    this.#syncNavLights();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#naval && this.#emitter) this.#naval.releaseShipEmitter(this.#emitter);
    this.#wake?.dispose();
    // Explicitly dispose detached world-space nodes so unparented hatches/lifeboats never leak.
    for (const dp of this.#detachedParts) {
      if (dp.active) {
        this.#partNodes.get(dp.partId)?.dispose(false, false);
      }
    }
    for (const mat of this.#navLightMats) mat.dispose();
    this.#navLightMats.length = 0;
    this.root.dispose(false, false);
  }

  // --- modular setup -----------------------------------------------------------------------

  #buildModularParts(meshName: string, bodyRoot: TransformNode): void {
    const model = buildMerchantModel();
    // Pass 1: create TransformNodes for every structural part.
    for (const part of model.parts) {
      const node = new TransformNode(`${meshName}_${part.id}`, this.#scene);
      node.rotationQuaternion = null;
      this.#partNodes.set(part.id, node);
      this.#basePivots.set(part.id, part.pivot);
      this.#worldPivots.set(part.id, part.worldPivot);
    }

    // Pass 2: link hierarchy, set pivots & populate meshes per material slot.
    for (const part of model.parts) {
      const node = this.#partNodes.get(part.id)!;
      const parentNode =
        part.parent === 'root' ? bodyRoot : (this.#partNodes.get(part.parent) ?? bodyRoot);
      node.parent = parentNode;
      this.#baseParents.set(part.id, parentNode);
      node.position.set(part.pivot[0], part.pivot[1], part.pivot[2]);
      if (part.fractureOnly) node.setEnabled(false);

      const bySlot = new Map<MerchantMaterialSlot, Mesh>();
      this.#partMeshes.set(part.id, bySlot);
      for (const sub of part.meshes) {
        bySlot.set(sub.material, this.#createPartMesh(part.id, sub.material, sub.data, node));
      }
    }

    // Pre-allocate world-space physics slots for the 4 hatches and 4 lifeboats.
    for (let i = 0; i < HATCH_PART_IDS.length; i++) {
      this.#detachedParts.push(createDetachedRuntime(HATCH_PART_IDS[i]!, false, i * 1.7));
    }
    for (let i = 0; i < LIFEBOAT_PART_IDS.length; i++) {
      this.#detachedParts.push(createDetachedRuntime(LIFEBOAT_PART_IDS[i]!, true, 2.3 + i * 1.3));
    }
  }

  #buildNavLights(): void {
    const midships = this.#partNodes.get('midships') ?? this.root;
    const foremast = this.#partNodes.get('foremast') ?? this.root;
    const specs: ReadonlyArray<{
      name: string;
      parent: TransformNode;
      x: number;
      y: number;
      z: number;
    }> = [
      { name: `${this.id}_navStbd`, parent: midships, x: 8.18, y: 11.4, z: 11.5 },
      { name: `${this.id}_navPort`, parent: midships, x: -8.18, y: 11.4, z: 11.5 },
      // Masthead light sits on the foremast bracket (world y=24.5, z=27.6 relative to foremast pivot y=6.7, z=27.2).
      { name: `${this.id}_navMast`, parent: foremast, x: 0, y: 17.8, z: 0.42 },
    ];
    for (const s of specs) {
      const mesh = CreateBox(s.name, { width: 0.22, height: 0.24, depth: 0.22 }, this.#scene);
      mesh.position.set(s.x, s.y, s.z);
      mesh.parent = s.parent;
      mesh.isPickable = false;
      const mat = new StandardMaterial(`${s.name}_mat`, this.#scene);
      mat.disableLighting = true;
      mat.diffuseColor = Color3.Black();
      mat.specularColor = Color3.Black();
      mat.emissiveColor = Color3.Black();
      mesh.material = mat;
      this.#navLightMats.push(mat);
      this.#navLightMeshes.push(mesh);
    }
  }

  #buildBreaches(): void {
    const model = buildMerchantModel();
    const midships = this.#partNodes.get('midships') ?? this.root;
    for (let i = 0; i < MAX_IMPACT_SCARS; i++) {
      const breachRoot = new TransformNode(`${this.id}_breach_${i}`, this.#scene);
      breachRoot.rotationQuaternion = null;
      breachRoot.parent = midships;

      const scorch = new Mesh(`${this.id}_breachScorch_${i}`, this.#scene);
      applyMeshData(scorch, model.scorchQuadMesh);
      scorch.material = this.#materials.scorchMaterial;
      scorch.parent = breachRoot;
      scorch.isPickable = false;
      // Composite the lit scorch onto the opaque hull before the displaced ocean blends over it.
      scorch.alphaIndex = 0;

      const ember = new Mesh(`${this.id}_breachEmber_${i}`, this.#scene);
      applyMeshData(ember, buildBreachEmberCluster(3.1, 1.9, 1.15, i * 23 + 7));
      ember.material = this.#materials.emberMaterial;
      ember.parent = breachRoot;
      ember.isPickable = false;

      breachRoot.setEnabled(false);
      this.#breaches.push({ root: breachRoot, scorch, ember, active: false, ageS: 0 });
    }
  }

  // --- per-frame structural pose & detached part physics -----------------------------------

  #applyBreakupPoses(): void {
    const b = this.#breakup;
    const simSplit = this.#splitSeam !== 'none';
    if (!simSplit) {
      this.#applyPartPose('midships', b.midshipsPose);
      this.#applyPartPose('bow', b.bowPose);
      this.#applyPartPose('stern', b.sternPose);
    }
    this.#applyPartPose('funnel', b.funnelPose);
    this.#applyPartPose('foremast', b.foremastPose);
    this.#applyPartPose('mainmast', b.mainmastPose);

    const showFore = simSplit ? this.#splitSeam === 'fore' : b.showForeFracture;
    const showAft = simSplit ? this.#splitSeam === 'aft' : b.showAftFracture;
    this.#partNodes.get('rigging')?.setEnabled(!simSplit && b.riggingIntact && !this.#shortMasts);
    this.#partNodes.get('fractureForeOnMid')?.setEnabled(showFore);
    this.#partNodes.get('fractureForeOnBow')?.setEnabled(showFore);
    this.#partNodes.get('fractureAftOnMid')?.setEnabled(showAft);
    this.#partNodes.get('fractureAftOnStern')?.setEnabled(showAft);
    this.#setExposureBit(1, showFore);
    this.#setExposureBit(2, showAft);
  }

  /**
   * Catastrophic simulation girder failure: detaches the merchant's fore or aft hull section
   * onto `#bodies[1]` so both halves tilt, flood, burn and sink independently with torn interior
   * fracture bulkheads exposed.
   */
  #splitMerchantHull(dyn: HullSinkingView): void {
    if (this.#splitSeam !== 'none') return;
    const seam: 'fore' | 'aft' = dyn.breakZ >= 0 ? 'fore' : 'aft';
    this.#splitSeam = seam;
    const aftBody = this.#bodies[0];
    const foreBody = this.#bodies[1];
    foreBody.setEnabled(true);

    // Reset any lingering breakup offsets on hull sections before transferring to dual bodies.
    for (const id of ['midships', 'bow', 'stern'] as const) {
      const node = this.#partNodes.get(id);
      const pivot = this.#basePivots.get(id);
      if (node && pivot) {
        node.position.set(pivot[0], pivot[1], pivot[2]);
        node.rotation.set(0, 0, 0);
      }
    }
    if (seam === 'fore') {
      const bow = this.#partNodes.get('bow');
      if (bow) bow.parent = foreBody;
    } else {
      const stern = this.#partNodes.get('stern');
      const midships = this.#partNodes.get('midships');
      if (stern) stern.parent = aftBody;
      if (midships) midships.parent = foreBody;
    }

    const seamZ = seam === 'fore' ? MERCHANT_BREAK_Z.fore : MERCHANT_BREAK_Z.aft;
    this.#bodies[0].computeWorldMatrix(true);
    const m = this.#bodies[0].getWorldMatrix();
    Vector3.TransformCoordinatesFromFloatsToRef(0, 2.2, seamZ, m, this.#tmpVec);
    const wx = this.#tmpVec.x;
    const wy = this.#tmpVec.y;
    const wz = this.#tmpVec.z;
    if (this.#naval) {
      this.#naval.spawnStructuralBurst(wx, wy, wz, 'snap', 1.75);
      this.#naval.spawnStructuralBurst(wx, wy + 1.2, wz, 'boilerSteam', 1.45);
      if (wy > -this.#profile.hull.draughtM) this.#naval.spawnSplash(wx, wz, 2.3);
    }
    if (this.#debris) {
      const outX = m.m[0] ?? 1;
      const outZ = m.m[2] ?? 0;
      for (const side of [1, -1] as const) {
        this.#debris.spawnBurst(wx, Math.max(1, wy), wz, outX * side, outZ * side, 7, 3, 10, 1.25);
      }
    }
    if (this.#emitter) {
      this.#emitter.addDamagePoint(0, 3.8, seamZ - 1.5, 0.9, 0);
      this.#emitter.addDamagePoint(0, 3.8, seamZ + 1.5, 0.9, 1);
    }
  }

  #bodyIndexAt(z: number): 0 | 1 {
    if (this.#splitSeam === 'fore') return z > MERCHANT_BREAK_Z.fore ? 1 : 0;
    if (this.#splitSeam === 'aft') return z >= MERCHANT_BREAK_Z.aft ? 1 : 0;
    return 0;
  }

  /** Poses one broken merchant half with independent sinkage, pitch, roll, drift and local waves. */
  #applyBody(
    node: TransformNode,
    pose: HullBodyPose,
    worldX: number,
    worldZ: number,
    sinH: number,
    cosH: number,
    timeS: number,
    fragmentBlend: number,
    lo: number,
    hi: number,
  ): void {
    const coupling = pose.resting ? 0 : clamp(1 - pose.sinkM / 6.5, 0, 1);
    let heave = this.#heaveM;
    let wavePitch = this.#pitchRad;
    let waveRoll = this.#rollRad;
    if (fragmentBlend > 0 && coupling > 0) {
      const middle = (lo + hi) * 0.5 + pose.zShift;
      const span = Math.max(6, (hi - lo) * 0.42);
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
      const stbd = sampleWaveHeight(
        cx + cosH * BUOYANCY_HALF_BEAM_M,
        cz - sinH * BUOYANCY_HALF_BEAM_M,
        timeS,
        this.#waves,
      );
      const port = sampleWaveHeight(
        cx - cosH * BUOYANCY_HALF_BEAM_M,
        cz + sinH * BUOYANCY_HALF_BEAM_M,
        timeS,
        this.#waves,
      );
      heave += ((bow + stern + stbd + port) * 0.22 - heave) * fragmentBlend;
      wavePitch +=
        (clamp(Math.atan2(stern - bow, 2 * span) * 0.72, -MAX_WAVE_PITCH_RAD, MAX_WAVE_PITCH_RAD) -
          wavePitch) *
        fragmentBlend;
      waveRoll +=
        (clamp(
          Math.atan2(stbd - port, 2 * BUOYANCY_HALF_BEAM_M) * 0.72,
          -MAX_WAVE_ROLL_RAD,
          MAX_WAVE_ROLL_RAD,
        ) -
          waveRoll) *
        fragmentBlend;
    }
    const pitch = pose.pitchRad + wavePitch * coupling;
    const roll = -pose.rollRad + waveRoll * coupling;
    Matrix.RotationYawPitchRollToRef(pose.yawRad, pitch, roll, this.#bodyMatrix);
    Vector3.TransformCoordinatesFromFloatsToRef(0, 0, pose.pivotZ, this.#bodyMatrix, this.#tmpVec);
    node.position.set(
      -this.#tmpVec.x,
      -pose.sinkM - this.#tmpVec.y + heave * coupling,
      pose.pivotZ + pose.zShift - this.#tmpVec.z,
    );
    node.rotation.set(pitch, pose.yawRad, roll);
  }

  #applyPartPose(id: MerchantPartId, pose: Readonly<PartTransform>): void {
    const node = this.#partNodes.get(id);
    const pivot = this.#basePivots.get(id);
    if (!node || !pivot) return;
    node.position.set(pivot[0] + pose.x, pivot[1] + pose.y, pivot[2] + pose.z);
    node.rotation.set(pose.rx, pose.ry, pose.rz);
  }

  readonly #handleBreakupEvent = (ev: Readonly<BreakupEvent>): void => {
    const midships = this.#partNodes.get('midships') ?? this.root;
    midships.computeWorldMatrix(true);
    Vector3.TransformCoordinatesFromFloatsToRef(
      ev.localX,
      ev.localY,
      ev.localZ,
      midships.getWorldMatrix(),
      this.#tmpVec,
    );
    const wx = this.#tmpVec.x;
    const wy = this.#tmpVec.y;
    const wz = this.#tmpVec.z;

    switch (ev.kind) {
      case 'crack':
      case 'snap':
        this.#naval?.spawnStructuralBurst(wx, wy, wz, ev.kind, ev.intensity);
        if (ev.kind === 'snap') {
          // Expose burning/smoking interior cargo & machinery right at the torn fracture bulkhead.
          this.#emitter?.addDamagePoint(0, 3.6, ev.localZ);
        }
        this.#debris?.spawnBurst(
          wx,
          Math.max(1, wy),
          wz,
          0,
          0,
          ev.kind === 'snap' ? 6 : 3,
          ev.kind === 'snap' ? 2 : 0,
          ev.kind === 'snap' ? 8 : 4,
          ev.kind === 'snap' ? 0.9 : 0.55,
        );
        break;
      case 'boilerSteam':
        this.#naval?.spawnStructuralBurst(wx, wy, wz, 'boilerSteam', ev.intensity);
        break;
      case 'funnelFall':
        this.#debris?.spawnBurst(wx, Math.max(2, wy), wz, 0, 0, 1, 0, 4, 0.55);
        break;
      case 'mastFall':
        this.#debris?.spawnBurst(wx, Math.max(2, wy), wz, 0, 0, 3, 0, 2, 0.45);
        break;
      case 'hatchBlast':
        if (ev.index >= 0 && ev.index < 4) {
          this.#detachFloatingPart(ev.index, ev.intensity);
          // The open hatchway shows the hold below.
          this.#setExposureBit(4 << ev.index, true);
        }
        break;
      case 'lifeboatDrop':
        if (ev.index >= 0 && ev.index < 4) {
          this.#detachFloatingPart(4 + ev.index, ev.intensity);
        }
        break;
    }
  };

  #detachFloatingPart(slotIndex: number, intensity: number): void {
    const dp = this.#detachedParts[slotIndex];
    if (!dp || dp.active) return;
    const node = this.#partNodes.get(dp.partId);
    if (!node) return;

    node.computeWorldMatrix(true);
    const absPos = node.getAbsolutePosition();
    const shipM = this.root.getWorldMatrix().m;
    const rightX = shipM[0] ?? 1;
    const rightZ = shipM[2] ?? 0;
    const fwdX = shipM[8] ?? 0;
    const fwdZ = shipM[10] ?? 1;

    // Detach into world space cleanly so the hatch/lifeboat flies, splashes and floats freely!
    node.parent = null;
    dp.active = true;
    dp.inWater = false;
    dp.x = absPos.x;
    dp.y = absPos.y;
    dp.z = absPos.z;
    dp.rx = this.root.rotation.x;
    dp.ry = this.root.rotation.y;
    dp.rz = this.root.rotation.z;

    if (dp.isLifeboat) {
      const side = dp.partId.includes('Stbd') ? 1 : -1;
      const outSpeed = 2.6 + (slotIndex % 2) * 0.9;
      dp.vx = rightX * side * outSpeed + fwdX * ((slotIndex % 2 === 0 ? 1 : -1) * 0.6);
      dp.vy = -0.8;
      dp.vz = rightZ * side * outSpeed + fwdZ * ((slotIndex % 2 === 0 ? 1 : -1) * 0.6);
      dp.vrx = 0.25;
      dp.vry = side * 0.35;
      dp.vrz = -side * 0.55;
    } else if (intensity > 0.55) {
      // Torpedo blast directly under the hold: rocketing high & tumbling through the plume!
      const side = (slotIndex % 2 === 0 ? 1 : -1) * this.#previewSide;
      dp.vx = rightX * side * (6.2 + intensity * 3.8) + fwdX * (slotIndex - 1.5) * 2.2;
      dp.vy = 14 + intensity * 6.5;
      dp.vz = rightZ * side * (6.2 + intensity * 3.8) + fwdZ * (slotIndex - 1.5) * 2.2;
      dp.vrx = 3.4 * side;
      dp.vry = 2.6;
      dp.vrz = -3.1 * side;
    } else {
      // Deck wash-off during sinking: lifts gently off the flooded coaming and drifts away.
      const side = slotIndex % 2 === 0 ? 1 : -1;
      dp.vx = rightX * side * 1.8;
      dp.vy = 1.4;
      dp.vz = rightZ * side * 1.8;
      dp.vrx = 0.4;
      dp.vry = 0.35 * side;
      dp.vrz = -0.35 * side;
    }
    node.position.set(dp.x, dp.y, dp.z);
    node.rotation.set(dp.rx, dp.ry, dp.rz);
  }

  #checkFunnelSplash(): void {
    if (this.#funnelSplashed || !this.#breakup.funnelPose.detached) return;
    const funnelNode = this.#partNodes.get('funnel');
    if (!funnelNode) return;
    funnelNode.computeWorldMatrix(true);
    const p = funnelNode.getAbsolutePosition();
    if (p.y < 1.2) {
      this.#funnelSplashed = true;
      this.#naval?.spawnSplash(p.x, p.z, 2.3);
      this.#naval?.spawnStructuralBurst(p.x, 1.5, p.z, 'boilerSteam', 0.7);
    }
  }

  #updateDetachedParts(timeS: number, dtS: number): void {
    if (dtS <= 0) return;
    const dt = Math.min(0.1, dtS);
    const windX = NAVAL_FX_CONFIG.windXMps * 0.16;
    const windZ = NAVAL_FX_CONFIG.windZMps * 0.16;

    for (let i = 0; i < this.#detachedParts.length; i++) {
      const dp = this.#detachedParts[i]!;
      if (!dp.active) continue;
      const node = this.#partNodes.get(dp.partId);
      if (!node) continue;

      const waveY = sampleWaveHeight(dp.x, dp.z, timeS, this.#waves);
      if (!dp.inWater) {
        dp.vy -= GRAVITY * dt;
        dp.x += dp.vx * dt;
        dp.y += dp.vy * dt;
        dp.z += dp.vz * dt;
        dp.rx += dp.vrx * dt;
        dp.ry += dp.vry * dt;
        dp.rz += dp.vrz * dt;

        if (dp.y <= waveY + (dp.isLifeboat ? 0.35 : 0.1)) {
          dp.inWater = true;
          const impactSpeed = Math.abs(dp.vy);
          this.#naval?.spawnSplash(
            dp.x,
            dp.z,
            clamp(0.65 + impactSpeed * 0.08 + (dp.isLifeboat ? 0.45 : 0.25), 0.5, 2.0),
          );
          dp.y = waveY;
          dp.vx *= 0.35;
          dp.vz *= 0.35;
          dp.vy *= 0.12;
          dp.vrx *= 0.2;
          dp.vry *= 0.25;
          dp.vrz *= 0.2;
        }
      } else {
        // Buoyant floating on the North Atlantic waves!
        const draftOffset = dp.isLifeboat ? 0.18 : -0.05;
        const targetY = waveY + draftOffset + Math.sin(timeS * 1.7 + dp.phase) * 0.09;
        dp.vy += ((targetY - dp.y) * 7.5 - dp.vy * 3.8) * dt;
        dp.y += dp.vy * dt;

        // Lifeboats drift clear of the sinking ship & self-right partially; hatches float flat.
        const slopeX = (sampleWaveHeight(dp.x + 2.0, dp.z, timeS, this.#waves) - waveY) / 2.0;
        const slopeZ = (sampleWaveHeight(dp.x, dp.z + 2.0, timeS, this.#waves) - waveY) / 2.0;
        const targetRx = slopeZ * 0.85;
        const targetRz = -slopeX * 0.85 + (dp.isLifeboat ? 0.14 * Math.sin(dp.phase) : 0);
        dp.rx += (targetRx - dp.rx) * Math.min(1, dt * 2.2);
        dp.rz += (targetRz - dp.rz) * Math.min(1, dt * 2.2);
        dp.ry += dp.vry * dt;
        dp.vry *= Math.exp(-dt * 0.7);

        dp.vx += (windX - dp.vx) * Math.min(1, dt * 0.55);
        dp.vz += (windZ - dp.vz) * Math.min(1, dt * 0.55);
        dp.x += dp.vx * dt;
        dp.z += dp.vz * dt;
      }

      node.position.set(dp.x, dp.y, dp.z);
      node.rotation.set(dp.rx, dp.ry, dp.rz);
    }
  }

  #updateBreachEmbers(timeS: number, dtS: number): void {
    let hottest = 0;
    for (let i = 0; i < this.#breaches.length; i++) {
      const slot = this.#breaches[i]!;
      if (!slot.active) continue;
      slot.ageS += dtS;
      slot.root.computeWorldMatrix(true);
      const pos = slot.root.getAbsolutePosition();
      const seaY = sampleWaveHeight(pos.x, pos.z, timeS, this.#waves);
      const aboveWater = pos.y > seaY - 0.4;
      const alive = aboveWater && (this.#controller.fire > 0.15 || slot.ageS < 22);
      slot.ember.setEnabled(alive);
      if (alive) {
        const flicker = 0.72 + 0.28 * Math.sin(timeS * 11 + i * 2.3);
        const freshBoost = Math.exp(-slot.ageS / 9) * 0.85;
        hottest = Math.max(hottest, (0.58 + freshBoost) * flicker);
      }
    }
    this.#materials.emberMaterial.emissiveColor.set(1.35 * hottest, 0.44 * hottest, 0.08 * hottest);
  }

  #sinkingInput(state: NavalShipState): SinkingInput {
    const input = this.#input;
    if (this.#preview === null) {
      input.damage = state.damageState;
      input.listDeg = state.damageListDeg;
      input.sinkM = state.damageSinkM;
      const mortal = state.damageState === 'heavilyDamaged' || state.damageState === 'sunk';
      input.founderRemainingS = mortal ? state.founderS - state.founderingS : undefined;
    } else {
      const [list, sink] = PREVIEW_DAMAGE[this.#preview];
      input.damage = this.#preview;
      input.listDeg = list * this.#previewSide;
      input.sinkM = sink;
      input.founderRemainingS = undefined;
    }
    return input;
  }

  #metricsFor(structure: ShipStructureState): StructuralMetrics | null {
    if (!this.#dynamics) return null;
    if (this.#metricsOf !== structure) {
      this.#metricsOf = structure;
      this.#metrics = deriveStructuralMetrics(this.#dynamics.layout, structure);
    }
    return this.#metrics;
  }

  #syncNavLights(): void {
    const alive = this.#structured
      ? this.#damageState !== 'heavilyDamaged' && this.#damageState !== 'sunk'
      : this.#controller.lightsOn;
    const on = this.#navLightsLit && alive;
    for (const mesh of this.#navLightMeshes) mesh.setEnabled(on);
  }
}

function createDetachedRuntime(
  partId: MerchantPartId,
  isLifeboat: boolean,
  phase: number,
): DetachedPartRuntime {
  return {
    partId,
    isLifeboat,
    active: false,
    inWater: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    rx: 0,
    ry: 0,
    rz: 0,
    vrx: 0,
    vry: 0,
    vrz: 0,
    phase,
  };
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
