/**
 * Player-selectable visual settings shared between UI controls, rendering and app
 * composition. Pure string literals with no Babylon or DOM dependency.
 */

export const GRAPHICS_QUALITIES = ['low', 'medium', 'high'] as const;
export type GraphicsQuality = (typeof GRAPHICS_QUALITIES)[number];

export const LIGHTING_PRESETS = ['day', 'overcast', 'sunset', 'night'] as const;
export type LightingPreset = (typeof LIGHTING_PRESETS)[number];

export interface VisualSettings {
  readonly quality: GraphicsQuality;
  readonly lighting: LightingPreset;
}

export const DEFAULT_GRAPHICS_QUALITY: GraphicsQuality = 'high';
export const DEFAULT_LIGHTING_PRESET: LightingPreset = 'day';
export const DEFAULT_RENDER_SCALE = 1;
export const MIN_RENDER_SCALE = 0.5;
export const MAX_RENDER_SCALE = 1;
export const VISUAL_STORAGE_KEY = 'grey-wolves.visual.v1';

export interface GraphicsPreferences {
  readonly quality: GraphicsQuality;
  readonly renderScale: number;
}

export const DEFAULT_GRAPHICS_PREFERENCES: GraphicsPreferences = Object.freeze({
  quality: DEFAULT_GRAPHICS_QUALITY,
  renderScale: DEFAULT_RENDER_SCALE,
});

export const DEFAULT_VISUAL_SETTINGS: VisualSettings = Object.freeze({
  quality: DEFAULT_GRAPHICS_QUALITY,
  lighting: DEFAULT_LIGHTING_PRESET,
});

export function isGraphicsQuality(value: string): value is GraphicsQuality {
  return (GRAPHICS_QUALITIES as readonly string[]).includes(value);
}

export function isLightingPreset(value: string): value is LightingPreset {
  return (LIGHTING_PRESETS as readonly string[]).includes(value);
}

export function clampRenderScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_RENDER_SCALE;
  const clamped = Math.min(MAX_RENDER_SCALE, Math.max(MIN_RENDER_SCALE, value));
  return Math.round(clamped * 100) / 100;
}

export function readGraphicsPreferences(
  storage: Pick<Storage, 'getItem'> | null,
): GraphicsPreferences {
  try {
    const raw = JSON.parse(
      storage?.getItem(VISUAL_STORAGE_KEY) ?? 'null',
    ) as Partial<GraphicsPreferences> | null;
    return {
      quality:
        typeof raw?.quality === 'string' && isGraphicsQuality(raw.quality)
          ? raw.quality
          : DEFAULT_GRAPHICS_QUALITY,
      renderScale: clampRenderScale(raw?.renderScale),
    };
  } catch {
    return DEFAULT_GRAPHICS_PREFERENCES;
  }
}

export function storeGraphicsPreferences(
  storage: Pick<Storage, 'setItem'> | null,
  prefs: GraphicsPreferences,
): void {
  try {
    storage?.setItem(
      VISUAL_STORAGE_KEY,
      JSON.stringify({
        quality: prefs.quality,
        renderScale: clampRenderScale(prefs.renderScale),
      }),
    );
  } catch {
    // Preferences still apply for this session when storage is blocked.
  }
}
