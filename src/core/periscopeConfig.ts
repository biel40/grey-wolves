import type { GraphicsQuality } from './visualSettings.ts';

/**
 * Single source of truth for GREY WOLVES' unified WWII Type VIIC periscope optical
 * presentation (UBOAT-inspired Kriegsmarine Zeiss Angriffssehrohr).
 *
 * Shared by both the cinematic main menu intro and the playable in-game periscope
 * across DOM/SVG reticle rendering and the WebGL optical post-process pass.
 * Pure TypeScript: no DOM, Babylon.js or simulation imports.
 */

export interface PeriscopeApertureConfig {
  /** Circular optical aperture diameter as a fraction of the limiting viewport dimension. */
  readonly diameterFraction: number;
  /** Minimum dark surround margin (CSS px) on the tightest viewport edge. */
  readonly minPaddingPx: number;
  /** Pure deep black surround color around the circular aperture (never a metallic bezel). */
  readonly surroundColor: string;
  /** Soft optical exit-pupil falloff width at the circular aperture rim (fraction of radius). */
  readonly edgeFeatherFraction: number;
}

export interface PeriscopeOpticsConfig {
  /** Subtle radial barrel distortion at the lens periphery (0 at optical center). */
  readonly barrelDistortion: number;
  /** Normalized aperture radius [0..1] where natural peripheral light falloff begins. */
  readonly vignetteStart: number;
  /** Normalized aperture radius [0..1] where peripheral light falloff reaches maximum. */
  readonly vignetteEnd: number;
  /** Peak peripheral darkening strength [0..1] inside the circular glass aperture. */
  readonly vignetteStrength: number;
  /** Restrained peripheral focus falloff near the rim only (high quality). */
  readonly edgeSoftness: number;
  /** Ultra-subtle rim-only lateral dispersion (high quality; 0 at center). */
  readonly chromaticFringe: number;
  /** Cold North Atlantic WWII optical glass RGB tint multiplier. */
  readonly glassTint: readonly [number, number, number];
  /** Restrained maritime silhouette contrast boost around mid-grey. */
  readonly contrast: number;
  /** Cold desaturated Atlantic color saturation multiplier. */
  readonly saturation: number;
  /** Exposure compensation keeping dark ship silhouettes legible. */
  readonly exposure: number;
  /** Subtle curved glass reflection / micro-imperfection layer opacity [0..1]. */
  readonly lensImperfectionOpacity: number;
}

export interface PeriscopeReticleConfig {
  /** Dark engraved Strichplatte ink color. */
  readonly inkColor: string;
  /** Ultra-subtle contrast halo so hairlines stay readable over dark hulls without glowing. */
  readonly haloColor: string;
  /** Base opacity of the engraved glass markings. */
  readonly opacity: number;
  /** Primary horizon & vertical hairline stroke width (CSS px, non-scaling). */
  readonly hairlineWidthPx: number;
  /** Fine graduation tick stroke width (CSS px, non-scaling). */
  readonly fineTickWidthPx: number;
  /** Major graduation tick stroke width (CSS px, non-scaling). */
  readonly majorTickWidthPx: number;
  /** Heavier lower vertical plumb/index stem below the lower angular scale (CSS px). */
  readonly lowerStubWidthPx: number;
  /** Angular width (degrees) visible along the internal upper bearing scale. */
  readonly bearingSpanDeg: number;
  /** Vertical baseline of the upper bearing scale ticks as fraction of radius (-1 = top). */
  readonly bearingStripYFraction: number;
  /** Horizontal position of the left vertical stadimeter/elevation ladder (-1 = left). */
  readonly leftScaleXFraction: number;
  /** Vertical position of the lower horizontal angular deflection scale (+1 = bottom). */
  readonly lowerBarYFraction: number;
  /** Left-side stadimeter scale labels (positive = above horizon, negative = below). */
  readonly stadiaLabels: readonly number[];
  /** Lower horizontal angular deflection labels (degrees left/right of centerline). */
  readonly lowerAngleMarksDeg: readonly number[];
  /** Discrete magnification markings etched subtly on the right horizon edge. */
  readonly magnificationSteps: readonly number[];
}

