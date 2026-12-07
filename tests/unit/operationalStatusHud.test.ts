// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_KEY_BINDINGS } from '../../src/core/input/keyBindings.ts';
import { createDepthTestScenario } from '../../src/gameplay/depthTestScenario.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { setLocale } from '../../src/i18n/index.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { DEFAULT_DEPTH_GAUGE_ZONES } from '../../src/ui/instruments.ts';
import { splitLabelValue, SubmarineStatusHud } from '../../src/ui/submarineStatusHud.ts';
import { TimeToolbar } from '../../src/ui/timeToolbar.ts';

afterEach(() => {
  setLocale('en');
  document.body.innerHTML = '';
});

function createStatusHud(options?: {
  onTogglePeriscope?: () => void;
  onToggleTorpedoDoor?: () => void;
  totalTorpedoes?: number;
  totalSternTorpedoes?: number;
}) {
  const ac = new AbortController();
  const hud = new SubmarineStatusHud({
    config: DEFAULT_SUBMARINE_CONFIG,
    zones: DEFAULT_DEPTH_GAUGE_ZONES,
    totalTorpedoes: options?.totalTorpedoes ?? 6,
    totalSternTorpedoes: options?.totalSternTorpedoes ?? 1,
    bindings: DEFAULT_KEY_BINDINGS,
    onTogglePeriscope: options?.onTogglePeriscope ?? (() => {}),
    onToggleTorpedoDoor: options?.onToggleTorpedoDoor ?? (() => {}),
    signal: ac.signal,
  });
  document.body.append(hud.element);
  return { hud, ac };
}

