import type { ImpactAudioCategoryStatus } from '../audio/impactAudioController.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type {
  ImpactDiagnostics,
  ImpactInspectView,
  ImpactTestKind,
} from '../core/navalImpactRegistry.ts';
import { GRAPHICS_QUALITIES, type GraphicsQuality } from '../core/visualSettings.ts';
import { t } from '../i18n/index.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';
import './impactTestPanel.css';

export interface ImpactTestPanelControls {
  trigger(kind: ImpactTestKind): void;
  clear(): void;
  inspect(view: ImpactInspectView): void;
  quality(): GraphicsQuality;
  setQuality(quality: GraphicsQuality): void;
  perspective(): string;
  diagnostics(): ImpactDiagnostics;
  audioStatus(): readonly ImpactAudioCategoryStatus[];
}

const REFRESH_S = 0.2;

/**
 * Development-only audiovisual impact test panel (`?impacttest` / `?impactfx`).
 *
 * Allows triggering and immediately repeating every impact archetype (light hull, heavy hull,
 * deck/tower, water column, near-miss explosion, underwater explosion) without initiating a
 * destroyer engagement, and displays the Phase 2 audiovisual asset registry status.
 * Lazily imported strictly under `import.meta.env.DEV` so production builds omit it completely.
 */
export class ImpactTestPanel implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();
  readonly #controls: ImpactTestPanelControls;
  readonly #status: HTMLPreElement;
  readonly #onAction?: () => void;
  #elapsedS = REFRESH_S;
  #lastTriggered = '—';

  constructor(container: HTMLElement, controls: ImpactTestPanelControls, onAction?: () => void) {
    this.#controls = controls;
    if (onAction) this.#onAction = onAction;

    const qualities = GRAPHICS_QUALITIES.map(
      (q) => `<option value="${q}">${t(`quality.${q}`)}</option>`,
    ).join('');

    this.element = fromTemplate<HTMLElement>(`
      <aside class="impact-test-panel" data-testid="impact-test-panel" aria-label="Naval Impact Audiovisual Lab (dev)">
        <header>Impact VFX / SFX Lab <span>dev</span></header>
        <div class="impact-test-panel__section">Direct &amp; Surface Impacts</div>
        <div class="impact-test-panel__grid">
          <button type="button" data-impact="lightHull">Light Hull Hit</button>
          <button type="button" data-impact="heavyHull">Heavy Hull Hit</button>
          <button type="button" data-impact="deck">Deck / Tower Hit</button>
          <button type="button" data-impact="water">Water Impact</button>
          <button type="button" data-impact="nearMiss">Near-Miss Blast</button>
          <button type="button" data-impact="underwater">Underwater Blast</button>
        </div>
        <div class="impact-test-panel__section">Camera &amp; Quality</div>
        <div class="impact-test-panel__row">
          <button type="button" data-view="closeup">Hull</button>
          <button type="button" data-view="deck">Deck</button>
          <button type="button" data-view="waterline">Sea</button>
          <button type="button" data-view="underwater">Under</button>
          <button type="button" data-view="orbit">Orbit</button>
        </div>
        <label>Quality <select data-impact-quality>${qualities}</select></label>
        <button type="button" data-impact-clear>Clear FX &amp; Preview Scars</button>
        <pre data-impact-status></pre>
      </aside>`);

    container.append(this.element);

    const el = this.element;
    this.#status = requireElement(el, '[data-impact-status]', HTMLPreElement);
    const qualitySelect = requireElement(el, '[data-impact-quality]', HTMLSelectElement);
    qualitySelect.value = controls.quality();

    const triggerKinds: readonly ImpactTestKind[] = [
      'lightHull',
      'heavyHull',
      'deck',
      'water',
      'nearMiss',
      'underwater',
    ];
    for (const kind of triggerKinds) {
      const btn = requireElement(el, `[data-impact="${kind}"]`, HTMLButtonElement);
      this.#bag.listen(btn, 'click', () => {
        this.#lastTriggered = kind;
        this.#controls.trigger(kind);
        this.#refresh();
        this.#onAction?.();
      });
    }

    const views: readonly ImpactInspectView[] = [
      'closeup',
      'deck',
      'waterline',
      'underwater',
      'orbit',
    ];
    for (const view of views) {
      const btn = requireElement(el, `[data-view="${view}"]`, HTMLButtonElement);
      this.#bag.listen(btn, 'click', () => {
        this.#controls.inspect(view);
        this.#refresh();
        this.#onAction?.();
      });
    }

    const clearBtn = requireElement(el, '[data-impact-clear]', HTMLButtonElement);
    this.#bag.listen(clearBtn, 'click', () => {
      this.#lastTriggered = 'cleared';
      this.#controls.clear();
      this.#refresh();
      this.#onAction?.();
    });

    this.#bag.listen(qualitySelect, 'change', () => {
      this.#controls.setQuality(qualitySelect.value as GraphicsQuality);
      this.#refresh();
      this.#onAction?.();
    });

    this.#bag.listen(el, 'keydown', (event) => event.stopPropagation());
    this.#refresh();
  }

  update(frameDtS: number): void {
    this.#elapsedS += frameDtS;
    if (this.#elapsedS < REFRESH_S) return;
    this.#elapsedS = 0;
    this.#refresh();
  }

  dispose(): void {
    this.#bag.dispose();
    this.element.remove();
  }

  #refresh(): void {
    const d = this.#controls.diagnostics();
    const audio = this.#controls.audioStatus();
    const audioLines = audio.map((c) => {
      const state =
        c.registeredVariants === 0
          ? 'phase2-silent'
          : `${c.loadedVariants}/${c.registeredVariants} loaded`;
      return `  ${c.id}: ${state}`;
    });
    const extTex = d.textureCategories.filter((c) => c.loadedExternal).length;
    setText(
      this.#status,
      [
        `Last: ${this.#lastTriggered} | View: ${this.#controls.perspective()}`,
        `FX: surf=${d.surfaceImpacts} col=${d.waterColumns} uw=${d.underwaterExplosions} frag=${d.metalFragments} scars=${d.submarineScars}`,
        `Textures: ${extTex}/${d.textureCategories.length} external (procedural fallback active)`,
        `Audio categories:`,
        ...audioLines,
      ].join('\n'),
    );
  }
}
