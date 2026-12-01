import type { UiSound } from '../audio/uiSounds.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { LIGHTING_PRESETS, type LightingPreset } from '../core/visualSettings.ts';
import { t, type MessageKey } from '../i18n/index.ts';
import { fromTemplate, requireElement, setText, translateTree } from './dom.ts';
import { createSegmentedControl, type SegmentedControlHandle } from './settingsControls.ts';

export interface ScenarioConfigAdapter {
  readonly readLighting: () => LightingPreset;
  readonly onLightingChange: (lighting: LightingPreset) => void;
}

export interface ScenarioConfigPanelOptions {
  readonly host?: Window;
  readonly scenarioTitle: string;
  readonly config: ScenarioConfigAdapter;
  readonly onClose: () => void;
  readonly playSound?: (sound: UiSound) => void;
}

const TEMPLATE = /* html */ `
<div class="settings-overlay scenario-overlay" data-panel="scenario-config" role="dialog" aria-modal="true" aria-labelledby="scenario-config-heading" hidden>
  <div class="settings-backdrop" data-scenario-action="back" aria-hidden="true"></div>
  <section class="settings-shell scenario-shell">
    <header class="settings-header">
      <div class="settings-header-titles">
        <span class="settings-eyebrow" data-scenario="subtitle"></span>
        <h2 id="scenario-config-heading" class="settings-title" data-i18n="scenarioConfig.title"></h2>
      </div>
      <button type="button" class="settings-close" data-scenario-action="back" data-i18n-aria-label="common.close">
        <span aria-hidden="true">&times;</span>
      </button>
    </header>

    <div class="scenario-body" data-scenario="body">
      <p class="settings-pane-desc" data-i18n="scenarioConfig.desc"></p>
      <div class="settings-group" data-scenario="controls"></div>
    </div>

    <footer class="settings-footer scenario-footer">
      <div class="settings-footer-right">
        <button type="button" class="settings-btn settings-btn-secondary" data-scenario-action="back" data-i18n="common.back"></button>
      </div>
    </footer>
  </section>
</div>`;

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Dedicated scenario-specific configuration panel separated from persistent player preferences.
 * Controls environmental/weather lighting live without touching instrument panel illumination.
 */
export class ScenarioConfigPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #options: ScenarioConfigPanelOptions;
  readonly #host: Window;
  readonly #bag = new DisposableBag();
  readonly #shell: HTMLElement;
  readonly #lightingControl: SegmentedControlHandle<LightingPreset>;
  #open = false;

  constructor(options: ScenarioConfigPanelOptions) {
    this.#options = options;
    this.#host = options.host ?? window;

    const root = fromTemplate<HTMLElement>(TEMPLATE);
    this.element = root;
    this.#shell = requireElement(root, '.scenario-shell', HTMLElement);
    setText(requireElement(root, '[data-scenario="subtitle"]', HTMLElement), options.scenarioTitle);

    const controlsHost = requireElement(root, '[data-scenario="controls"]', HTMLElement);
    this.#lightingControl = createSegmentedControl<LightingPreset>(
      {
        id: 'scenario-lighting',
        label: () => t('scenarioConfig.lighting'),
        description: () => t('scenarioConfig.lightingDesc'),
        values: LIGHTING_PRESETS,
        optionLabel: (preset) => t(`lighting.${preset}` as MessageKey),
        initial: options.config.readLighting(),
        dataAttr: 'scenario-lighting',
        onChange: (lighting) => {
          this.#options.playSound?.('rotary');
          this.#options.config.onLightingChange(lighting);
        },
      },
      this.#bag.signal,
    );
    controlsHost.append(this.#lightingControl.element);

    this.#bag.listen(root, 'click', this.#onClick);
    this.#bag.listen(root, 'keydown', this.#onPanelKeyDown);
    this.#bag.listen(this.#host, 'keydown', this.#onHostKeyDown);
    this.#bag.add(() => root.remove());
  }

  get isOpen(): boolean {
    return this.#open;
  }

  open(): void {
    if (this.#bag.disposed) return;
    this.#lightingControl.setValue(this.#options.config.readLighting());
    this.#open = true;
    this.element.hidden = false;
    const activeBtn =
      this.#lightingControl.buttons.find((b) => b.getAttribute('aria-pressed') === 'true') ??
      this.#lightingControl.buttons[0];
    activeBtn?.focus({ preventScroll: true });
  }

  close(notify = true): void {
    if (!this.#open) return;
    this.#open = false;
    this.element.hidden = true;
    if (notify) this.#options.onClose();
  }

  refreshLanguage(): void {
    translateTree(this.element);
    this.#lightingControl.refreshLabels();
  }

  dispose(): void {
    this.#bag.dispose();
  }

  readonly #onClick = (event: MouseEvent): void => {
    if (!this.#open || !(event.target instanceof Element)) return;
    const action =
      event.target.closest<HTMLElement>('[data-scenario-action]')?.dataset['scenarioAction'];
    if (action === 'back') {
      this.#options.playSound?.('click');
      this.close(true);
    }
  };

  readonly #onHostKeyDown = (event: KeyboardEvent): void => {
    if (!this.#open || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.#options.playSound?.('click');
    this.close(true);
  };

  readonly #onPanelKeyDown = (event: KeyboardEvent): void => {
    if (!this.#open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.#options.playSound?.('click');
      this.close(true);
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = [...this.#shell.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
      (el) => !el.closest('[hidden]'),
    );
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = this.element.ownerDocument.activeElement;
    if (event.shiftKey && (active === first || !this.#shell.contains(active))) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && (active === last || !this.#shell.contains(active))) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  };
}