describe('SubmarineStatusHud', () => {
  it('splits localized label/value strings cleanly', () => {
    expect(splitLabelValue('Periscope · down')).toEqual(['Periscope', 'down']);
    expect(splitLabelValue('Compuertas · bloqueadas')).toEqual(['Compuertas', 'bloqueadas']);
    expect(splitLabelValue('Plain')).toEqual(['Plain', '']);
  });

  it('renders separate seabed depth and UKC values, hull bar, and escalates structural damage/warnings', () => {
    const { hud, ac } = createStatusHud();
    const scenario = createDepthTestScenario({
      seabedPreset: 'shallow',
      seabedDepthM: 50,
      reliefScale: 0,
      startingDepthM: 40,
      initialHullIntegrity: 0.65,
    });
    const sim = new Simulation(
      scenario.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      scenario.initialShips,
      scenario.bathymetry ? { bathymetry: scenario.bathymetry } : undefined,
    );
    sim.step(1 / 30);
    hud.update(sim.snapshot);

    expect(hud.element.querySelector('[data-hud="hull-integrity"]')?.textContent).toBe('65%');
    expect(hud.element.querySelector<HTMLElement>('.hull-block')?.dataset['tone']).toBe('warn');
    expect(
      hud.element
        .querySelector<HTMLElement>('.hull-bar .status-bar-fill')
        ?.style.getPropertyValue('--fill'),
    ).toBe('65%');
    expect(hud.element.querySelector('[data-hud="seabed-depth"]')?.textContent).toBe('50m');
    expect(hud.element.querySelector('[data-hud="under-keel-clearance"]')?.textContent).toBe('10m');
    expect(
      hud.element.querySelector<HTMLElement>('[data-hud="seabed-sounding"]')?.dataset['tone'],
    ).toBe('warn');
    expect(
      hud.element.querySelector<HTMLElement>('[data-hud-module="structural"]')?.dataset['tone'],
    ).toBe('warn');

    // Severe damage (<= 45% hull) escalates to alert tone.
    const severe = createDepthTestScenario({
      seabedPreset: 'deep',
      seabedDepthM: 300,
      reliefScale: 0,
      startingDepthM: 80,
      initialHullIntegrity: 0.4,
    });
    const simSevere = new Simulation(
      severe.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      severe.initialShips,
      severe.bathymetry ? { bathymetry: severe.bathymetry } : undefined,
    );
    simSevere.step(1 / 30);
    hud.update(simSevere.snapshot);

    expect(hud.element.querySelector('[data-hud="hull-integrity"]')?.textContent).toBe('40%');
    expect(hud.element.querySelector<HTMLElement>('.hull-block')?.dataset['tone']).toBe('alert');
    expect(
      hud.element.querySelector<HTMLElement>('[data-hud-module="structural"]')?.dataset['tone'],
    ).toBe('alert');
    ac.abort();
  });

  it('distinguishes diesel and electric propulsion, binds ballast bar and signed trim', () => {
    const { hud, ac } = createStatusHud();
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );

    // Stopped on surface
    hud.update(sim.snapshot);
    const driveRow = hud.element.querySelector<HTMLElement>('[data-hud="propulsion"]')!;
    expect(driveRow.dataset['mode']).toBe('stopped');
    expect(driveRow.querySelector('output')?.textContent).toBe('Stopped');

    // Moving on surface -> diesel
    sim.step(1 / 30, [{ type: 'setSpeed', speedMps: 4 }]);
    for (let i = 0; i < 60; i++) sim.step(1 / 30);
    hud.update(sim.snapshot);
    expect(driveRow.dataset['mode']).toBe('diesel');
    expect(driveRow.querySelector('output')?.textContent).toBe('Diesels');

    // Diving / submerged -> electric motors, flooded ballast bar & signed trim
    sim.step(1 / 30, [{ type: 'setDepth', depthM: 25, emergency: true }]);
    for (let i = 0; i < 120; i++) sim.step(1 / 30);
    hud.update(sim.snapshot);
    expect(driveRow.dataset['mode']).toBe('electric');
    expect(driveRow.querySelector('output')?.textContent).toBe('E-motors');

    const ballastOut = hud.element.querySelector<HTMLElement>('[data-hud="ballast"] output')!;
    const ballastPct = Number.parseInt(ballastOut.textContent ?? '0', 10);
    expect(ballastPct).toBeGreaterThan(20);
    expect(
      hud.element
        .querySelector<HTMLElement>('.ballast-bar .status-bar-fill')
        ?.style.getPropertyValue('--fill'),
    ).toBe(`${ballastPct}%`);

    const trimText = hud.element.querySelector('[data-hud="trim"] output')?.textContent ?? '';
    expect(trimText).toMatch(/^[+-]?\d+\.\d°$/);
    ac.abort();
  });

  it('displays lock icon, disabled state and localized tooltip when torpedo doors are depth-locked', () => {
    const onTogglePeriscope = vi.fn<() => void>();
    const onToggleTorpedoDoor = vi.fn<() => void>();
    const { hud, ac } = createStatusHud({ onTogglePeriscope, onToggleTorpedoDoor });

    const deepScenario = createDepthTestScenario({
      seabedPreset: 'deep',
      seabedDepthM: 300,
      reliefScale: 0,
      startingDepthM: 25,
      initialHullIntegrity: 1,
    });
    const sim = new Simulation(
      deepScenario.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      deepScenario.initialShips,
      deepScenario.bathymetry ? { bathymetry: deepScenario.bathymetry } : undefined,
    );
    sim.step(1 / 30);
    hud.update(sim.snapshot);

    const doorBtn = hud.element.querySelector<HTMLButtonElement>('[data-hud="torpedo-door"]')!;
    const lockIcon = doorBtn.querySelector<SVGSVGElement>('.equip-lock-icon')!;
    expect(doorBtn.disabled).toBe(true);
    expect(doorBtn.dataset['locked']).toBe('true');
    expect(doorBtn.textContent).toBe('Tube doors · locked');
    expect(lockIcon.style.display).not.toBe('none');
    expect(doorBtn.dataset['tip']).toContain('20 meters');
    expect(doorBtn.dataset['tip']).not.toContain('[G]');

    // Periscope button remains interactive and dispatches toggle callback.
    const scopeBtn = hud.element.querySelector<HTMLButtonElement>('[data-hud="periscope"]')!;
    scopeBtn.click();
    expect(onTogglePeriscope).toHaveBeenCalledOnce();
    ac.abort();
  });

  it('renders four individual bow tube indicators (T I-T IV), reload countdown and finite reserve counter', () => {
    const { hud, ac } = createStatusHud({ totalTorpedoes: 12, totalSternTorpedoes: 1 });
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );
    hud.update(sim.snapshot);

    const tubeStates = () =>
      [1, 2, 3, 4].map(
        (n) =>
          hud.element.querySelector<HTMLElement>(`[data-hud="torpedo-tube-${n}"]`)?.dataset[
            'state'
          ],
      );
    const tubeLabels = () =>
      [1, 2, 3, 4].map(
        (n) =>
          hud.element.querySelector(`[data-hud="torpedo-tube-${n}"] .tube-badge-label`)
            ?.textContent,
      );

    expect(tubeLabels()).toEqual(['T I', 'T II', 'T III', 'T IV']);
    expect(tubeStates()).toEqual(['ready', 'ready', 'ready', 'ready']);
    expect(hud.element.querySelector('[data-hud="torpedo-reserve-count"]')?.textContent).toBe('8');

    // Open doors and launch Tube I -> transitions to firing, then reloading with countdown & reserve 7.
    sim.step(1 / 30, [{ type: 'toggleTorpedoDoor' }]);
    for (let i = 0; i < 120; i++) sim.step(1 / 30);
    sim.step(1 / 30, [{ type: 'launchTorpedo' }]);
    hud.update(sim.snapshot);
    expect(tubeStates()).toEqual(['firing', 'ready', 'ready', 'ready']);
    expect(hud.element.querySelector('[data-hud="torpedo-reserve-count"]')?.textContent).toBe('8');

    // Advance 1.1 s -> Tube I enters RELOADING (amber with countdown), reserve drops to 7.
    for (let i = 0; i < 33; i++) sim.step(1 / 30);
    hud.update(sim.snapshot);
    expect(tubeStates()).toEqual(['reloading', 'ready', 'ready', 'ready']);
    expect(hud.element.querySelector('[data-hud="torpedo-reserve-count"]')?.textContent).toBe('7');
    const tube1Timer = hud.element.querySelector<HTMLOutputElement>(
      '[data-hud="torpedo-tube-1"] .tube-badge-timer',
    )!;
    expect(tube1Timer.hidden).toBe(false);
    expect(tube1Timer.textContent).toMatch(/^\d+s$/);

    // Fire Tube II while Tube I reloads -> Tube II finishes firing and waits EMPTY.
    for (let i = 0; i < 36; i++) sim.step(1 / 30);
    sim.step(1 / 30, [{ type: 'launchTorpedo' }]);
    for (let i = 0; i < 33; i++) sim.step(1 / 30);
    hud.update(sim.snapshot);
    expect(tubeStates()).toEqual(['reloading', 'empty', 'ready', 'ready']);

    // Disable torpedoTubes subsystem -> all 4 badges reflect disabled (red) state.
    sim.step(1 / 30, [
      { type: 'debugSubmarineDamage', action: 'subsystem', subsystem: 'torpedoTubes', delta: 0.95 },
    ]);
    hud.update(sim.snapshot);
    expect(tubeStates()).toEqual(['disabled', 'disabled', 'disabled', 'disabled']);
    ac.abort();
  });

  it('supports Spanish, English and Catalan localization', () => {
    for (const [locale, expectedTitle] of [
      ['es', 'Casco y fondo'],
      ['en', 'Hull & seabed'],
      ['ca', 'Buc i fons'],
    ] as const) {
      setLocale(locale);
      const { hud, ac } = createStatusHud();
      expect(
        hud.element.querySelector('[data-hud-module="structural"] .status-module-title')
          ?.textContent,
      ).toBe(expectedTitle);
      ac.abort();
      hud.element.remove();
    }
  });
});

