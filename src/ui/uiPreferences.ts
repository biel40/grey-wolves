/** Interface preferences persisted across sessions (never simulation state). */
export type PanelIllumination = 'standard' | 'night';

export interface UiPreferences {
  readonly illumination: PanelIllumination;
  /** UI sound volume in [0, 1], scaled by the master volume. */
  readonly uiVolume: number;
  /** Communications log opacity in [0.3, 1]. */
  readonly logOpacity: number;
  readonly logCollapsed: boolean;
}

export const UI_STORAGE_KEY = 'grey-wolves.ui.v1';

export const DEFAULT_UI_PREFERENCES: UiPreferences = Object.freeze({
  illumination: 'standard',
  uiVolume: 0.6,
  logOpacity: 0.88,
  logCollapsed: false,
});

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
    };
  } catch {
    return DEFAULT_UI_PREFERENCES;
  }
}

/** Mutable holder that saves on every change (storage failures are ignored). */
export class UiPreferenceStore {
  #value: UiPreferences;
  readonly #storage: Storage | null;

  constructor(storage: Storage | null) {
    this.#storage = storage;
    this.#value = readUiPreferences(storage);
  }

  get value(): UiPreferences {
    return this.#value;
  }

  update(patch: Partial<UiPreferences>): void {
    this.#value = { ...this.#value, ...patch };
    try {
      this.#storage?.setItem(UI_STORAGE_KEY, JSON.stringify(this.#value));
    } catch {
      // Preferences still apply for this session when storage is blocked.
    }
  }
}

export function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