export interface PeriscopeOpticalConfig {
  readonly aperture: PeriscopeApertureConfig;
  readonly optics: PeriscopeOpticsConfig;
  readonly reticle: PeriscopeReticleConfig;
}

export interface PeriscopeOpticalConfigPatch {
  readonly aperture?: Partial<PeriscopeApertureConfig>;
  readonly optics?: Partial<PeriscopeOpticsConfig>;
  readonly reticle?: Partial<PeriscopeReticleConfig>;
}

/**
 * Default UBOAT-inspired Type VIIC optical configuration:
 * generous circular aperture in deep black, sharp readable center, natural peripheral
 * falloff, cold North Atlantic glass grading, and razor-thin engraved Zeiss markings.
 */
export const DEFAULT_PERISCOPE_CONFIG: PeriscopeOpticalConfig = Object.freeze({
  aperture: Object.freeze({
    diameterFraction: 0.91,
    minPaddingPx: 10,
    surroundColor: '#000000',
    edgeFeatherFraction: 0.048,
  }),
  optics: Object.freeze({
    barrelDistortion: 0.062,
    vignetteStart: 0.56,
    vignetteEnd: 1.0,
    vignetteStrength: 0.78,
    edgeSoftness: 0.0017,
    chromaticFringe: 0.001,
    glassTint: Object.freeze([0.955, 0.99, 1.025] as const),
    contrast: 1.06,
    saturation: 0.84,
    exposure: 1.03,
    lensImperfectionOpacity: 0.085,
  }),
  reticle: Object.freeze({
    inkColor: 'rgb(6 10 12)',
    haloColor: 'rgb(208 220 226)',
    opacity: 0.86,
    hairlineWidthPx: 0.95,
    fineTickWidthPx: 0.72,
    majorTickWidthPx: 0.95,
    lowerStubWidthPx: 2.15,
    bearingSpanDeg: 84,
    bearingStripYFraction: -0.74,
    leftScaleXFraction: -0.68,
    lowerBarYFraction: 0.65,
    stadiaLabels: Object.freeze([100, 50, -50]),
    lowerAngleMarksDeg: Object.freeze([-5, 5]),
    magnificationSteps: Object.freeze([1.5, 6]),
  }),
});

/** Resolved per-quality optical effect budget derived from the shared config. */
export interface PeriscopeOpticalQualitySettings {
  readonly quality: GraphicsQuality;
  /** Whether the WebGL optical PostProcess pass is active on this quality level. */
  readonly usePostProcess: boolean;
  readonly barrelDistortion: number;
  readonly edgeSoftness: number;
  readonly chromaticFringe: number;
  readonly lensImperfectionOpacity: number;
  /** CSS vignette opacity so low-quality/2D fallback matches GPU post-process without double darkening. */
  readonly cssVignetteStrength: number;
  /** Subtle CSS optical glass tint opacity when GPU post-process is inactive. */
  readonly cssTintOpacity: number;
}

/** Maps a graphics quality profile + shared optical config into concrete shader/CSS budgets. */
export function resolvePeriscopeOpticalQuality(
  quality: GraphicsQuality,
  config: PeriscopeOpticalConfig = DEFAULT_PERISCOPE_CONFIG,
): PeriscopeOpticalQualitySettings {
  const o = config.optics;
  if (quality === 'low') {
    return {
      quality,
      usePostProcess: false,
      barrelDistortion: 0,
      edgeSoftness: 0,
      chromaticFringe: 0,
      lensImperfectionOpacity: o.lensImperfectionOpacity * 0.45,
      cssVignetteStrength: o.vignetteStrength,
      cssTintOpacity: 0.14,
    };
  }
  if (quality === 'medium') {
    return {
      quality,
      usePostProcess: true,
      barrelDistortion: o.barrelDistortion,
      edgeSoftness: 0,
      chromaticFringe: 0,
      lensImperfectionOpacity: o.lensImperfectionOpacity * 0.75,
      cssVignetteStrength: o.vignetteStrength * 0.24,
      cssTintOpacity: 0.04,
    };
  }
  return {
    quality,
    usePostProcess: true,
    barrelDistortion: o.barrelDistortion,
    edgeSoftness: o.edgeSoftness,
    chromaticFringe: o.chromaticFringe,
    lensImperfectionOpacity: o.lensImperfectionOpacity,
    cssVignetteStrength: o.vignetteStrength * 0.2,
    cssTintOpacity: 0.03,
  };
}

