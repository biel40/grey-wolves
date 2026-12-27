import { DEFAULT_AUDIO_SETTINGS, type AudioSettings } from '../audio/audioConfig.ts';
import type { UiSound } from '../audio/uiSounds.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  DEFAULT_GRAPHICS_PREFERENCES,
  GRAPHICS_QUALITIES,
  MAX_RENDER_SCALE,
  MIN_RENDER_SCALE,
  type GraphicsPreferences,
  type GraphicsQuality,
} from '../core/visualSettings.ts';
import {
  DEFAULT_LOCALE,
  LOCALE_NAMES,
  LOCALES,
  t,
  type Locale,
  type MessageKey,
} from '../i18n/index.ts';
import { svg } from './components.ts';
import { fromTemplate, requireElement, setText, translateTree } from './dom.ts';
import {
  createSegmentedControl,
  createSliderControl,
  createToggleControl,
  type SegmentedControlHandle,
  type SliderControlHandle,
  type ToggleControlHandle,
} from './settingsControls.ts';
import {
  DEFAULT_UI_PREFERENCES,
  MAX_GUN_SENSITIVITY,
  MIN_GUN_SENSITIVITY,
  NAVAL_AIM_ASSISTS,
  type NavalAimAssist,
  type PanelIllumination,
  type UiPreferences,
} from './uiPreferences.ts';

export const SETTINGS_CATEGORIES = [
  'general',
  'gameplay',
  'graphics',
  'audio',
  'interface',
  'controls',
] as const;
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];

export interface PlayerSettingsSnapshot {
  readonly locale: Locale;
  readonly audio: AudioSettings;
  readonly graphics: GraphicsPreferences;
  readonly ui: UiPreferences;
}

/** Shared settings state bridge used by both the Main Menu and the in-game Pause Menu. */
export interface PlayerSettingsAdapter {
  readonly read: () => PlayerSettingsSnapshot;
  readonly onAudioPreview?: (audio: AudioSettings, uiVolume: number) => void;
  readonly onApply: (next: PlayerSettingsSnapshot) => void;
}

export type ControlsReferenceRow = readonly [group: string, keys: string, description: string];

export interface SettingsPanelOptions {
  readonly host?: Window;
  /** Supplies grouped localized control bindings [group, keys, description]. */
  readonly getControls?: () => ReadonlyArray<ControlsReferenceRow>;
  /** Reads the live committed settings when opening the panel. */
  readonly readSettings: () => PlayerSettingsSnapshot;
  /** Optional live preview for audio sliders/mute while editing (reverted on Back). */
  readonly onAudioPreview?: (audio: AudioSettings, uiVolume: number) => void;
  /** Persists and applies all modified settings when Apply Changes is pressed. */
  readonly onApply: (next: PlayerSettingsSnapshot) => void;
  /** Called when the panel closes via Back, close button, Escape or Gamepad B. */
  readonly onClose: () => void;
  readonly playSound?: (sound: UiSound) => void;
}

const CATEGORY_ICONS: Readonly<Record<SettingsCategory, string>> = Object.freeze({
  general:
    '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.2"/><circle cx="15" cy="17" r="2.2"/>',
  gameplay: '<circle cx="12" cy="12" r="7.5"/><path d="M12 2.5v6M12 15.5v6M2.5 12h6M15.5 12h6"/>',
  audio:
    '<path d="M4 10v4h4l5 4V6L8 10H4z"/><path d="M16.5 9.2a4.2 4.2 0 0 1 0 5.6"/><path d="M19 6.8a7.4 7.4 0 0 1 0 10.4"/>',
  graphics: '<rect x="3" y="4.5" width="18" height="12" rx="1.5"/><path d="M8.5 20h7M12 16.5V20"/>',
  controls:
    '<rect x="3" y="7" width="18" height="10" rx="3"/><path d="M7 12h4M9 10v4"/><circle cx="15.5" cy="10.5" r="0.9"/><circle cx="17.5" cy="13.2" r="0.9"/>',
  interface:
    '<rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/>',
});

const TEMPLATE = /* html */ `
<div class="settings-overlay" data-panel="options" role="dialog" aria-modal="true" aria-labelledby="settings-heading" hidden>
  <div class="settings-backdrop" data-settings-action="back" aria-hidden="true"></div>
  <section class="settings-shell">
    <header class="settings-header">
      <div class="settings-header-titles">
        <span class="settings-eyebrow" aria-hidden="true">GREY WOLVES</span>
        <h2 id="settings-heading" class="settings-title" data-i18n="settings.title"></h2>
      </div>
      <button type="button" class="settings-close" data-settings-action="back" data-i18n-aria-label="settings.close">
        <span aria-hidden="true">&times;</span>
      </button>
    </header>

    <div class="settings-body">
      <nav class="settings-nav" role="tablist" data-i18n-aria-label="settings.navLabel" aria-orientation="vertical" data-settings="tablist"></nav>

      <div class="settings-content" data-settings="content">
        <div class="settings-pane" role="tabpanel" id="settings-pane-general" aria-labelledby="settings-tab-general" data-pane="general"></div>
        <div class="settings-pane" role="tabpanel" id="settings-pane-gameplay" aria-labelledby="settings-tab-gameplay" data-pane="gameplay" hidden></div>
        <div class="settings-pane" role="tabpanel" id="settings-pane-graphics" aria-labelledby="settings-tab-graphics" data-pane="graphics" hidden></div>
        <div class="settings-pane" role="tabpanel" id="settings-pane-audio" aria-labelledby="settings-tab-audio" data-pane="audio" hidden></div>
        <div class="settings-pane" role="tabpanel" id="settings-pane-interface" aria-labelledby="settings-tab-interface" data-pane="interface" hidden></div>
        <div class="settings-pane" role="tabpanel" id="settings-pane-controls" aria-labelledby="settings-tab-controls" data-pane="controls" hidden></div>
      </div>
    </div>

    <footer class="settings-footer">
      <div class="settings-footer-left">
        <button type="button" class="settings-btn settings-btn-ghost" data-settings-action="restore" data-i18n="settings.restoreDefaults"></button>
        <span class="settings-status" data-settings="status" role="status" aria-live="polite"></span>
      </div>
      <div class="settings-footer-right">
        <button type="button" class="settings-btn settings-btn-secondary" data-settings-action="back" data-i18n="common.back"></button>
        <button type="button" class="settings-btn settings-btn-primary" data-settings-action="apply" data-i18n="settings.apply"></button>
      </div>
    </footer>
  </section>
</div>`;

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])';

