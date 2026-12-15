import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  GRAPHICS_QUALITIES,
  LIGHTING_PRESETS,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import { t } from '../i18n/index.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';
import './navalSandboxPanel.css';

export type SandboxDamage = 'gameplay' | 'intact' | 'damaged' | 'heavilyDamaged';
export type SandboxView = 'above' | 'closeup' | 'waterline' | 'below';

/** What the development naval VFX sandbox can do (cosmetic; gameplay is never touched). */
export interface NavalSandboxControls {
  readonly profiles: readonly { readonly id: string; readonly label: string }[];
  /** Sinking variants by id; the panel adds a "seeded" choice. */
  readonly variants: readonly string[];
  /** Inspectable effect layers that can be toggled on/off independently. */
  readonly layers: readonly string[];
  quality(): GraphicsQuality;
  setQuality(quality: GraphicsQuality): void;
  lighting?(): LightingPreset;
  setLighting?(preset: LightingPreset): void;
  setProfile(profile: string, variant: string | undefined): void;
  setDamage(damage: SandboxDamage): void;
  setTimeScale(scale: number): void;
  explode(): void;
  /** Hit with the hull opening above the waterline (interior visible from the surface). */
  explodeHigh(): void;
  /** Magnetic detonation under the keel (towering dome + underwater shockwave). */
  explodeUnderKeel?(): void;
  replay(): void;
  salvo(): void;
  isLayerEnabled(layer: string): boolean;
  setLayerEnabled(layer: string, enabled: boolean): void;
  reset(): void;
  inspect(view: SandboxView): void;
  /** One-line presentation state of the test vessel. */
  status(): string;
}

const VARIANT_LABELS: Readonly<Record<string, string>> = {
  bowFirst: 'Bow first',
  sternFirst: 'Stern first',
  horizontal: 'Even keel',
  capsize: 'Capsize',
};
const LAYER_LABELS: Readonly<Record<string, string>> = {
  plume: 'Plume',
  spray: 'Spray',
  mist: 'Mist',
  smoke: 'Smoke',
  fire: 'Fire',
  bubbles: 'Bubbles',
  debris: 'Debris',
  ocean: 'Ocean',
};
const TIME_SCALES = [1, 4, 10] as const;
const STATUS_INTERVAL_S = 0.25;

/**
 * Development-only naval VFX sandbox panel (loaded only in dev builds with `?navalfx`).
 * Selects a presentation profile and sinking variant for the test vessel, triggers and
 * replays cosmetic explosions, forces damage states, speeds sinking up, switches graphics
 * quality and jumps the camera above, at or below the waterline.
 */
