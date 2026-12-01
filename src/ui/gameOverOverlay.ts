import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { formatInteger, t } from '../i18n/index.ts';
import type { SubmarineLossCause } from '../simulation/pressure.ts';
import { formatClock } from './components.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';

export type GameOverChoice = 'restart' | 'menu';

export interface GameOverStats {
  readonly cause: SubmarineLossCause;
  readonly maxDepthReachedM: number;
  readonly collapseDepthM: number;
  readonly patrolDurationS: number;
  readonly distanceTravelledM: number;
  readonly shipsSunk: number;
  readonly tonnageSunkGrt: number;
}

export interface GameOverOverlayOptions {
  readonly scenarioTitle: string;
  readonly onChoice: (choice: GameOverChoice) => void;
}

const TEMPLATE = /* html */ `
<div class="gameover-layer" data-hud="gameover-layer" hidden>
  <div class="gameover-fade" data-gameover="fade" aria-hidden="true"></div>
  <dialog class="gameover-dialog hud-plate" aria-labelledby="gameover-title" aria-describedby="gameover-cause">
    <form method="dialog" class="gameover-form">
      <header class="gameover-header">
        <span class="engraved gameover-kicker" data-gameover="scenario"></span>
        <h2 id="gameover-title" class="gameover-title" data-i18n="gameover.title"></h2>
        <p id="gameover-cause" class="gameover-cause" data-gameover="cause"></p>
      </header>
      <section class="gameover-dossier paper" data-i18n-aria-label="gameover.reportLabel">
        <h3 class="gameover-section-title" data-i18n="gameover.finalReport"></h3>
        <dl class="gameover-stats">
          <dt data-i18n="gameover.cause"></dt>
          <dd data-gameover="stat-cause"></dd>
          <dt data-i18n="gameover.maxDepth"></dt>
          <dd data-gameover="stat-max-depth"></dd>
          <dt data-i18n="gameover.collapseDepth"></dt>
          <dd data-gameover="stat-collapse-depth"></dd>
          <dt data-i18n="gameover.duration"></dt>
          <dd data-gameover="stat-duration"></dd>
          <dt data-i18n="gameover.distance"></dt>
          <dd data-gameover="stat-distance"></dd>
          <dt data-i18n="gameover.ships"></dt>
          <dd data-gameover="stat-ships"></dd>
          <dt data-i18n="gameover.tonnage"></dt>
          <dd data-gameover="stat-tonnage"></dd>
        </dl>
      </section>
      <div class="gameover-actions">
        <button type="submit" value="restart" class="button button-primary" data-gameover="restart" data-i18n="gameover.restart"></button>
        <button type="submit" value="menu" class="button" data-gameover="menu" data-i18n="gameover.menu"></button>
      </div>
    </form>
  </dialog>
</div>`;

/**
 * Silent Hunter-inspired catastrophic submarine loss sequence:
 * smooth fade-to-black curtain followed by a modal war-diary Game Over dossier
 * built on semantic `<dialog>` with full keyboard focus trapping and lifecycle cleanup.
 */
export class GameOverOverlay implements Disposable {
  readonly #container: HTMLElement;
  readonly #options: GameOverOverlayOptions;
  readonly #bag = new DisposableBag();
  #element: HTMLElement | null = null;
  #dialog: HTMLDialogElement | null = null;
  #fade: HTMLElement | null = null;
  #fields: Record<string, HTMLElement> | null = null;
  #fading = false;
  #open = false;

  constructor(container: HTMLElement, options: GameOverOverlayOptions) {
    this.#container = container;
    this.#options = options;
  }

  get isVisible(): boolean {
    return this.#open;
  }

  get isFading(): boolean {
    return this.#fading;
  }

  /** Begins the fade-to-black curtain (progress in [0, 1]). */
  setFade(opacity: number): void {
    const clamped = Math.min(1, Math.max(0, opacity));
    if (clamped <= 0 && !this.#element) return;
    this.#ensureMounted();
    if (clamped > 0 && this.#element && this.#element.hidden) {
      this.#element.hidden = false;
      this.#fading = true;
    }
    if (this.#fade) {
      this.#fade.style.opacity = clamped.toFixed(3);
    }
  }

  /** Opens the modal Game Over report with final patrol statistics. */
  show(stats: GameOverStats): void {
    if (this.#open) return;
    this.#ensureMounted();
    const root = this.#element!;
    const dialog = this.#dialog!;
    const fade = this.#fade!;
    const fields = this.#fields!;

    this.#open = true;
    root.hidden = false;
    fade.style.opacity = '1';

    const causeText = t(`gameover.cause.${stats.cause}`);
    setText(fields['cause']!, causeText);
    setText(fields['statCause']!, causeText);
    setText(fields['maxDepth']!, `${Math.round(stats.maxDepthReachedM)} m`);
    setText(fields['collapseDepth']!, `${Math.round(stats.collapseDepthM)} m`);
    setText(fields['duration']!, formatClock(stats.patrolDurationS));
    setText(fields['distance']!, `${(stats.distanceTravelledM / 1852).toFixed(2)} ${t('unit.nm')}`);
    setText(fields['ships']!, String(stats.shipsSunk));
    setText(fields['tonnage']!, `${formatInteger(stats.tonnageSunkGrt)} ${t('unit.grt')}`);

    dialog.returnValue = '';
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  dispose(): void {
    this.#bag.dispose();
    this.#element = null;
    this.#dialog = null;
    this.#fade = null;
    this.#fields = null;
  }

  /** Mounts the Game Over DOM lazily only when the catastrophic sequence actually triggers. */
  #ensureMounted(): void {
    if (this.#element) return;
    const root = fromTemplate<HTMLElement>(TEMPLATE);
    const fade = requireElement(root, '[data-gameover="fade"]', HTMLElement);
    const dialog = requireElement(root, 'dialog', HTMLDialogElement);

    setText(
      requireElement(root, '[data-gameover="scenario"]', HTMLElement),
      this.#options.scenarioTitle,
    );
    this.#fields = {
      cause: requireElement(root, '[data-gameover="cause"]', HTMLElement),
      statCause: requireElement(root, '[data-gameover="stat-cause"]', HTMLElement),
      maxDepth: requireElement(root, '[data-gameover="stat-max-depth"]', HTMLElement),
      collapseDepth: requireElement(root, '[data-gameover="stat-collapse-depth"]', HTMLElement),
      duration: requireElement(root, '[data-gameover="stat-duration"]', HTMLElement),
      distance: requireElement(root, '[data-gameover="stat-distance"]', HTMLElement),
      ships: requireElement(root, '[data-gameover="stat-ships"]', HTMLElement),
      tonnage: requireElement(root, '[data-gameover="stat-tonnage"]', HTMLElement),
    };

    // Prevent Esc from dismissing Game Over back into a dead submarine.
    this.#bag.listen(dialog, 'cancel', (event) => {
      event.preventDefault();
    });
    this.#bag.listen(dialog, 'close', () => {
      if (!this.#open) return;
      const choice: GameOverChoice = dialog.returnValue === 'menu' ? 'menu' : 'restart';
      dialog.returnValue = '';
      this.#open = false;
      this.#options.onChoice(choice);
    });

    this.#container.append(root);
    this.#element = root;
    this.#fade = fade;
    this.#dialog = dialog;
    this.#bag.add(() => {
      if (dialog.open) dialog.close();
      root.remove();
    });
  }
}