describe('TimeToolbar', () => {
  it('renders independent pause, compression multiplier, step limits and elapsed clock', () => {
    const ac = new AbortController();
    const onTogglePause = vi.fn<() => void>();
    const onStepTimeScale = vi.fn<(dir: 1 | -1) => void>();
    setLocale('es');

    const toolbar = new TimeToolbar({
      bindings: DEFAULT_KEY_BINDINGS,
      onTogglePause,
      onStepTimeScale,
      signal: ac.signal,
    });
    document.body.append(toolbar.element);

    toolbar.setLimits(false, true);
    toolbar.update(false, 1, 277);

    const pauseBtn = toolbar.element.querySelector<HTMLButtonElement>(
      '[data-time-action="pause"]',
    )!;
    const slowerBtn = toolbar.element.querySelector<HTMLButtonElement>(
      '[data-time-action="slower"]',
    )!;
    const fasterBtn = toolbar.element.querySelector<HTMLButtonElement>(
      '[data-time-action="faster"]',
    )!;

    expect(toolbar.element.querySelector('.time-toolbar-title')?.textContent).toBe(
      'Tiempo de simulación',
    );
    expect(toolbar.element.querySelector('.time-toolbar-state')?.textContent).toBe('En curso');
    expect(toolbar.element.querySelector('[data-hud="time-scale"]')?.textContent).toBe('×1');
    expect(toolbar.element.querySelector('[data-hud="clock"]')?.textContent).toBe('00:04:37');
    expect(slowerBtn.disabled).toBe(true);
    expect(fasterBtn.disabled).toBe(false);

    pauseBtn.click();
    fasterBtn.click();
    expect(onTogglePause).toHaveBeenCalledOnce();
    expect(onStepTimeScale).toHaveBeenCalledExactlyOnceWith(1);

    toolbar.setLimits(true, false);
    toolbar.update(true, 64, 3661);
    expect(toolbar.element.dataset['paused']).toBe('true');
    expect(toolbar.element.dataset['compressed']).toBe('true');
    expect(pauseBtn.getAttribute('aria-pressed')).toBe('true');
    expect(toolbar.element.querySelector('.time-toolbar-state')?.textContent).toBe('En pausa');
    expect(toolbar.element.querySelector('[data-hud="time-scale"]')?.textContent).toBe('×64');
    expect(toolbar.element.querySelector('[data-hud="clock"]')?.textContent).toBe('01:01:01');
    expect(slowerBtn.disabled).toBe(false);
    expect(fasterBtn.disabled).toBe(true);

    slowerBtn.click();
    expect(onStepTimeScale).toHaveBeenLastCalledWith(-1);
    ac.abort();
  });

  it('stops pointer and wheel events from propagating to 3D camera handlers', () => {
    const ac = new AbortController();
    const parent = document.createElement('div');
    const onPointerDown = vi.fn<() => void>();
    const onWheel = vi.fn<() => void>();
    parent.addEventListener('pointerdown', onPointerDown);
    parent.addEventListener('wheel', onWheel);

    const toolbar = new TimeToolbar({
      bindings: DEFAULT_KEY_BINDINGS,
      onTogglePause: () => {},
      onStepTimeScale: () => {},
      signal: ac.signal,
    });
    parent.append(toolbar.element);
    document.body.append(parent);

    toolbar.element
      .querySelector<HTMLButtonElement>('[data-time-action="pause"]')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true }));
    toolbar.element.dispatchEvent(new Event('wheel', { bubbles: true }));

    expect(onPointerDown).not.toHaveBeenCalled();
    expect(onWheel).not.toHaveBeenCalled();
    ac.abort();
  });
});
