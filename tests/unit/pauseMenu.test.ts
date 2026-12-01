// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { helpReference } from '../../src/app/controls.ts';
import { DEFAULT_AUDIO_SETTINGS } from '../../src/audio/audioConfig.ts';
import { DEFAULT_KEY_BINDINGS } from '../../src/core/input/keyBindings.ts';
import {
  DEFAULT_GRAPHICS_PREFERENCES,
  type LightingPreset,
} from '../../src/core/visualSettings.ts';
import { setLocale } from '../../src/i18n/index.ts';
import { PauseMenu, type PauseMenuChoice } from '../../src/ui/pauseMenu.ts';
import type { PlayerSettingsSnapshot } from '../../src/ui/settingsPanel.ts';
import { DEFAULT_UI_PREFERENCES } from '../../src/ui/uiPreferences.ts';

function initialSettings(): PlayerSettingsSnapshot {
  return {
    locale: 'en',
    audio: { ...DEFAULT_AUDIO_SETTINGS, volume: 0.72 },
    graphics: { ...DEFAULT_GRAPHICS_PREFERENCES },
    ui: { ...DEFAULT_UI_PREFERENCES },
  };
}

describe('redesigned compact pause menu', () => {
  let menu: PauseMenu | undefined;

  afterEach(() => {
    menu?.dispose();
    menu = undefined;
    setLocale('en');
    document.body.innerHTML = '';
  });

  it('renders a compact navigation menu without inline settings forms or briefing cards', () => {
    const onClose = vi.fn<(choice: PauseMenuChoice) => void>();
    let liveSettings = initialSettings();
    let liveLighting: LightingPreset = 'day';

    menu = new PauseMenu(document.body, {
      scenarioTitle: 'North Atlantic',
      getControls: () => helpReference(DEFAULT_KEY_BINDINGS),
      settings: {
        read: () => liveSettings,
        onApply: (next) => {
          liveSettings = next;
        },
      },
      scenarioConfig: {
        readLighting: () => liveLighting,
        onLightingChange: (next) => {
          liveLighting = next;
        },
      },
      allowMainMenu: true,
      onClose,
    });
    menu.open();

    // No inline sliders, selects, paper briefing cards or controls lists inside the pause dialog.
    expect(menu.element.querySelector('input[type="range"]')).toBeNull();
    expect(menu.element.querySelector('.paper')).toBeNull();
    expect(menu.element.querySelector('dl')).toBeNull();

    // Discreet scenario title and all expected navigation buttons are present.
    expect(menu.element.querySelector('[data-menu="title"]')?.textContent).toBe('North Atlantic');
    const actions = [
      ...menu.element.querySelectorAll<HTMLButtonElement>('[data-pause-action]'),
    ].map((b) => b.dataset['pauseAction']);
    expect(actions).toEqual(['resume', 'settings', 'controls', 'scenario', 'restart', 'main-menu']);

    // Resume closes and notifies 'resume'.
    menu.element.querySelector<HTMLButtonElement>('[data-pause-action="resume"]')!.click();
    expect(menu.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('resume');
  });

  it('opens the shared SettingsPanel for Settings and Controls without resuming, and returns on Back/Esc', () => {
    const onClose = vi.fn<(choice: PauseMenuChoice) => void>();
    let liveSettings = initialSettings();
    const onApply = vi.fn<(next: PlayerSettingsSnapshot) => void>((next) => {
      liveSettings = next;
    });

    menu = new PauseMenu(document.body, {
      scenarioTitle: 'North Atlantic',
      getControls: () => helpReference(DEFAULT_KEY_BINDINGS),
      settings: {
        read: () => liveSettings,
        onApply,
      },
      onClose,
    });
    menu.open();

    // Open Settings -> defaults to 'general' category while pause remains active.
    menu.element.querySelector<HTMLButtonElement>('[data-pause-action="settings"]')!.click();
    expect(menu.settingsPanel?.isOpen).toBe(true);
    expect(menu.settingsPanel?.activeCategory).toBe('general');
    expect(menu.isOpen).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Edit audio volume and apply.
    menu.settingsPanel!.selectCategory('audio');
    const master =
      menu.settingsPanel!.element.querySelector<HTMLInputElement>('#settings-master-volume')!;
    expect(master.value).toBe('72');
    master.value = '40';
    master.dispatchEvent(new Event('input'));
    menu
      .settingsPanel!.element.querySelector<HTMLButtonElement>('[data-settings-action="apply"]')!
      .click();
    expect(onApply).toHaveBeenCalledOnce();
    expect(liveSettings.audio.volume).toBe(0.4);

    // Back returns to the pause menu without resuming.
    menu
      .settingsPanel!.element.querySelector<HTMLButtonElement>('[data-settings-action="back"]')!
      .click();
    expect(menu.settingsPanel?.isOpen).toBe(false);
    expect(menu.element.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Open Controls -> opens shared SettingsPanel directly on 'controls' category; Esc returns.
    menu.element.querySelector<HTMLButtonElement>('[data-pause-action="controls"]')!.click();
    expect(menu.settingsPanel?.isOpen).toBe(true);
    expect(menu.settingsPanel?.activeCategory).toBe('controls');
    expect(onClose).not.toHaveBeenCalled();

    menu.settingsPanel!.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(menu.settingsPanel?.isOpen).toBe(false);
    expect(menu.element.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('opens ScenarioConfigPanel separately for environmental lighting and returns without resuming', () => {
    const onClose = vi.fn<(choice: PauseMenuChoice) => void>();
    let liveLighting: LightingPreset = 'day';
    const onLightingChange = vi.fn<(preset: LightingPreset) => void>((preset) => {
      liveLighting = preset;
    });

    menu = new PauseMenu(document.body, {
      scenarioTitle: 'North Atlantic',
      scenarioConfig: {
        readLighting: () => liveLighting,
        onLightingChange,
      },
      onClose,
    });
    menu.open();

    menu.element.querySelector<HTMLButtonElement>('[data-pause-action="scenario"]')!.click();
    expect(menu.scenarioConfigPanel?.isOpen).toBe(true);
    expect(menu.isOpen).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    const sunsetBtn = menu.scenarioConfigPanel!.element.querySelector<HTMLButtonElement>(
      '[data-setting="scenario-lighting"] [data-value="sunset"]',
    )!;
    sunsetBtn.click();
    expect(onLightingChange).toHaveBeenCalledExactlyOnceWith('sunset');
    expect(liveLighting).toBe('sunset');

    // Escape closes scenario config and restores pause menu.
    menu.scenarioConfigPanel!.element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(menu.scenarioConfigPanel?.isOpen).toBe(false);
    expect(menu.element.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('omits optional actions when providers are not supplied', () => {
    menu = new PauseMenu(document.body, {
      scenarioTitle: 'North Atlantic',
      allowMainMenu: false,
      onClose: () => {},
    });
    expect(menu.element.querySelector('[data-pause-action="settings"]')).toBeNull();
    expect(menu.element.querySelector('[data-pause-action="controls"]')).toBeNull();
    expect(menu.element.querySelector('[data-pause-action="scenario"]')).toBeNull();
    expect(menu.element.querySelector('[data-menu="main-menu"]')).toBeNull();
  });

  it('requires confirmation before restarting or leaving to the main menu', () => {
    const onClose = vi.fn<(choice: PauseMenuChoice) => void>();
    menu = new PauseMenu(document.body, {
      scenarioTitle: 'North Atlantic',
      allowMainMenu: true,
      onClose,
    });
    menu.open();

    const confirmDialog = document.querySelector<HTMLDialogElement>('.pause-confirm')!;
    expect(confirmDialog.open).toBe(false);

    // Restart -> Cancel keeps pause menu open.
    menu.element.querySelector<HTMLButtonElement>('[data-pause-action="restart"]')!.click();
    expect(confirmDialog.open).toBe(true);
    confirmDialog.querySelector<HTMLButtonElement>('[data-confirm="cancel"]')!.click();
    expect(confirmDialog.open).toBe(false);
    expect(menu.isOpen).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Main menu -> Esc cancels without leaving.
    menu.element.querySelector<HTMLButtonElement>('[data-menu="main-menu"]')!.click();
    expect(confirmDialog.open).toBe(true);
    confirmDialog.close();
    expect(confirmDialog.open).toBe(false);
    expect(menu.isOpen).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // Main menu -> Confirm closes with 'menu'.
    menu.element.querySelector<HTMLButtonElement>('[data-menu="main-menu"]')!.click();
    confirmDialog.querySelector<HTMLButtonElement>('[data-confirm="confirm"]')!.click();
    expect(confirmDialog.open).toBe(false);
    expect(menu.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('menu');
  });

  it('confirms restart scenario and closes with "restart"', () => {
    const onClose = vi.fn<(choice: PauseMenuChoice) => void>();
    menu = new PauseMenu(document.body, {
      scenarioTitle: 'North Atlantic',
      onClose,
    });
    menu.open();

    menu.element.querySelector<HTMLButtonElement>('[data-pause-action="restart"]')!.click();
    const confirmDialog = document.querySelector<HTMLDialogElement>('.pause-confirm')!;
    confirmDialog.querySelector<HTMLButtonElement>('[data-confirm="confirm"]')!.click();

    expect(menu.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalledExactlyOnceWith('restart');
  });

  it('cleans up dialogs and subpanels on dispose without calling onClose', () => {
    const onClose = vi.fn<(choice: PauseMenuChoice) => void>();
    menu = new PauseMenu(document.body, {
      scenarioTitle: 'North Atlantic',
      settings: {
        read: initialSettings,
        onApply: () => {},
      },
      scenarioConfig: {
        readLighting: () => 'day',
        onLightingChange: () => {},
      },
      allowMainMenu: true,
      onClose,
    });
    menu.open();
    menu.element.querySelector<HTMLButtonElement>('[data-pause-action="settings"]')!.click();

    menu.dispose();
    menu = undefined;
    expect(document.querySelector('.pause-confirm')).toBeNull();
    expect(document.querySelector('.settings-overlay')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
