import type { SubmarineScreenProjection } from '../core/submarineProjection.ts';
import { t } from '../i18n/index.ts';
import { svg } from './components.ts';
import { setText } from './dom.ts';
import { depthDisplayUnits, formatDepth } from './format.ts';
import {
  createSubmarineIndicatorLayout,
  DEFAULT_SUBMARINE_INDICATOR_CONFIG,
  SubmarineIndicatorController,
  type SubmarineIndicatorConfig,
  type SubmarineIndicatorLayout,
} from './submarineIndicatorModel.ts';
import type { UiPreferenceStore } from './uiPreferences.ts';

export interface SubmarinePositionIndicatorOptions {
  readonly prefs: UiPreferenceStore;
  /** Container whose bounding box defines the screen-space viewport (typically `.hud`). */
  readonly viewport: HTMLElement;
  /** Lifecycle signal that tears down listeners and observers cleanly on dispose. */
  readonly signal: AbortSignal;
  readonly config?: SubmarineIndicatorConfig;
}

/**
 * Reusable Silent Hunter III/IV style screen-space locator for the player's submarine
 * when submerged below 30 m in external cameras.
 *
 * Pre-allocates its entire DOM/SVG subtree once at construction, caches viewport bounds
 * via ResizeObserver, and only mutates DOM properties when quantized values change.
 */
