import type { UiSound } from '../audio/uiSounds.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { t, type MessageKey } from '../i18n/index.ts';
import { fromTemplate, requireElement, setText, translateTree } from './dom.ts';
import { ScenarioConfigPanel, type ScenarioConfigAdapter } from './scenarioConfigPanel.ts';
import type { ControlsReferenceRow } from './controlsGuide.ts';
import {
  SettingsPanel,
  type PlayerSettingsAdapter,
  type SettingsCategory,
} from './settingsPanel.ts';

export type PauseMenuChoice = 'resume' | 'restart' | 'menu';

export interface PauseMenuOptions {
  readonly host?: Window;
  readonly scenarioTitle: string;
  /** Supplies grouped localized control bindings [group, keys, description]. */
  readonly getControls?: () => ReadonlyArray<ControlsReferenceRow>;
  /** Unified player settings bridge shared with the main menu. */
  readonly settings?: PlayerSettingsAdapter;
  /** Scenario-specific configuration (environmental lighting, etc.), when supported. */
  readonly scenarioConfig?: ScenarioConfigAdapter;
  /** Offer "Return to main menu" (only when a title screen exists). */
  readonly allowMainMenu?: boolean;
  readonly onClose: (choice: PauseMenuChoice) => void;
  readonly playSound?: (sound: UiSound) => void;
}

type ConfirmKind = 'restart' | 'menu';
type SubpanelKind = 'settings' | 'scenario';

const SUBPANEL_RETURN_VALUE = '__subpanel__';
const SILENT_CLOSE_RETURN_VALUE = '__silent__';

const TEMPLATE = /* html */ `
<dialog class="pause-menu" aria-labelledby="pause-title" aria-describedby="pause-subtitle">
  <div class="pause-shell">
    <header class="pause-header">
      <span class="settings-eyebrow" aria-hidden="true">GREY WOLVES</span>
      <h2 id="pause-title" class="pause-title" data-i18n="pause.title"></h2>
      <p id="pause-subtitle" class="pause-subtitle" data-menu="title"></p>
    </header>

    <nav class="pause-nav" data-i18n-aria-label="pause.navLabel">
      <button type="button" class="pause-item pause-item-primary" data-pause-action="resume" data-i18n="pause.resume"></button>
      <button type="button" class="pause-item" data-pause-action="settings" data-i18n="pause.settings"></button>
      <button type="button" class="pause-item" data-pause-action="controls" data-i18n="pause.controls"></button>
      <button type="button" class="pause-item" data-pause-action="scenario" data-i18n="pause.scenarioConfig"></button>
      <hr class="pause-divider" aria-hidden="true" />
      <button type="button" class="pause-item pause-item-secondary" data-pause-action="restart" data-i18n="pause.restart"></button>
      <button type="button" class="pause-item pause-item-danger" data-pause-action="main-menu" data-menu="main-menu" data-i18n="pause.mainMenu"></button>
    </nav>
  </div>
</dialog>`;

const CONFIRM_TEMPLATE = /* html */ `
<dialog class="pause-confirm" role="alertdialog" aria-labelledby="pause-confirm-title" aria-describedby="pause-confirm-message">
  <div class="pause-confirm-body">
    <h2 id="pause-confirm-title" class="pause-confirm-title" data-confirm="title"></h2>
    <p id="pause-confirm-message" class="pause-confirm-message" data-confirm="message"></p>
    <div class="pause-confirm-actions">
      <button type="button" class="settings-btn settings-btn-secondary" data-confirm="cancel" data-i18n="common.cancel"></button>
      <button type="button" class="settings-btn settings-btn-danger" data-confirm="confirm"></button>
    </div>
  </div>
</dialog>`;

const CONFIRM_COPY: Readonly<
  Record<ConfirmKind, { title: MessageKey; message: MessageKey; action: MessageKey }>
> = Object.freeze({
  restart: {
    title: 'pause.confirmRestartTitle',
    message: 'pause.confirmRestartMessage',
    action: 'pause.confirmRestartAction',
  },
  menu: {
    title: 'pause.confirmTitle',
    message: 'pause.confirmMessage',
    action: 'pause.confirmLeave',
  },
});

/**
 * Compact modal pause navigation menu built on <dialog>. Coordinates the shared
 * SettingsPanel, dedicated ScenarioConfigPanel and destructive-action confirmation
 * dialogs while keeping the simulation paused across subpanel navigation.
 */
export class PauseMenu implements Disposable {
  readonly element: HTMLDialogElement;
  readonly #options: PauseMenuOptions;
  readonly #bag = new DisposableBag();
  readonly #nav: HTMLElement;
  readonly #resumeBtn: HTMLButtonElement;
  readonly #confirmDialog: HTMLDialogElement;
  readonly #confirmTitle: HTMLElement;
  readonly #confirmMessage: HTMLElement;
  readonly #confirmCancelBtn: HTMLButtonElement;
  readonly #confirmActionBtn: HTMLButtonElement;
  readonly #settingsPanel: SettingsPanel | null;
  readonly #scenarioPanel: ScenarioConfigPanel | null;

