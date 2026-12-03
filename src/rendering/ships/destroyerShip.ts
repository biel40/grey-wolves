import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { ShipDamageZone } from '../../simulation/artilleryImpacts.ts';
import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import type { ShipArtilleryState } from '../../simulation/navalArtillery.ts';
import type { NavalShipState, ShipDamageState } from '../../simulation/types.ts';
import { recoilOffsetM } from '../naval/artilleryFxConfig.ts';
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
import { SurfaceWake, type SurfaceWakeConfig, type WakePose } from '../wake.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import {
  buildDestroyerModel,
  destroyerHalfWidth,
  type DestroyerMaterialSlot,
} from './destroyerGeometry.ts';
import { getDestroyerTextures } from './destroyerTextures.ts';
import type { NavalEntityView, PreviewDamage } from './merchantShip.ts';
import type { MerchantTextureLayer } from './merchantTextures.ts';
import { ScorchWaterline } from './scorchWaterline.ts';
import type { ShipDebrisPool } from './shipDebris.ts';

/** Wave sampling arms across the sleek 98.5 m x 10.1 m fleet destroyer hull. */
const BUOYANCY_HALF_LENGTH_M = 36;
const BUOYANCY_HALF_BEAM_M = 4.6;
const MAX_WAVE_PITCH_RAD = 0.055;
const MAX_WAVE_ROLL_RAD = 0.11;
const MAX_IMPACT_SCARS = 6;
const MAX_RUDDER_RAD = 0.56;
const BORE_AXIS = new Vector3(0, 0, 1);
const EMBER_DURATION_S = 18;

const PREVIEW_DAMAGE: Readonly<Record<ShipDamageState, readonly [number, number]>> = {
  intact: [0, 0],
  damaged: [8.5, 1.2],
  heavilyDamaged: [13.5, 2.1],
  sunk: [13.5, 2.1],
};

function destroyerWakeConfig(id: string): SurfaceWakeConfig {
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

/** Shared GPU PBR materials for Royal Navy G-class destroyers in one Babylon Scene. */
export class DestroyerMaterialSet {
  readonly bySlot: Readonly<Record<DestroyerMaterialSlot, PBRMaterial>>;
  readonly scorchMaterial: StandardMaterial;
  readonly emberMaterial: StandardMaterial;
  readonly #textures: RawTexture[] = [];
  #disposed = false;

  constructor(scene: Scene, profile: QualityProfile, isHeadless: boolean, ocean: Ocean) {
    const texSize = isHeadless ? 64 : profile.id === 'low' ? 512 : 1024;
    const bundle = getDestroyerTextures(texSize);

    const hullDetailTex = this.#makeTex(
      'destroyerHullDetailMap',
      bundle.detail.data,
      bundle.detail.size,
      scene,
      false,
      Texture.WRAP_ADDRESSMODE,
      profile,
    );
    hullDetailTex.uScale = 16;
    hullDetailTex.vScale = 5;

    const panelDetailTex = this.#makeTex(
      'destroyerPanelDetailMap',
      bundle.detail.data,
      bundle.detail.size,
      scene,
      false,
      Texture.WRAP_ADDRESSMODE,
      profile,
    );
    panelDetailTex.uScale = 5;
    panelDetailTex.vScale = 5;

    const hull = this.#createSlotMaterial('destroyerHullMat', scene, bundle.hull, false, profile);
    const superstructure = this.#createSlotMaterial(
      'destroyerSuperMat',
      scene,
      bundle.superstructure,
      true,
      profile,
    );
    const deck = this.#createSlotMaterial('destroyerDeckMat', scene, bundle.deck, true, profile);
    const palette = this.#createSlotMaterial(
      'destroyerPaletteMat',
      scene,
      bundle.palette,
      false,
      profile,
    );
    const damage = this.#createSlotMaterial(
      'destroyerDamageMat',
      scene,
      bundle.damage,
      true,
      profile,
    );
    damage.environmentIntensity = 0.55;

    this.#attachDetail(hull, hullDetailTex, 0.22, 0.32, 0.22);
    this.#attachDetail(superstructure, panelDetailTex, 0.2, 0.26, 0.18);
    this.#attachDetail(deck, panelDetailTex, 0.2, 0.28, 0.2);

    for (const mat of [hull, deck]) {
      mat.clearCoat.indexOfRefraction = 1.33;
      mat.clearCoat.roughness = 0.15;
      mat.clearCoat.intensity = 0.24;
    }

    this.bySlot = { hull, superstructure, deck, palette, damage };
    for (const mat of Object.values(this.bySlot)) {
      attachUnderwaterOptics(mat, ocean.optics);
    }

    const scorchTex = this.#makeTex(
      'destroyerScorchTex',
      bundle.scorch.data,
      bundle.scorch.size,
      scene,
      true,
      Texture.CLAMP_ADDRESSMODE,
      profile,
    );
    scorchTex.hasAlpha = true;

    const scorch = new StandardMaterial('destroyerScorchMat', scene);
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

    const ember = new StandardMaterial('destroyerEmberMat', scene);
    ember.disableLighting = true;
    ember.diffuseColor = Color3.Black();
    ember.specularColor = Color3.Black();
    ember.emissiveColor = new Color3(0.95, 0.34, 0.06);
    attachUnderwaterOptics(ember, ocean.optics);
    this.emberMaterial = ember;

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
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const mat of Object.values(this.bySlot)) mat.dispose(false, false);
    this.scorchMaterial.dispose(false, false);
    this.emberMaterial.dispose(false, false);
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
    mat.maxSimultaneousLights = 3;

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
}