const GAMEPAD_REPEAT_DELAY_MS = 220;

export function defaultPlayerSettings(): PlayerSettingsSnapshot {
  return {
    locale: DEFAULT_LOCALE,
    audio: { ...DEFAULT_AUDIO_SETTINGS },
    graphics: { ...DEFAULT_GRAPHICS_PREFERENCES },
    ui: { ...DEFAULT_UI_PREFERENCES },
  };
}

function cloneSnapshot(src: PlayerSettingsSnapshot): PlayerSettingsSnapshot {
  return {
    locale: src.locale,
    audio: { ...src.audio },
    graphics: { ...src.graphics },
    ui: { ...src.ui },
  };
}

function pctEqual(a: number, b: number): boolean {
  return Math.round(a * 100) === Math.round(b * 100);
}

export function snapshotsEqual(a: PlayerSettingsSnapshot, b: PlayerSettingsSnapshot): boolean {
  return (
    a.locale === b.locale &&
    a.audio.muted === b.audio.muted &&
    pctEqual(a.audio.volume, b.audio.volume) &&
    pctEqual(a.audio.musicVolume, b.audio.musicVolume) &&
    pctEqual(a.audio.sfxVolume, b.audio.sfxVolume) &&
    pctEqual(a.audio.ambienceVolume, b.audio.ambienceVolume) &&
    a.graphics.quality === b.graphics.quality &&
    pctEqual(a.graphics.renderScale, b.graphics.renderScale) &&
    a.ui.illumination === b.ui.illumination &&
    pctEqual(a.ui.uiVolume, b.ui.uiVolume) &&
    pctEqual(a.ui.logOpacity, b.ui.logOpacity) &&
    a.ui.logCollapsed === b.ui.logCollapsed &&
    a.ui.showHints === b.ui.showHints &&
    a.ui.submarinePositionIndicator === b.ui.submarinePositionIndicator &&
    a.ui.reducedCameraMotion === b.ui.reducedCameraMotion &&
    a.ui.navalAimAssist === b.ui.navalAimAssist &&
    pctEqual(a.ui.gunSensitivity, b.ui.gunSensitivity)
  );
}

