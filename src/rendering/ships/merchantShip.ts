import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import type { NavalShipState } from '../../simulation/types.ts';
import type { LightingConfig } from '../lighting.ts';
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
const SMOKE_PUFF_COUNT = 12;
const MAX_IMPACT_SCARS = 4;

/** Shared contract for any renderable naval surface vessel (reusable for future traffic). */
export interface NavalEntityView {
  readonly id: string;
  readonly root: Mesh;
  update(state: NavalShipState, timeS: number, dtS: number): void;
  addImpactScar(localX: number, localZ: number, depthM: number): void;
  applyLighting(lighting: LightingConfig): void;
  setQuality(profile: QualityProfile): void;
  dispose(): void;
}

/** Shared GPU PBR materials for merchant cargo ships in one Babylon Scene. */
export class MerchantMaterialSet {
  readonly bySlot: Readonly<Record<MerchantMaterialSlot, PBRMaterial>>;
  readonly scarMaterial: StandardMaterial;
  readonly smokeMaterial: StandardMaterial;
  readonly fireMaterial: StandardMaterial;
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

    const smoke = new StandardMaterial('merchantSmokeMat', scene);
    smoke.disableLighting = true;
    smoke.diffuseColor = Color3.Black();
    smoke.specularColor = Color3.Black();
    smoke.emissiveColor = new Color3(0.14, 0.15, 0.16);
    smoke.alpha = 0.56;
    smoke.disableDepthWrite = true;
    this.smokeMaterial = smoke;