/** Trainable gun mount nodes: training (yaw) -> elevation (pitch) -> recoil slide -> muzzle. */
interface GunNodes {
  readonly id: string;
  readonly facingRad: number;
  readonly train: TransformNode;
  readonly elevation: TransformNode;
  readonly recoil: TransformNode;
  readonly muzzle: TransformNode;
}

/**
 * Rendered Royal Navy G-class fleet destroyer (HMS Griffin H31 archetype).
 * Combines 3 distance-switched LODs, spinning twin propellers, steering rudder,
 * dynamic wave-conforming bow foam & stern wake, shared ocean wave buoyancy,
 * outward turn heel, jagged torpedo breaches and full `SinkingController` integration.
 */
export class DestroyerShip implements NavalEntityView {
  readonly id: string;
  readonly root: Mesh;
  readonly #scene: Scene;
  readonly #materials: DestroyerMaterialSet;
  readonly #naval: NavalEffects | null;
  readonly #debris: ShipDebrisPool | null;
  readonly #waves: readonly WaveComponent[];
  readonly #emitter: ShipEffectsEmitter | null;
  readonly #wake: SurfaceWake;
  readonly #lodRoots: TransformNode[] = [];
  readonly #animatedNodes = new Map<'propellerStbd' | 'propellerPort' | 'rudder', TransformNode>();
  readonly #guns: GunNodes[] = [];
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #breaches: ImpactBreachSlot[] = [];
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
  #propAngleRad = 0;
  #anchored = false;
  #anchorX = 0;
  #anchorZ = 0;
  #disposed = false;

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
    this.#scene = scene;
    this.#materials = materials;
    this.#quality = quality;
    this.#naval = naval;
    this.#debris = debris;
    this.#waves = waves;
    this.#profile = profile;
    const seed = hashSeed(state.id, state.spawnGeneration ?? 0);
    this.#controller = new SinkingController(profile, seed);
    this.#emitter = naval ? naval.createShipEmitter(profile) : null;
    this.#wake = new SurfaceWake(scene, quality, lighting, waves, destroyerWakeConfig(state.id));

    const root = new Mesh(meshName, scene);
    root.isPickable = false;
    root.rotationQuaternion = null;
    this.root = root;