function createCategoryIcon(category: SettingsCategory): SVGSVGElement {
  const icon = svg('svg', {
    class: 'settings-tab-icon',
    viewBox: '0 0 24 24',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  icon.innerHTML = CATEGORY_ICONS[category];
  return icon;
}

/**
 * Two-column naval simulator Settings panel: left category navigation (General, Gameplay,
 * Graphics, Audio, Interface, Controls), right scrollable content pane, and consistent footer
 * (Restore Defaults, Back, Apply Changes). Supports mouse, touch, keyboard and gamepad.
 */
export class SettingsPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #options: SettingsPanelOptions;
  readonly #host: Window;
  readonly #bag = new DisposableBag();
  readonly #shell: HTMLElement;
  readonly #tablist: HTMLElement;
  readonly #content: HTMLElement;
  readonly #tabs = new Map<SettingsCategory, HTMLButtonElement>();
  readonly #panes = new Map<SettingsCategory, HTMLElement>();
  readonly #restoreBtn: HTMLButtonElement;
  readonly #applyBtn: HTMLButtonElement;
  readonly #statusEl: HTMLElement;

  // Controls
  #languageControl!: SegmentedControlHandle<Locale>;
  #masterVolume!: SliderControlHandle;
  #musicVolume!: SliderControlHandle;
  #sfxVolume!: SliderControlHandle;
  #ambienceVolume!: SliderControlHandle;
  #uiVolume!: SliderControlHandle;
  #muteToggle!: ToggleControlHandle;
  #qualityControl!: SegmentedControlHandle<GraphicsQuality>;
  #renderScale!: SliderControlHandle;
  #illuminationControl!: SegmentedControlHandle<PanelIllumination>;
  #logOpacity!: SliderControlHandle;
  #logCollapsedToggle!: ToggleControlHandle;
  #showHintsToggle!: ToggleControlHandle;
  #submarineIndicatorToggle!: ToggleControlHandle;
  #reducedMotionToggle!: ToggleControlHandle;
  #aimAssistControl!: SegmentedControlHandle<NavalAimAssist>;
  #gunSensitivity!: SliderControlHandle;
  #controlsListHost!: HTMLElement;

  #open = false;
  #category: SettingsCategory = 'general';
  #committed: PlayerSettingsSnapshot;
  #draft: PlayerSettingsSnapshot;

  // Gamepad polling state (active only while panel is open & a gamepad is connected).
  #gamepadFrame = 0;
  readonly #lastPadButtons = new Map<number, boolean>();
  #lastStickMoveMs = 0;

  constructor(options: SettingsPanelOptions) {
    this.#options = options;
    this.#host = options.host ?? window;
    this.#committed = cloneSnapshot(options.readSettings());
    this.#draft = cloneSnapshot(this.#committed);

    const root = fromTemplate<HTMLElement>(TEMPLATE);
    this.element = root;
    this.#shell = requireElement(root, '.settings-shell', HTMLElement);
    this.#tablist = requireElement(root, '[data-settings="tablist"]', HTMLElement);
    this.#content = requireElement(root, '[data-settings="content"]', HTMLElement);
    this.#restoreBtn = requireElement(root, '[data-settings-action="restore"]', HTMLButtonElement);
    this.#applyBtn = requireElement(root, '[data-settings-action="apply"]', HTMLButtonElement);
    this.#statusEl = requireElement(root, '[data-settings="status"]', HTMLElement);

    this.#buildCategoryTabs();
    this.#buildGeneralPane();
    this.#buildGameplayPane();
    this.#buildAudioPane();
    this.#buildGraphicsPane();
    this.#buildControlsPane();
    this.#buildInterfacePane();

    this.#bag.listen(root, 'click', this.#onClick);
    this.#bag.listen(this.#tablist, 'keydown', this.#onTablistKeyDown);
    this.#bag.listen(root, 'keydown', this.#onPanelKeyDown);
    this.#bag.listen(this.#host, 'keydown', this.#onHostKeyDown);
    this.#bag.listen(this.#host, 'gamepadconnected', this.#onGamepadConnected);

    this.#bag.add(() => {
      this.#stopGamepadWatch();
      root.remove();
    });

    this.#selectCategory('general', false);
    this.#syncControlsFromDraft();
    this.#syncFooterState();
  }

  get isOpen(): boolean {
    return this.#open;
  }

  get activeCategory(): SettingsCategory {
    return this.#category;
  }

  get hasChanges(): boolean {
    return !snapshotsEqual(this.#draft, this.#committed);
  }

  /** Opens the panel synchronized with live game state. */
  open(category?: SettingsCategory): void {
    if (this.#bag.disposed) return;
    this.#committed = cloneSnapshot(this.#options.readSettings());
    this.#draft = cloneSnapshot(this.#committed);
    this.#open = true;
    this.element.hidden = false;
    setText(this.#statusEl, '');
    this.#syncControlsFromDraft();
    this.#syncFooterState();
    this.#selectCategory(category ?? this.#category, false);
    this.#tabs.get(this.#category)?.focus({ preventScroll: true });
    this.#maybeWatchGamepads();
  }

  /** Cancels any unapplied edits (reverts live audio preview) and hides the panel. */
  cancelAndClose(notify = true): void {
    if (!this.#open) return;
    this.#stopGamepadWatch();
    if (this.hasChanges) {
      this.#draft = cloneSnapshot(this.#committed);
      this.#options.onAudioPreview?.(this.#committed.audio, this.#committed.ui.uiVolume);
      this.#syncControlsFromDraft();
      this.#syncFooterState();
    }
    this.#open = false;
    this.element.hidden = true;
    if (notify) this.#options.onClose();
  }

  /** Switches the active category programmatically (used by tabs, keyboard, gamepad and tests). */
  selectCategory(category: SettingsCategory): void {
    this.#selectCategory(category, true);
  }

  /** Refreshes every translated string inside the panel in place. */
  refreshLanguage(): void {
    translateTree(this.element);
    this.#languageControl.refreshLabels();
    this.#masterVolume.refreshLabels();
    this.#musicVolume.refreshLabels();
    this.#sfxVolume.refreshLabels();
    this.#ambienceVolume.refreshLabels();
    this.#uiVolume.refreshLabels();
    this.#muteToggle.refreshLabels();
    this.#qualityControl.refreshLabels();
    this.#renderScale.refreshLabels();
    this.#illuminationControl.refreshLabels();
    this.#logOpacity.refreshLabels();
    this.#logCollapsedToggle.refreshLabels();
    this.#showHintsToggle.refreshLabels();
    this.#submarineIndicatorToggle.refreshLabels();
    this.#reducedMotionToggle.refreshLabels();
    this.#aimAssistControl.refreshLabels();
    this.#gunSensitivity.refreshLabels();
    this.#renderControlsReference();
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #buildCategoryTabs(): void {
    for (const category of SETTINGS_CATEGORIES) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'settings-tab';
      tab.id = `settings-tab-${category}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', `settings-pane-${category}`);
      tab.setAttribute('aria-selected', 'false');
      tab.tabIndex = -1;
      tab.dataset['category'] = category;

      tab.append(createCategoryIcon(category));
      const label = document.createElement('span');
      label.className = 'settings-tab-label';
      label.setAttribute('data-i18n', `settings.cat.${category}`);
      label.textContent = t(`settings.cat.${category}` as MessageKey);
      tab.append(label);

      this.#tablist.append(tab);
      this.#tabs.set(category, tab);

      const pane = requireElement(this.element, `[data-pane="${category}"]`, HTMLElement);
      this.#panes.set(category, pane);
    }
  }

  #buildPaneHeader(pane: HTMLElement, category: SettingsCategory): void {
    const header = document.createElement('header');
    header.className = 'settings-pane-head';
    const title = document.createElement('h3');
    title.className = 'settings-pane-title';
    title.setAttribute('data-i18n', `settings.cat.${category}`);
    title.textContent = t(`settings.cat.${category}` as MessageKey);

    const desc = document.createElement('p');
    desc.className = 'settings-pane-desc';
    desc.setAttribute('data-i18n', `settings.desc.${category}`);
    desc.textContent = t(`settings.desc.${category}` as MessageKey);

    header.append(title, desc);
    pane.append(header);
  }

  #buildGeneralPane(): void {
    const pane = this.#panes.get('general')!;
    this.#buildPaneHeader(pane, 'general');

    const group = document.createElement('div');
    group.className = 'settings-group';
    this.#languageControl = createSegmentedControl<Locale>(
      {
        id: 'settings-language',
        label: () => t('settings.language'),
        description: () => t('settings.languageDesc'),
        values: LOCALES,
        optionLabel: (loc) => LOCALE_NAMES[loc],
        initial: this.#draft.locale,
        dataAttr: 'language',
        onChange: (locale) => {
          this.#draft = { ...this.#draft, locale };
          this.#options.playSound?.('rotary');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );
    group.append(this.#languageControl.element);
    pane.append(group);
  }

  #buildGameplayPane(): void {
    const pane = this.#panes.get('gameplay')!;
    this.#buildPaneHeader(pane, 'gameplay');
    const group = document.createElement('div');
    group.className = 'settings-group';
    this.#aimAssistControl = createSegmentedControl<NavalAimAssist>(
      {
        id: 'settings-naval-aim-assist',
        label: () => t('settings.navalAimAssist'),
        description: (level) => t(`settings.navalAimAssistDesc.${level}`),
        values: NAVAL_AIM_ASSISTS,
        optionLabel: (level) => t(`navalAimAssist.${level}`),
        initial: this.#draft.ui.navalAimAssist,
        dataAttr: 'naval-aim-assist',
        onChange: (navalAimAssist) => {
          this.#draft = { ...this.#draft, ui: { ...this.#draft.ui, navalAimAssist } };
          this.#options.playSound?.('rotary');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );
    const divider = document.createElement('hr');
    divider.className = 'settings-divider';
    this.#gunSensitivity = createSliderControl(
      {
        id: 'settings-gun-sensitivity',
        label: () => t('settings.gunSensitivity'),
        description: () => t('settings.gunSensitivityDesc'),
        min: Math.round(MIN_GUN_SENSITIVITY * 100),
        max: Math.round(MAX_GUN_SENSITIVITY * 100),
        step: 5,
        initial: Math.round(this.#draft.ui.gunSensitivity * 100),
        dataAttr: 'gun-sensitivity',
        valueDataAttr: 'gun-sensitivity',
        onInput: (val) => {
          this.#draft = { ...this.#draft, ui: { ...this.#draft.ui, gunSensitivity: val / 100 } };
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );
    group.append(this.#aimAssistControl.element, divider, this.#gunSensitivity.element);
    pane.append(group);
  }

  #buildAudioPane(): void {
    const pane = this.#panes.get('audio')!;
    this.#buildPaneHeader(pane, 'audio');

    const channels = document.createElement('div');
    channels.className = 'settings-group';

    const updateAudio = (patch: Partial<AudioSettings>): void => {
      this.#draft = { ...this.#draft, audio: { ...this.#draft.audio, ...patch } };
      this.#options.onAudioPreview?.(this.#draft.audio, this.#draft.ui.uiVolume);
      this.#syncMutedDimming();
      this.#onDraftChanged();
    };

    this.#masterVolume = createSliderControl(
      {
        id: 'settings-master-volume',
        label: () => t('settings.masterVolume'),
        min: 0,
        max: 100,
        step: 1,
        initial: Math.round(this.#draft.audio.volume * 100),
        dataAttr: 'master-volume',
        valueDataAttr: 'master-volume',
        onInput: (val) => updateAudio({ volume: val / 100 }),
      },
      this.#bag.signal,
    );

    this.#musicVolume = createSliderControl(
      {
        id: 'settings-music-volume',
        label: () => t('settings.musicVolume'),
        min: 0,
        max: 100,
        step: 1,
        initial: Math.round(this.#draft.audio.musicVolume * 100),
        dataAttr: 'music-volume',
        valueDataAttr: 'music-volume',
        onInput: (val) => updateAudio({ musicVolume: val / 100 }),
      },
      this.#bag.signal,
    );

    this.#sfxVolume = createSliderControl(
      {
        id: 'settings-sfx-volume',
        label: () => t('settings.sfxVolume'),
        min: 0,
        max: 100,
        step: 1,
        initial: Math.round(this.#draft.audio.sfxVolume * 100),
        dataAttr: 'sfx-volume',
        valueDataAttr: 'sfx-volume',
        onInput: (val) => updateAudio({ sfxVolume: val / 100 }),
      },
      this.#bag.signal,
    );

    this.#ambienceVolume = createSliderControl(
      {
        id: 'settings-ambience-volume',
        label: () => t('settings.ambienceVolume'),
        min: 0,
        max: 100,
        step: 1,
        initial: Math.round(this.#draft.audio.ambienceVolume * 100),
        dataAttr: 'ambience-volume',
        valueDataAttr: 'ambience-volume',
        onInput: (val) => updateAudio({ ambienceVolume: val / 100 }),
      },
      this.#bag.signal,
    );

    this.#uiVolume = createSliderControl(
      {
        id: 'settings-ui-volume',
        label: () => t('settings.uiVolume'),
        min: 0,
        max: 100,
        step: 1,
        initial: Math.round(this.#draft.ui.uiVolume * 100),
        dataAttr: 'ui-volume',
        valueDataAttr: 'ui-volume',
        onInput: (val) => {
          this.#draft = { ...this.#draft, ui: { ...this.#draft.ui, uiVolume: val / 100 } };
          this.#options.onAudioPreview?.(this.#draft.audio, this.#draft.ui.uiVolume);
          this.#onDraftChanged();
        },
        onCommit: () => this.#options.playSound?.('click'),
      },
      this.#bag.signal,
    );

    channels.append(
      this.#masterVolume.element,
      this.#musicVolume.element,
      this.#sfxVolume.element,
      this.#ambienceVolume.element,
      this.#uiVolume.element,
    );

    const divider = document.createElement('hr');
    divider.className = 'settings-divider';

    const muteGroup = document.createElement('div');
    muteGroup.className = 'settings-group';
    this.#muteToggle = createToggleControl(
      {
        id: 'settings-mute',
        label: () => t('settings.muteAll'),
        description: () => t('settings.muteAllDesc'),
        initial: this.#draft.audio.muted,
        dataAttr: 'mute',
        onChange: (muted) => {
          updateAudio({ muted });
          if (!muted) this.#options.playSound?.('click');
        },
      },
      this.#bag.signal,
    );
    muteGroup.append(this.#muteToggle.element);

    pane.append(channels, divider, muteGroup);
  }

  #buildGraphicsPane(): void {
    const pane = this.#panes.get('graphics')!;
    this.#buildPaneHeader(pane, 'graphics');

    const group = document.createElement('div');
    group.className = 'settings-group';

    this.#qualityControl = createSegmentedControl<GraphicsQuality>(
      {
        id: 'settings-quality',
        label: () => t('settings.qualityPreset'),
        description: (quality) => t(`settings.qualityDesc.${quality}` as MessageKey),
        values: GRAPHICS_QUALITIES,
        optionLabel: (quality) => t(`quality.${quality}` as MessageKey),
        initial: this.#draft.graphics.quality,
        dataAttr: 'quality',
        onChange: (quality) => {
          this.#draft = { ...this.#draft, graphics: { ...this.#draft.graphics, quality } };
          this.#options.playSound?.('rotary');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    const divider = document.createElement('hr');
    divider.className = 'settings-divider';

    this.#renderScale = createSliderControl(
      {
        id: 'settings-render-scale',
        label: () => t('settings.renderScale'),
        description: () => t('settings.renderScaleDesc'),
        min: Math.round(MIN_RENDER_SCALE * 100),
        max: Math.round(MAX_RENDER_SCALE * 100),
        step: 5,
        initial: Math.round(this.#draft.graphics.renderScale * 100),
        dataAttr: 'render-scale',
        valueDataAttr: 'render-scale',
        onInput: (val) => {
          this.#draft = {
            ...this.#draft,
            graphics: { ...this.#draft.graphics, renderScale: val / 100 },
          };
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    group.append(this.#qualityControl.element, divider, this.#renderScale.element);
    pane.append(group);
  }

  #buildControlsPane(): void {
    const pane = this.#panes.get('controls')!;
    this.#buildPaneHeader(pane, 'controls');

    const note = document.createElement('p');
    note.className = 'settings-note';
    note.setAttribute('data-i18n', 'pause.controlsNote');
    note.textContent = t('pause.controlsNote');

    const readOnlyNote = document.createElement('p');
    readOnlyNote.className = 'settings-note settings-note-subtle';
    readOnlyNote.setAttribute('data-i18n', 'settings.controlsReadOnlyNote');
    readOnlyNote.textContent = t('settings.controlsReadOnlyNote');

    this.#controlsListHost = document.createElement('div');
    this.#controlsListHost.className = 'settings-controls-groups';
    this.#renderControlsReference();

    pane.append(note, this.#controlsListHost, readOnlyNote);
  }

  #renderControlsReference(): void {
    this.#controlsListHost.replaceChildren();
    const groups = new Map<string, Array<readonly [string, string]>>();
    const rowsSource = this.#options.getControls?.() ?? [];
    for (const [groupName, keys, description] of rowsSource) {
      let rows = groups.get(groupName);
      if (!rows) {
        rows = [];
        groups.set(groupName, rows);
      }
      rows.push([keys, description]);
    }

    for (const [groupName, rows] of groups) {
      const section = document.createElement('section');
      section.className = 'settings-control-group';

      const heading = document.createElement('h4');
      heading.className = 'settings-control-group-title';
      heading.textContent = groupName;
      section.append(heading);

      const list = document.createElement('dl');
      list.className = 'settings-control-list';
      for (const [keys, description] of rows) {
        const dt = document.createElement('dt');
        for (const token of keys.split(' ')) {
          const kbd = document.createElement('kbd');
          kbd.className = 'settings-kbd';
          kbd.textContent = token;
          dt.append(kbd);
        }
        const dd = document.createElement('dd');
        dd.textContent = description;
        list.append(dt, dd);
      }
      section.append(list);
      this.#controlsListHost.append(section);
    }
  }

  #buildInterfacePane(): void {
    const pane = this.#panes.get('interface')!;
    this.#buildPaneHeader(pane, 'interface');

    const group = document.createElement('div');
    group.className = 'settings-group';

    this.#illuminationControl = createSegmentedControl<PanelIllumination>(
      {
        id: 'settings-illumination',
        label: () => t('settings.panelIllumination'),
        description: () => t('settings.panelIlluminationDesc'),
        values: ['standard', 'night'] as const,
        optionLabel: (mode) => t(`illumination.${mode}` as MessageKey),
        initial: this.#draft.ui.illumination,
        dataAttr: 'illumination',
        onChange: (illumination) => {
          this.#draft = { ...this.#draft, ui: { ...this.#draft.ui, illumination } };
          this.#options.playSound?.('rotary');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    const dividerA = document.createElement('hr');
    dividerA.className = 'settings-divider';

    this.#logOpacity = createSliderControl(
      {
        id: 'settings-log-opacity',
        label: () => t('settings.logOpacity'),
        description: () => t('settings.logOpacityDesc'),
        min: 30,
        max: 100,
        step: 1,
        initial: Math.round(this.#draft.ui.logOpacity * 100),
        dataAttr: 'log-opacity',
        valueDataAttr: 'log-opacity',
        onInput: (val) => {
          this.#draft = { ...this.#draft, ui: { ...this.#draft.ui, logOpacity: val / 100 } };
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    const dividerB = document.createElement('hr');
    dividerB.className = 'settings-divider';

    this.#logCollapsedToggle = createToggleControl(
      {
        id: 'settings-log-collapsed',
        label: () => t('settings.logCollapsed'),
        description: () => t('settings.logCollapsedDesc'),
        initial: this.#draft.ui.logCollapsed,
        dataAttr: 'log-collapsed',
        onChange: (logCollapsed) => {
          this.#draft = { ...this.#draft, ui: { ...this.#draft.ui, logCollapsed } };
          this.#options.playSound?.('click');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    const dividerC = document.createElement('hr');
    dividerC.className = 'settings-divider';

    this.#showHintsToggle = createToggleControl(
      {
        id: 'settings-show-hints',
        label: () => t('settings.showHints'),
        description: () => t('settings.showHintsDesc'),
        initial: this.#draft.ui.showHints,
        dataAttr: 'show-hints',
        onChange: (showHints) => {
          this.#draft = { ...this.#draft, ui: { ...this.#draft.ui, showHints } };
          this.#options.playSound?.('click');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    const dividerD = document.createElement('hr');
    dividerD.className = 'settings-divider';

    this.#submarineIndicatorToggle = createToggleControl(
      {
        id: 'settings-submarine-indicator',
        label: () => t('settings.submarinePositionIndicator'),
        description: () => t('settings.submarinePositionIndicatorDesc'),
        initial: this.#draft.ui.submarinePositionIndicator,
        dataAttr: 'submarine-indicator',
        onChange: (submarinePositionIndicator) => {
          this.#draft = {
            ...this.#draft,
            ui: { ...this.#draft.ui, submarinePositionIndicator },
          };
          this.#options.playSound?.('click');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    const dividerE = document.createElement('hr');
    dividerE.className = 'settings-divider';

    this.#reducedMotionToggle = createToggleControl(
      {
        id: 'settings-reduced-camera-motion',
        label: () => t('settings.reducedCameraMotion'),
        description: () => t('settings.reducedCameraMotionDesc'),
        initial: this.#draft.ui.reducedCameraMotion,
        dataAttr: 'reduced-camera-motion',
        onChange: (reducedCameraMotion) => {
          this.#draft = {
            ...this.#draft,
            ui: { ...this.#draft.ui, reducedCameraMotion },
          };
          this.#options.playSound?.('click');
          this.#onDraftChanged();
        },
      },
      this.#bag.signal,
    );

    group.append(
      this.#illuminationControl.element,
      dividerA,
      this.#logOpacity.element,
      dividerB,
      this.#logCollapsedToggle.element,
      dividerC,
      this.#showHintsToggle.element,
      dividerD,
      this.#submarineIndicatorToggle.element,
      dividerE,
      this.#reducedMotionToggle.element,
    );
    pane.append(group);
  }

  #selectCategory(category: SettingsCategory, playSound: boolean): void {
    const changed = this.#category !== category;
    this.#category = category;
    for (const id of SETTINGS_CATEGORIES) {
      const tab = this.#tabs.get(id)!;
      const pane = this.#panes.get(id)!;
      const selected = id === category;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      pane.hidden = !selected;
    }
    this.#content.scrollTop = 0;
    if (changed && playSound) this.#options.playSound?.('click');
  }

  #syncControlsFromDraft(): void {
    const d = this.#draft;
    this.#languageControl.setValue(d.locale);
    this.#masterVolume.setValue(Math.round(d.audio.volume * 100));
    this.#musicVolume.setValue(Math.round(d.audio.musicVolume * 100));
    this.#sfxVolume.setValue(Math.round(d.audio.sfxVolume * 100));
    this.#ambienceVolume.setValue(Math.round(d.audio.ambienceVolume * 100));
    this.#uiVolume.setValue(Math.round(d.ui.uiVolume * 100));
    this.#muteToggle.setChecked(d.audio.muted);
    this.#syncMutedDimming();
    this.#qualityControl.setValue(d.graphics.quality);
    this.#renderScale.setValue(Math.round(d.graphics.renderScale * 100));
    this.#illuminationControl.setValue(d.ui.illumination);
    this.#logOpacity.setValue(Math.round(d.ui.logOpacity * 100));
    this.#logCollapsedToggle.setChecked(d.ui.logCollapsed);
    this.#showHintsToggle.setChecked(d.ui.showHints);
    this.#submarineIndicatorToggle.setChecked(d.ui.submarinePositionIndicator);
    this.#reducedMotionToggle.setChecked(d.ui.reducedCameraMotion);
    this.#aimAssistControl.setValue(d.ui.navalAimAssist);
    this.#gunSensitivity.setValue(Math.round(d.ui.gunSensitivity * 100));
  }

  #syncMutedDimming(): void {
    const muted = this.#draft.audio.muted;
    this.#masterVolume.setDimmed(muted);
    this.#musicVolume.setDimmed(muted);
    this.#sfxVolume.setDimmed(muted);
    this.#ambienceVolume.setDimmed(muted);
    this.#uiVolume.setDimmed(muted);
  }

  #syncFooterState(): void {
    const dirty = this.hasChanges;
    this.#applyBtn.disabled = !dirty;
    this.#restoreBtn.disabled = snapshotsEqual(this.#draft, defaultPlayerSettings());
  }

  #onDraftChanged(): void {
    if (this.#statusEl.textContent) setText(this.#statusEl, '');
    this.#syncFooterState();
  }

  #applyChanges(): void {
    if (!this.hasChanges) return;
    const next = cloneSnapshot(this.#draft);
    const localeChanged = next.locale !== this.#committed.locale;
    this.#committed = cloneSnapshot(next);
    this.#options.onApply(next);
    if (localeChanged) this.refreshLanguage();
    this.#syncFooterState();
    setText(this.#statusEl, t('settings.appliedNotice'));
    this.#options.playSound?.('relay');
  }

  #restoreDefaults(): void {
    const defaults = defaultPlayerSettings();
    if (snapshotsEqual(this.#draft, defaults)) return;
    this.#draft = defaults;
    this.#options.onAudioPreview?.(this.#draft.audio, this.#draft.ui.uiVolume);
    this.#syncControlsFromDraft();
    this.#syncFooterState();
    setText(this.#statusEl, t('settings.defaultsRestoredNotice'));
    this.#options.playSound?.('rotary');
  }

  readonly #onClick = (event: MouseEvent): void => {
    if (!this.#open || !(event.target instanceof Element)) return;
    const tab = event.target.closest<HTMLButtonElement>('.settings-tab');
    if (tab?.dataset['category']) {
      this.#selectCategory(tab.dataset['category'] as SettingsCategory, true);
      tab.focus({ preventScroll: true });
      return;
    }
    const action =
      event.target.closest<HTMLElement>('[data-settings-action]')?.dataset['settingsAction'];
    if (action === 'back') {
      this.#options.playSound?.('click');
      this.cancelAndClose(true);
    } else if (action === 'apply') {
      this.#applyChanges();
    } else if (action === 'restore') {
      this.#restoreDefaults();
    }
  };

  readonly #onTablistKeyDown = (event: KeyboardEvent): void => {
    if (!this.#open) return;
    const currentIndex = SETTINGS_CATEGORIES.indexOf(this.#category);
    let nextIndex = -1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % SETTINGS_CATEGORIES.length;
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + SETTINGS_CATEGORIES.length) % SETTINGS_CATEGORIES.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = SETTINGS_CATEGORIES.length - 1;
    }
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextCategory = SETTINGS_CATEGORIES[nextIndex]!;
    this.#selectCategory(nextCategory, true);
    this.#tabs.get(nextCategory)?.focus({ preventScroll: true });
  };

  readonly #onHostKeyDown = (event: KeyboardEvent): void => {
    if (!this.#open || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.#options.playSound?.('click');
    this.cancelAndClose(true);
  };

  readonly #onPanelKeyDown = (event: KeyboardEvent): void => {
    if (!this.#open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.#options.playSound?.('click');
      this.cancelAndClose(true);
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = this.#focusableElements();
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

  #focusableElements(): HTMLElement[] {
    return [...this.#shell.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
      (el) => !el.closest('[hidden]'),
    );
  }

  // ---------- Gamepad support (polling only while open and a gamepad is attached) ----------

  #hasConnectedGamepad(): boolean {
    try {
      const pads = this.#host.navigator?.getGamepads?.();
      if (!pads) return false;
      for (const pad of pads) {
        if (pad) return true;
      }
    } catch {
      // Permissions policy or unsupported environment.
    }
    return false;
  }

  #maybeWatchGamepads(): void {
    if (this.#bag.disposed || !this.#open || this.#gamepadFrame !== 0) return;
    if (!this.#hasConnectedGamepad()) return;
    this.#lastPadButtons.clear();
    this.#gamepadFrame = this.#host.requestAnimationFrame(this.#pollGamepad);
  }

  #stopGamepadWatch(): void {
    if (this.#gamepadFrame === 0) return;
    this.#host.cancelAnimationFrame(this.#gamepadFrame);
    this.#gamepadFrame = 0;
    this.#lastPadButtons.clear();
  }

  readonly #onGamepadConnected = (): void => {
    this.#maybeWatchGamepads();
  };

  readonly #pollGamepad = (nowMs: number): void => {
    this.#gamepadFrame = 0;
    if (this.#bag.disposed || !this.#open) return;
    try {
      const pads = this.#host.navigator?.getGamepads?.();
      if (pads) {
        for (const pad of pads) {
          if (!pad) continue;
          this.#handleGamepad(pad, nowMs);
          break;
        }
      }
    } catch {
      return;
    }
    if (this.#open && this.#hasConnectedGamepad()) {
      this.#gamepadFrame = this.#host.requestAnimationFrame(this.#pollGamepad);
    }
  };

  #justPressed(pad: Gamepad, index: number): boolean {
    const pressed = Boolean(pad.buttons[index]?.pressed);
    const prev = this.#lastPadButtons.get(index) ?? false;
    this.#lastPadButtons.set(index, pressed);
    return pressed && !prev;
  }

  #handleGamepad(pad: Gamepad, nowMs: number): void {
    // B (1): Back / cancel
    if (this.#justPressed(pad, 1)) {
      this.#options.playSound?.('click');
      this.cancelAndClose(true);
      return;
    }
    // X (2): Apply changes
    if (this.#justPressed(pad, 2) && !this.#applyBtn.disabled) {
      this.#applyChanges();
      return;
    }
    // Y (3): Restore defaults
    if (this.#justPressed(pad, 3) && !this.#restoreBtn.disabled) {
      this.#restoreDefaults();
      return;
    }
    // LB (4) / RB (5): Switch categories
    if (this.#justPressed(pad, 4)) {
      this.#stepCategory(-1);
      return;
    }
    if (this.#justPressed(pad, 5)) {
      this.#stepCategory(1);
      return;
    }
    // A (0): Activate focused button/switch
    if (this.#justPressed(pad, 0)) {
      const active = this.element.ownerDocument.activeElement;
      if (active instanceof HTMLButtonElement && this.#shell.contains(active)) active.click();
      return;
    }

    // D-pad / Left stick navigation (throttled for smooth stepping)
    const up = this.#justPressed(pad, 12);
    const down = this.#justPressed(pad, 13);
    const left = this.#justPressed(pad, 14);
    const right = this.#justPressed(pad, 15);
    const axX = pad.axes[0] ?? 0;
    const axY = pad.axes[1] ?? 0;
    const stickReady = nowMs - this.#lastStickMoveMs >= GAMEPAD_REPEAT_DELAY_MS;

    let moveY: -1 | 0 | 1 = up ? -1 : down ? 1 : 0;
    let moveX: -1 | 0 | 1 = left ? -1 : right ? 1 : 0;
    if (moveY === 0 && stickReady && Math.abs(axY) > 0.6) {
      moveY = axY > 0 ? 1 : -1;
      this.#lastStickMoveMs = nowMs;
    }
    if (moveX === 0 && stickReady && Math.abs(axX) > 0.6) {
      moveX = axX > 0 ? 1 : -1;
      this.#lastStickMoveMs = nowMs;
    }

    if (moveY !== 0) this.#moveFocus(moveY);
    if (moveX !== 0) this.#adjustFocusedHorizontal(moveX);
  }

  #stepCategory(delta: 1 | -1): void {
    const idx = SETTINGS_CATEGORIES.indexOf(this.#category);
    const next =
      SETTINGS_CATEGORIES[(idx + delta + SETTINGS_CATEGORIES.length) % SETTINGS_CATEGORIES.length]!;
    this.#selectCategory(next, true);
    this.#tabs.get(next)?.focus({ preventScroll: true });
  }

  #moveFocus(delta: 1 | -1): void {
    const focusables = this.#focusableElements();
    if (focusables.length === 0) return;
    const active = this.element.ownerDocument.activeElement as HTMLElement | null;
    const idx = active ? focusables.indexOf(active) : -1;
    const nextIdx = idx < 0 ? 0 : (idx + delta + focusables.length) % focusables.length;
    focusables[nextIdx]?.focus({ preventScroll: true });
  }

  #adjustFocusedHorizontal(delta: 1 | -1): void {
    const active = this.element.ownerDocument.activeElement;
    if (active instanceof HTMLInputElement && active.type === 'range') {
      const step = Math.max(Number(active.step) || 1, 5);
      const min = Number(active.min) || 0;
      const max = Number(active.max) || 100;
      const next = Math.min(max, Math.max(min, active.valueAsNumber + delta * step));
      if (next !== active.valueAsNumber) {
        active.value = String(next);
        active.dispatchEvent(new Event('input', { bubbles: true }));
        active.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }
    if (active instanceof HTMLButtonElement && active.classList.contains('gw-segmented-option')) {
      const group = active.closest('.gw-segmented');
      if (!group) return;
      const btns = [
        ...group.querySelectorAll<HTMLButtonElement>('.gw-segmented-option:not(:disabled)'),
      ];
      const idx = btns.indexOf(active);
      if (idx >= 0) {
        const nextBtn = btns[(idx + delta + btns.length) % btns.length];
        nextBtn?.focus({ preventScroll: true });
        nextBtn?.click();
      }
    }
  }
}
