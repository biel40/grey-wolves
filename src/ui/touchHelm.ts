import type { ActionState, InputAction } from '../core/input/actions.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { t } from '../i18n/index.ts';

/** [action, glyph, accessible label], translated when the helm is built. */
export function touchButtons(): ReadonlyArray<readonly [InputAction, string, string]> {
  return [
    ['speedDown', '−', t('touch.speedDown')],
    ['speedUp', '+', t('touch.speedUp')],
    ['turnPort', '◀', t('touch.turnPort')],
    ['turnStarboard', '▶', t('touch.turnStarboard')],
    ['depthUp', '▲', t('touch.depthUp')],
    ['depthDown', '▼', t('touch.depthDown')],
    ['crashDive', t('touch.glyph.crashDive'), t('order.crashDive')],
    ['togglePeriscope', t('touch.glyph.periscope'), t('touch.periscope')],
    ['toggleTorpedoDoor', t('touch.glyph.doors'), t('touch.doors')],
    ['launchTorpedo', t('touch.glyph.launchBow'), t('touch.launchBow')],
    ['launchSternTorpedo', t('touch.glyph.launchStern'), t('touch.launchStern')],
    ['toggleFreeRoam', t('touch.glyph.freeRoam'), t('touch.freeRoam')],
  ];
}

const TORPEDO_TOUCH_ACTIONS: ReadonlySet<InputAction> = new Set([
  'toggleTorpedoDoor',
  'launchTorpedo',
  'launchSternTorpedo',
]);

/**
 * On-screen helm for touch devices (shown via CSS only for coarse pointers). Emits
 * the same semantic actions as the keyboard, so press-and-hold repeats the order.
 */
export class TouchHelm implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();
  readonly #actions: ActionState;
  readonly #buttons = new Map<InputAction, HTMLButtonElement>();
  readonly #torpedoButtons: Array<{
    readonly action: InputAction;
    defaultLabel: string;
    readonly button: HTMLButtonElement;
  }> = [];
  #torpedoLocked = false;

  constructor(container: HTMLElement, actions: ActionState) {
    this.#actions = actions;
    const root = document.createElement('nav');
    root.className = 'touch-helm';
    root.setAttribute('aria-label', t('touch.label'));
    for (const [action, glyph, label] of touchButtons()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'touch-button';
      button.dataset['action'] = action;
      button.setAttribute('aria-label', label);
      button.textContent = glyph;
      const source = `touch:${action}`;
      const release = (): void => actions.release(action, source);
      this.#bag.listen(button, 'pointerdown', (event) => {
        if (button.disabled) return;
        event.preventDefault();
        button.setPointerCapture?.(event.pointerId);
        actions.press(action, source);
      });
      this.#bag.listen(button, 'pointerup', release);
      this.#bag.listen(button, 'pointercancel', release);
      this.#bag.listen(button, 'lostpointercapture', release);
      this.#bag.listen(button, 'contextmenu', (event) => event.preventDefault());
      // Keyboard/switch access: a click without pointer events still issues one step.
      this.#bag.listen(button, 'click', (event) => {
        if (button.disabled) return;
        if (event.detail === 0) {
          actions.press(action, source);
          release();
        }
      });
      if (TORPEDO_TOUCH_ACTIONS.has(action)) {
        this.#torpedoButtons.push({ action, defaultLabel: label, button });
      }
      this.#buttons.set(action, button);
      root.append(button);
    }
    container.append(root);
    this.element = root;
    this.#bag.add(() => {
      for (const action of this.#buttons.keys()) actions.release(action, `touch:${action}`);
      root.remove();
    });
  }

  /** Re-applies glyphs and accessible labels after a language change. */
  refreshLanguage(): void {
    this.element.setAttribute('aria-label', t('touch.label'));
    for (const [action, glyph, label] of touchButtons()) {
      const button = this.#buttons.get(action);
      if (!button) continue;
      button.textContent = glyph;
      button.setAttribute('aria-label', label);
      const torpedo = this.#torpedoButtons.find((entry) => entry.action === action);
      if (torpedo) torpedo.defaultLabel = label;
    }
  }

  /** Locks or restores mobile touch torpedo buttons on depth-threshold transitions. */
  setTorpedoLocked(locked: boolean, reason?: string): void {
    if (this.#torpedoLocked === locked) return;
    this.#torpedoLocked = locked;
    for (const entry of this.#torpedoButtons) {
      entry.button.disabled = locked;
      entry.button.setAttribute('aria-disabled', String(locked));
      entry.button.setAttribute(
        'aria-label',
        locked && reason ? `${entry.defaultLabel} — ${reason}` : entry.defaultLabel,
      );
      if (locked) {
        this.#actions.release(entry.action, `touch:${entry.action}`);
      }
    }
  }

  dispose(): void {
    this.#bag.dispose();
  }
}