/** Pixel- and UV-space aperture geometry shared identically by SVG and WebGL shader. */
export interface PeriscopeApertureLayout {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly radiusPx: number;
  /** Aperture center X in normalized [0..1] viewport coordinates. */
  readonly centerNormX: number;
  /** Aperture center Y in WebGL UV coordinates (0 = bottom, 1 = top). */
  readonly centerNormYGl: number;
  /** Aperture radius normalized by full viewport height (matches shader aspect scaling). */
  readonly radiusNormY: number;
}

/**
 * Computes responsive circular aperture geometry across any aspect ratio and optional
 * bottom inset (e.g. gameplay command strip height), guaranteeing exact alignment
 * between the SVG reticle/mask and the WebGL optical shader.
 */
export function computePeriscopeAperture(
  viewportWidth: number,
  viewportHeight: number,
  config: PeriscopeOpticalConfig = DEFAULT_PERISCOPE_CONFIG,
  bottomInsetPx = 0,
): PeriscopeApertureLayout {
  const w = Math.max(1, Number.isFinite(viewportWidth) ? viewportWidth : 1280);
  const h = Math.max(1, Number.isFinite(viewportHeight) ? viewportHeight : 720);
  const safeInset = Math.max(
    0,
    Math.min(h * 0.45, Number.isFinite(bottomInsetPx) ? bottomInsetPx : 0),
  );
  const availH = Math.max(80, h - safeInset);
  const limiting = Math.min(w, availH);
  const maxByPadding = Math.max(40, limiting - config.aperture.minPaddingPx * 2);
  const diameter = Math.min(maxByPadding, limiting * config.aperture.diameterFraction);
  const radiusPx = Math.max(40, diameter * 0.5);
  const centerX = w * 0.5;
  const centerY = availH * 0.5;

  return {
    viewportWidth: w,
    viewportHeight: h,
    centerX,
    centerY,
    radiusPx,
    centerNormX: centerX / w,
    centerNormYGl: 1 - centerY / h,
    radiusNormY: radiusPx / h,
  };
}

/** Merges a partial patch into a frozen `PeriscopeOpticalConfig`. */
export function mergePeriscopeConfig(
  base: PeriscopeOpticalConfig,
  patch: PeriscopeOpticalConfigPatch,
): PeriscopeOpticalConfig {
  return Object.freeze({
    aperture: Object.freeze({ ...base.aperture, ...patch.aperture }),
    optics: Object.freeze({ ...base.optics, ...patch.optics }),
    reticle: Object.freeze({ ...base.reticle, ...patch.reticle }),
  });
}

export type PeriscopeConfigListener = (config: PeriscopeOpticalConfig) => void;

/**
 * Reactive single-source-of-truth store for periscope optical configuration.
 * Updating the shared store immediately propagates to both the cinematic intro
 * and the playable in-game periscope (UI reticle + WebGL optical pass).
 */
export class PeriscopeConfigStore {
  #value: PeriscopeOpticalConfig;
  readonly #listeners = new Set<PeriscopeConfigListener>();

  constructor(initial: PeriscopeOpticalConfig = DEFAULT_PERISCOPE_CONFIG) {
    this.#value = initial;
  }

  get value(): PeriscopeOpticalConfig {
    return this.#value;
  }

  update(patch: PeriscopeOpticalConfigPatch): PeriscopeOpticalConfig {
    this.#value = mergePeriscopeConfig(this.#value, patch);
    for (const listener of this.#listeners) listener(this.#value);
    return this.#value;
  }

  reset(): PeriscopeOpticalConfig {
    this.#value = DEFAULT_PERISCOPE_CONFIG;
    for (const listener of this.#listeners) listener(this.#value);
    return this.#value;
  }

  subscribe(listener: PeriscopeConfigListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}

/** Default application-wide optical configuration shared by cinematic and gameplay contexts. */
export const SHARED_PERISCOPE_CONFIG = new PeriscopeConfigStore(DEFAULT_PERISCOPE_CONFIG);
