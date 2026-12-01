import { t } from '../i18n/index.ts';
import { stopCameraPointerPropagation } from './components.ts';
import type { UiPreferenceStore } from './uiPreferences.ts';

export interface ShortcutHintsOptions {
  readonly prefs: UiPreferenceStore;
  readonly signal: AbortSignal;
  readonly onVisibilityChange?: () => void;
}

/**
 * Unobtrusive contextual keyboard shortcut hints rendered as compact keycaps followed by
 * readable labels. Obeys the persisted `showHints` interface preference.
 */
export class ShortcutHintsBar {
  readonly element: HTMLElement;
  readonly #onVisibilityChange: (() => void) | undefined;
  #enabled: boolean;
  #hasItems = false;

  constructor(options: ShortcutHintsOptions) {
    this.#onVisibilityChange = options.onVisibilityChange;
    this.#enabled = options.prefs.value.showHints;

    const root = document.createElement('div');
    root.className = 'hud-hints';
    root.dataset['hud'] = 'hints';
    root.setAttribute('role', 'note');
    root.setAttribute('aria-label', t('hud.hintsLabel'));
    this.element = root;

    const unsubscribe = options.prefs.subscribe((next) => {
      if (next.showHints === this.#enabled) return;
      this.#enabled = next.showHints;
      this.#syncVisibility();
      this.#onVisibilityChange?.();
    });
    options.signal.addEventListener('abort', unsubscribe, { once: true });

    stopCameraPointerPropagation(root, options.signal);
    this.#syncVisibility();
  }

  /** Replaces the displayed keycap hints; skips hidden DOM writes when empty. */
  setHints(items: ReadonlyArray<readonly [string, string]>): void {
    this.element.replaceChildren();
    for (const [keys, label] of items) {
      const item = document.createElement('span');
      item.className = 'hint';

      const kbd = document.createElement('kbd');
      kbd.className = 'hud-kbd';
      kbd.textContent = keys;

      const text = document.createElement('span');
      text.className = 'hint-label';
      text.textContent = label;

      item.append(kbd, text);
      this.element.append(item);
    }
    this.#hasItems = items.length > 0;
    this.#syncVisibility();
  }

  #syncVisibility(): void {
    this.element.hidden = !this.#enabled || !this.#hasItems;
  }
}
