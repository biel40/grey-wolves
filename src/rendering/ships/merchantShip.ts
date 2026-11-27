import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import type { NavalShipState, ShipDamageState } from '../../simulation/types.ts';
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
import type { QualityProfile } from '../quality.ts';
import type { MeshData } from '../uboat/meshBuilder.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import {
  buildMerchantModel,
  merchantHalfWidth,
  type MerchantMaterialSlot,
} from './merchantGeometry.ts';
import { getMerchantTextures, type MerchantTextureLayer } from './merchantTextures.ts';

/** Wave sampling arms across the 118 m hull for heavy, weighty merchant ship buoyancy. */
const BUOYANCY_HALF_LENGTH_M = 42;
const BUOYANCY_HALF_BEAM_M = 7.2;
const MAX_WAVE_PITCH_RAD = 0.04;
const MAX_WAVE_ROLL_RAD = 0.065;
const MAX_IMPACT_SCARS = 4;
/** Dev preview damage stand-ins for gameplay list (degrees) and sinkage (metres). */
const PREVIEW_DAMAGE: Readonly<Record<ShipDamageState, readonly [number, number]>> = {
  intact: [0, 0],
  damaged: [9, 1.7],
  heavilyDamaged: [13, 2.6],
  sunk: [13, 2.6],
};

/** Presentation damage a developer can force on a vessel (null = follow gameplay). */
export type PreviewDamage = ShipDamageState | null;

/** Shared contract for any renderable naval surface vessel (reusable for future traffic). */
export interface NavalEntityView {
  readonly id: string;
  readonly root: Mesh;
  readonly profile: ShipClassProfile;
  readonly phase: SinkingPhase;
  update(state: NavalShipState, timeS: number, dtS: number): void;
  /** Hull hit: scar, fire/smoke source and a shudder. Never resets sinking progress. */
  registerImpact(localX: number, localZ: number, depthM: number): void;
  applyLighting(lighting: LightingConfig): void;
  setQuality(profile: QualityProfile): void;
  dispose(): void;
}

/** Shared GPU PBR materials for merchant cargo ships in one Babylon Scene. */
export class MerchantMaterialSet {
  readonly bySlot: Readonly<Record<MerchantMaterialSlot, PBRMaterial>>;
  readonly scarMaterial: StandardMaterial;
  readonly #textures: RawTexture[] = [];
  #disposed = false;