export class SubmarinePositionIndicator {
  readonly element: HTMLElement;
  readonly #tag: HTMLElement;
  readonly #depthEl: HTMLElement;
  readonly #arrow: SVGSVGElement;
  readonly #prefs: UiPreferenceStore;
  readonly #viewport: HTMLElement;
  readonly #controller: SubmarineIndicatorController;
  readonly #layout: SubmarineIndicatorLayout = createSubmarineIndicatorLayout();
  readonly #input: {
    enabled: boolean;
    compatibleCamera: boolean;
    projection: Readonly<SubmarineScreenProjection>;
    viewportWidth: number;
    viewportHeight: number;
    stripInsetPx: number;
    frameDtS: number;
  };

  #viewportWidth = 0;
  #viewportHeight = 0;

  // Cached DOM state to suppress redundant style/attribute writes.
  #lastVisible = false;
  #lastOffscreen: boolean | null = null;
  #lastDepthUnits = Number.NaN;
  #lastOpacityStep = -1;
  #lastXHalf = Number.NaN;
  #lastYHalf = Number.NaN;
  #lastAngleHalf = Number.NaN;
  #lastTagOffX = Number.NaN;
  #lastTagOffY = Number.NaN;

  constructor(options: SubmarinePositionIndicatorOptions) {
    this.#prefs = options.prefs;
    this.#viewport = options.viewport;
    this.#controller = new SubmarineIndicatorController(
      options.config ?? DEFAULT_SUBMARINE_INDICATOR_CONFIG,
    );
    this.#input = {
      enabled: true,
      compatibleCamera: false,
      projection: {
        valid: false,
        inFront: false,
        ndcX: 0,
        ndcY: 0,
        clipX: 0,
        clipY: 0,
        depthM: 0,
      },
      viewportWidth: 0,
      viewportHeight: 0,
      stripInsetPx: 0,
      frameDtS: 0,
    };

    const root = document.createElement('div');
    root.className = 'sub-pos-indicator';
    root.dataset['hud'] = 'submarine-indicator';
    root.dataset['offscreen'] = 'false';
    root.setAttribute('aria-hidden', 'true');
    root.hidden = true;
    this.element = root;

    const tag = document.createElement('div');
    tag.className = 'sub-pos-tag';
    const label = document.createElement('span');
    label.className = 'sub-pos-label';
    label.dataset['subIndicator'] = 'label';
    label.textContent = t('hud.submarineIndicator.label');
    const depth = document.createElement('span');
    depth.className = 'sub-pos-depth';
    depth.dataset['subIndicator'] = 'depth';
    tag.append(label, depth);
    this.#tag = tag;
    this.#depthEl = depth;

    // Minimalist naval chevron/arrowhead pointing along +X at 0deg (90deg = pointing down).
    const arrow = svg('svg', {
      class: 'sub-pos-arrow',
      viewBox: '0 0 12 12',
      'aria-hidden': 'true',
      focusable: 'false',
    });
    svg('path', { d: 'M2.2 2.2 L9.8 6 L2.2 9.8 L4.3 6 Z' }, arrow);
    this.#arrow = arrow;

    root.append(tag, arrow);

    this.#measureViewport();
    const signal = options.signal;
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.#measureViewport());
      observer.observe(this.#viewport);
      signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.#measureViewport, { signal });
    }
  }

  /** Latest resolved indicator layout (diagnostics and tests). */
  get layout(): Readonly<SubmarineIndicatorLayout> {
    return this.#layout;
  }

  /** Per-frame update driven by the render loop. Allocation-free. */
  update(
    projection: Readonly<SubmarineScreenProjection>,
    compatibleCamera: boolean,
    stripInsetPx: number,
    frameDtS: number,
  ): void {
    if (this.#viewportWidth <= 1 || this.#viewportHeight <= 1) {
      this.#measureViewport();
    }

    const input = this.#input;
    input.enabled = this.#prefs.value.submarinePositionIndicator;
    input.compatibleCamera = compatibleCamera;
    input.projection = projection;
    input.viewportWidth = this.#viewportWidth;
    input.viewportHeight = this.#viewportHeight;
    input.stripInsetPx = stripInsetPx;
    input.frameDtS = frameDtS;

    const layout = this.#controller.update(input, this.#layout);

    if (!layout.visible) {
      if (this.#lastVisible) {
        this.#lastVisible = false;
        this.element.hidden = true;
        this.#lastOpacityStep = -1;
      }
      return;
    }

    if (!this.#lastVisible) {
      this.#lastVisible = true;
      this.element.hidden = false;
    }

    if (layout.offscreen !== this.#lastOffscreen) {
      this.#lastOffscreen = layout.offscreen;
      this.element.dataset['offscreen'] = layout.offscreen ? 'true' : 'false';
      if (!layout.offscreen) {
        // Clear inline off-screen tag offset so CSS on-screen centering takes over.
        this.#tag.style.transform = '';
        this.#lastTagOffX = Number.NaN;
        this.#lastTagOffY = Number.NaN;
      }
    }

    const opacityStep = Math.round(layout.opacity * 200);
    if (opacityStep !== this.#lastOpacityStep) {
      this.#lastOpacityStep = opacityStep;
      this.element.style.opacity = (opacityStep / 200).toFixed(3);
    }

    const depthUnits = depthDisplayUnits(layout.depthM);
    if (depthUnits !== this.#lastDepthUnits) {
      this.#lastDepthUnits = depthUnits;
      setText(this.#depthEl, formatDepth(depthUnits));
    }

    const xHalf = Math.round(layout.xPx * 2);
    const yHalf = Math.round(layout.yPx * 2);
    if (xHalf !== this.#lastXHalf || yHalf !== this.#lastYHalf) {
      this.#lastXHalf = xHalf;
      this.#lastYHalf = yHalf;
      this.element.style.transform = `translate3d(${(xHalf * 0.5).toFixed(1)}px, ${(yHalf * 0.5).toFixed(1)}px, 0)`;
    }

    const angleHalf = Math.round(layout.arrowAngleDeg * 2);
    if (angleHalf !== this.#lastAngleHalf) {
      this.#lastAngleHalf = angleHalf;
      this.#arrow.style.transform = `rotate(${(angleHalf * 0.5).toFixed(1)}deg)`;
    }

    if (layout.offscreen) {
      const tagX = Math.round(layout.tagOffsetXPx);
      const tagY = Math.round(layout.tagOffsetYPx);
      if (tagX !== this.#lastTagOffX || tagY !== this.#lastTagOffY) {
        this.#lastTagOffX = tagX;
        this.#lastTagOffY = tagY;
        this.#tag.style.transform = `translate(calc(-50% + ${tagX}px), calc(-50% + ${tagY}px))`;
      }
    }
  }

  readonly #measureViewport = (): void => {
    const w = this.#viewport.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
    const h =
      this.#viewport.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0);
    if (w > 0) this.#viewportWidth = w;
    if (h > 0) this.#viewportHeight = h;
  };
}
