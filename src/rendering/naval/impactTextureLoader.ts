import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import type { Scene } from '@babylonjs/core/scene';
import {
  IMPACT_TEXTURE_CATEGORIES,
  IMPACT_TEXTURE_REGISTRY,
  isSupportedTextureAsset,
  type ImpactTextureCategory,
  type ImpactTextureCategoryStatus,
} from '../../core/navalImpactRegistry.ts';

export type { ImpactTextureCategoryStatus };

/**
 * Optional external texture override loader for Phase 2 impact visual assets.
 *
 * Reads `IMPACT_TEXTURE_REGISTRY[category].textures`. When a category has no registered external
 * files (default during Phase 1), makes zero network requests and keeps the built-in procedural
 * texture immediately. When an external texture is registered later, attempts to load it from
 * `public/assets/textures/` and invokes `onLoaded` only if loading succeeds; missing or invalid
 * files fail silently without throwing or disrupting the procedural fallback.
 */
export class ImpactTextureLoader {
  readonly #scene: Scene;
  readonly #owned: Texture[] = [];
  readonly #loaded = new Set<ImpactTextureCategory>();
  #disposed = false;

  constructor(scene: Scene) {
    this.#scene = scene;
  }

  /**
   * Checks `IMPACT_TEXTURE_REGISTRY` for an optional external texture in `category`.
   * Calls `onLoaded` asynchronously if and only if an external texture loads cleanly.
   */
  tryLoadExternal(category: ImpactTextureCategory, onLoaded: (texture: Texture) => void): void {
    if (this.#disposed) return;
    const cfg = IMPACT_TEXTURE_REGISTRY[category];
    if (!cfg || cfg.textures.length === 0) return;

    const firstValid = cfg.textures.find((path) => isSupportedTextureAsset(path));
    if (!firstValid) return;

    // Headless NullEngine tests have no DOM image loader; stay cleanly on procedural fallback.
    if (!this.#scene.getEngine().getRenderingCanvas()) return;

    const url = `${import.meta.env.BASE_URL}assets/textures/${firstValid}`;
    const tex = new Texture(
      url,
      this.#scene,
      false,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
      () => {
        if (this.#disposed) {
          tex.dispose();
          return;
        }
        tex.hasAlpha = true;
        tex.wrapU = Texture.CLAMP_ADDRESSMODE;
        tex.wrapV = Texture.CLAMP_ADDRESSMODE;
        this.#loaded.add(category);
        this.#owned.push(tex);
        onLoaded(tex);
      },
      () => {
        // Optional Phase 2 asset not present yet: silently discard and keep procedural fallback.
        tex.dispose();
      },
    );
    tex.name = `impactExternal_${category}`;
  }

  /** Diagnostic snapshot of every texture category for the dev impact test panel. */
  getStatus(): readonly ImpactTextureCategoryStatus[] {
    return IMPACT_TEXTURE_CATEGORIES.map((id) => ({
      id,
      targetDirectory: IMPACT_TEXTURE_REGISTRY[id].targetDirectory,
      registeredTextures: IMPACT_TEXTURE_REGISTRY[id].textures.length,
      loadedExternal: this.#loaded.has(id),
    }));
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (let i = 0; i < this.#owned.length; i++) this.#owned[i]?.dispose();
    this.#owned.length = 0;
    this.#loaded.clear();
  }
}
