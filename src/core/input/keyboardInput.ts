import { DisposableBag, type Disposable } from '../lifecycle.ts';
import { HELM_ACTIONS, type ActionState, type InputAction } from './actions.ts';
import { DEFAULT_KEY_BINDINGS, type KeyBindings } from './keyBindings.ts';

const SOURCE_PREFIX = 'key:';
const MOVEMENT_ACTIONS: ReadonlySet<InputAction> = new Set<InputAction>(HELM_ACTIONS);

/**
 * Elements that own keyboard input. While one of them is the event target the
 * game does not capture keys (brief: "No capturar inputs cuando el foco esta en
 * un control de UI").
 */
const UI_CONTROL_SELECTOR =
  'input, textarea, select, button, a[href], [contenteditable=""], [contenteditable="true"], dialog, [role="dialog"], [data-ui-control]';

export function isUiControlTarget(target: EventTarget | null): boolean {
  if (target === null || typeof (target as Element).closest !== 'function') return false;
  return (target as Element).closest(UI_CONTROL_SELECTOR) !== null;
}

/**
 * Physical key code of an event. Some virtual keyboards and automation tools send an
 * empty `code`; in that case it is derived from `key` for the keys we bind.
 */
export function resolveCode(event: Pick<KeyboardEvent, 'code' | 'key'>): string {
  if (event.code) return event.code;
  const key = event.key;
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (key === '`') return 'Backquote';
  if (key === 'Esc') return 'Escape';
  if (key === 'Shift') return 'ShiftLeft';
  if (key === 'Control') return 'ControlLeft';
  return key;
}

/** Translates keyboard events into semantic actions on an ActionState. */
export class KeyboardInput implements Disposable {
  readonly #bag = new DisposableBag();
  readonly #actions: ActionState;
  readonly #bindings: KeyBindings;
  #freeCameraCapture = false;

  constructor(
    actions: ActionState,
    target: Window = window,
    bindings: KeyBindings = DEFAULT_KEY_BINDINGS,
  ) {
    this.#actions = actions;
    this.#bindings = bindings;
    this.#bag.listen(target, 'keydown', this.#onKeyDown);
    this.#bag.listen(target, 'keyup', this.#onKeyUp);
    // Losing focus means keyup events will never arrive: release everything.
    this.#bag.listen(target, 'blur', this.#releaseAll);
    this.#bag.listen(target.document, 'visibilitychange', this.#releaseAll);
  }

  /**
   * When enabled (Free Roam active), allows Ctrl + movement keys (WASD/QE) to drive
   * precision camera movement instead of passing through as browser shortcuts.
   */
  setFreeCameraCapture(enabled: boolean): void {
    this.#freeCameraCapture = enabled;
  }

  dispose(): void {
    this.#releaseAll();
    this.#bag.dispose();
  }

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.altKey) return; // leave OS/browser shortcuts alone
    if (isUiControlTarget(event.target)) return;
    const code = resolveCode(event);
    const action = this.#bindings[code];
    if (action === undefined) return;
    const isCtrlModifierKey = code === 'ControlLeft' || code === 'ControlRight';
    if (event.ctrlKey && !isCtrlModifierKey) {
      if (!this.#freeCameraCapture || !MOVEMENT_ACTIONS.has(action)) return;
    }
    if (!isCtrlModifierKey && code !== 'ShiftLeft' && code !== 'ShiftRight') {
      event.preventDefault();
    }
    if (event.repeat) return; // OS auto-repeat is ignored; repeat is handled by the helm
    this.#actions.press(action, SOURCE_PREFIX + code);
  };

  readonly #onKeyUp = (event: KeyboardEvent): void => {
    const code = resolveCode(event);
    const action = this.#bindings[code];
    if (action === undefined) return;
    // Always release, even if focus moved to a UI control meanwhile.
    this.#actions.release(action, SOURCE_PREFIX + code);
  };

  readonly #releaseAll = (): void => {
    for (const [code, action] of Object.entries(this.#bindings)) {
      this.#actions.release(action, SOURCE_PREFIX + code);
    }
  };
}