export class NavalSandboxPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();
  readonly #controls: NavalSandboxControls;
  readonly #status: HTMLElement;
  readonly #profile: HTMLSelectElement;
  readonly #variant: HTMLSelectElement;
  readonly #onAction?: () => void;
  #elapsedS = 0;

  constructor(container: HTMLElement, controls: NavalSandboxControls, onAction?: () => void) {
    this.#controls = controls;
    if (onAction) this.#onAction = onAction;
    const profiles = controls.profiles
      .map((p) => `<option value="${p.id}">${p.label}</option>`)
      .join('');
    const variants = controls.variants
      .map((v) => `<option value="${v}">${VARIANT_LABELS[v] ?? v}</option>`)
      .join('');
    const qualities = GRAPHICS_QUALITIES.map(
      (q) => `<option value="${q}">${t(`quality.${q}`)}</option>`,
    ).join('');
    const lightings = LIGHTING_PRESETS.map(
      (l) => `<option value="${l}">${l[0]!.toUpperCase()}${l.slice(1)}</option>`,
    ).join('');
    const scales = TIME_SCALES.map((s) => `<option value="${s}">×${s}</option>`).join('');
    const layerToggles = controls.layers
      .map(
        (layer) =>
          `<label class="naval-sandbox__layer"><input type="checkbox" data-sandbox-layer="${layer}" ${
            controls.isLayerEnabled(layer) ? 'checked' : ''
          }/>${LAYER_LABELS[layer] ?? layer}</label>`,
      )
      .join('');
    this.element = fromTemplate<HTMLElement>(`
      <section class="naval-sandbox" aria-label="Naval VFX sandbox (development)">
        <header>Naval VFX sandbox <span>dev</span></header>
        <label>Vessel <select data-sandbox="profile">${profiles}</select></label>
        <label>Sinking <select data-sandbox="variant"><option value="">Seeded</option>${variants}</select></label>
        <div class="naval-sandbox__row">
          <button type="button" data-sandbox="explode">Explosion</button>
          <button type="button" data-sandbox="replay">Replay</button>
          <button type="button" data-sandbox="salvo">Salvo ×3</button>
        </div>
        <div class="naval-sandbox__row">
          <button type="button" data-sandbox="highHit">High hit</button>
          <button type="button" data-sandbox="keelHit">Under-keel</button>
        </div>
        <div class="naval-sandbox__row">
          <button type="button" data-sandbox="damaged">Damage</button>
          <button type="button" data-sandbox="sink">Sink</button>
          <button type="button" data-sandbox="reset">Reset</button>
        </div>
        <button type="button" data-sandbox="gameplay">Follow gameplay damage</button>
        <label>Lighting <select data-sandbox="lighting">${lightings}</select></label>
        <label>Sinking speed <select data-sandbox="time">${scales}</select></label>
        <label>Quality <select data-sandbox="quality">${qualities}</select></label>
        <fieldset class="naval-sandbox__layers">
          <legend>Layers</legend>
          ${layerToggles}
        </fieldset>
        <div class="naval-sandbox__row">
          <button type="button" data-sandbox="above">Above</button>
          <button type="button" data-sandbox="closeup">Close-up</button>
          <button type="button" data-sandbox="waterline">Waterline</button>
          <button type="button" data-sandbox="below">Below</button>
        </div>
        <output data-sandbox="status"></output>
      </section>`);
    container.append(this.element);

    const el = this.element;
    this.#status = requireElement(el, '[data-sandbox="status"]', HTMLElement);
    this.#profile = requireElement(el, '[data-sandbox="profile"]', HTMLSelectElement);
    this.#variant = requireElement(el, '[data-sandbox="variant"]', HTMLSelectElement);
    const quality = requireElement(el, '[data-sandbox="quality"]', HTMLSelectElement);
    const lighting = requireElement(el, '[data-sandbox="lighting"]', HTMLSelectElement);
    const time = requireElement(el, '[data-sandbox="time"]', HTMLSelectElement);
    quality.value = controls.quality();
    if (controls.lighting) lighting.value = controls.lighting();
    const layerChecks: HTMLInputElement[] = [];
    for (const layer of controls.layers) {
      const input = requireElement(el, `[data-sandbox-layer="${layer}"]`, HTMLInputElement);
      layerChecks.push(input);
      this.#bag.listen(input, 'change', () =>
        this.#act(() => controls.setLayerEnabled(layer, input.checked)),
      );
    }

    const applyProfile = (): void =>
      controls.setProfile(this.#profile.value, this.#variant.value || undefined);
    this.#bag.listen(this.#profile, 'change', () => this.#act(applyProfile));
    this.#bag.listen(this.#variant, 'change', () => this.#act(applyProfile));
    this.#bag.listen(quality, 'change', () =>
      this.#act(() => controls.setQuality(quality.value as GraphicsQuality)),
    );
    this.#bag.listen(lighting, 'change', () =>
      this.#act(() => controls.setLighting?.(lighting.value as LightingPreset)),
    );
    this.#bag.listen(time, 'change', () =>
      this.#act(() => controls.setTimeScale(Number(time.value))),
    );

    const buttons: Record<string, () => void> = {
      explode: () => controls.explode(),
      highHit: () => controls.explodeHigh(),
      keelHit: () => controls.explodeUnderKeel?.(),
      replay: () => controls.replay(),
      salvo: () => controls.salvo(),
      damaged: () => controls.setDamage('damaged'),
      sink: () => controls.setDamage('heavilyDamaged'),
      reset: () => {
        controls.reset();
        for (const check of layerChecks) check.checked = true;
      },
      gameplay: () => controls.setDamage('gameplay'),
      above: () => controls.inspect('above'),
      closeup: () => controls.inspect('closeup'),
      waterline: () => controls.inspect('waterline'),
      below: () => controls.inspect('below'),
    };
    for (const [name, action] of Object.entries(buttons)) {
      const button = requireElement(el, `[data-sandbox="${name}"]`, HTMLButtonElement);
      this.#bag.listen(button, 'click', () => this.#act(action));
    }
    // Keep game keys (WASD, T…) from typing into the panel's selects.
    this.#bag.listen(el, 'keydown', (event) => event.stopPropagation());
  }

  /** Refreshes the status line a few times per second. */
  update(frameDtS: number): void {
    this.#elapsedS += frameDtS;
    if (this.#elapsedS < STATUS_INTERVAL_S) return;
    this.#elapsedS = 0;
    setText(this.#status, this.#controls.status());
  }

  dispose(): void {
    this.#bag.dispose();
    this.element.remove();
  }

  #act(action: () => void): void {
    action();
    setText(this.#status, this.#controls.status());
    this.#onAction?.();
  }
}
