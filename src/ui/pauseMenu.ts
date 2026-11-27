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

interface PauseMenuAudioSettings {
  readonly volume: number;
  readonly muted: boolean;
  readonly onVolumeChange: (volume: number) => void;
  readonly onMutedChange: (muted: boolean) => void;
}

export interface PauseMenuOptions {
  readonly scenarioTitle: string;
  readonly scenarioSummary: string;
  /** Rows of [keys, description] for the controls reference. */
  readonly controls: ReadonlyArray<readonly [string, string]>;
  readonly quality?: GraphicsQuality;
  readonly lighting?: LightingPreset;
  readonly onQualityChange?: (quality: GraphicsQuality) => void;
  readonly onLightingChange?: (lighting: LightingPreset) => void;
  readonly audioSettings?: PauseMenuAudioSettings;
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
    <section class="pause-settings" aria-labelledby="audio-title" data-menu="audio">
      <h3 id="audio-title">Audio</h3>
      <div class="setting-row">
        <label class="setting-label" for="master-volume">Master volume</label>
        <div class="audio-volume">
          <input id="master-volume" type="range" min="0" max="100" step="1">
          <span data-menu="volume-value" aria-hidden="true"></span>
        </div>
        <div class="segmented">
          <button type="button" class="segmented-button" data-menu="mute">Mute audio</button>
        </div>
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
    this.#buildAudio(dialog, options.audioSettings);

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

  #buildAudio(dialog: HTMLDialogElement, settings: PauseMenuAudioSettings | undefined): void {
    const section = requireElement(dialog, '[data-menu="audio"]', HTMLElement);
    if (!settings) {
      section.remove();
      return;
    }

    const volume = requireElement(section, '#master-volume', HTMLInputElement);
    const readout = requireElement(section, '[data-menu="volume-value"]', HTMLElement);
    const updateReadout = (): void => {
      const percentage = `${volume.value}%`;
      setText(readout, percentage);
      volume.setAttribute('aria-valuetext', percentage);
    };
    volume.value = String(Math.round(settings.volume * 100));
    updateReadout();
    this.#bag.listen(volume, 'input', () => {
      updateReadout();
      settings.onVolumeChange(volume.valueAsNumber / 100);
    });

    const mute = requireElement(section, '[data-menu="mute"]', HTMLButtonElement);
    let muted = settings.muted;
    mute.setAttribute('aria-pressed', String(muted));
    this.#bag.listen(mute, 'click', () => {
      muted = !muted;
      mute.setAttribute('aria-pressed', String(muted));
      settings.onMutedChange(muted);
    });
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
