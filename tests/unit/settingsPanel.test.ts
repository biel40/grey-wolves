// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { helpReference } from '../../src/app/controls.ts';
import { DEFAULT_AUDIO_SETTINGS, type AudioSettings } from '../../src/audio/audioConfig.ts';
import { DEFAULT_KEY_BINDINGS } from '../../src/core/input/keyBindings.ts';
import {
  DEFAULT_GRAPHICS_PREFERENCES,
  readGraphicsPreferences,
  storeGraphicsPreferences,
  VISUAL_STORAGE_KEY,
} from '../../src/core/visualSettings.ts';
import { setLocale } from '../../src/i18n/index.ts';
import {
  defaultPlayerSettings,
  SETTINGS_CATEGORIES,
  SettingsPanel,
  type PlayerSettingsSnapshot,
} from '../../src/ui/settingsPanel.ts';
import { DEFAULT_UI_PREFERENCES } from '../../src/ui/uiPreferences.ts';

function initialSnapshot(overrides: Partial<PlayerSettingsSnapshot> = {}): PlayerSettingsSnapshot {
  return {
    locale: 'en',
    audio: { ...DEFAULT_AUDIO_SETTINGS, volume: 0.8, musicVolume: 0.7 },
    graphics: { ...DEFAULT_GRAPHICS_PREFERENCES, quality: 'medium', renderScale: 0.9 },
    ui: { ...DEFAULT_UI_PREFERENCES, illumination: 'standard', logOpacity: 0.85 },
    ...overrides,
  };
}

function mountPanel(snapshot = initialSnapshot()) {
  let live = snapshot;
  const onAudioPreview = vi.fn<(audio: AudioSettings, uiVolume: number) => void>();
  const onApply = vi.fn<(next: PlayerSettingsSnapshot) => void>((next) => {
    live = next;
    setLocale(next.locale);
  });
  const onClose = vi.fn<() => void>();
  const panel = new SettingsPanel({
    getControls: () => helpReference(DEFAULT_KEY_BINDINGS),
    readSettings: () => live,
    onAudioPreview,
    onApply,
    onClose,
  });
  document.body.append(panel.element);
  return { panel, onAudioPreview, onApply, onClose, getLive: () => live };
}

