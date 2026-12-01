import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { t } from '../i18n/index.ts';
import { pictogram, setTip, stopCameraPointerPropagation } from './components.ts';
import { setText } from './dom.ts';

export interface CameraControlsOptions {
  readonly bindings: KeyBindings;
  readonly onCinematic: () => void;
  readonly onExitFreeRoam: () => void;
  readonly signal: AbortSignal;
}

/**
 * Dedicated compact contextual toolbar for Free Roam camera controls. Shows the active
 * camera mode, speed readout and primary camera actions (Cinematic, Exit) with their
 * keyboard shortcuts; hidden when Free Roam is not active.
 */
export class CameraControlsBar {
  readonly element: HTMLElement;
  readonly #modeValue: HTMLElement;
  readonly #speedReadout: HTMLElement;
  #lastVisible = false;
  #lastModeText = '';
  #lastSpeedText = '';

  constructor(options: CameraControlsOptions) {
    const { bindings, onCinematic, onExitFreeRoam, signal } = options;

    const root = document.createElement('div');
    root.className = 'camera-toolbar';
    root.dataset['hud'] = 'camera-controls';
    root.setAttribute('role', 'toolbar');
    root.setAttribute('aria-label', t('hud.cameraControls'));
    root.hidden = true;
    this.element = root;

    // Mode indicator
    const modeGroup = document.createElement('div');
    modeGroup.className = 'camera-mode-group';

    const modeIconWrap = document.createElement('span');
    modeIconWrap.className = 'camera-mode-icon';
    modeIconWrap.setAttribute('aria-hidden', 'true');
    modeIconWrap.append(pictogram('viewMode'));

    const modeCopy = document.createElement('div');
    modeCopy.className = 'camera-mode-copy';

    const eyebrow = document.createElement('span');
    eyebrow.className = 'camera-mode-eyebrow';
    eyebrow.textContent = t('hud.viewMode');

    const valueRow = document.createElement('span');
    valueRow.className = 'camera-mode-value-row';

    this.#modeValue = document.createElement('span');
    this.#modeValue.className = 'camera-mode-value';
    this.#modeValue.dataset['cameraMode'] = 'value';

    this.#speedReadout = document.createElement('span');
    this.#speedReadout.className = 'camera-mode-speed';
    this.#speedReadout.dataset['cameraMode'] = 'speed';

    valueRow.append(this.#modeValue, this.#speedReadout);
    modeCopy.append(eyebrow, valueRow);
    modeGroup.append(modeIconWrap, modeCopy);

    const divider = document.createElement('span');
    divider.className = 'camera-toolbar-divider';
    divider.setAttribute('aria-hidden', 'true');

    // Contextual actions
    const actions = document.createElement('div');
    actions.className = 'camera-actions';

    const cinematicKey = keyLabel(bindings, 'toggleHud');
    const cinematicBtn = this.#actionButton({
      action: 'cinematic',
      icon: 'cinematic',
      label: t('hud.ctx.cinematic'),
      tip: t('hud.ctx.cinematicTip'),
      keyHint: cinematicKey,
      onPress: onCinematic,
      signal,
    });

    const exitKey = keyLabel(bindings, 'toggleFreeRoam');
    const exitBtn = this.#actionButton({
      action: 'exit',
      icon: 'exitCamera',
      label: t('hud.ctx.exitShort'),
      ariaLabel: t('hud.ctx.exitCamera'),
      tip: t('hud.ctx.exitCameraTip'),
      keyHint: exitKey,
      onPress: onExitFreeRoam,
      signal,
    });

    actions.append(cinematicBtn, exitBtn);
    root.append(modeGroup, divider, actions);
    stopCameraPointerPropagation(root, signal);
  }

  /** Shows the toolbar only when Free Roam is active and updates displayed labels in place. */
  update(cameraMode: string, modeLabel: string, freeRoamSpeedMps: number): boolean {
    const visible = cameraMode === 'freeRoam';
    const visibilityChanged = visible !== this.#lastVisible;
    if (visibilityChanged) {
      this.#lastVisible = visible;
      this.element.hidden = !visible;
    }
    if (!visible) return visibilityChanged;

    if (modeLabel !== this.#lastModeText) {
      this.#lastModeText = modeLabel;
      setText(this.#modeValue, modeLabel);
    }
    const speedText = `${Math.round(freeRoamSpeedMps)} m/s`;
    if (speedText !== this.#lastSpeedText) {
      this.#lastSpeedText = speedText;
      setText(this.#speedReadout, speedText);
    }
    return visibilityChanged;
  }

  #actionButton(options: {
    readonly action: string;
    readonly icon: string;
    readonly label: string;
    readonly ariaLabel?: string;
    readonly tip: string;
    readonly keyHint: string;
    readonly onPress: () => void;
    readonly signal: AbortSignal;
  }): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hud-action-btn';
    button.dataset['cameraAction'] = options.action;
    if (options.ariaLabel) button.setAttribute('aria-label', options.ariaLabel);
    setTip(button, options.tip, options.keyHint || undefined);

    const icon = pictogram(options.icon);
    icon.classList.add('hud-action-icon');

    const label = document.createElement('span');
    label.className = 'hud-action-label';
    label.textContent = options.label;

    button.append(icon, label);
    if (options.keyHint) {
      const kbd = document.createElement('kbd');
      kbd.className = 'hud-kbd';
      kbd.textContent = options.keyHint;
      button.append(kbd);
    }
    button.addEventListener('click', options.onPress, { signal: options.signal });
    return button;
  }
}
