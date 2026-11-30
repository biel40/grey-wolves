import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { createDepthTestScenario } from '../gameplay/depthTestScenario.ts';
import type { Scenario } from '../gameplay/trainingScenario.ts';
import {
  BATHYMETRY_PRESET_IDS,
  BATHYMETRY_PRESETS,
  isBathymetryPresetId,
  type BathymetryConfig,
  type BathymetryPresetId,
} from '../simulation/bathymetry.ts';

export interface DepthTestPanelOptions {
  readonly initialBathymetry: BathymetryConfig;
  readonly initialDepthM: number;
  readonly initialHullIntegrity: number;
  readonly onApply: (scenario: Scenario) => void;
}

/**
 * Development-only floating control panel (`?depthtest`) to test procedural seabed contact,
 * progressive hydrostatic pressure damage and submarine implosion without altering production UI.
 */
export class DepthTestPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();

  constructor(container: HTMLElement, options: DepthTestPanelOptions, onFocusBack: () => void) {
    const panel = document.createElement('aside');
    panel.className = 'hud-plate';
    panel.dataset['testid'] = 'depth-test-panel';
    panel.dataset['interactive'] = '';
    panel.style.cssText =
      'position:fixed;top:4.5rem;right:0.75rem;z-index:45;width:16.5rem;padding:0.7rem 0.8rem;display:grid;gap:0.45rem;font:500 0.76rem/1.3 var(--font-instrument);color:var(--text);pointer-events:auto;';

    const title = document.createElement('div');
    title.className = 'engraved';
    title.textContent = 'DEV · Depth & Seabed Test';
    panel.append(title);

    // Preset selector
    const presetSelect = document.createElement('select');
    presetSelect.style.cssText =
      'width:100%;background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.2rem;';
    for (const id of BATHYMETRY_PRESET_IDS) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = BATHYMETRY_PRESETS[id].label;
      if (id === options.initialBathymetry.preset) opt.selected = true;
      presetSelect.append(opt);
    }
    panel.append(field('Bathymetry preset', presetSelect));

    // Seabed depth override
    const seabedInput = document.createElement('input');
    seabedInput.type = 'number';
    seabedInput.min = '20';
    seabedInput.max = '1000';
    seabedInput.step = '5';
    seabedInput.placeholder = 'Preset default';
    if (options.initialBathymetry.overrideDepthM !== undefined) {
      seabedInput.value = String(Math.round(options.initialBathymetry.overrideDepthM));
    }
    seabedInput.style.cssText =
      'width:100%;background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.2rem;';
    panel.append(field('Seabed depth override (m)', seabedInput));

    // Starting depth
    const depthInput = document.createElement('input');
    depthInput.type = 'number';
    depthInput.min = '5';
    depthInput.max = '250';
    depthInput.step = '5';
    depthInput.value = String(Math.round(options.initialDepthM));
    depthInput.style.cssText =
      'width:100%;background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.2rem;';
    panel.append(field('Starting sub depth (m)', depthInput));

    // Initial hull integrity
    const hullInput = document.createElement('input');
    hullInput.type = 'number';
    hullInput.min = '10';
    hullInput.max = '100';
    hullInput.step = '5';
    hullInput.value = String(Math.round(options.initialHullIntegrity * 100));
    hullInput.style.cssText =
      'width:100%;background:#1e2321;color:var(--text);border:1px solid #0a0c0b;padding:0.2rem;';
    panel.append(field('Initial hull integrity (%)', hullInput));

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'mech';
    applyBtn.textContent = 'Apply & Restart';
    this.#bag.listen(applyBtn, 'click', () => {
      const preset: BathymetryPresetId = isBathymetryPresetId(presetSelect.value)
        ? presetSelect.value
        : 'continentalShelf';
      const seabedVal = Number(seabedInput.value);
      const depthVal = Number(depthInput.value);
      const hullVal = Number(hullInput.value);
      options.onApply(
        createDepthTestScenario({
          seabedPreset: preset,
          ...(seabedInput.value.trim() !== '' && Number.isFinite(seabedVal)
            ? { seabedDepthM: seabedVal }
            : {}),
          ...(Number.isFinite(depthVal) ? { startingDepthM: depthVal } : {}),
          ...(Number.isFinite(hullVal) ? { initialHullIntegrity: hullVal / 100 } : {}),
        }),
      );
      onFocusBack();
    });
    panel.append(applyBtn);

    // Quick test buttons
    const quickRow = document.createElement('div');
    quickRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.3rem;';
    const quick = (label: string, scenario: () => Scenario): void => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mech';
      btn.style.fontSize = '0.68rem';
      btn.textContent = label;
      this.#bag.listen(btn, 'click', () => {
        options.onApply(scenario());
        onFocusBack();
      });
      quickRow.append(btn);
    };
    quick('Seabed 45m', () =>
      createDepthTestScenario({
        seabedPreset: 'shallow',
        seabedDepthM: 45,
        startingDepthM: 32,
        initialHullIntegrity: 1,
      }),
    );
    quick('Overdepth 170m', () =>
      createDepthTestScenario({
        seabedPreset: 'deep',
        startingDepthM: 170,
        initialHullIntegrity: 1,
      }),
    );
    quick('Damaged 55%', () =>
      createDepthTestScenario({
        seabedPreset: 'deep',
        startingDepthM: 105,
        initialHullIntegrity: 0.55,
      }),
    );
    quick('Crush 198m', () =>
      createDepthTestScenario({
        seabedPreset: 'deep',
        startingDepthM: 198,
        initialHullIntegrity: 0.95,
      }),
    );
    panel.append(quickRow);

    container.append(panel);
    this.element = panel;
    this.#bag.add(() => panel.remove());
  }

  dispose(): void {
    this.#bag.dispose();
  }
}

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement('label');
  wrap.style.cssText = 'display:grid;gap:0.18rem;font-size:0.7rem;';
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(span, control);
  return wrap;
}
