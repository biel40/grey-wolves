// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphicsQuality, LightingPreset } from '../../src/core/visualSettings.ts';
import { MainMenu, TITLE_TIMING, type MainMenuOptions } from '../../src/ui/mainMenu.ts';
import { hash01, swell } from '../../src/ui/titleBackdrop.ts';

function options(overrides: Partial<MainMenuOptions> = {}) {
  return {
    audio: {
      volume: 0.6,
      muted: false,
      onVolumeChange: vi.fn<(volume: number) => void>(),
      onMutedChange: vi.fn<(muted: boolean) => void>(),
    },
    quality: 'medium',
    lighting: 'day',
    onQualityChange: vi.fn<(quality: GraphicsQuality) => void>(),
    onLightingChange: vi.fn<(lighting: LightingPreset) => void>(),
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
  });

  afterEach(() => {
    menu?.dispose();
    menu = undefined;
    vi.useRealTimers();
  });

  it('waits in PERISCOPE_IDLE until any key, hides the camera switch in transition, then reveals the menu', () => {
    const opts = options();
    menu = new MainMenu(document.body, opts);
    expect(menu.phase).toBe('gate');
    expect(menu.cinematicState).toBe('PERISCOPE_IDLE');
    expect(menu.element.dataset['cinematic']).toBe('periscope');
    expect(menu.element.querySelector('.title-iris .title-reticle')).not.toBeNull();
    expect(menu.element.querySelector('.title-iris .title-iris-shutter')).not.toBeNull();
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
    expect(menu.element.dataset['cinematic']).toBe('transition');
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

    // The menu ignores clicks until the reveal completes.
    button(menu, '[data-action="start"]').click();
    expect(opts.onDepart).not.toHaveBeenCalled();
    vi.advanceTimersByTime(revealMs - transitionMs);
    expect(menu.cinematicState).toBe('MAIN_MENU_IDLE');
    expect(menu.element.dataset['cinematic']).toBe('idle');
    expect(opts.onRevealComplete).toHaveBeenCalledOnce();
    expect(menu.element.hasAttribute('data-ready')).toBe(true);
    expect(document.activeElement).toBe(button(menu, '[data-action="start"]'));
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
    expect(menu.element.hasAttribute('data-ready')).toBe(true);
  });

  it('renders only the clean title and three functional entries with zero decorative clutter', () => {
    menu = new MainMenu(document.body, options({ skipGate: true, use3DBackdrop: true }));
    expect(menu.element.dataset['backdrop']).toBe('3d');

    const words = [...menu.element.querySelectorAll('.title-logo-word')].map(
      (el) => el.textContent,
    );
    expect(words).toEqual(['Grey', 'Wolves']);

    const navLabels = [...menu.element.querySelectorAll('.title-item')].map((el) =>
      el.textContent?.trim(),
    );
    expect(navLabels).toEqual(['Begin patrol', 'Options', 'Credits']);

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
    vi.advanceTimersByTime(TITLE_TIMING.liftS * 1000);
    expect(document.body.contains(menu.element)).toBe(false);
  });

  it('opens options and credits, sends setting changes and closes with Escape', () => {
    const opts = options({ skipGate: true });
    menu = new MainMenu(document.body, opts);
    vi.advanceTimersByTime(TITLE_TIMING.revealS * 1000);

    button(menu, '[data-action="options"]').click();
    expect(menu.openPanel).toBe('options');
    const volume = menu.element.querySelector<HTMLInputElement>('#title-volume')!;
    expect(volume.value).toBe('60');
    volume.value = '25';
    volume.dispatchEvent(new Event('input'));
    expect(opts.audio.onVolumeChange).toHaveBeenCalledWith(0.25);
    button(menu, '[data-title="mute"]').click();
    expect(opts.audio.onMutedChange).toHaveBeenCalledWith(true);
    button(menu, '[data-title="quality"] [data-value="high"]').click();
    expect(opts.onQualityChange).toHaveBeenCalledWith('high');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.openPanel).toBeNull();

    button(menu, '[data-action="credits"]').click();
    const credits = menu.element.querySelector('[data-panel="credits"]')!.textContent ?? '';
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
    expect(document.activeElement).toBe(button(menu, '[data-action="options"]'));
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