    const fire = new StandardMaterial('merchantFireMat', scene);
    fire.disableLighting = true;
    fire.diffuseColor = Color3.Black();
    fire.specularColor = Color3.Black();
    fire.emissiveColor = new Color3(0.92, 0.42, 0.12);
    fire.alpha = 0.78;
    fire.disableDepthWrite = true;
    this.fireMaterial = fire;
  }

  setQuality(profile: QualityProfile): void {
    for (const tex of this.#textures) {
      tex.anisotropicFilteringLevel = profile.anisotropy;
    }
  }

  applyLighting(lighting: LightingConfig): void {
    // Subdue oil-smoke brightness at night so it matches the North Atlantic ambient sky.
    const smokeTone = lighting.id === 'night' ? 0.05 : lighting.id === 'sunset' ? 0.13 : 0.16;
    this.smokeMaterial.emissiveColor.set(smokeTone, smokeTone * 1.03, smokeTone * 1.08);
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
    mat.maxSimultaneousLights = 2;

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

interface SmokePuff {
  readonly mesh: Mesh;
  ageS: number;
  readonly lifeS: number;
  readonly driftX: number;
  readonly driftZ: number;
  readonly riseMps: number;
}

/**
 * Rendered WWII merchant cargo ship with ocean-driven bobbing/pitch/roll,
 * bridge navigation lights, hull impact scars and progressive damage smoke.
 */
export class MerchantShip implements NavalEntityView {
  readonly id: string;
  readonly root: Mesh;
  readonly #scene: Scene;
  readonly #materials: MerchantMaterialSet;
  readonly #waves: readonly WaveComponent[];
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #scars: Mesh[] = [];
  readonly #smokePuffs: SmokePuff[] = [];
  readonly #fireCore: Mesh;

  #scarCount = 0;
  #heaveM = 0;
  #pitchRad = 0;
  #rollRad = 0;
  #damageListRad = 0;
  #damageSinkM = 0;
  #smokeOriginX = 0;
  #smokeOriginZ = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    state: NavalShipState,
    materials: MerchantMaterialSet,
    lighting: LightingConfig,
    meshName = 'merchantShip',
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.id = state.id;
    this.#scene = scene;
    this.#materials = materials;
    this.#waves = waves;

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
    this.#buildDamageVfx(root);
    this.#fireCore = CreateSphere(`${meshName}_fireCore`, { diameter: 3.4, segments: 6 }, scene);
    this.#fireCore.parent = root;
    this.#fireCore.material = materials.fireMaterial;
    this.#fireCore.isPickable = false;
    this.#fireCore.setEnabled(false);

    this.applyLighting(lighting);
    this.update(state, 0, 0);
  }

  applyLighting(lighting: LightingConfig): void {
    const navOn = lighting.navLightIntensity > 0.01;
    for (let i = 0; i < this.#navLightMeshes.length; i++) {
      this.#navLightMeshes[i]?.setEnabled(navOn);
    }
    if (navOn) {
      const s = lighting.navLightIntensity;
      this.#navLightMats[0]?.emissiveColor.set(0.15 * s, 0.92 * s, 0.32 * s); // starboard green
      this.#navLightMats[1]?.emissiveColor.set(0.98 * s, 0.16 * s, 0.12 * s); // port red
      this.#navLightMats[2]?.emissiveColor.set(0.95 * s, 0.9 * s, 0.72 * s); // masthead white
    }
  }

  setQuality(_profile: QualityProfile): void {
    // Shared materials handle anisotropy via MerchantMaterialSet.
  }

  /** Attaches a persistent dark breach/scorch mark at the struck hull coordinate. */
  addImpactScar(localX: number, localZ: number, depthM: number): void {
    if (this.#disposed) return;
    const scar = this.#scars[this.#scarCount % MAX_IMPACT_SCARS];
    this.#scarCount++;
    if (!scar) return;

    const clampedZ = clamp(localZ, -52, 52);
    const scarY = clamp(-depthM * 0.35 + 0.6, -2.5, 3.2);
    const side = localX >= 0 ? 1 : -1;
    const hullX = side * (merchantHalfWidth(clampedZ, scarY) + 0.08);
    scar.position.set(hullX, scarY, clampedZ);
    scar.setEnabled(true);

    // Anchor smoke plume near the latest torpedo strike.
    this.#smokeOriginX = side * Math.min(4.5, Math.abs(hullX) * 0.5);
    this.#smokeOriginZ = clampedZ;
  }

  /** Updates static-world wave buoyancy, battle-damage list/sinkage and smoke. Allocation-free. */
  update(state: NavalShipState, timeS: number, dtS: number): void {
    if (this.#disposed) return;
    const dt = Math.max(0, dtS);
    const headingRad = state.headingDeg * DEG_TO_RAD;
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);
    const x = state.positionM.x;
    const z = state.positionM.z;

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
    const dmgBlend = dt > 0 ? 1 - Math.exp(-dt * 0.55) : 1;

    this.#heaveM += (targetHeave - this.#heaveM) * heaveBlend;
    this.#pitchRad += (targetPitch - this.#pitchRad) * rotBlend;
    this.#rollRad += (targetRoll - this.#rollRad) * rotBlend;

    // Positive damageListDeg lists starboard down -> negative rz in Babylon left-handed Y-up.
    const targetDmgListRad = -state.damageListDeg * DEG_TO_RAD;
    this.#damageListRad += (targetDmgListRad - this.#damageListRad) * dmgBlend;
    this.#damageSinkM += (state.damageSinkM - this.#damageSinkM) * dmgBlend;

    this.root.position.set(x, this.#heaveM - this.#damageSinkM, z);
    this.root.rotation.set(this.#pitchRad, headingRad, this.#rollRad + this.#damageListRad);

    this.#updateDamageSmoke(state, timeS, dt);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const mat of this.#navLightMats) mat.dispose();
    this.#navLightMats.length = 0;
    this.root.dispose(false, false);
  }

  #updateDamageSmoke(state: NavalShipState, timeS: number, dt: number): void {
    const damaged = state.damageState !== 'intact';
    const heavy = state.damageState === 'heavilyDamaged';

    this.#fireCore.setEnabled(heavy);
    if (heavy) {
      const pulse = 0.85 + 0.25 * Math.sin(timeS * 9.5);
      this.#fireCore.position.set(this.#smokeOriginX, 5.2, this.#smokeOriginZ);
      this.#fireCore.scaling.set(pulse, 1.25 * pulse, pulse);
    }

    for (let i = 0; i < this.#smokePuffs.length; i++) {
      const puff = this.#smokePuffs[i];
      if (!puff) continue;
      const active = damaged && (heavy || i < 7);
      puff.mesh.setEnabled(active);
      if (!active) continue;

      puff.ageS = (puff.ageS + dt) % puff.lifeS;
      const t = puff.ageS / puff.lifeS;
      const scale = (heavy ? 2.4 : 1.7) + t * (heavy ? 6.8 : 4.6);
      puff.mesh.position.set(
        this.#smokeOriginX + puff.driftX * puff.ageS,
        5.0 + puff.riseMps * puff.ageS,
        this.#smokeOriginZ + puff.driftZ * puff.ageS,
      );
      puff.mesh.scaling.set(scale, scale * 0.85, scale);
    }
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

  #buildDamageVfx(parent: Mesh): void {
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

    // Pre-pooled billowing smoke puffs (allocation-free update).
    for (let i = 0; i < SMOKE_PUFF_COUNT; i++) {
      const mesh = CreateSphere(
        `${this.id}_smoke_${i}`,
        { diameter: 1.5, segments: 6 },
        this.#scene,
      );
      mesh.parent = parent;
      mesh.material = this.#materials.smokeMaterial;
      mesh.isPickable = false;
      mesh.setEnabled(false);
      const lifeS = 6.5 + (i % 4) * 0.9;
      this.#smokePuffs.push({
        mesh,
        ageS: (i / SMOKE_PUFF_COUNT) * lifeS,
        lifeS,
        driftX: 1.35 + (i % 3) * 0.35,
        driftZ: -0.6 + ((i + 1) % 3) * 0.4,
        riseMps: 3.4 + (i % 3) * 0.45,
      });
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
