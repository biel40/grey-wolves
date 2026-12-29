// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freeRoamKeyHints } from '../../src/app/controls.ts';
import { DEFAULT_KEY_BINDINGS } from '../../src/core/input/keyBindings.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { setLocale } from '../../src/i18n/index.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { CameraControlsBar } from '../../src/ui/cameraControls.ts';
import { ShortcutHintsBar } from '../../src/ui/shortcutHints.ts';
import { StationNav } from '../../src/ui/stationNav.ts';
import type { StationId } from '../../src/ui/stations.ts';
import { UiPreferenceStore } from '../../src/ui/uiPreferences.ts';

afterEach(() => {
  setLocale('en');
  document.body.innerHTML = '';
});

describe('StationNav', () => {
  it('renders readable short names, upper-right shortcuts, active state, disabled bridge and tooltips', () => {
    const ac = new AbortController();
    const onSelect = vi.fn<(id: StationId) => void>();
    setLocale('es');

    const nav = new StationNav({
      bindings: DEFAULT_KEY_BINDINGS,
      onSelect,
      signal: ac.signal,
    });
    document.body.append(nav.element);

    const buttons = [...nav.element.querySelectorAll<HTMLButtonElement>('.station-button')];
    expect(buttons).toHaveLength(12);
    expect(buttons[3]!.dataset['station']).toBe('flak');
    expect(buttons[3]!.querySelector('.station-key')?.textContent).toBe('F');
    expect(buttons[0]!.querySelector('.station-name')?.textContent).toBe('Mando');
    expect(buttons[0]!.querySelector('.station-key')?.textContent).toBe('F2');
    expect(buttons[2]!.dataset['station']).toBe('deckGun');
    expect(buttons[2]!.querySelector('.station-name')?.textContent).toBe('Cañón');
    expect(buttons[2]!.querySelector('.station-key')?.textContent).toBe('F10');
    expect(buttons[9]!.dataset['station']).toBe('damage');
    expect(buttons[9]!.querySelector('.station-key')).toBeNull();
    expect(buttons[11]!.querySelector('.station-name')?.textContent).toBe('Exterior');
    expect(buttons[11]!.dataset['tip']).toContain('Cámara libre');
    expect(buttons[11]!.dataset['tip']).toContain('[C]');

    nav.setActive('external');
    expect(buttons[11]!.getAttribute('aria-current')).toBe('true');
    expect(buttons[0]!.getAttribute('aria-current')).toBe('false');

    buttons[5]!.click();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('chart');

    // Syncing availability disables the bridge while submerged and updates its tooltip.
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );
    sim.step(1 / 30, [{ type: 'setDepth', depthM: 20 }]);
    nav.syncAvailability(sim.snapshot);
    const bridge = nav.element.querySelector<HTMLButtonElement>('[data-station="bridge"]')!;
    expect(bridge.disabled).toBe(true);
    expect(buttons[3]!.disabled).toBe(true);
    expect(bridge.dataset['tip']).toContain('Puente');

    ac.abort();
  });

  it('stops pointer and wheel events from propagating to parent camera handlers', () => {
    const ac = new AbortController();
    const parent = document.createElement('div');
    const onPointerDown = vi.fn<() => void>();
    const onWheel = vi.fn<() => void>();
    parent.addEventListener('pointerdown', onPointerDown);
    parent.addEventListener('wheel', onWheel);

    const nav = new StationNav({
      bindings: DEFAULT_KEY_BINDINGS,
      onSelect: () => {},
      signal: ac.signal,
    });
    parent.append(nav.element);
    document.body.append(parent);

    nav.element
      .querySelector<HTMLButtonElement>('[data-station="command"]')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    nav.element.dispatchEvent(new Event('wheel', { bubbles: true }));

    expect(onPointerDown).not.toHaveBeenCalled();
    expect(onWheel).not.toHaveBeenCalled();
    ac.abort();
  });
});

describe('CameraControlsBar', () => {
  it('shows only in freeRoam mode with mode label, speed and actions', () => {
    const ac = new AbortController();
    const onCinematic = vi.fn<() => void>();
    const onExitFreeRoam = vi.fn<() => void>();

    const bar = new CameraControlsBar({
      bindings: DEFAULT_KEY_BINDINGS,
      onCinematic,
      onExitFreeRoam,
      signal: ac.signal,
    });
    document.body.append(bar.element);

    expect(bar.element.hidden).toBe(true);
    expect(bar.update('orbit', 'External · orbit', 0)).toBe(false);
    expect(bar.element.hidden).toBe(true);

    expect(bar.update('freeRoam', 'Free Roam', 25.4)).toBe(true);
    expect(bar.element.hidden).toBe(false);
    expect(bar.element.querySelector('[data-camera-mode="value"]')?.textContent).toBe('Free Roam');
    expect(bar.element.querySelector('[data-camera-mode="speed"]')?.textContent).toBe('25 m/s');

    bar.element.querySelector<HTMLButtonElement>('[data-camera-action="cinematic"]')!.click();
    bar.element.querySelector<HTMLButtonElement>('[data-camera-action="exit"]')!.click();
    expect(onCinematic).toHaveBeenCalledOnce();
    expect(onExitFreeRoam).toHaveBeenCalledOnce();

    expect(bar.update('chase', 'External · chase', 0)).toBe(true);
    expect(bar.element.hidden).toBe(true);
    ac.abort();
  });
});

describe('ShortcutHintsBar', () => {
  it('renders compact keycaps without duplicating camera toolbar actions and obeys showHints', () => {
    const ac = new AbortController();
    const prefs = new UiPreferenceStore(null);
    const onVisibilityChange = vi.fn<() => void>();

    const hints = new ShortcutHintsBar({
      prefs,
      signal: ac.signal,
      onVisibilityChange,
    });
    document.body.append(hints.element);

    const items = freeRoamKeyHints(DEFAULT_KEY_BINDINGS);
    expect(items.map(([k]) => k)).toEqual(['WASD', 'Q/E', 'Mouse', 'Shift/Ctrl']);
    hints.setHints(items);

    expect(hints.element.hidden).toBe(false);
    expect(hints.element.querySelectorAll('kbd.hud-kbd')).toHaveLength(4);
    expect(hints.element.textContent).not.toContain('Cinematic');
    expect(hints.element.textContent).not.toContain('Exit');

    prefs.update({ showHints: false });
    expect(hints.element.hidden).toBe(true);
    expect(onVisibilityChange).toHaveBeenCalledOnce();

    prefs.update({ showHints: true });
    expect(hints.element.hidden).toBe(false);
    expect(onVisibilityChange).toHaveBeenCalledTimes(2);
    ac.abort();
  });
});
