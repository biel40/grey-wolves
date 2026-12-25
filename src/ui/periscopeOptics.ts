import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  computePeriscopeAperture,
  resolvePeriscopeOpticalQuality,
  SHARED_PERISCOPE_CONFIG,
  type PeriscopeApertureLayout,
  type PeriscopeConfigStore,
  type PeriscopeOpticalConfig,
} from '../core/periscopeConfig.ts';
import { DEFAULT_GRAPHICS_QUALITY, type GraphicsQuality } from '../core/visualSettings.ts';
import { svg } from './components.ts';

export type PeriscopeOpticsContext = 'cinematic' | 'gameplay';
export type PeriscopeIrisState = 'open' | 'closing' | 'expanding' | 'hidden';
export type PeriscopeShutterState = 'open' | 'partial' | 'closed';

export interface PeriscopeOpticsViewOptions {
  readonly context: PeriscopeOpticsContext;
  readonly quality?: GraphicsQuality;
  readonly configStore?: PeriscopeConfigStore;
  readonly reducedMotion?: boolean;
  /** Optional window/resize host (defaults to `window`). */
  readonly host?: Window;
  /** Initial unobstructed bottom inset in CSS px (e.g. gameplay command strip). */
  readonly bottomInsetPx?: number;
}

export interface PeriscopeOpticsState {
  /** Relative bearing in degrees [0, 360) driving the internal upper bearing scale. */
  readonly bearingDeg?: number;
  /** Vertical elevation/pitch angle in degrees for the left optical horizon indicator. */
  readonly pitchDeg?: number;
  /** Active optical magnification (e.g. 1.5 or 6) highlighted on the right glass etching. */
  readonly magnification?: number;
  /** Optical iris aperture state (used by cinematic intro transitions). */
  readonly iris?: PeriscopeIrisState;
  /** Optical tube shutter occlusion (used by gameplay mast raising/lowering/lowered). */
  readonly shutter?: PeriscopeShutterState;
  /** Unobstructed bottom inset in CSS px (e.g. command strip height). */
  readonly bottomInsetPx?: number;
  /** Transient optical shock level in [0, 1] for subtle eyepiece reticle tremor. */
  readonly opticalShock?: number;
  /** Elapsed frame duration in seconds for smooth reticle tremor phase. */
  readonly frameDtS?: number;
}

const VIEWBOX_SIZE = 1000;
const HALF = VIEWBOX_SIZE * 0.5; // 500
const CLIP_RADIUS = 496;
const LOWER_TICK_SPACING_SVG = 42; // 5° = 210 SVG units -> clean UBOAT-proportioned symmetric 5° marks
const STADIA_STEP_PX = 2.75; // 50 units = 137.5 SVG units, 100 units = 275 SVG units (cleanly inside left chord)

let instanceCounter = 0;

/** Normalizes any bearing in degrees to [0, 360). */
export function normalizeBearingDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/** Formats a relative bearing numeral for the internal Zeiss azimuth scale (`0`, `10`, ..., `350`). */
export function formatBearingTapeLabel(deg: number): string {
  const n = Math.round(normalizeBearingDeg(deg)) % 360;
  return String(n);
}

/** Formats a magnification step for the subtle right-hand optical etching (e.g. `×1.5`, `×6`). */
export function formatMagnificationEtching(zoom: number): string {
  return Number.isInteger(zoom) ? `×${zoom}` : `×${zoom.toFixed(1)}`;
}

/**
 * Shared UBOAT-inspired Type VIIC periscope optical viewport & resolution-independent SVG
 * reticle component. Owned independently of camera controllers, menu state and gameplay
 * logic — both the cinematic main menu intro and the playable in-game periscope instantiate
 * this exact same component and share the same `PeriscopeConfigStore`.
 */
export class PeriscopeOpticsView implements Disposable {
  readonly element: HTMLElement;
  readonly #apertureEl: HTMLElement;
  readonly #svg: SVGSVGElement;
  readonly #reticleRoot: SVGGElement;
  readonly #shutterEl: HTMLElement;
  readonly #context: PeriscopeOpticsContext;
  readonly #configStore: PeriscopeConfigStore;
  readonly #host: Window;
  readonly #bag = new DisposableBag();
  readonly #clipId: string;
  readonly #bearingMaskId: string;
  readonly #bearingGradId: string;

