// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PauseMenu } from '../../src/ui/pauseMenu.ts';

const scenario = {
  scenarioTitle: 'North Atlantic',
  scenarioSummary: 'Training patrol',
  controls: [],
  onClose: () => {},
};

describe('pause menu audio settings', () => {
  let menu: PauseMenu | undefined;

  afterEach(() => {
    menu?.dispose();
    menu = undefined;
  });

  it('shows saved values and sends changes without closing the pause menu', () => {
    const onVolumeChange = vi.fn<(volume: number) => void>();
    const onMutedChange = vi.fn<(muted: boolean) => void>();
    menu = new PauseMenu(document.body, {
      ...scenario,
      audioSettings: { volume: 0.68, muted: true, onVolumeChange, onMutedChange },
    });
    menu.open();

    const volume = menu.element.querySelector<HTMLInputElement>('#master-volume');
    const mute = menu.element.querySelector<HTMLButtonElement>('button[data-menu="mute"]');
    if (!volume || !mute) throw new Error('Audio controls are missing');

    expect(menu.element.querySelector('label[for="master-volume"]')?.textContent).toBe(
      'Master volume',
    );
    expect(volume.value).toBe('68');
    expect(volume.getAttribute('aria-valuetext')).toBe('68%');
    expect(menu.element.querySelector('[data-menu="volume-value"]')?.textContent).toBe('68%');
    expect(mute.getAttribute('aria-pressed')).toBe('true');

    volume.value = '25';
    volume.dispatchEvent(new Event('input'));
    mute.click();

    expect(onVolumeChange).toHaveBeenCalledExactlyOnceWith(0.25);
    expect(onMutedChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(volume.getAttribute('aria-valuetext')).toBe('25%');
    expect(menu.element.querySelector('[data-menu="volume-value"]')?.textContent).toBe('25%');
    expect(mute.getAttribute('aria-pressed')).toBe('false');
    expect(menu.isOpen).toBe(true);

    menu.element.close();
    menu.open();
    expect(volume.value).toBe('25');
    expect(mute.getAttribute('aria-pressed')).toBe('false');
  });

  it('omits the audio section without an audio settings provider', () => {
    menu = new PauseMenu(document.body, scenario);
    expect(menu.element.querySelector('[data-menu="audio"]')).toBeNull();
  });
});
