import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Scene } from '@babylonjs/core/scene';
import { clamp } from '../../simulation/math.ts';
import type { PackBoatId } from '../../simulation/packConfig.ts';
import type { QualityProfile } from '../quality.ts';
import { attachUnderwaterOptics, type OceanOpticsUniforms } from '../underwaterOpticsPlugin.ts';
import { HullWetnessPlugin } from './hullWetnessPlugin.ts';
import { EMBLEM_ATLAS, LIVERIES } from './liveries.ts';
import { LiveryPlugin } from './liveryPlugin.ts';
import type { MaterialSlot } from './uboatModel.ts';
import { generateUboatTextures, type TextureSet, type UboatTextures } from './uboatTextures.ts';
import type { TextureWorkerRequest, TextureWorkerResponse } from './uboatTextureWorker.ts';

const WATER_IOR = 1.33;
/** Residual soak above which a streaming water sheet (clear coat) covers the whole hull. */
const SOAK_COAT_START = 0.6;

/**
 * Main-thread cache of generated texture payloads so session restarts reuse
 * already-built high-res atlases with zero worker delay.
 */
const mainTextureCache = new Map<number, UboatTextures>();

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pendingCallbacks = new Map<number, (textures: UboatTextures) => void>();

function ensureWorker(): Worker | null {
  if (typeof Worker !== 'function') return null;
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(new URL('./uboatTextureWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.addEventListener('message', (event: MessageEvent<TextureWorkerResponse>) => {
      const { requestId, paintSize, textures } = event.data;
      mainTextureCache.set(paintSize, textures);
      const callback = pendingCallbacks.get(requestId);
      if (callback) {
        pendingCallbacks.delete(requestId);
        callback(textures);
      }
    });
    worker.addEventListener('error', () => {
      pendingCallbacks.clear();
      sharedWorker?.terminate();
      sharedWorker = null;
    });
    sharedWorker = worker;
    return worker;
  } catch {
    return null;
  }
}

/**
 * Requests a procedural texture set at `paintSize` off the main thread.
 * Returns a cancellation function that ignores late results after disposal or
 * a newer quality switch.
 */
export function requestUboatTexturesAsync(
  paintSize: number,
  onReady: (textures: UboatTextures) => void,
): () => void {
  const cached = mainTextureCache.get(paintSize);
  if (cached) {
    onReady(cached);
    return () => {};
  }
  const worker = ensureWorker();
  if (!worker) return () => {};

  const requestId = nextRequestId++;
  let cancelled = false;
  pendingCallbacks.set(requestId, (textures) => {
    if (!cancelled) onReady(textures);
  });
  const request: TextureWorkerRequest = { requestId, paintSize };
  worker.postMessage(request);

  return () => {
    cancelled = true;
    pendingCallbacks.delete(requestId);
  };
}

/** Returns cached textures if present, or generates a small fast initial set synchronously. */
export function getInitialUboatTextures(
  targetSize: number,
  initialSize: number,
): {
  readonly textures: UboatTextures;
  readonly isTargetResolution: boolean;
} {
  const cachedTarget = mainTextureCache.get(targetSize);
  if (cachedTarget) return { textures: cachedTarget, isTargetResolution: true };

  let initial = mainTextureCache.get(initialSize);
  if (!initial) {
    initial = generateUboatTextures(initialSize, false);
    mainTextureCache.set(initialSize, initial);
  }
  return { textures: initial, isTargetResolution: initialSize >= targetSize };
}

interface MaterialTextureRefs {
  albedo: RawTexture;
  normal: RawTexture | null;
  orm: RawTexture;
  detail: RawTexture | null;
}

/** Paint of an allied boat: its own coat and wet film over the shared hull atlas. */
export interface LiveryPaint {
  readonly material: PBRMaterial;
  readonly wet: HullWetnessPlugin;
}

/**
 * Owns the three Babylon PBR materials for the Type VIIC (paint, wood, palette),
 * progressive worker texture upgrades, clear-coat wetness and the per-fragment waterline film
 * (`HullWetnessPlugin`) on paint and timber.
 */
