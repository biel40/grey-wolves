// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUDIO_SETTINGS, type AudioSettings } from '../../src/audio/audioConfig.ts';
import { DEFAULT_GRAPHICS_PREFERENCES } from '../../src/core/visualSettings.ts';
import { setLocale } from '../../src/i18n/index.ts';
import { MainMenu, TITLE_TIMING, type MainMenuOptions } from '../../src/ui/mainMenu.ts';
import type { PlayerSettingsSnapshot } from '../../src/ui/settingsPanel.ts';
import { hash01, moonPlacement, swell } from '../../src/ui/titleBackdrop.ts';
import { DEFAULT_UI_PREFERENCES } from '../../src/ui/uiPreferences.ts';

function options(overrides: Partial<MainMenuOptions> = {}) {
  let state: PlayerSettingsSnapshot = {
    locale: 'en',
    audio: { ...DEFAULT_AUDIO_SETTINGS, volume: 0.6 },
    graphics: { ...DEFAULT_GRAPHICS_PREFERENCES, quality: 'medium' },
    ui: { ...DEFAULT_UI_PREFERENCES },
  };

  const onAudioPreview = vi.fn<(audio: AudioSettings, uiVolume: number) => void>();
  const onApply = vi.fn<(next: PlayerSettingsSnapshot) => void>((next) => {
    state = next;
    setLocale(next.locale);
  });

  return {
    quality: 'medium',
    settings: {
      read: () => state,
      onAudioPreview,
      onApply,
    },
    onEngage: vi.fn<() => void>(),
    onCameraSwitch: vi.fn<() => void>(),
    onRevealComplete: vi.fn<() => void>(),
    onDepart: vi.fn<() => void>(),
    onStart: vi.fn<() => void>(),
    ...overrides,
  } satisfies MainMenuOptions;
}