    this.#buildLods(meshName, root);
    this.#buildNavLights();
    this.#buildBreaches();
    this.applyLighting(lighting);
    this.#setActiveLod(0);
    this.update(state, 0, 0);
  }

  get profile(): ShipClassProfile {
    return this.#profile;
  }

  get phase(): SinkingPhase {
    return this.#controller.phase;
  }

  get activeLod(): number {
    return this.#activeLod;
  }

  get presentation(): SinkingController {
    return this.#controller;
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
    const clampedZ = clamp(localZ, -44, 44);
    const side: 1 | -1 = localX >= 0 ? 1 : -1;

    if (slot) {
      const scarY = clamp(-depthM * 0.35 + 0.55, -1.8, 1.9);
      const hullW = destroyerHalfWidth(clampedZ, scarY);
      const wFore = destroyerHalfWidth(clamp(clampedZ + 1.5, -47, 47), scarY);
      const wAft = destroyerHalfWidth(clamp(clampedZ - 1.5, -47, 47), scarY);
      const tangentYaw = Math.atan2(wFore - wAft, 3.0) * side;

      slot.root.position.set(side * hullW, scarY, clampedZ);
      slot.root.rotation.set(0, (side > 0 ? 0 : Math.PI) - tangentYaw, 0);
      slot.root.setEnabled(true);
      slot.ember.setEnabled(true);
      slot.active = true;
      slot.ageS = 0;
    }

    this.#emitter?.addDamagePoint(side * 2.2, this.#profile.hull.deckM + 0.4, clampedZ);
    this.#controller.applyImpact(localX, localZ, pwr);
    this.#previewSide = side;

    if (this.#debris) {
      const m = this.root.getWorldMatrix();
      Vector3.TransformCoordinatesFromFloatsToRef(
        side * destroyerHalfWidth(clampedZ, 1.8),
        2.0,
        clampedZ,
        m,
        this.#tmpVec,
      );
      const outX = (m.m[0] ?? 1) * side;
      const outZ = (m.m[2] ?? 0) * side;
      const total = Math.round(22 * this.#profile.explosion.scale * pwr);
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
    const clampedZ = clamp(localZ, -44, 44);
    const side: 1 | -1 = localX >= 0 ? 1 : -1;

    if (fireIgnited || zone === 'machinery' || zone === 'superstructure' || zone === 'deck') {
      const smokeY = Math.max(this.#profile.hull.deckM + 0.4, localY + 0.5);
      this.#emitter?.addDamagePoint(clamp(localX, -4.6, 4.6), smokeY, clampedZ);
    }
    this.#controller.applyImpact(localX, clampedZ, pwr * 0.22);
    if (this.#debris) {
      const m = this.root.getWorldMatrix();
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
        Math.max(2, Math.round(4 * pwr)),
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
    for (const slot of this.#breaches) {
      slot.root.setEnabled(false);
      slot.active = false;
      slot.ageS = 0;
    }
    this.#scarCount = 0;
    this.#anchored = false;
  }

  /** Updates wave buoyancy, turn heel, LODs, props, rudder, wake & sinking pose. Allocation-free. */
  update(state: NavalShipState, timeS: number, dtS: number, cameraPos?: Vector3): void {
    if (this.#disposed) return;
    const dt = Math.max(0, dtS);
    const scaledDt = dt * this.#timeScale;
    const c = this.#controller;
    c.update(this.#sinkingInput(state), scaledDt);

    const headingRad = state.headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);

    // Mortally hit destroyers lose way smoothly instead of snapping.
    const fatal = c.phase === 'UNSTABLE' || c.phase === 'SINKING' || c.phase === 'SUBMERGED';
    if (!fatal || !this.#anchored) {
      this.#anchorX = state.positionM.x;
      this.#anchorZ = state.positionM.z;
      this.#anchored = fatal;
    } else {
      const coast = state.speedMps * c.speedFactor * dt;
      this.#anchorX += sinH * coast;
      this.#anchorZ += cosH * coast;
    }
    const x = this.#anchorX;
    const z = this.#anchorZ;

    // 4-point ocean wave buoyancy tailored to a sleek 98.5 m x 10.1 m destroyer.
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

    const targetHeave = (hBow + hStern + hStbd + hPort) * 0.24;
    const targetPitch = clamp(
      Math.atan2(hStern - hBow, BUOYANCY_HALF_LENGTH_M * 2) * 0.85,
      -MAX_WAVE_PITCH_RAD,
      MAX_WAVE_PITCH_RAD,
    );
    const targetRoll = clamp(
      Math.atan2(hStbd - hPort, BUOYANCY_HALF_BEAM_M * 2) * 0.82,
      -MAX_WAVE_ROLL_RAD,
      MAX_WAVE_ROLL_RAD,
    );

    const heaveBlend = dt > 0 ? 1 - Math.exp(-dt * 2.1) : 1;
    const rotBlend = dt > 0 ? 1 - Math.exp(-dt * 1.75) : 1;
    this.#heaveM += (targetHeave - this.#heaveM) * heaveBlend;
    this.#pitchRad += (targetPitch - this.#pitchRad) * rotBlend;
    this.#rollRad += (targetRoll - this.#rollRad) * rotBlend;

    // Combine wave motion, simulated outward turn heel, and sinking/shudder attitude.
    const coupling = c.waveCoupling;
    const turnHeelRad = (state.turnHeelDeg ?? 0) * DEG_TO_RAD * coupling;
    const pitch = this.#pitchRad * coupling + c.pitchRad + c.vibrationPitchRad;
    const roll = this.#rollRad * coupling - turnHeelRad - c.rollRad - c.vibrationRollRad;

    pivotRootOffset(pitch, headingRad, c.pivotZ, this.#offset);
    this.root.position.set(
      x + this.#offset.x,
      this.#heaveM * coupling - c.sinkM + this.#offset.y + c.vibrationY,
      z + this.#offset.z,
    );
    this.root.rotation.set(pitch, headingRad, roll);
    this.root.computeWorldMatrix(true);

    // Distance-based LOD selection (reusing QualityProfile LOD thresholds).
    if (cameraPos) {
      const dist = Math.hypot(cameraPos.x - x, cameraPos.y - this.root.position.y, cameraPos.z - z);
      const lod0Max = this.#quality.id === 'low' ? 120 : this.#quality.id === 'medium' ? 190 : 250;
      const lod1Max = this.#quality.id === 'low' ? 360 : this.#quality.id === 'medium' ? 520 : 680;
      const desiredLod = dist < lod0Max ? 0 : dist < lod1Max ? 1 : 2;
      if (desiredLod !== this.#activeLod) this.#setActiveLod(desiredLod);
    }

    // Animate twin bronze screws & balanced rudder when afloat/operational.
    const effectiveSpeed = fatal ? state.speedMps * c.speedFactor : state.speedMps;
    if (dt > 0 && effectiveSpeed > 0.05 && c.phase !== 'SUBMERGED') {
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
    const surfaceFactor = c.phase === 'SUBMERGED' ? 0 : clamp(1 - c.immersion * 1.45, 0, 1);
    this.#wake.update(wakePose, surfaceFactor, timeS, dt);

    this.#updateBreachEmbers(timeS, scaledDt);

    const e = this.#emitter;
    if (e) {
      const artFire = state.artilleryDamage?.fireIntensity ?? 0;
      e.world.copyFrom(this.root.getWorldMatrix());
      e.smoke = Math.min(1, Math.max(c.smoke, artFire * 0.85));
      e.fire = Math.min(1, Math.max(c.fire, artFire * 0.9));
      e.bubbles = c.bubbles;
      e.foam = c.foam;
      e.foamX = x + sinH * c.pivotZ;
      e.foamZ = z + cosH * c.pivotZ;
      e.headingRad = headingRad;
      e.creaks = c.creakCount;
      e.plunges = c.plungeCount;
    }
    this.#syncNavLights();
  }

  /**
   * Poses the gun mounts from the simulation battery: training, elevation and the recoil
   * slide (from each mount's last shot, on simulated time so pause freezes it). Allocation-free.
   */
  applyArtillery(battery: ShipArtilleryState | undefined, timeS: number): void {
    if (this.#disposed) return;
    for (let i = 0; i < this.#guns.length; i++) {
      const gun = this.#guns[i]!;
      let train = 0;
      let elevation = 0;
      let recoil = 0;
      const mounts = battery?.mounts;
      if (mounts) {
        for (let j = 0; j < mounts.length; j++) {
          const m = mounts[j]!;
          if (m.id !== gun.id) continue;
          train = m.trainOffsetDeg;
          elevation = m.elevationDeg;
          if (m.lastFiredAtS !== null) recoil = recoilOffsetM(timeS - m.lastFiredAtS);
          break;
        }
      }
      gun.train.rotation.y = gun.facingRad + train * DEG_TO_RAD;
      // Babylon's +X rotation dips +Z: negate so positive elevation raises the bore.
      gun.elevation.rotation.x = -elevation * DEG_TO_RAD;
      gun.recoil.position.z = -recoil;
    }
  }

  /** World muzzle point and bore direction of a mount (false if unknown). Allocation-free. */
  getMuzzleWorld(mountId: string, outPos: Vector3, outDir: Vector3): boolean {
    if (this.#disposed) return false;
    for (let i = 0; i < this.#guns.length; i++) {
      const gun = this.#guns[i]!;
      if (gun.id !== mountId) continue;
      gun.train.computeWorldMatrix(true);
      gun.elevation.computeWorldMatrix(true);
      gun.recoil.computeWorldMatrix(true);
      const world = gun.muzzle.computeWorldMatrix(true);
      world.getTranslationToRef(outPos);
      gun.elevation.getDirectionToRef(BORE_AXIS, outDir);
      outDir.normalize();
      return true;
    }
    return false;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#naval && this.#emitter) this.#naval.releaseShipEmitter(this.#emitter);
    this.#wake.dispose();
    for (const mat of this.#navLightMats) mat.dispose();
    this.#navLightMats.length = 0;
    this.#navLightMeshes.length = 0;
    this.#lodRoots.length = 0;
    this.#animatedNodes.clear();
    this.#guns.length = 0;
    this.root.dispose(false, false);
  }

  // --- model setup -------------------------------------------------------------------------

  #buildLods(meshName: string, root: Mesh): void {
    const model = buildDestroyerModel();
    for (let i = 0; i < model.lods.length; i++) {
      const lodData = model.lods[i]!;
      const lodNode = new TransformNode(`${meshName}_lod${i}`, this.#scene);
      lodNode.parent = root;
      this.#lodRoots.push(lodNode);

      for (const sub of lodData.meshes) {
        const mesh = new Mesh(`${meshName}_lod${i}_${sub.material}`, this.#scene);
        applyMeshData(mesh, sub.data);
        mesh.material = this.#materials.bySlot[sub.material];
        mesh.parent = lodNode;
        mesh.isPickable = false;
        mesh.receiveShadows = false;
      }
    }

    // Animated stern fittings (visible at LOD0 and LOD1).
    for (const part of model.animatedParts) {
      const node = new TransformNode(`${meshName}_${part.id}`, this.#scene);
      node.rotationQuaternion = null;
      node.parent = root;
      node.position.set(part.pivot[0], part.pivot[1], part.pivot[2]);
      const mesh = new Mesh(`${meshName}_${part.id}_mesh`, this.#scene);
      applyMeshData(mesh, part.data);
      mesh.material = this.#materials.bySlot[part.material];
      mesh.parent = node;
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      this.#animatedNodes.set(part.id, node);
    }

    // Trainable 4.7-inch mounts: visible at every LOD (pedestals stay in the LOD meshes).
    for (const gun of model.gunMounts) {
      const name = `${meshName}_gun${gun.id}`;
      const train = new TransformNode(name, this.#scene);
      train.rotationQuaternion = null;
      train.parent = root;
      train.position.set(gun.mount.localX, gun.mount.baseHeightM, gun.mount.localZ);
      const facingRad = gun.mount.facingDeg * DEG_TO_RAD;
      train.rotation.y = facingRad;
      const shield = new Mesh(`${name}_shield`, this.#scene);
      applyMeshData(shield, gun.shield);
      shield.material = this.#materials.bySlot.superstructure;
      shield.parent = train;
      const elevation = new TransformNode(`${name}_elevation`, this.#scene);
      elevation.rotationQuaternion = null;
      elevation.parent = train;
      elevation.position.set(gun.trunnion[0], gun.trunnion[1], gun.trunnion[2]);
      const recoil = new TransformNode(`${name}_recoil`, this.#scene);
      recoil.parent = elevation;
      const barrel = new Mesh(`${name}_barrel`, this.#scene);
      applyMeshData(barrel, gun.barrel);
      barrel.material = this.#materials.bySlot.palette;
      barrel.parent = recoil;
      const muzzle = new TransformNode(`${name}_muzzle`, this.#scene);
      muzzle.parent = recoil;
      muzzle.position.set(0, 0, gun.muzzleZ);
      for (const mesh of [shield, barrel]) {
        mesh.isPickable = false;
        mesh.receiveShadows = false;
      }
      this.#guns.push({ id: gun.id, facingRad, train, elevation, recoil, muzzle });
    }
  }

  #setActiveLod(lod: number): void {
    this.#activeLod = lod;
    for (let i = 0; i < this.#lodRoots.length; i++) {
      this.#lodRoots[i]?.setEnabled(i === lod);
    }
    const showAnimated = lod <= 1;
    for (const node of this.#animatedNodes.values()) {
      node.setEnabled(showAnimated);
    }
  }

  #buildNavLights(): void {
    const specs: ReadonlyArray<{ name: string; x: number; y: number; z: number }> = [
      { name: `${this.id}_navStbd`, x: 3.88, y: 9.85, z: 22.8 },
      { name: `${this.id}_navPort`, x: -3.88, y: 9.85, z: 22.8 },
      { name: `${this.id}_navMast`, x: 0, y: 18.85, z: 15.52 },
      { name: `${this.id}_navStern`, x: 0, y: 3.1, z: -48.6 },
    ];
    for (const spec of specs) {
      const mat = new StandardMaterial(`${spec.name}_mat`, this.#scene);
      mat.disableLighting = true;
      mat.diffuseColor = Color3.Black();
      mat.specularColor = Color3.Black();
      const lamp = CreateBox(spec.name, { size: 0.32 }, this.#scene);
      lamp.parent = this.root;
      lamp.position.set(spec.x, spec.y, spec.z);
      lamp.material = mat;
      lamp.isPickable = false;
      this.#navLightMats.push(mat);
      this.#navLightMeshes.push(lamp);
    }
  }

  #buildBreaches(): void {
    const model = buildDestroyerModel();
    for (let i = 0; i < MAX_IMPACT_SCARS; i++) {
      const slotRoot = new TransformNode(`${this.id}_breach_${i}`, this.#scene);
      slotRoot.rotationQuaternion = null;
      slotRoot.parent = this.root;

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

      const ember = CreateBox(
        `${this.id}_breachEmber_${i}`,
        { width: 0.45, height: 1.5, depth: 2.2 },
        this.#scene,
      );
      ember.position.set(-0.65, 0.1, 0);
      ember.material = this.#materials.emberMaterial;
      ember.parent = slotRoot;
      ember.isPickable = false;

      slotRoot.setEnabled(false);
      this.#breaches.push({ root: slotRoot, cavity, scorch, ember, active: false, ageS: 0 });
    }
  }

  #updateBreachEmbers(timeS: number, dtS: number): void {
    const submerged = this.#controller.phase === 'SUBMERGED';
    for (let i = 0; i < this.#breaches.length; i++) {
      const slot = this.#breaches[i]!;
      if (!slot.active) continue;
      slot.ageS += dtS;
      const alive = !submerged && slot.ageS < EMBER_DURATION_S;
      slot.ember.setEnabled(alive);
      if (alive) {
        const flicker = 0.72 + 0.28 * Math.sin(timeS * 14 + i * 3.1);
        slot.ember.scaling.set(1, flicker, 0.9 + 0.1 * flicker);
      }
    }
  }

  #syncNavLights(): void {
    const on = this.#navLightsLit && this.#controller.lightsOn;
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

function applyMeshData(mesh: Mesh, data: MeshData): void {
  const vd = new VertexData();
  vd.positions = data.positions;
  vd.normals = data.normals;
  vd.uvs = data.uvs;
  vd.colors = data.colors;
  vd.indices = data.indices;
  vd.applyToMesh(mesh, false);
}