  #activeSubpanel: SubpanelKind | null = null;
  #pendingConfirm: ConfirmKind | null = null;
  #returnFocusTarget: HTMLButtonElement | null = null;

  constructor(container: HTMLElement, options: PauseMenuOptions) {
    this.#options = options;
    const dialog = fromTemplate<HTMLDialogElement>(TEMPLATE);
    this.element = dialog;
    this.#nav = requireElement(dialog, '.pause-nav', HTMLElement);
    this.#resumeBtn = requireElement(dialog, '[data-pause-action="resume"]', HTMLButtonElement);
    setText(requireElement(dialog, '[data-menu="title"]', HTMLElement), options.scenarioTitle);

    const settingsBtn = requireElement(dialog, '[data-pause-action="settings"]', HTMLButtonElement);
    const controlsBtn = requireElement(dialog, '[data-pause-action="controls"]', HTMLButtonElement);
    const scenarioBtn = requireElement(dialog, '[data-pause-action="scenario"]', HTMLButtonElement);
    const mainMenuBtn = requireElement(
      dialog,
      '[data-pause-action="main-menu"]',
      HTMLButtonElement,
    );

    if (options.settings) {
      const settingsAdapter = options.settings;
      this.#settingsPanel = this.#bag.use(
        new SettingsPanel({
          ...(options.host ? { host: options.host } : {}),
          ...(options.getControls ? { getControls: options.getControls } : {}),
          readSettings: settingsAdapter.read,
          ...(settingsAdapter.onAudioPreview
            ? { onAudioPreview: settingsAdapter.onAudioPreview }
            : {}),
          onApply: (next) => {
            settingsAdapter.onApply(next);
            this.refreshLanguage();
          },
          onClose: () => this.#returnFromSubpanel('settings'),
          ...(options.playSound ? { playSound: options.playSound } : {}),
        }),
      );
      container.append(this.#settingsPanel.element);
    } else {
      this.#settingsPanel = null;
      settingsBtn.remove();
      controlsBtn.remove();
    }

    if (options.scenarioConfig) {
      this.#scenarioPanel = this.#bag.use(
        new ScenarioConfigPanel({
          ...(options.host ? { host: options.host } : {}),
          scenarioTitle: options.scenarioTitle,
          config: options.scenarioConfig,
          onClose: () => this.#returnFromSubpanel('scenario'),
          ...(options.playSound ? { playSound: options.playSound } : {}),
        }),
      );
      container.append(this.#scenarioPanel.element);
    } else {
      this.#scenarioPanel = null;
      scenarioBtn.remove();
    }

    if (!options.allowMainMenu) {
      mainMenuBtn.remove();
    }

    // Shared confirmation dialog for destructive actions (restart / return to main menu).
    const confirmDialog = fromTemplate<HTMLDialogElement>(CONFIRM_TEMPLATE);
    this.#confirmDialog = confirmDialog;
    this.#confirmTitle = requireElement(confirmDialog, '[data-confirm="title"]', HTMLElement);
    this.#confirmMessage = requireElement(confirmDialog, '[data-confirm="message"]', HTMLElement);
    this.#confirmCancelBtn = requireElement(
      confirmDialog,
      '[data-confirm="cancel"]',
      HTMLButtonElement,
    );
    this.#confirmActionBtn = requireElement(
      confirmDialog,
      '[data-confirm="confirm"]',
      HTMLButtonElement,
    );

    this.#bag.listen(this.#confirmCancelBtn, 'click', () => {
      this.#options.playSound?.('click');
      confirmDialog.close('cancel');
    });
    this.#bag.listen(this.#confirmActionBtn, 'click', () => {
      this.#options.playSound?.('relay');
      confirmDialog.close('confirm');
    });
    this.#bag.listen(confirmDialog, 'close', () => {
      const value = confirmDialog.returnValue;
      const kind = this.#pendingConfirm;
      confirmDialog.returnValue = '';
      this.#pendingConfirm = null;
      if (value === 'confirm' && kind) {
        if (dialog.open) dialog.close(kind);
      } else if (dialog.open) {
        this.#returnFocusTarget?.focus({ preventScroll: true });
      }
    });

    this.#bag.listen(dialog, 'click', this.#onClick);
    this.#bag.listen(dialog, 'keydown', this.#onKeyDown);
    this.#bag.listen(dialog, 'close', () => {
      const value = dialog.returnValue;
      dialog.returnValue = '';
      if (value === SUBPANEL_RETURN_VALUE || value === SILENT_CLOSE_RETURN_VALUE) return;
      if (this.#confirmDialog.open) this.#confirmDialog.close('cancel');
      this.#activeSubpanel = null;
      const choice: PauseMenuChoice =
        value === 'restart' || (value === 'menu' && options.allowMainMenu) ? value : 'resume';
      options.onClose(choice);
    });

    container.append(dialog, confirmDialog);
    this.#bag.add(() => {
      this.close();
      confirmDialog.remove();
      dialog.remove();
    });
  }

  get isOpen(): boolean {
    return this.element.open || this.#activeSubpanel !== null || this.#confirmDialog.open;
  }

  /** Shared SettingsPanel instance when wired (diagnostics & tests). */
  get settingsPanel(): SettingsPanel | null {
    return this.#settingsPanel;
  }

  /** Dedicated ScenarioConfigPanel instance when supported (diagnostics & tests). */
  get scenarioConfigPanel(): ScenarioConfigPanel | null {
    return this.#scenarioPanel;
  }

  open(): void {
    if (this.isOpen) return;
    this.#activeSubpanel = null;
    this.#pendingConfirm = null;
    this.#returnFocusTarget = null;
    this.element.returnValue = '';
    this.element.showModal();
    this.#resumeBtn.focus({ preventScroll: true });
  }

  /** Closes the pause menu and any active child panel silently without resuming or invoking onClose. */
  close(): void {
    this.#activeSubpanel = null;
    this.#pendingConfirm = null;
    this.#settingsPanel?.cancelAndClose(false);
    this.#scenarioPanel?.close(false);
    if (this.#confirmDialog.open) this.#confirmDialog.close('cancel');
    if (this.element.open) this.element.close(SILENT_CLOSE_RETURN_VALUE);
  }

  /** Re-translates the pause menu, confirmation dialog and child panels in place. */
  refreshLanguage(): void {
    translateTree(this.element);
    translateTree(this.#confirmDialog);
    if (this.#pendingConfirm) this.#syncConfirmCopy(this.#pendingConfirm);
    this.#scenarioPanel?.refreshLanguage();
    this.#settingsPanel?.refreshLanguage();
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #openSettings(category: SettingsCategory, trigger: HTMLButtonElement): void {
    if (!this.#settingsPanel) return;
    this.#options.playSound?.('relay');
    this.#activeSubpanel = 'settings';
    this.#returnFocusTarget = trigger;
    if (this.element.open) this.element.close(SUBPANEL_RETURN_VALUE);
    this.#settingsPanel.open(category);
  }

  #openScenarioConfig(trigger: HTMLButtonElement): void {
    if (!this.#scenarioPanel) return;
    this.#options.playSound?.('relay');
    this.#activeSubpanel = 'scenario';
    this.#returnFocusTarget = trigger;
    if (this.element.open) this.element.close(SUBPANEL_RETURN_VALUE);
    this.#scenarioPanel.open();
  }

  #returnFromSubpanel(kind: SubpanelKind): void {
    if (this.#activeSubpanel !== kind || this.#bag.disposed) return;
    this.#activeSubpanel = null;
    this.element.returnValue = '';
    if (!this.element.open) this.element.showModal();
    (this.#returnFocusTarget ?? this.#resumeBtn).focus({ preventScroll: true });
  }

  #openConfirm(kind: ConfirmKind, trigger: HTMLButtonElement): void {
    if (this.#confirmDialog.open) return;
    this.#options.playSound?.('click');
    this.#pendingConfirm = kind;
    this.#returnFocusTarget = trigger;
    this.#syncConfirmCopy(kind);
    this.#confirmDialog.returnValue = '';
    this.#confirmDialog.showModal();
    this.#confirmCancelBtn.focus({ preventScroll: true });
  }

  #syncConfirmCopy(kind: ConfirmKind): void {
    const copy = CONFIRM_COPY[kind];
    setText(this.#confirmTitle, t(copy.title));
    setText(this.#confirmMessage, t(copy.message));
    setText(this.#confirmActionBtn, t(copy.action));
  }

  readonly #onClick = (event: MouseEvent): void => {
    const btn =
      event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>('[data-pause-action]')
        : null;
    if (!btn) return;
    const action = btn.dataset['pauseAction'];
    if (action === 'resume') {
      this.#options.playSound?.('click');
      if (this.element.open) this.element.close('resume');
    } else if (action === 'settings') {
      this.#openSettings('general', btn);
    } else if (action === 'controls') {
      this.#openSettings('controls', btn);
    } else if (action === 'scenario') {
      this.#openScenarioConfig(btn);
    } else if (action === 'restart') {
      this.#openConfirm('restart', btn);
    } else if (action === 'main-menu' && this.#options.allowMainMenu) {
      this.#openConfirm('menu', btn);
    }
  };

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (!this.element.open || this.#confirmDialog.open) return;
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const items = [...this.#nav.querySelectorAll<HTMLButtonElement>('.pause-item:not(:disabled)')];
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(this.element.ownerDocument.activeElement as HTMLButtonElement);
    let next = 0;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      next = current < 0 ? 0 : (current + step + items.length) % items.length;
    }
    items[next]?.focus({ preventScroll: true });
    this.#options.playSound?.('click');
  };
}