  constructor(scene: Scene, profile: QualityProfile, isHeadless: boolean) {
    const texSize = isHeadless ? 64 : profile.id === 'low' ? 256 : 512;
    const bundle = getMerchantTextures(texSize);

    const hull = this.#createSlotMaterial('merchantHullMat', scene, bundle.hull, false, profile);
    const superstructure = this.#createSlotMaterial(
      'merchantSuperMat',
      scene,
      bundle.superstructure,
      true,
      profile,
    );
    const palette = this.#createSlotMaterial(
      'merchantPaletteMat',
      scene,
      bundle.palette,
      false,
      profile,
    );
    this.bySlot = { hull, superstructure, palette };

    const scar = new StandardMaterial('merchantScarMat', scene);
    scar.diffuseColor = new Color3(0.08, 0.075, 0.07);
    scar.specularColor = Color3.Black();
    scar.emissiveColor = new Color3(0.02, 0.012, 0.008);
    this.scarMaterial = scar;
  }

  setQuality(profile: QualityProfile): void {
    for (const tex of this.#textures) {
      tex.anisotropicFilteringLevel = profile.anisotropy;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const tex of this.#textures) tex.dispose();
    this.#textures.length = 0;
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
    // Sky, sun and the explosion flash light.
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
      normal.level = 0.65;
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

/**
 * Rendered WWII merchant cargo ship. Ocean-driven heave/pitch/roll plus a procedural
 * sinking presentation (`SinkingController`) driven by gameplay damage; persistent smoke,
 * fire, bubbles and hull foam go through the scene's `NavalEffects`.
 */
export class MerchantShip implements NavalEntityView {
  readonly id: string;
  readonly root: Mesh;
  readonly #scene: Scene;
  readonly #materials: MerchantMaterialSet;
  readonly #naval: NavalEffects;
  readonly #waves: readonly WaveComponent[];
  readonly #emitter: ShipEffectsEmitter;
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #scars: Mesh[] = [];
  readonly #offset = { x: 0, y: 0, z: 0 };
  readonly #input: {
    damage: ShipDamageState;
    listDeg: number;
    sinkM: number;
    founderRemainingS: number | undefined;
  } = { damage: 'intact', listDeg: 0, sinkM: 0, founderRemainingS: undefined };

  #profile: ShipClassProfile;
  #controller: SinkingController;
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
  #disposed = false;

  constructor(
    scene: Scene,
    state: NavalShipState,
    materials: MerchantMaterialSet,
    lighting: LightingConfig,
    naval: NavalEffects,
    profile: ShipClassProfile,
    meshName = 'merchantShip',
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.id = state.id;
    this.#scene = scene;
    this.#materials = materials;
    this.#naval = naval;
    this.#waves = waves;
    this.#profile = profile;
    this.#controller = new SinkingController(profile, hashSeed(state.id));
    this.#emitter = naval.createShipEmitter(profile);

    const root = new Mesh(meshName, scene);
    root.isPickable = false;
    root.rotationQuaternion = null;
    this.root = root;

    const model = buildMerchantModel();
    for (const part of model.meshes) {
      const mesh = new Mesh(`${meshName}_${part.material}`, scene);
      applyMeshData(mesh, part.data);
      mesh.material = materials.bySlot[part.material];
      mesh.parent = root;
      mesh.isPickable = false;
      mesh.receiveShadows = false;
    }

    this.#buildNavLights(root);
    this.#buildScars(root);
    this.applyLighting(lighting);
    this.update(state, 0, 0);
  }

  get profile(): ShipClassProfile {
    return this.#profile;
  }

  get phase(): SinkingPhase {
    return this.#controller.phase;
  }

  /** Read-only view of the presentation state (diagnostics, dev sandbox, tests). */
  get presentation(): SinkingController {
    return this.#controller;
  }

  applyLighting(lighting: LightingConfig): void {
    this.#navLightsLit = lighting.navLightIntensity > 0.01;
    const s = lighting.navLightIntensity;
    this.#navLightMats[0]?.emissiveColor.set(0.15 * s, 0.92 * s, 0.32 * s); // starboard green
    this.#navLightMats[1]?.emissiveColor.set(0.98 * s, 0.16 * s, 0.12 * s); // port red
    this.#navLightMats[2]?.emissiveColor.set(0.95 * s, 0.9 * s, 0.72 * s); // masthead white
    this.#syncNavLights();
  }

  setQuality(_profile: QualityProfile): void {
    // Shared materials handle anisotropy via MerchantMaterialSet.
  }

  registerImpact(localX: number, localZ: number, depthM: number): void {
    if (this.#disposed) return;
    const scar = this.#scars[this.#scarCount % MAX_IMPACT_SCARS];
    this.#scarCount++;
    const clampedZ = clamp(localZ, -52, 52);
    const side = localX >= 0 ? 1 : -1;
    if (scar) {
      const scarY = clamp(-depthM * 0.35 + 0.6, -2.5, 3.2);
      const hullX = side * (merchantHalfWidth(clampedZ, scarY) + 0.08);
      scar.position.set(hullX, scarY, clampedZ);
      scar.setEnabled(true);
    }
    // Fire and smoke break out on deck above the breach.
    this.#emitter.addDamagePoint(side * 3.2, this.#profile.hull.deckM + 0.5, clampedZ);
    this.#controller.applyImpact(localX, localZ, 1);
    this.#previewSide = side;
  }

  /**
   * Dev sandbox: presentation profile and sinking variant (undefined = seeded). Restarts the
   * presentation from scratch with a fresh seed; gameplay state is untouched.
   */
  setPresentation(profile: ShipClassProfile, variant: SinkingVariant | undefined): void {
    this.#profile = profile;
    this.#forcedVariant = variant;
    this.#emitter.profile = profile;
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

  /** Dev sandbox: a fresh, intact-looking vessel (scars, smoke sources and pose cleared). */
  resetPresentation(): void {
    this.#seedSalt++;
    this.#controller = new SinkingController(
      this.#profile,
      hashSeed(this.id, this.#seedSalt),
      this.#forcedVariant,
    );
    this.#emitter.resetDamage();
    for (const scar of this.#scars) scar.setEnabled(false);
    this.#scarCount = 0;
    this.#anchored = false;
  }

  /** Updates wave buoyancy and the sinking presentation. Allocation-free. */
  update(state: NavalShipState, timeS: number, dtS: number): void {
    if (this.#disposed) return;
    const dt = Math.max(0, dtS);
    const c = this.#controller;
    c.update(this.#sinkingInput(state), dt * this.#timeScale);

    // Mortally hit ships lose way gradually instead of following gameplay speed.
    const headingRad = state.headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);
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

    // Waves move the hull less and less as it floods; the sinking pose takes over.
    const coupling = c.waveCoupling;
    const pitch = this.#pitchRad * coupling + c.pitchRad;
    // Presentation roll is positive starboard down; Babylon +rz lifts starboard.
    const roll = this.#rollRad * coupling - c.rollRad;
    pivotRootOffset(pitch, headingRad, c.pivotZ, this.#offset);
    this.root.position.set(
      x + this.#offset.x,
      this.#heaveM * coupling - c.sinkM + this.#offset.y,
      z + this.#offset.z,
    );
    this.root.rotation.set(pitch, headingRad, roll);
    this.root.computeWorldMatrix(true);

    const e = this.#emitter;
    e.world.copyFrom(this.root.getWorldMatrix());
    e.smoke = c.smoke;
    e.fire = c.fire;
    e.bubbles = c.bubbles;
    e.foam = c.foam;
    e.foamX = x + sinH * c.pivotZ;
    e.foamZ = z + cosH * c.pivotZ;
    e.headingRad = headingRad;
    e.creaks = c.creakCount;
    e.plunges = c.plungeCount;
    this.#syncNavLights();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#naval.releaseShipEmitter(this.#emitter);
    for (const mat of this.#navLightMats) mat.dispose();
    this.#navLightMats.length = 0;
    this.root.dispose(false, false);
  }

  #sinkingInput(state: NavalShipState): SinkingInput {
    const input = this.#input;
    if (this.#preview === null) {
      input.damage = state.damageState;
      input.listDeg = state.damageListDeg;
      input.sinkM = state.damageSinkM;
      // Gameplay decides when the ship founders; the presentation paces itself to it.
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

  #syncNavLights(): void {
    const on = this.#navLightsLit && this.#controller.lightsOn;
    for (const mesh of this.#navLightMeshes) mesh.setEnabled(on);
  }

  #buildNavLights(parent: Mesh): void {
    const specs = [
      { name: `${this.id}_navStbd`, x: 8.15, y: 11.4, z: 11.5 },
      { name: `${this.id}_navPort`, x: -8.15, y: 11.4, z: 11.5 },
      { name: `${this.id}_navMast`, x: 0, y: 24.5, z: 27.6 },
    ];
    for (const s of specs) {
      const mesh = CreateBox(s.name, { width: 0.22, height: 0.24, depth: 0.22 }, this.#scene);
      mesh.position.set(s.x, s.y, s.z);
      mesh.parent = parent;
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

  #buildScars(parent: Mesh): void {
    // Pre-pooled impact hull scars (enabled on torpedo impact).
    for (let i = 0; i < MAX_IMPACT_SCARS; i++) {
      const scar = CreateBox(
        `${this.id}_scar_${i}`,
        { width: 0.45, height: 3.4, depth: 5.8 },
        this.#scene,
      );
      scar.parent = parent;
      scar.material = this.#materials.scarMaterial;
      scar.isPickable = false;
      scar.setEnabled(false);
      this.#scars.push(scar);
    }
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
