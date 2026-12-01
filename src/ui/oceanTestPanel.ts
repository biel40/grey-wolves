import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  GRAPHICS_QUALITIES,
  LIGHTING_PRESETS,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';

export type OceanValidationView = 'above' | 'justBelow' | 'underClose' | 'underFar' | 'waterline';

export interface OceanTestOpticalState {
  readonly waterTurbidity: number;
  readonly sunRayIntensity: number;
  readonly causticsIntensity: number;
  readonly surfaceRefractionStrength: number;
  readonly particleDensity: number;
}

export interface OceanTestPanelControls {
  quality(): GraphicsQuality;
  setQuality(quality: GraphicsQuality): void;
  lighting(): LightingPreset;
  setLighting(preset: LightingPreset): void;
  opticalState(): OceanTestOpticalState;
  setOpticalState(next: Partial<OceanTestOpticalState>): void;
  triggerSinking(): void;
  hitShip(): void;
  resetShip(): void;
  setSinkingTimeScale(scale: number): void;
  inspectView(view: OceanValidationView): void;
  inspectDepth(depthM: number): void;
  telemetry(): string;
}

const VALIDATION_DEPTHS_M = [5, 15, 30, 50, 100, 150, 200] as const;

const VIEW_BUTTONS: ReadonlyArray<readonly [OceanValidationView, string]> = [
  ['above', '1. Above'],
  ['justBelow', '2. Just Below'],
  ['underClose', '3. Under Close'],
  ['underFar', '4. Under Far'],
  ['waterline', '5. Waterline'],
];

/**
 * Development-only floating validation panel (`?oceantest`, compiled out of production).
 * Provides reproducible inspection across depths (5–200 m), sinking cargo-ship viewpoints,
 * lighting presets, water quality tiers and live optical parameters.
 */