export class UboatMaterials {
  readonly paint: PBRMaterial;
  readonly wood: PBRMaterial;
  readonly palette: PBRMaterial;
  readonly bySlot: Readonly<Record<MaterialSlot, PBRMaterial>>;

  readonly #scene: Scene;
  readonly #wetPaint: HullWetnessPlugin;
  readonly #wetWood: HullWetnessPlugin;
  readonly #optics: OceanOpticsUniforms | undefined;
  readonly #isHeadless: boolean;
  readonly #liveries = new Map<PackBoatId, LiveryPaint>();
  #emblems: Texture | null = null;
  #refs: Record<MaterialSlot, MaterialTextureRefs | null> = {
    paint: null,
    wood: null,
    palette: null,
  };
  #cancelWorker: (() => void) | null = null;
  #profile: QualityProfile;
  #wetness = 0.22;
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    isHeadless: boolean,
    optics?: OceanOpticsUniforms,
  ) {
    this.#scene = scene;
    this.#profile = profile;
    this.#optics = optics;
    this.#isHeadless = isHeadless;

    this.paint = createPbrMaterial('uboatPaint', scene);
    this.wood = createPbrMaterial('uboatWood', scene);
    this.palette = createPbrMaterial('uboatPalette', scene);
    this.bySlot = {
      paint: this.paint,
      wood: this.wood,
      palette: this.palette,
    };

    // Share the centralized Beer-Lambert / depth-lighting underwater optical model.
    attachUnderwaterOptics(this.paint, optics);
    attachUnderwaterOptics(this.wood, optics);
    attachUnderwaterOptics(this.palette, optics);

    // Waterline film; follows the shader ocean height field when the optics model is present.
    this.#wetPaint = new HullWetnessPlugin(this.paint);
    this.#wetWood = new HullWetnessPlugin(this.wood);
    this.#wetPaint.useOpticsWaves(optics !== undefined);
    this.#wetWood.useOpticsWaves(optics !== undefined);

    // Enable clear-coat water film for hull/deck wetness when quality permits.
    for (const mat of [this.paint, this.wood]) {
      mat.clearCoat.indexOfRefraction = WATER_IOR;
      mat.clearCoat.roughness = 0.08;
    }

    this.#loadTexturesForProfile(profile, isHeadless);
    this.#applySurfaceState();
  }

  /** Paint for an allied boat. It follows this set's textures through every quality change. */
  liveryPaint(id: PackBoatId): LiveryPaint {
    let paint = this.#liveries.get(id);
    if (paint) return paint;
    if (!this.#emblems && !this.#isHeadless) {
      this.#emblems = new Texture(import.meta.env.BASE_URL + EMBLEM_ATLAS, this.#scene);
      this.#emblems.wrapU = this.#emblems.wrapV = Texture.CLAMP_ADDRESSMODE;
      this.#emblems.anisotropicFilteringLevel = 4;
    }
    const material = createPbrMaterial(`uboatPaint_${id}`, this.#scene);
    attachUnderwaterOptics(material, this.#optics);
    new LiveryPlugin(material, LIVERIES[id], this.#emblems);
    const wet = new HullWetnessPlugin(material);
    wet.useOpticsWaves(this.#optics !== undefined);
    paint = { material, wet };
    this.#liveries.set(id, paint);
    this.#shareTextures(material);
    return paint;
  }

  #shareTextures(material: PBRMaterial): void {
    const { paint } = this;
    material.albedoTexture = paint.albedoTexture;
    material.metallicTexture = paint.metallicTexture;
    material.bumpTexture = paint.bumpTexture;
    material.detailMap.texture = paint.detailMap.texture;
    material.detailMap.diffuseBlendLevel = paint.detailMap.diffuseBlendLevel;
    material.detailMap.bumpLevel = paint.detailMap.bumpLevel;
    material.detailMap.roughnessBlendLevel = paint.detailMap.roughnessBlendLevel;
    material.detailMap.isEnabled = paint.detailMap.isEnabled;
  }

  setQuality(profile: QualityProfile, isHeadless: boolean): void {
    if (this.#disposed) return;
    const resolutionChanged = profile.uboatTextureSize !== this.#profile.uboatTextureSize;
    this.#profile = profile;

    this.paint.detailMap.isEnabled = profile.detailMap && this.#refs.paint?.detail !== null;
    for (const { material } of this.#liveries.values()) this.#shareTextures(material);
    this.#updateAnisotropy(profile.anisotropy);
    this.#applySurfaceState();

    if (resolutionChanged) {
      this.#loadTexturesForProfile(profile, isHeadless);
    }
  }

  /**
   * Updates the residual hull soak [0..1] (clear coat and the wet film everywhere), and the
   * waterline film: sea surface world Y at the boat, soaked band height (m) and time (s).
   * Allocation-free.
   */
  updateSurface(wetness: number, seaY: number, splashBandM: number, timeS: number): void {
    const clampedWet = clamp(wetness, 0, 1);
    for (const plugin of [this.#wetPaint, this.#wetWood]) {
      plugin.wet.set(clampedWet, seaY, splashBandM, timeS);
    }
    if (Math.abs(clampedWet - this.#wetness) < 0.005) return;
    this.#wetness = clampedWet;
    this.#applySurfaceState();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancelWorker?.();
    this.#cancelWorker = null;
    for (const { material } of this.#liveries.values()) material.dispose();
    this.#liveries.clear();
    this.#emblems?.dispose();
    this.#disposeRefs();
  }

  #loadTexturesForProfile(profile: QualityProfile, isHeadless: boolean): void {
    this.#cancelWorker?.();
    this.#cancelWorker = null;

    if (isHeadless) {
      // NullEngine integration tests: keep startup fast and synchronous (64 px, no worker).
      const fast = getInitialUboatTextures(64, 64);
      this.#applyTextures(fast.textures);
      return;
    }

    const initial = getInitialUboatTextures(profile.uboatTextureSize, profile.initialTextureSize);
    this.#applyTextures(initial.textures);

    if (!initial.isTargetResolution) {
      this.#cancelWorker = requestUboatTexturesAsync(profile.uboatTextureSize, (textures) => {
        if (this.#disposed) return;
        this.#applyTextures(textures);
      });
    }
  }

  #applyTextures(textures: UboatTextures): void {
    const aniso = this.#profile.anisotropy;
    this.#bindSlot('paint', this.paint, textures.paint, false, true, textures.detail, aniso);
    for (const { material } of this.#liveries.values()) this.#shareTextures(material);
    this.#bindSlot('wood', this.wood, textures.wood, true, true, null, aniso);
    this.#bindSlot('palette', this.palette, textures.palette, false, true, null, aniso);
  }

  #bindSlot(
    slot: MaterialSlot,
    mat: PBRMaterial,
    set: TextureSet,
    wrap: boolean,
    withNormal: boolean,
    detailData: { readonly size: number; readonly data: Uint8Array } | null,
    anisotropy: number,
  ): void {
    const prev = this.#refs[slot];
    const addr = wrap ? Texture.WRAP_ADDRESSMODE : Texture.CLAMP_ADDRESSMODE;

    const albedo = createRawTex(
      `${slot}_albedo`,
      set.albedo,
      set.size,
      this.#scene,
      true,
      addr,
      anisotropy,
    );
    const orm = createRawTex(
      `${slot}_orm`,
      set.orm,
      set.size,
      this.#scene,
      false,
      addr,
      anisotropy,
    );
    const normal = withNormal
      ? createRawTex(`${slot}_normal`, set.normal, set.size, this.#scene, false, addr, anisotropy)
      : null;

    let detail: RawTexture | null = null;
    if (detailData) {
      detail = createRawTex(
        `${slot}_detail`,
        detailData.data,
        detailData.size,
        this.#scene,
        false,
        Texture.WRAP_ADDRESSMODE,
        anisotropy,
      );
      detail.uScale = 32;
      detail.vScale = 32;
    }

    mat.albedoTexture = albedo;
    mat.metallicTexture = orm;
    if (normal) normal.level = slot === 'wood' ? 0.9 : slot === 'palette' ? 0.65 : 0.92;
    mat.bumpTexture = normal;

    if (detail) {
      mat.detailMap.texture = detail;
      mat.detailMap.diffuseBlendLevel = 0.24;
      mat.detailMap.bumpLevel = 0.2;
      mat.detailMap.roughnessBlendLevel = 0.25;
      mat.detailMap.isEnabled = this.#profile.detailMap;
    }

    this.#refs[slot] = { albedo, normal, orm, detail };

    if (prev) {
      prev.albedo.dispose();
      prev.normal?.dispose();
      prev.orm.dispose();
      prev.detail?.dispose();
    }
  }

  #updateAnisotropy(anisotropy: number): void {
    for (const slot of ['paint', 'wood', 'palette'] as const) {
      const ref = this.#refs[slot];
      if (!ref) continue;
      ref.albedo.anisotropicFilteringLevel = anisotropy;
      ref.orm.anisotropicFilteringLevel = anisotropy;
      if (ref.normal) ref.normal.anisotropicFilteringLevel = anisotropy;
      if (ref.detail) ref.detail.anisotropicFilteringLevel = anisotropy;
    }
  }

  #applySurfaceState(): void {
    // Wet darkening lives in HullWetnessPlugin; underwater attenuation and scattering in
    // UnderwaterOpticsPlugin (one place each, no double attenuation at depth).
    const wet = this.#wetness;
    const coatOn = this.#profile.wetnessClearCoat && wet > 0.04;
    this.paint.clearCoat.isEnabled = coatOn;
    this.wood.clearCoat.isEnabled = coatOn;
    if (coatOn) {
      // A sheet of water only over a hull still streaming after a dive. Cruising spray is local
      // (the plugin's waterline band); a hull-wide gloss there read as plastic.
      const t = clamp((wet - SOAK_COAT_START) / (1 - SOAK_COAT_START), 0, 1);
      const sheet = t * t * (3 - 2 * t);
      this.paint.clearCoat.intensity = sheet * 0.55;
      this.paint.clearCoat.roughness = 0.16 - wet * 0.09;
      this.wood.clearCoat.intensity = sheet * 0.45;
      this.wood.clearCoat.roughness = 0.2 - wet * 0.1;
    }
  }

  #disposeRefs(): void {
    for (const slot of ['paint', 'wood', 'palette'] as const) {
      const ref = this.#refs[slot];
      if (!ref) continue;
      ref.albedo.dispose();
      ref.normal?.dispose();
      ref.orm.dispose();
      ref.detail?.dispose();
      this.#refs[slot] = null;
    }
  }
}

function createPbrMaterial(name: string, scene: Scene): PBRMaterial {
  const mat = new PBRMaterial(name, scene);
  mat.albedoColor = new Color3(1, 1, 1);
  mat.metallic = 1;
  mat.roughness = 1;
  mat.useAmbientOcclusionFromMetallicTextureRed = true;
  mat.useRoughnessFromMetallicTextureGreen = true;
  mat.useMetallnessFromMetallicTextureBlue = true;
  mat.useRoughnessFromMetallicTextureAlpha = false;
  mat.ambientTextureStrength = 0.82;
  mat.directIntensity = 1.05;
  mat.environmentIntensity = 1.0;
  // Sky, sun, menu hull fill and transient muzzle/explosion flash lights.
  mat.maxSimultaneousLights = 6;
  return mat;
}

function createRawTex(
  name: string,
  data: Uint8Array,
  size: number,
  scene: Scene,
  gammaSpace: boolean,
  addressMode: number,
  anisotropy: number,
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
  tex.anisotropicFilteringLevel = anisotropy;
  return tex;
}