function button(menu: MainMenu, selector: string): HTMLButtonElement {
  const element = menu.element.querySelector<HTMLButtonElement>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

describe('main menu', () => {
  let menu: MainMenu | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    setLocale('en');
  });

  afterEach(() => {
    menu?.dispose();
    menu = undefined;
    setLocale('en');
    vi.useRealTimers();
  });

  it('waits in PERISCOPE_IDLE until any key, hides the camera switch in transition, then reveals the menu', () => {
    const opts = options();
    menu = new MainMenu(document.body, opts);
    expect(menu.phase).toBe('gate');
    expect(menu.cinematicState).toBe('PERISCOPE_IDLE');
    expect(menu.element.dataset['cinematic']).toBe('periscope');
    expect(
      menu.element.querySelector('.title-periscope-host [data-periscope-optics]'),
    ).not.toBeNull();
    expect(menu.element.querySelector('.periscope-reticle')).not.toBeNull();
    expect(menu.element.querySelector('.periscope-shutter')).not.toBeNull();
    expect(menu.periscopeOptics.irisState).toBe('open');
    expect(menu.element.querySelector('.title-intro-fade')).not.toBeNull();
    expect(menu.element.style.getPropertyValue('--title-intro-fade')).toBe(
      `${TITLE_TIMING.introFadeInS}s`,
    );
    expect(opts.onEngage).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
    expect(menu.phase).toBe('gate');
    expect(menu.cinematicState).toBe('PERISCOPE_IDLE');

    // Repeated input cannot trigger multiple transitions.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    window.dispatchEvent(new Event('pointerdown'));
    expect(opts.onEngage).toHaveBeenCalledOnce();
    expect(menu.phase).toBe('menu');
    expect(menu.cinematicState).toBe('CINEMATIC_TRANSITION');
    expect(menu.element.dataset['phase']).toBe('menu');
    expect(button(menu, '[data-title="gate"]').inert).toBe(true);
    expect(menu.element.dataset['cinematic']).toBe('transition');
    expect(menu.periscopeOptics.irisState).toBe('closing');
    expect(opts.onCameraSwitch).not.toHaveBeenCalled();

    // Camera switch fires during the completely obscured iris peak.
    const switchMs = Math.round(TITLE_TIMING.cameraSwitchS * 1000);
    const transitionMs = Math.round(TITLE_TIMING.transitionS * 1000);
    const revealMs = Math.round(TITLE_TIMING.revealS * 1000);
    vi.advanceTimersByTime(switchMs);
    expect(opts.onCameraSwitch).toHaveBeenCalledOnce();
    expect(menu.cinematicState).toBe('CINEMATIC_TRANSITION');

    // Iris opens onto the Type VIIC reveal.
    vi.advanceTimersByTime(transitionMs - switchMs);
    expect(menu.cinematicState).toBe('SUBMARINE_REVEAL');
    expect(menu.element.dataset['cinematic']).toBe('reveal');
    expect(menu.periscopeOptics.irisState).toBe('expanding');

    // The menu ignores clicks until the reveal completes.
    button(menu, '[data-action="start"]').click();
    expect(opts.onDepart).not.toHaveBeenCalled();
    vi.advanceTimersByTime(revealMs - transitionMs);
    expect(menu.cinematicState).toBe('MAIN_MENU_IDLE');
    expect(menu.element.dataset['cinematic']).toBe('idle');
    // No periscope optical layer may survive into the settled exterior menu.
    expect(menu.periscopeOptics.irisState).toBe('hidden');
    expect(opts.onRevealComplete).toHaveBeenCalledOnce();
    expect(menu.element.hasAttribute('data-ready')).toBe(true);
    expect(document.activeElement).toBe(button(menu, '[data-action="start"]'));
  });

  it.each([
    [0, 1400], // autoplay was blocked until the gesture
    [6.2, 847], // second strong accent at 7.047 s
    [6.8, 953], // too late to conceal the cut on that accent
    [12, 694],
  ])('opens on the next usable Legionnaire beat from %s s', (start, delayMs) => {
    const now = Date.now();
    const opts = options({ getThemeTime: () => start + (Date.now() - now) / 1000 });
    menu = new MainMenu(document.body, opts);
    window.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(delayMs - 81);
    expect(opts.onCameraSwitch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(80);
    expect(opts.onCameraSwitch).toHaveBeenCalledOnce();
    expect(menu.periscopeOptics.irisState).toBe('closing');
    vi.advanceTimersByTime(1);
    expect(menu.periscopeOptics.irisState).toBe('expanding');
    vi.advanceTimersByTime(2823);
    expect(menu.element.hasAttribute('data-ready')).toBe(false);
    vi.advanceTimersByTime(1);
    expect(opts.onRevealComplete).toHaveBeenCalledOnce();
  });

  it('corrects for a late playback start during the cut and releases a stalled clock', () => {
    let position = 0;
    const opts = options({ getThemeTime: () => position });
    menu = new MainMenu(document.body, opts);
    window.dispatchEvent(new Event('pointerdown'));
    position = 1.22;
    vi.advanceTimersByTime(1499);
    expect(menu.periscopeOptics.irisState).toBe('closing');
    vi.advanceTimersByTime(1);
    expect(menu.periscopeOptics.irisState).toBe('expanding');
    vi.advanceTimersByTime(2900);
    expect(opts.onRevealComplete).toHaveBeenCalledOnce();
  });

  it('cancels the scored reveal when disposed with the shutter closed', () => {
    const opts = options({ getThemeTime: () => 0 });
    menu = new MainMenu(document.body, opts);
    window.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(1350);
    expect(opts.onCameraSwitch).toHaveBeenCalledOnce();
    menu.dispose();
    vi.advanceTimersByTime(4000);
    expect(opts.onRevealComplete).not.toHaveBeenCalled();
  });

  it('respects reduced motion by switching immediately without transition animation', () => {
    const opts = options({ reducedMotion: true });
    menu = new MainMenu(document.body, opts);
    expect(menu.cinematicState).toBe('PERISCOPE_IDLE');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    expect(opts.onEngage).toHaveBeenCalledOnce();
    expect(opts.onCameraSwitch).toHaveBeenCalledOnce();
    expect(menu.cinematicState).toBe('SUBMARINE_REVEAL');

    vi.advanceTimersByTime(60);
    expect(menu.cinematicState).toBe('MAIN_MENU_IDLE');
    expect(menu.periscopeOptics.irisState).toBe('hidden');
    expect(menu.element.hasAttribute('data-ready')).toBe(true);
  });

  it('opens the mission dossier alongside the original patrol', () => {
    menu = new MainMenu(document.body, options({ skipGate: true, use3DBackdrop: true }));
    expect(menu.element.dataset['backdrop']).toBe('3d');

    const words = [...menu.element.querySelectorAll('.title-logo-word')].map(
      (el) => el.textContent,
    );
    expect(words).toEqual(['Grey', 'Wolves']);
    expect(menu.element.querySelector('.title-wolf')?.getAttribute('aria-hidden')).toBe('true');

    const navLabels = [...menu.element.querySelectorAll('.title-item')].map((el) =>
      el.textContent?.trim(),
    );
    expect(navLabels).toEqual(['Begin patrol', 'Missions', 'Options', 'Credits']);
    const missions = button(menu, '[data-action="missions"]');
    expect(missions.disabled).toBe(false);
    vi.advanceTimersByTime(1000);
    missions.click();
    expect(menu.openPanel).toBe('missions');
    expect(menu.element.querySelector('[data-panel="missions"]')?.textContent).toContain(
      'Happy Times',
    );
    button(menu, '[data-panel="missions"] [data-action="back"]').click();
    expect(menu.openPanel).toBeNull();
    expect(menu.phase).toBe('menu');

    // Verify all removed decorative elements are absent.
    const forbiddenSelectors = [
      '.title-kicker',
      '.title-tagline',
      '.title-item-index',
      '.title-item-note',
      '.title-ticker',
      '.title-instruments',
      '.title-scan',
      '.title-scope',
      '.title-bar',
      '.title-dive',
    ];
    for (const selector of forbiddenSelectors) {
      expect(menu.element.querySelector(selector)).toBeNull();
    }
  });

  it('switches cleanly between 3D pass-through and lightweight 2D fallback mode', () => {
    menu = new MainMenu(document.body, options({ skipGate: true, use3DBackdrop: true }));
    expect(menu.element.dataset['backdrop']).toBe('3d');
    menu.setBackdropMode(false);
    expect(menu.element.dataset['backdrop']).toBe('fallback');
    menu.setBackdropMode(true);
    expect(menu.element.dataset['backdrop']).toBe('3d');
  });

  it('departs into a blackout, starts the patrol, then lifts and removes itself', () => {
    const opts = options({ skipGate: true });
    menu = new MainMenu(document.body, opts);
    expect(opts.onEngage).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(TITLE_TIMING.revealS * 1000);

    button(menu, '[data-action="start"]').click();
    expect(menu.phase).toBe('departing');
    expect(opts.onDepart).toHaveBeenCalledOnce();
    expect(opts.onStart).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TITLE_TIMING.departS * 1000);
    expect(opts.onStart).toHaveBeenCalledOnce();

    menu.lift();
    expect(menu.phase).toBe('lifting');
    expect(document.body.contains(menu.element)).toBe(true);
    // Holds on black while the patrol warms up, then fades off.
    vi.advanceTimersByTime(TITLE_TIMING.liftHoldS * 1000);
    expect(document.body.contains(menu.element)).toBe(true);
    vi.advanceTimersByTime(TITLE_TIMING.liftS * 1000);
    expect(document.body.contains(menu.element)).toBe(false);
  });

  it('opens the two-column Settings panel and Credits, applies changes and closes with Escape', () => {
    const opts = options({ skipGate: true });
    menu = new MainMenu(document.body, opts);
    vi.advanceTimersByTime(TITLE_TIMING.revealS * 1000);

    button(menu, '[data-action="options"]').click();
    expect(menu.openPanel).toBe('options');
    expect(menu.settingsPanel.isOpen).toBe(true);

    // Switch to Audio, adjust volume and mute, switch to Graphics and choose high, then Apply.
    button(menu, '[data-category="audio"]').click();
    const volume = menu.element.querySelector<HTMLInputElement>('#settings-master-volume')!;
    expect(volume.value).toBe('60');
    volume.value = '25';
    volume.dispatchEvent(new Event('input'));
    button(menu, '#settings-mute').click();

    button(menu, '[data-category="graphics"]').click();
    button(menu, '[data-setting="quality"] [data-value="high"]').click();

    button(menu, '[data-settings-action="apply"]').click();
    expect(opts.settings.onApply).toHaveBeenCalledOnce();
    const applied = opts.settings.read();
    expect(applied.audio.volume).toBeCloseTo(0.25);
    expect(applied.audio.muted).toBe(true);
    expect(applied.graphics.quality).toBe('high');

    // Switch language to Spanish and verify live title screen translation.
    button(menu, '[data-category="general"]').click();
    button(menu, '[data-setting="language"] [data-value="es"]').click();
    button(menu, '[data-settings-action="apply"]').click();
    expect(button(menu, '[data-action="start"]').textContent).toBe('Iniciar patrulla');
    expect(button(menu, '[data-action="missions"]').textContent).toBe('Misiones');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.openPanel).toBeNull();
    expect(menu.settingsPanel.isOpen).toBe(false);

    button(menu, '[data-action="credits"]').click();
    const credits = menu.element.querySelector('[data-panel="credits"]')!.textContent ?? '';
    expect(credits).toContain('Gabriel Borrás Serra');
    expect(credits).toContain('Legionnaire');
    expect(credits).toContain('Scott Buckley');
    expect(credits).toContain('CC-BY 4.0');
    button(menu, '[data-panel="credits"] [data-action="back"]').click();
    expect(menu.openPanel).toBeNull();
    expect(opts.onDepart).not.toHaveBeenCalled();
  });

  it('moves focus through the menu with the arrow keys', () => {
    menu = new MainMenu(document.body, options({ skipGate: true }));
    vi.advanceTimersByTime(TITLE_TIMING.revealS * 1000);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(document.activeElement).toBe(button(menu, '[data-action="missions"]'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    expect(document.activeElement).toBe(button(menu, '[data-action="credits"]'));
  });

  it('drops pending timers on dispose', () => {
    const opts = options({ skipGate: true });
    menu = new MainMenu(document.body, opts);
    vi.advanceTimersByTime(TITLE_TIMING.revealS * 1000);
    button(menu, '[data-action="start"]').click();
    menu.dispose();
    vi.advanceTimersByTime(TITLE_TIMING.departS * 1000);
    expect(opts.onStart).not.toHaveBeenCalled();
    expect(document.querySelector('.title-screen')).toBeNull();
  });
});

describe('title fallback backdrop', () => {
  it.each([
    [390, 844],
    [1280, 720],
    [2560, 1080],
  ])('keeps the moon within the lens and clear of the title at %s by %s', (w, h) => {
    const lens = moonPlacement(w, h, 'periscope');
    const hero = moonPlacement(w, h, 'submarine');
    expect(Math.hypot(lens.x - w / 2, lens.y - h / 2) + lens.radius).toBeLessThan(
      Math.min(w, h) * 0.43,
    );
    expect(hero.x - hero.radius).toBeGreaterThan(w * 0.57);
    expect(hero.y + hero.radius).toBeLessThan(h * 0.4);
    expect(lens.radius).toBeGreaterThan(hero.radius);
  });

  it('computes deterministic hashes and organic wave swell', () => {
    expect(hash01(42)).toBe(hash01(42));
    expect(hash01(1)).not.toBe(hash01(2));
    for (let i = 0; i < 200; i++) {
      const h = hash01(i);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(1);
    }
    expect(swell(1, 0.3, 7)).toBe(swell(1, 0.3, 7));
    expect(swell(1, 0.3, 7)).not.toBe(swell(1, 0.3, 9));
  });
});