  #config: PeriscopeOpticalConfig;
  #quality: GraphicsQuality;
  #bottomInsetPx: number;
  #layout: PeriscopeApertureLayout;
  #bearingTape: SVGGElement | null = null;
  #bearingPxPerDeg = 8;
  #elevationText: SVGTextElement | null = null;
  #magSpans: Array<{ zoom: number; element: SVGTSpanElement }> = [];

  #lastBearing = Number.NaN;
  #lastPitchText = '';
  #lastMag = Number.NaN;
  #lastIris: PeriscopeIrisState = 'open';
  #lastShutter: PeriscopeShutterState = 'open';
  #viewportW = 0;
  #viewportH = 0;
  #shockPhase = 0;
  #shockApplied = false;
  readonly #reducedMotion: boolean;

  constructor(options: PeriscopeOpticsViewOptions) {
    this.#context = options.context;
    this.#configStore = options.configStore ?? SHARED_PERISCOPE_CONFIG;
    this.#config = this.#configStore.value;
    this.#quality = options.quality ?? DEFAULT_GRAPHICS_QUALITY;
    this.#host = options.host ?? window;
    this.#bottomInsetPx = Math.max(0, options.bottomInsetPx ?? 0);
    this.#reducedMotion = Boolean(options.reducedMotion);

    const id = ++instanceCounter;
    this.#clipId = `gw-po-clip-${id}`;
    this.#bearingMaskId = `gw-po-bmask-${id}`;
    this.#bearingGradId = `gw-po-bgrad-${id}`;

    const doc = this.#host.document;
    const root = doc.createElement('div');
    root.className = 'periscope-optics';
    root.dataset['periscopeOptics'] = '';
    root.dataset['context'] = options.context;
    root.dataset['iris'] = 'open';
    root.dataset['shutter'] = 'open';
    root.setAttribute('aria-hidden', 'true');
    if (options.reducedMotion) root.classList.add('is-reduced-motion');

    const aperture = doc.createElement('div');
    aperture.className = 'periscope-aperture';

    const falloff = doc.createElement('div');
    falloff.className = 'periscope-lens-falloff';

    const glass = doc.createElement('div');
    glass.className = 'periscope-lens-glass';

    const reticleSvg = svg('svg', {
      class: 'periscope-reticle',
      viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
      focusable: 'false',
      'aria-hidden': 'true',
    });
    const defs = svg('defs', {}, reticleSvg);
    const clip = svg('clipPath', { id: this.#clipId }, defs);
    svg('circle', { cx: HALF, cy: HALF, r: CLIP_RADIUS }, clip);

    // Soft horizontal fade at the outer left/right ends of the internal upper bearing strip.
    const grad = svg(
      'linearGradient',
      { id: this.#bearingGradId, x1: '0%', y1: '0%', x2: '100%', y2: '0%' },
      defs,
    );
    svg('stop', { offset: '0%', 'stop-color': 'black' }, grad);
    svg('stop', { offset: '15%', 'stop-color': 'white' }, grad);
    svg('stop', { offset: '85%', 'stop-color': 'white' }, grad);
    svg('stop', { offset: '100%', 'stop-color': 'black' }, grad);

    const bearingMask = svg('mask', { id: this.#bearingMaskId }, defs);
    svg(
      'rect',
      { x: 140, y: 0, width: 720, height: 260, fill: `url(#${this.#bearingGradId})` },
      bearingMask,
    );

    const reticleRoot = svg('g', { 'clip-path': `url(#${this.#clipId})` }, reticleSvg);

    const shutter = doc.createElement('div');
    shutter.className = 'periscope-shutter';

    aperture.append(falloff, glass, reticleSvg, shutter);
    root.append(aperture);

    this.element = root;
    this.#apertureEl = aperture;
    this.#svg = reticleSvg;
    this.#reticleRoot = reticleRoot;
    this.#shutterEl = shutter;

    this.#layout = computePeriscopeAperture(
      this.#host.innerWidth || 1280,
      this.#host.innerHeight || 720,
      this.#config,
      this.#bottomInsetPx,
    );

    this.#applyStyleTokens();
    this.#rebuildReticle();
    this.resize();

    const unsub = this.#configStore.subscribe(this.#onConfigChange);
    this.#bag.add(unsub);
    this.#bag.listen(this.#host, 'resize', this.#onResize, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(this.#onResize);
      observer.observe(root);
      this.#bag.add(() => observer.disconnect());
    }
    this.#bag.add(() => {
      root.remove();
    });
  }

  get reticleElement(): SVGSVGElement {
    return this.#svg;
  }

  get context(): PeriscopeOpticsContext {
    return this.#context;
  }

  get config(): PeriscopeOpticalConfig {
    return this.#config;
  }

  get quality(): GraphicsQuality {
    return this.#quality;
  }

  get layout(): PeriscopeApertureLayout {
    return this.#layout;
  }

  /** Exposed for deterministic verification of shutter/iris DOM state. */
  get irisState(): PeriscopeIrisState {
    return this.#lastIris;
  }

  get shutterState(): PeriscopeShutterState {
    return this.#lastShutter;
  }

  /** Updates graphics quality profile live (adjusts CSS vignette/imperfection budget). */
  setQuality(quality: GraphicsQuality): void {
    if (this.#bag.disposed || this.#quality === quality) return;
    this.#quality = quality;
    this.#applyStyleTokens();
  }

  /** Recomputes responsive circular aperture dimensions for the current or explicit viewport. */
  resize(width?: number, height?: number): void {
    if (this.#bag.disposed) return;
    const w = width ?? (this.element.clientWidth || this.#host.innerWidth || 1280);
    const h = height ?? (this.element.clientHeight || this.#host.innerHeight || 720);
    this.#viewportW = w;
    this.#viewportH = h;
    this.#layout = computePeriscopeAperture(w, h, this.#config, this.#bottomInsetPx);
    const style = this.#apertureEl.style;
    style.setProperty('--po-cx', `${this.#layout.centerX}px`);
    style.setProperty('--po-cy', `${this.#layout.centerY}px`);
    style.setProperty('--po-diameter', `${this.#layout.radiusPx * 2}px`);
  }

  /** Updates dynamic optical markings (bearing, pitch, zoom, iris, shutter) with minimal DOM writes. */
  update(state: PeriscopeOpticsState): void {
    if (this.#bag.disposed) return;

    if (state.bottomInsetPx !== undefined) {
      const inset = Math.max(0, state.bottomInsetPx);
      if (Math.abs(inset - this.#bottomInsetPx) > 0.5) {
        this.#bottomInsetPx = inset;
        this.resize(this.#viewportW || undefined, this.#viewportH || undefined);
      }
    }

    if (state.iris !== undefined && state.iris !== this.#lastIris) {
      this.#lastIris = state.iris;
      this.element.dataset['iris'] = state.iris;
    }

    if (state.shutter !== undefined && state.shutter !== this.#lastShutter) {
      this.#lastShutter = state.shutter;
      this.element.dataset['shutter'] = state.shutter;
    }

    if (state.bearingDeg !== undefined) {
      const normalized = normalizeBearingDeg(state.bearingDeg);
      const quantized = Math.round(normalized * 10) / 10;
      if (quantized !== this.#lastBearing && this.#bearingTape) {
        this.#lastBearing = quantized;
        const shiftX = -(quantized * this.#bearingPxPerDeg);
        this.#bearingTape.setAttribute('transform', `translate(${shiftX.toFixed(2)} 0)`);
      }
    }

    if (state.pitchDeg !== undefined && this.#elevationText) {
      const pitch = Math.round(state.pitchDeg * 10) / 10;
      const text = `${pitch >= 0 ? '/' : '/-'}${Math.abs(pitch).toFixed(1)}°`;
      if (text !== this.#lastPitchText) {
        this.#lastPitchText = text;
        this.#elevationText.textContent = text;
      }
    }

    if (state.magnification !== undefined && state.magnification !== this.#lastMag) {
      this.#lastMag = state.magnification;
      for (const item of this.#magSpans) {
        const active = Math.abs(item.zoom - state.magnification) < 0.05;
        item.element.classList.toggle('is-active', active);
      }
    }

    const shock = !this.#reducedMotion ? Math.min(1, Math.max(0, state.opticalShock ?? 0)) : 0;
    if (shock > 0.015) {
      this.#shockPhase += Math.max(0.016, state.frameDtS ?? 0.016) * 44;
      const rx = (Math.sin(this.#shockPhase) * 2.2 * shock).toFixed(2);
      const ry = (Math.cos(this.#shockPhase * 1.29) * 1.9 * shock).toFixed(2);
      const rr = (Math.sin(this.#shockPhase * 0.62) * 0.85 * shock).toFixed(2);
      this.#svg.style.transform = `translate(${rx}px, ${ry}px) rotate(${rr}deg)`;
      this.#shockApplied = true;
    } else if (this.#shockApplied) {
      this.#svg.style.transform = '';
      this.#shockApplied = false;
    }
  }

  dispose(): void {
    this.#bag.dispose();
  }

  readonly #onResize = (): void => {
    this.resize();
  };

  readonly #onConfigChange = (next: PeriscopeOpticalConfig): void => {
    if (this.#bag.disposed) return;
    this.#config = next;
    this.#applyStyleTokens();
    this.#rebuildReticle();
    this.resize(this.#viewportW || undefined, this.#viewportH || undefined);
    // Re-apply current bearing & magnification transforms after reticle rebuild.
    if (Number.isFinite(this.#lastBearing) && this.#bearingTape) {
      const shiftX = -(this.#lastBearing * this.#bearingPxPerDeg);
      this.#bearingTape.setAttribute('transform', `translate(${shiftX.toFixed(2)} 0)`);
    }
    if (Number.isFinite(this.#lastMag)) {
      for (const item of this.#magSpans) {
        item.element.classList.toggle('is-active', Math.abs(item.zoom - this.#lastMag) < 0.05);
      }
    }
  };

  #applyStyleTokens(): void {
    const c = this.#config;
    const q = resolvePeriscopeOpticalQuality(this.#quality, c);
    const s = this.element.style;
    s.setProperty('--po-surround', c.aperture.surroundColor);
    s.setProperty('--po-ink', c.reticle.inkColor);
    s.setProperty('--po-halo', c.reticle.haloColor);
    s.setProperty('--po-reticle-opacity', String(c.reticle.opacity));
    s.setProperty('--po-hairline-w', `${c.reticle.hairlineWidthPx}px`);
    s.setProperty('--po-fine-w', `${c.reticle.fineTickWidthPx}px`);
    s.setProperty('--po-major-w', `${c.reticle.majorTickWidthPx}px`);
    s.setProperty('--po-stub-w', `${c.reticle.lowerStubWidthPx}px`);
    s.setProperty('--po-vignette-start', `${Math.round(c.optics.vignetteStart * 100)}%`);
    s.setProperty('--po-vignette-alpha', q.cssVignetteStrength.toFixed(3));
    s.setProperty(
      '--po-edge-feather',
      `${Math.round((1 - c.aperture.edgeFeatherFraction) * 100)}%`,
    );
    s.setProperty('--po-tint-alpha', q.cssTintOpacity.toFixed(3));
    s.setProperty('--po-imperfection-alpha', q.lensImperfectionOpacity.toFixed(3));
    // Ensure shutter element stays referenced and synchronized with CSS transitions.
    this.#shutterEl.dataset['quality'] = this.#quality;
  }

  /**
   * Constructs the UBOAT-inspired Type VIIC Zeiss Strichplatte SVG geometry from the
   * shared optical configuration:
   * - Edge-to-edge ultra-thin horizontal horizon hairline & vertical centerline
   * - Heavier lower vertical plumb stem below the lower angular scale
   * - Internal upper relative-bearing azimuth strip (scrolling smoothly with bearing)
   * - Left vertical stadimeter/elevation ladder (`100`, `50`, `50`) + subtle left horizon angle
   * - Lower horizontal 5° angular deflection scale
   * - Subtle right-side magnification etching (`×1.5 / ×6`)
   */
  #rebuildReticle(): void {
    const r = this.#config.reticle;
    const root = this.#reticleRoot;
    root.replaceChildren();
    this.#magSpans = [];

    const lowerY = HALF + r.lowerBarYFraction * HALF;
    const leftX = HALF + r.leftScaleXFraction * HALF;
    const bearingY = HALF + r.bearingStripYFraction * HALF;

    // 1. Edge-to-edge ultra-thin horizontal horizon line & vertical center line.
    svg('line', { class: 'po-hair', x1: 0, y1: HALF, x2: VIEWBOX_SIZE, y2: HALF }, root);
    svg('line', { class: 'po-hair', x1: HALF, y1: 0, x2: HALF, y2: lowerY }, root);

    // 2. Signature heavier lower vertical plumb/index stem below the lower deflection bar.
    svg('line', { class: 'po-stub', x1: HALF, y1: lowerY, x2: HALF, y2: VIEWBOX_SIZE }, root);

    // 3. Internal upper relative-bearing azimuth strip (smoothly translating tape).
    const dyBearing = bearingY - HALF;
    const bearingChordHalf = Math.sqrt(Math.max(100, HALF * HALF - dyBearing * dyBearing));
    const pxPerDeg = (bearingChordHalf * 2) / Math.max(30, r.bearingSpanDeg);
    this.#bearingPxPerDeg = pxPerDeg;

    const bearingWindow = svg(
      'g',
      { class: 'po-bearing-window', mask: `url(#${this.#bearingMaskId})` },
      root,
    );
    // Subtle horizontal baseline across upper bearing chord.
    svg(
      'line',
      {
        class: 'po-fine',
        x1: HALF - bearingChordHalf,
        y1: bearingY,
        x2: HALF + bearingChordHalf,
        y2: bearingY,
      },
      bearingWindow,
    );

    const tape = svg('g', { class: 'po-bearing-tape' }, bearingWindow);
    let finePath = '';
    let medPath = '';
    let majorPath = '';
    // Cover [-60°, 420°] so any bearing in [0, 360) has continuous seamless markings across the chord.
    for (let deg = -60; deg <= 420; deg++) {
      const x = HALF + deg * pxPerDeg;
      const xs = x.toFixed(1);
      if (deg % 10 === 0) {
        majorPath += `M${xs} ${(bearingY - 12).toFixed(1)}V${bearingY.toFixed(1)}`;
        const label = svg(
          'text',
          {
            class: 'po-label po-bearing-label',
            x: xs,
            y: (bearingY - 17).toFixed(1),
            'text-anchor': 'middle',
          },
          tape,
        );
        label.textContent = formatBearingTapeLabel(deg);
      } else if (deg % 5 === 0) {
        medPath += `M${xs} ${(bearingY - 8.5).toFixed(1)}V${bearingY.toFixed(1)}`;
      } else {
        finePath += `M${xs} ${(bearingY - 4.5).toFixed(1)}V${bearingY.toFixed(1)}`;
      }
    }
    svg('path', { class: 'po-fine', d: finePath }, tape);
    svg('path', { class: 'po-fine', d: medPath }, tape);
    svg('path', { class: 'po-major', d: majorPath }, tape);
    this.#bearingTape = tape;

    // 4. Left vertical stadimeter / elevation ladder (UBOAT-style: 100, 50, horizon, 50).
    const dxLeft = leftX - HALF;
    const leftChordHalf = Math.sqrt(Math.max(100, HALF * HALF - dxLeft * dxLeft));
    svg(
      'line',
      {
        class: 'po-fine',
        x1: leftX,
        y1: HALF - leftChordHalf,
        x2: leftX,
        y2: HALF + leftChordHalf,
      },
      root,
    );

    let stadiaFine = '';
    let stadiaMajor = '';
    for (let units = -100; units <= 125; units += 10) {
      if (units === 0) continue;
      const y = HALF - units * STADIA_STEP_PX;
      if (Math.abs(y - HALF) > leftChordHalf - 16) continue;
      const ys = y.toFixed(1);
      if (units % 50 === 0) {
        stadiaMajor += `M${(leftX - 5).toFixed(1)} ${ys}H${(leftX + 16).toFixed(1)}`;
      } else {
        stadiaFine += `M${leftX.toFixed(1)} ${ys}H${(leftX + 9.5).toFixed(1)}`;
      }
    }
    svg('path', { class: 'po-fine', d: stadiaFine }, root);
    svg('path', { class: 'po-major', d: stadiaMajor }, root);

    for (const val of r.stadiaLabels) {
      const y = HALF - val * STADIA_STEP_PX;
      if (Math.abs(y - HALF) > leftChordHalf - 18) continue;
      const label = svg(
        'text',
        {
          class: 'po-label po-stadia-label',
          x: (leftX - 11).toFixed(1),
          y: (y + 5.5).toFixed(1),
          'text-anchor': 'end',
        },
        root,
      );
      label.textContent = String(Math.abs(val));
    }

    // Subtle etched elevation readout tucked cleanly on the left horizon line.
    const elev = svg(
      'text',
      {
        class: 'po-label po-micro-label',
        x: (leftX - 8).toFixed(1),
        y: (HALF - 6).toFixed(1),
        'text-anchor': 'end',
      },
      root,
    );
    elev.textContent = this.#context === 'gameplay' ? '/0.0°' : '';
    this.#elevationText = elev;
    this.#lastPitchText = elev.textContent;

    // 5. Lower horizontal 5° angular deflection scale bar.
    const dyLower = lowerY - HALF;
    const lowerChordHalf = Math.sqrt(Math.max(100, HALF * HALF - dyLower * dyLower));
    svg(
      'line',
      {
        class: 'po-fine',
        x1: HALF - lowerChordHalf,
        y1: lowerY,
        x2: HALF + lowerChordHalf,
        y2: lowerY,
      },
      root,
    );

    let lowerFine = '';
    let lowerMajor = '';
    const maxDeg = Math.floor((lowerChordHalf - 14) / LOWER_TICK_SPACING_SVG);
    for (let d = -maxDeg; d <= maxDeg; d++) {
      if (d === 0) continue;
      const x = HALF + d * LOWER_TICK_SPACING_SVG;
      const xs = x.toFixed(1);
      if (d % 5 === 0) {
        lowerMajor += `M${xs} ${(lowerY - 17).toFixed(1)}V${(lowerY + 5).toFixed(1)}`;
      } else {
        lowerFine += `M${xs} ${(lowerY - 10).toFixed(1)}V${lowerY.toFixed(1)}`;
      }
    }
    svg('path', { class: 'po-fine', d: lowerFine }, root);
    svg('path', { class: 'po-major', d: lowerMajor }, root);

    for (const mark of r.lowerAngleMarksDeg) {
      const x = HALF + mark * LOWER_TICK_SPACING_SVG;
      if (Math.abs(x - HALF) > lowerChordHalf - 16) continue;
      const label = svg(
        'text',
        {
          class: 'po-label po-lower-label',
          x: x.toFixed(1),
          y: (lowerY + 25).toFixed(1),
          'text-anchor': 'middle',
        },
        root,
      );
      label.textContent = `${Math.abs(mark)}°`;
    }

    // 6. Subtle etched right-side magnification legend (`×1.5 / ×6`).
    if (r.magnificationSteps.length > 0) {
      const magText = svg(
        'text',
        {
          class: 'po-label po-mag-label',
          x: '954',
          y: String(HALF + 19),
          'text-anchor': 'end',
        },
        root,
      );
      r.magnificationSteps.forEach((zoom, idx) => {
        if (idx > 0) {
          const sep = svg('tspan', { class: 'po-mag-sep' }, magText);
          sep.textContent = ' / ';
        }
        const span = svg('tspan', { class: 'po-mag-step' }, magText);
        span.textContent = formatMagnificationEtching(zoom);
        if (this.#context === 'cinematic' && idx === 0) {
          span.classList.add('is-active');
        }
        this.#magSpans.push({ zoom, element: span });
      });
    }
  }
}
