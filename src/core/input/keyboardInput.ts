import { DisposableBag, type Disposable } from '../lifecycle.ts';
import { HELM_ACTIONS, type ActionState, type InputAction } from './actions.ts';
import { isActionEnabled, type InputContext } from './inputContext.ts';
import { DEFAULT_KEY_BINDINGS, SHIFT_CHORD_PREFIX, type KeyBindings } from './keyBindings.ts';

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

/**
 * Resolves the action for a key in a context: an enabled Shift chord wins over the plain key;
 * a plain key whose action is disabled in the context resolves to nothing (browser default).
 */
export function resolveAction(
  bindings: KeyBindings,
  code: string,
  shiftKey: boolean,
  context: InputContext,
): InputAction | undefined {
  if (shiftKey) {
    const chord = bindings[SHIFT_CHORD_PREFIX + code];
    if (chord !== undefined && isActionEnabled(context, chord)) return chord;
  }
  const action = bindings[code];
  return action !== undefined && isActionEnabled(context, action) ? action : undefined;
}

/** Translates keyboard events into semantic actions on an ActionState. */
export class KeyboardInput implements Disposable {
  readonly #bag = new DisposableBag();
  readonly #actions: ActionState;
  readonly #bindings: KeyBindings;
  /** Action pressed by each physical key, so keyup releases it even if Shift changed. */
  readonly #held = new Map<string, InputAction>();
  #context: InputContext = 'command';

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

  get context(): InputContext {
    return this.#context;
  }

  /** Switches the contextual layer; anything held is released to avoid stuck actions. */
  setContext(context: InputContext): void {
    if (context === this.#context) return;
    this.#releaseAll();
    this.#context = context;
  }

  /**
   * Free Roam shorthand kept for callers that only know about the camera: Ctrl + movement
   * keys drive precision camera movement instead of passing through as browser shortcuts.
   */
  setFreeCameraCapture(enabled: boolean): void {
    this.setContext(enabled ? 'freeRoam' : 'command');
  }

  dispose(): void {
    this.#releaseAll();
    this.#bag.dispose();
  }

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.altKey) return; // leave OS/browser shortcuts alone
    if (isUiControlTarget(event.target)) return;
    const code = resolveCode(event);
    const action = resolveAction(this.#bindings, code, event.shiftKey, this.#context);
    if (action === undefined) return;
    const isCtrlModifierKey = code === 'ControlLeft' || code === 'ControlRight';
    if (event.ctrlKey && !isCtrlModifierKey) {
      if (this.#context !== 'freeRoam' || !MOVEMENT_ACTIONS.has(action)) return;
    }
    if (!isCtrlModifierKey && code !== 'ShiftLeft' && code !== 'ShiftRight') {
      event.preventDefault();
    }
    if (event.repeat) return; // OS auto-repeat is ignored; repeat is handled by the helm
    const previous = this.#held.get(code);
    if (previous !== undefined && previous !== action) {
      this.#actions.release(previous, SOURCE_PREFIX + code);
    }
    this.#held.set(code, action);
    this.#actions.press(action, SOURCE_PREFIX + code);
  };

  readonly #onKeyUp = (event: KeyboardEvent): void => {
    const code = resolveCode(event);
    const action = this.#held.get(code);
    if (action === undefined) return;
    // Always release, even if focus moved to a UI control meanwhile.
    this.#held.delete(code);
    this.#actions.release(action, SOURCE_PREFIX + code);
  };

  readonly #releaseAll = (): void => {
    for (const [code, action] of this.#held) {
      this.#actions.release(action, SOURCE_PREFIX + code);
    }
    this.#held.clear();
  };
}
