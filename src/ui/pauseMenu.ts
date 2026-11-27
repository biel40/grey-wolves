import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  DEFAULT_GRAPHICS_QUALITY,
  DEFAULT_LIGHTING_PRESET,
  GRAPHICS_QUALITIES,
  LIGHTING_LABELS,
  LIGHTING_PRESETS,
  QUALITY_LABELS,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';

export type PauseMenuChoice = 'resume' | 'restart';

export interface PauseMenuOptions {
  readonly scenarioTitle: string;
  readonly scenarioSummary: string;
  /** Rows of [keys, description] for the controls reference. */
  readonly controls: ReadonlyArray<readonly [string, string]>;
  readonly quality?: GraphicsQuality;
  readonly lighting?: LightingPreset;
  readonly onQualityChange?: (quality: GraphicsQuality) => void;
  readonly onLightingChange?: (lighting: LightingPreset) => void;
  readonly onClose: (choice: PauseMenuChoice) => void;
}

const TEMPLATE = /* html */ `
<dialog class="pause-menu" aria-labelledby="pause-title">
  <form method="dialog" class="pause-form">
    <h2 id="pause-title">Paused</h2>
    <p class="pause-scenario"><strong data-menu="title"></strong> <span data-menu="summary"></span></p>
    <div class="pause-actions">
      <button type="submit" value="resume" class="button button-primary">Resume</button>
      <button type="submit" value="restart" class="button">Restart scenario</button>
    </div>
    <section class="pause-settings" aria-labelledby="display-title">
      <h3 id="display-title">Display</h3>
      <div class="setting-row">
        <span class="setting-label" id="quality-label">Graphics</span>
        <div class="segmented" role="group" aria-labelledby="quality-label" data-menu="quality"></div>
      </div>
      <div class="setting-row">
        <span class="setting-label" id="lighting-label">Lighting</span>
        <div class="segmented" role="group" aria-labelledby="lighting-label" data-menu="lighting"></div>
      </div>
    </section>
    <section aria-labelledby="controls-title">
      <h3 id="controls-title">Controls</h3>
      <dl class="controls" data-menu="controls"></dl>
      <p class="pause-note">
        External camera: drag to orbit, wheel / pinch to zoom. Free Roam: click canvas for pointer-lock look (or drag), wheel adjusts speed.
      </p>
    </section>
  </form>
</dialog>`;

/**
 * Modal pause menu built on <dialog>: native focus trapping, Esc to close and
 * correct accessibility semantics. Esc or "Resume" resume the game.
 */
export class PauseMenu implements Disposable {
  readonly element: HTMLDialogElement;
  readonly #bag = new DisposableBag();

  constructor(container: HTMLElement, options: PauseMenuOptions) {
    const dialog = fromTemplate<HTMLDialogElement>(TEMPLATE);
    this.element = dialog;
    setText(requireElement(dialog, '[data-menu="title"]', HTMLElement), options.scenarioTitle);
    setText(requireElement(dialog, '[data-menu="summary"]', HTMLElement), options.scenarioSummary);

    this.#buildSegmented(
      requireElement(dialog, '[data-menu="quality"]', HTMLElement),
      GRAPHICS_QUALITIES,
      QUALITY_LABELS,
      options.quality ?? DEFAULT_GRAPHICS_QUALITY,
      (value) => options.onQualityChange?.(value),
    );
    this.#buildSegmented(
      requireElement(dialog, '[data-menu="lighting"]', HTMLElement),
      LIGHTING_PRESETS,
      LIGHTING_LABELS,
      options.lighting ?? DEFAULT_LIGHTING_PRESET,
      (value) => options.onLightingChange?.(value),
    );

    const list = requireElement(dialog, '[data-menu="controls"]', HTMLElement);
    for (const [keys, description] of options.controls) {
      const term = document.createElement('dt');
      for (const key of keys.split(' ')) {
        const kbd = document.createElement('kbd');
        kbd.textContent = key;
        term.append(kbd);
      }
      const detail = document.createElement('dd');
      detail.textContent = description;
      list.append(term, detail);
    }

    this.#bag.listen(dialog, 'close', () => {
      const choice: PauseMenuChoice = dialog.returnValue === 'restart' ? 'restart' : 'resume';
      dialog.returnValue = '';
      options.onClose(choice);
    });

    container.append(dialog);
    this.#bag.add(() => {
      if (dialog.open) dialog.close();
      dialog.remove();
    });
  }

  get isOpen(): boolean {
    return this.element.open;
  }

  open(): void {
    if (this.element.open) return;
    this.element.returnValue = '';
    this.element.showModal();
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #buildSegmented<T extends string>(
    container: HTMLElement,
    values: readonly T[],
    labels: Readonly<Record<T, string>>,
    initial: T,
    onSelect: (value: T) => void,
  ): void {
    let active: T = initial;
    const buttons: Array<readonly [T, HTMLButtonElement]> = [];
    for (const value of values) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segmented-button';
      btn.dataset['value'] = value;
      btn.textContent = labels[value];
      btn.setAttribute('aria-pressed', String(value === active));
      this.#bag.listen(btn, 'click', () => {
        if (active === value) return;
        active = value;
        for (const [v, b] of buttons) {
          b.setAttribute('aria-pressed', String(v === active));
        }
        onSelect(value);
      });
      buttons.push([value, btn]);
      container.append(btn);
    }
  }
}
