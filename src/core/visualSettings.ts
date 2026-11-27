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

export const DEFAULT_VISUAL_SETTINGS: VisualSettings = Object.freeze({
  quality: DEFAULT_GRAPHICS_QUALITY,
  lighting: DEFAULT_LIGHTING_PRESET,
});

export const QUALITY_LABELS: Readonly<Record<GraphicsQuality, string>> = Object.freeze({
  low: 'Low',
  medium: 'Medium',
  high: 'High',
});

export const LIGHTING_LABELS: Readonly<Record<LightingPreset, string>> = Object.freeze({
  day: 'Day',
  overcast: 'Overcast',
  sunset: 'Sunset',
  night: 'Night',
});

export function isGraphicsQuality(value: string): value is GraphicsQuality {
  return (GRAPHICS_QUALITIES as readonly string[]).includes(value);
}

export function isLightingPreset(value: string): value is LightingPreset {
  return (LIGHTING_PRESETS as readonly string[]).includes(value);
}