export class OceanTestPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();
  readonly #controls: OceanTestPanelControls;
  readonly #telemetry: HTMLElement;
  #elapsedS = 0;

  constructor(container: HTMLElement, controls: OceanTestPanelControls, onFocusBack: () => void) {
    this.#controls = controls;
    const panel = document.createElement('aside');
    panel.className = 'hud-plate';
    panel.dataset['testid'] = 'ocean-test-panel';
    panel.dataset['interactive'] = '';
    panel.style.cssText =
      'position:fixed;top:4.2rem;right:0.75rem;z-index:46;width:18.5rem;max-height:calc(100vh - 5.5rem);overflow-y:auto;padding:0.65rem 0.75rem;display:grid;gap:0.45rem;font:500 0.74rem/1.3 var(--font-instrument);color:var(--text);pointer-events:auto;';

    const header = document.createElement('div');
    header.className = 'engraved';
    header.textContent = 'DEV · Ocean & Underwater Optics';
    panel.append(header);

    // Lighting & Quality row
    const topRow = document.createElement('div');
    topRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.35rem;';

    const lightSel = createSelect(
      LIGHTING_PRESETS.map((id) => [id, id]),
      controls.lighting(),
    );
    lightSel.dataset['oceantest'] = 'lighting';
    this.#bag.listen(lightSel, 'change', () => {
      controls.setLighting(lightSel.value as LightingPreset);
      onFocusBack();
    });

    const qualSel = createSelect(
      GRAPHICS_QUALITIES.map((id) => [id, id]),
      controls.quality(),
    );
    qualSel.dataset['oceantest'] = 'quality';
    this.#bag.listen(qualSel, 'change', () => {
      controls.setQuality(qualSel.value as GraphicsQuality);
      onFocusBack();
    });

    topRow.append(field('Lighting', lightSel), field('Quality', qualSel));
    panel.append(topRow);

    // Cargo ship sinking controls
    const shipTitle = sectionLabel('Sinking Cargo Ship (SS Northwood)');
    panel.append(shipTitle);
    const shipRow = document.createElement('div');
    shipRow.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:0.25rem;';
    shipRow.append(
      this.#btn('Hit', 'hit', () => controls.hitShip(), onFocusBack),
      this.#btn('Sink', 'sink', () => controls.triggerSinking(), onFocusBack),
      this.#btn('Reset', 'reset', () => controls.resetShip(), onFocusBack),
    );
    panel.append(shipRow);

    const speedRow = document.createElement('div');
    speedRow.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:0.25rem;';
    for (const scale of [1, 4, 10]) {
      speedRow.append(
        this.#btn(
          `Sink ×${scale}`,
          `scale-${scale}`,
          () => controls.setSinkingTimeScale(scale),
          onFocusBack,
        ),
      );
    }
    panel.append(speedRow);

    // 5 comparison viewpoints
    panel.append(sectionLabel('Cargo Ship Comparison Views'));
    const viewGrid = document.createElement('div');
    viewGrid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.25rem;';
    for (const [id, label] of VIEW_BUTTONS) {
      viewGrid.append(this.#btn(label, `view-${id}`, () => controls.inspectView(id), onFocusBack));
    }
    panel.append(viewGrid);

    // 7 depth inspection presets (5..200 m)
    panel.append(sectionLabel('Depth Inspection (Sub + Camera)'));
    const depthGrid = document.createElement('div');
    depthGrid.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:0.25rem;';
    for (const d of VALIDATION_DEPTHS_M) {
      depthGrid.append(
        this.#btn(`${d} m`, `depth-${d}`, () => controls.inspectDepth(d), onFocusBack),
      );
    }
    panel.append(depthGrid);

    // Optical parameter sliders
    panel.append(sectionLabel('Optical Parameters'));
    const initial = controls.opticalState();
    panel.append(
      this.#slider('Turbidity', 'turbidity', 0.4, 2.2, 0.05, initial.waterTurbidity, (v) =>
        controls.setOpticalState({ waterTurbidity: v }),
      ),
      this.#slider('Sun Rays', 'sunrays', 0, 1.0, 0.05, initial.sunRayIntensity, (v) =>
        controls.setOpticalState({ sunRayIntensity: v }),
      ),
      this.#slider('Caustics', 'caustics', 0, 1.0, 0.05, initial.causticsIntensity, (v) =>
        controls.setOpticalState({ causticsIntensity: v }),
      ),
      this.#slider(
        'Refraction',
        'refraction',
        0,
        0.12,
        0.005,
        initial.surfaceRefractionStrength,
        (v) => controls.setOpticalState({ surfaceRefractionStrength: v }),
      ),
      this.#slider('Particles', 'particles', 0, 2.0, 0.1, initial.particleDensity, (v) =>
        controls.setOpticalState({ particleDensity: v }),
      ),
    );

    const tel = document.createElement('output');
    tel.dataset['oceantest'] = 'telemetry';
    tel.style.cssText =
      'display:block;padding:0.35rem 0.45rem;background:rgba(8,14,16,0.72);border:1px solid rgba(120,165,175,0.22);font:500 0.69rem/1.35 monospace;white-space:pre-line;';
    tel.textContent = controls.telemetry();
    panel.append(tel);
    this.#telemetry = tel;

    container.append(panel);
    this.element = panel;
  }

  update(dtS: number): void {
    this.#elapsedS += Math.max(0, dtS);
    if (this.#elapsedS < 0.2) return;
    this.#elapsedS = 0;
    this.#telemetry.textContent = this.#controls.telemetry();
  }

  dispose(): void {
    this.#bag.dispose();
    this.element.remove();
  }

  #btn(label: string, id: string, action: () => void, onFocusBack: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mech';
    btn.dataset['oceantest'] = id;
    btn.textContent = label;
    btn.style.cssText = 'padding:0.25rem 0.3rem;font-size:0.7rem;';
    this.#bag.listen(btn, 'click', () => {
      action();
      this.#telemetry.textContent = this.#controls.telemetry();
      onFocusBack();
    });
    return btn;
  }

  #slider(
    label: string,
    id: string,
    min: number,
    max: number,
    step: number,
    value: number,
    onChange: (value: number) => void,
  ): HTMLElement {
    const row = document.createElement('label');
    row.style.cssText =
      'display:grid;grid-template-columns:4.6rem 1fr 2.4rem;align-items:center;gap:0.3rem;';
    const name = document.createElement('span');
    name.textContent = label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.dataset['oceantest'] = id;
    const val = document.createElement('span');
    val.style.cssText = 'text-align:right;font-family:monospace;';
    val.textContent = value.toFixed(2);
    this.#bag.listen(input, 'input', () => {
      const next = Number(input.value);
      val.textContent = next.toFixed(2);
      onChange(next);
    });
    row.append(name, input, val);
    return row;
  }
}

function sectionLabel(text: string): HTMLElement {
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText =
    'margin-top:0.2rem;font-size:0.68rem;text-transform:uppercase;letter-spacing:0.06em;opacity:0.75;';
  return el;
}

function createSelect(
  entries: ReadonlyArray<readonly [string, string]>,
  selected: string,
): HTMLSelectElement {
  const sel = document.createElement('select');
  sel.style.cssText =
    'width:100%;background:#1b2324;color:var(--text);border:1px solid #0a0c0b;padding:0.2rem;font-size:0.72rem;';
  for (const [value, text] of entries) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    if (value === selected) opt.selected = true;
    sel.append(opt);
  }
  return sel;
}

function field(label: string, control: HTMLElement): HTMLElement {
  const wrap = document.createElement('label');
  wrap.style.cssText = 'display:grid;gap:0.12rem;font-size:0.68rem;';
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(span, control);
  return wrap;
}
