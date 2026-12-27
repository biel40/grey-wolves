/** Interface preferences persisted across sessions (never simulation state). */
export type PanelIllumination = 'standard' | 'night';

/** How much the deck gun sight helps: range and marked fall of shot, or the bare reticle. */
export const NAVAL_AIM_ASSISTS = ['assisted', 'standard', 'simulation'] as const;
export type NavalAimAssist = (typeof NAVAL_AIM_ASSISTS)[number];

/** Limits of the deck gun sensitivity multiplier. */
export const MIN_GUN_SENSITIVITY = 0.25;
export const MAX_GUN_SENSITIVITY = 2;

export interface UiPreferences {
  readonly illumination: PanelIllumination;
  /** UI sound volume in [0, 1], scaled by the master volume. */
  readonly uiVolume: number;
  /** Communications log opacity in [0.3, 1]. */
  readonly logOpacity: number;
  readonly logCollapsed: boolean;
  /** Show contextual keyboard shortcut hints along the bottom of the HUD. */
  readonly showHints: boolean;
  /** Show a subtle external marker locating the submarine below 30 m depth. */
  readonly submarinePositionIndicator: boolean;
  /** Accessibility: reduces camera blast shake and structural vibration intensity. */
  readonly reducedCameraMotion: boolean;
  readonly navalAimAssist: NavalAimAssist;
  /** Deck gun mouse and touch sensitivity multiplier (1 = default). */
  readonly gunSensitivity: number;
}

export const UI_STORAGE_KEY = 'grey-wolves.ui.v1';

export const DEFAULT_UI_PREFERENCES: UiPreferences = Object.freeze({
  illumination: 'standard',
  uiVolume: 0.6,
  logOpacity: 0.88,
  logCollapsed: false,
  showHints: true,
  submarinePositionIndicator: true,
  reducedCameraMotion: false,
  navalAimAssist: 'standard',
  gunSensitivity: 1,
});

function aimAssist(value: unknown, fallback: NavalAimAssist): NavalAimAssist {
  return NAVAL_AIM_ASSISTS.find((level) => level === value) ?? fallback;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export function readUiPreferences(storage: Storage | null): UiPreferences {
  try {
    const raw = JSON.parse(
      storage?.getItem(UI_STORAGE_KEY) ?? 'null',
    ) as Partial<UiPreferences> | null;
    const d = DEFAULT_UI_PREFERENCES;
    return {
      illumination: raw?.illumination === 'night' ? 'night' : 'standard',
      uiVolume: clamp(raw?.uiVolume, 0, 1, d.uiVolume),
      logOpacity: clamp(raw?.logOpacity, 0.3, 1, d.logOpacity),
      logCollapsed: typeof raw?.logCollapsed === 'boolean' ? raw.logCollapsed : d.logCollapsed,
      showHints: typeof raw?.showHints === 'boolean' ? raw.showHints : d.showHints,
      submarinePositionIndicator:
        typeof raw?.submarinePositionIndicator === 'boolean'
          ? raw.submarinePositionIndicator
          : d.submarinePositionIndicator,
      reducedCameraMotion:
        typeof raw?.reducedCameraMotion === 'boolean'
          ? raw.reducedCameraMotion
          : d.reducedCameraMotion,
      navalAimAssist: aimAssist(raw?.navalAimAssist, d.navalAimAssist),
      gunSensitivity: clamp(
        raw?.gunSensitivity,
        MIN_GUN_SENSITIVITY,
        MAX_GUN_SENSITIVITY,
        d.gunSensitivity,
      ),
    };
  } catch {
    return DEFAULT_UI_PREFERENCES;
  }
}

/** Mutable holder that saves on every change (storage failures are ignored). */
export class UiPreferenceStore {
  #value: UiPreferences;
  readonly #storage: Storage | null;
  readonly #listeners = new Set<(prefs: UiPreferences) => void>();

  constructor(storage: Storage | null) {
    this.#storage = storage;
    this.#value = readUiPreferences(storage);
  }

  get value(): UiPreferences {
    return this.#value;
  }

  subscribe(listener: (prefs: UiPreferences) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  update(patch: Partial<UiPreferences>, options?: { readonly persist?: boolean }): void {
    const d = this.#value;
    const next: UiPreferences = {
      illumination:
        patch.illumination !== undefined
          ? patch.illumination === 'night'
            ? 'night'
            : 'standard'
          : d.illumination,
      uiVolume: patch.uiVolume !== undefined ? clamp(patch.uiVolume, 0, 1, d.uiVolume) : d.uiVolume,
      logOpacity:
        patch.logOpacity !== undefined
          ? clamp(patch.logOpacity, 0.3, 1, d.logOpacity)
          : d.logOpacity,
      logCollapsed: patch.logCollapsed !== undefined ? Boolean(patch.logCollapsed) : d.logCollapsed,
      showHints: patch.showHints !== undefined ? Boolean(patch.showHints) : d.showHints,
      submarinePositionIndicator:
        patch.submarinePositionIndicator !== undefined
          ? Boolean(patch.submarinePositionIndicator)
          : d.submarinePositionIndicator,
      reducedCameraMotion:
        patch.reducedCameraMotion !== undefined
          ? Boolean(patch.reducedCameraMotion)
          : d.reducedCameraMotion,
      navalAimAssist: aimAssist(patch.navalAimAssist, d.navalAimAssist),
      gunSensitivity: clamp(
        patch.gunSensitivity,
        MIN_GUN_SENSITIVITY,
        MAX_GUN_SENSITIVITY,
        d.gunSensitivity,
      ),
    };
    this.#value = next;
    if (options?.persist ?? true) {
      try {
        this.#storage?.setItem(UI_STORAGE_KEY, JSON.stringify(this.#value));
      } catch {
        // Preferences still apply for this session when storage is blocked.
      }
    }
    for (const listener of this.#listeners) listener(this.#value);
  }
}

export function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
