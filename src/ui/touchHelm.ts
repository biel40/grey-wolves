import type { ActionState, InputAction } from '../core/input/actions.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';

const BUTTONS: ReadonlyArray<readonly [InputAction, string, string]> = [
  ['speedDown', '−', 'Speed down'],
  ['speedUp', '+', 'Speed up'],
  ['turnPort', '◀', 'Turn to port'],
  ['turnStarboard', '▶', 'Turn to starboard'],
  ['depthUp', '▲', 'Shallower'],
  ['depthDown', '▼', 'Deeper'],
  ['crashDive', 'ALM', 'Alarm (crash) dive'],
  ['togglePeriscope', 'PER', 'Raise or lower periscope'],
  ['toggleTorpedoDoor', 'TUB', 'Open or close torpedo doors'],
  ['launchTorpedo', 'TOR', 'Launch bow test torpedo'],
  ['launchSternTorpedo', 'STR', 'Launch stern test torpedo'],
  ['toggleFreeRoam', 'CAM', 'Toggle Free Roam camera'],
];

/**
 * On-screen helm for touch devices (shown via CSS only for coarse pointers). Emits
 * the same semantic actions as the keyboard, so press-and-hold repeats the order.
 */
export class TouchHelm implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();

  constructor(container: HTMLElement, actions: ActionState) {
    const root = document.createElement('nav');
    root.className = 'touch-helm';
    root.setAttribute('aria-label', 'Helm controls');
    for (const [action, glyph, label] of BUTTONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'touch-button';
      button.dataset['action'] = action;
      button.setAttribute('aria-label', label);
      button.textContent = glyph;
      const source = `touch:${action}`;
      const release = (): void => actions.release(action, source);
      this.#bag.listen(button, 'pointerdown', (event) => {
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
        if (event.detail === 0) {
          actions.press(action, source);
          release();
        }
      });
      root.append(button);
    }
    container.append(root);
    this.element = root;
    this.#bag.add(() => {
      for (const [action] of BUTTONS) actions.release(action, `touch:${action}`);
      root.remove();
    });
  }

  dispose(): void {
    this.#bag.dispose();
  }
}