describe('SettingsPanel', () => {
  let panel: SettingsPanel | undefined;

  afterEach(() => {
    panel?.dispose();
    panel = undefined;
    setLocale('en');
    vi.restoreAllMocks();
  });

  it('renders all five categories, switches panes cleanly, and omits lighting/placeholder controls', () => {
    const ctx = mountPanel();
    panel = ctx.panel;
    panel.open();

    const tabs = [...panel.element.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((tab) => tab.dataset['category'])).toEqual([...SETTINGS_CATEGORIES]);
    expect(panel.activeCategory).toBe('general');
    expect(panel.element.querySelector<HTMLElement>('[data-pane="general"]')?.hidden).toBe(false);
    expect(panel.element.querySelector<HTMLElement>('[data-pane="audio"]')?.hidden).toBe(true);

    // No lighting selector or fake voice-volume control exists in persistent settings.
    expect(panel.element.querySelector('[data-setting="lighting"]')).toBeNull();
    expect(panel.element.querySelector('[data-setting="voice-volume"]')).toBeNull();

    // Clicking Audio tab updates selection, tabindex and visible pane.
    const audioTab = panel.element.querySelector<HTMLButtonElement>('[data-category="audio"]')!;
    audioTab.click();
    expect(panel.activeCategory).toBe('audio');
    expect(audioTab.getAttribute('aria-selected')).toBe('true');
    expect(audioTab.tabIndex).toBe(0);
    expect(panel.element.querySelector<HTMLElement>('[data-pane="audio"]')?.hidden).toBe(false);
    expect(panel.element.querySelector<HTMLElement>('[data-pane="general"]')?.hidden).toBe(true);
  });

  it('stages changes across categories, live-previews audio, and commits only on Apply Changes', () => {
    const ctx = mountPanel();
    panel = ctx.panel;
    panel.open();

    const applyBtn = panel.element.querySelector<HTMLButtonElement>(
      '[data-settings-action="apply"]',
    )!;
    expect(applyBtn.disabled).toBe(true);

    // Edit audio channels + compact mute switch.
    panel.selectCategory('audio');
    const master = panel.element.querySelector<HTMLInputElement>('#settings-master-volume')!;
    const music = panel.element.querySelector<HTMLInputElement>('#settings-music-volume')!;
    const sfx = panel.element.querySelector<HTMLInputElement>('#settings-sfx-volume')!;
    const ambience = panel.element.querySelector<HTMLInputElement>('#settings-ambience-volume')!;
    const uiVol = panel.element.querySelector<HTMLInputElement>('#settings-ui-volume')!;
    const mute = panel.element.querySelector<HTMLButtonElement>('#settings-mute')!;

    expect(master.value).toBe('80');
    expect(master.getAttribute('aria-valuetext')).toBe('80%');
    expect(panel.element.querySelector('[data-setting-value="master-volume"]')?.textContent).toBe(
      '80%',
    );

    master.value = '55';
    master.dispatchEvent(new Event('input'));
    music.value = '40';
    music.dispatchEvent(new Event('input'));
    sfx.value = '85';
    sfx.dispatchEvent(new Event('input'));
    ambience.value = '65';
    ambience.dispatchEvent(new Event('input'));
    uiVol.value = '30';
    uiVol.dispatchEvent(new Event('input'));
    mute.click();

    expect(mute.getAttribute('role')).toBe('switch');
    expect(mute.getAttribute('aria-checked')).toBe('true');
    expect(master.closest('.gw-setting')?.getAttribute('data-dimmed')).toBe('true');
    expect(ctx.onAudioPreview).toHaveBeenCalled();
    expect(ctx.onApply).not.toHaveBeenCalled();
    expect(applyBtn.disabled).toBe(false);

    // Edit Graphics & Interface.
    panel.selectCategory('graphics');
    panel.element
      .querySelector<HTMLButtonElement>('[data-setting="quality"] [data-value="high"]')!
      .click();
    const renderScale = panel.element.querySelector<HTMLInputElement>('#settings-render-scale')!;
    renderScale.value = '75';
    renderScale.dispatchEvent(new Event('input'));

    panel.selectCategory('interface');
    panel.element
      .querySelector<HTMLButtonElement>('[data-setting="illumination"] [data-value="night"]')!
      .click();
    const logOpacity = panel.element.querySelector<HTMLInputElement>('#settings-log-opacity')!;
    logOpacity.value = '60';
    logOpacity.dispatchEvent(new Event('input'));
    panel.element.querySelector<HTMLButtonElement>('#settings-log-collapsed')!.click();
    panel.element.querySelector<HTMLButtonElement>('#settings-show-hints')!.click();
    panel.element.querySelector<HTMLButtonElement>('#settings-submarine-indicator')!.click();
    panel.element.querySelector<HTMLButtonElement>('#settings-reduced-camera-motion')!.click();

    panel.selectCategory('gameplay');
    panel.element
      .querySelector<HTMLButtonElement>(
        '[data-setting="naval-aim-assist"] [data-value="simulation"]',
      )!
      .click();
    const gun = panel.element.querySelector<HTMLInputElement>('#settings-gun-sensitivity')!;
    gun.value = '65';
    gun.dispatchEvent(new Event('input'));

    applyBtn.click();

    expect(ctx.onApply).toHaveBeenCalledOnce();
    expect(ctx.getLive()).toEqual({
      locale: 'en',
      audio: {
        volume: 0.55,
        musicVolume: 0.4,
        sfxVolume: 0.85,
        ambienceVolume: 0.65,
        muted: true,
      },
      graphics: { quality: 'high', renderScale: 0.75 },
      ui: {
        illumination: 'night',
        uiVolume: 0.3,
        logOpacity: 0.6,
        logCollapsed: true,
        showHints: false,
        submarinePositionIndicator: false,
        reducedCameraMotion: true,
        navalAimAssist: 'simulation',
        gunSensitivity: 0.65,
      },
    });
    expect(applyBtn.disabled).toBe(true);
  });

  it('reverts unapplied audio previews and discards edits on Back or Escape', () => {
    const start = initialSnapshot();
    const ctx = mountPanel(start);
    panel = ctx.panel;
    panel.open('audio');

    const master = panel.element.querySelector<HTMLInputElement>('#settings-master-volume')!;
    master.value = '20';
    master.dispatchEvent(new Event('input'));
    expect(panel.hasChanges).toBe(true);

    panel.element.querySelector<HTMLButtonElement>('[data-settings-action="back"]')!.click();
    expect(panel.isOpen).toBe(false);
    expect(ctx.onApply).not.toHaveBeenCalled();
    expect(ctx.onClose).toHaveBeenCalledOnce();
    expect(ctx.onAudioPreview).toHaveBeenLastCalledWith(start.audio, start.ui.uiVolume);

    // Reopening shows committed state, and Escape also cancels cleanly.
    panel.open('graphics');
    panel.element
      .querySelector<HTMLButtonElement>('[data-setting="quality"] [data-value="low"]')!
      .click();
    expect(panel.hasChanges).toBe(true);
    panel.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel.isOpen).toBe(false);
    expect(ctx.onApply).not.toHaveBeenCalled();
  });

  it('restores defaults into draft and commits them on Apply Changes (including language refresh)', () => {
    const ctx = mountPanel(initialSnapshot({ locale: 'en' }));
    panel = ctx.panel;
    panel.open('general');

    const restoreBtn = panel.element.querySelector<HTMLButtonElement>(
      '[data-settings-action="restore"]',
    )!;
    const applyBtn = panel.element.querySelector<HTMLButtonElement>(
      '[data-settings-action="apply"]',
    )!;
    expect(restoreBtn.disabled).toBe(false);

    restoreBtn.click();
    expect(restoreBtn.disabled).toBe(true);
    expect(applyBtn.disabled).toBe(false);

    applyBtn.click();
    expect(ctx.getLive()).toEqual(defaultPlayerSettings());
    // Default locale is Spanish: heading re-translates in place.
    expect(panel.element.querySelector('#settings-heading')?.textContent).toBe('Configuración');
    expect(applyBtn.disabled).toBe(true);
  });

  it('supports keyboard navigation across category tabs, segmented options, and focus trap', () => {
    const ctx = mountPanel();
    panel = ctx.panel;
    panel.open('general');

    const tablist = panel.element.querySelector<HTMLElement>('[role="tablist"]')!;
    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(panel.activeCategory).toBe('gameplay');
    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(panel.activeCategory).toBe('controls');
    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(panel.activeCategory).toBe('general');

    // Segmented group responds to ArrowRight.
    const esBtn = panel.element.querySelector<HTMLButtonElement>(
      '[data-setting="language"] [data-value="es"]',
    )!;
    esBtn.focus();
    esBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(
      panel.element
        .querySelector('[data-setting="language"] [data-value="en"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Controls pane lists real grouped keycaps.
    panel.selectCategory('controls');
    expect(panel.element.querySelectorAll('.manual-page').length).toBe(6);
    expect(panel.element.querySelectorAll('.manual-key').length).toBeGreaterThan(10);

    panel.element.querySelector<HTMLButtonElement>('.manual-tab[value="weapons"]')!.click();
    panel.refreshLanguage();
    const openPages = panel.element.querySelectorAll<HTMLElement>('.manual-page:not([hidden])');
    expect([...openPages].map((page) => page.dataset['chapter'])).toEqual(['weapons']);
  });

  it('supports gamepad RB/LB category switching, D-pad slider adjustment, X apply and B close', () => {
    const frames: Array<(now: number) => void> = [];
    const buttons = Array.from({ length: 16 }, () => ({ pressed: false }));
    const fakePad = { buttons, axes: [0, 0, 0, 0] } as unknown as Gamepad;
    const host = Object.create(window) as Window;
    Object.defineProperties(host, {
      navigator: { value: { getGamepads: () => [fakePad] } },
      requestAnimationFrame: {
        value: (cb: FrameRequestCallback) => frames.push(cb),
      },
      cancelAnimationFrame: { value: () => {} },
    });

    const onApply = vi.fn<(next: PlayerSettingsSnapshot) => void>();
    const onClose = vi.fn<() => void>();
    panel = new SettingsPanel({
      host,
      readSettings: () => initialSnapshot(),
      onApply,
      onClose,
    });
    document.body.append(panel.element);
    panel.open('general');

    const step = (now: number): void => {
      const cb = frames.shift();
      cb?.(now);
    };

    for (const [i, category] of (['gameplay', 'graphics', 'audio'] as const).entries()) {
      buttons[5]!.pressed = true;
      step(100 + i * 10);
      expect(panel.activeCategory).toBe(category);
      buttons[5]!.pressed = false;
      step(105 + i * 10);
    }

    // Focus master volume and press D-pad Left (button 14) -> decreases by 5%.
    const master = panel.element.querySelector<HTMLInputElement>('#settings-master-volume')!;
    master.focus();
    buttons[14]!.pressed = true;
    step(140);
    expect(master.value).toBe('75');
    buttons[14]!.pressed = false;
    step(160);

    // Press X (button 2) -> Apply Changes.
    buttons[2]!.pressed = true;
    step(180);
    expect(onApply).toHaveBeenCalledOnce();
    expect(onApply.mock.calls[0]?.[0].audio.volume).toBeCloseTo(0.75);
    buttons[2]!.pressed = false;
    step(200);

    // Press B (button 1) -> Back & close.
    buttons[1]!.pressed = true;
    step(220);
    expect(panel.isOpen).toBe(false);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('graphics preferences persistence', () => {
  it('round-trips quality and clamped renderScale and falls back cleanly on invalid storage', () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };

    expect(readGraphicsPreferences(null)).toEqual(DEFAULT_GRAPHICS_PREFERENCES);
    storeGraphicsPreferences(storage, { quality: 'low', renderScale: 0.75 });
    expect(readGraphicsPreferences(storage)).toEqual({ quality: 'low', renderScale: 0.75 });

    data.set(VISUAL_STORAGE_KEY, JSON.stringify({ quality: 'ultra', renderScale: 0.1 }));
    expect(readGraphicsPreferences(storage)).toEqual({ quality: 'high', renderScale: 0.5 });

    data.set(VISUAL_STORAGE_KEY, '{broken');
    expect(readGraphicsPreferences(storage)).toEqual(DEFAULT_GRAPHICS_PREFERENCES);
  });
});
