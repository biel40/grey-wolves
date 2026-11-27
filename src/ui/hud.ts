import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import type { DiveState, SimulationSnapshot, TorpedoDoorState } from '../simulation/types.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';
import {
  depthDisplayUnits,
  formatDepth,
  formatDiveState,
  formatHeading,
  formatPeriscopeStatus,
  formatSpeed,
  formatSternTorpedoCount,
  formatTorpedoCount,
  formatTorpedoDoorState,
  getPeriscopeStatus,
  headingDisplayUnits,
  speedDisplayUnits,
  type PeriscopeStatus,
} from './format.ts';

export interface HudOptions {
  readonly scenarioTitle: string;
  readonly maxDepthM: number;
  /** Keel-depth band labelled "Periscope depth" while holding (defaults to the default config). */
  readonly periscopeDepthMinM?: number;
  readonly periscopeDepthMaxM?: number;
  readonly totalTorpedoes: number;
  readonly totalSternTorpedoes?: number;
  /** Short key hints for submarine control, e.g. [['W/S', 'Speed'], ...]. */
  readonly keyHints: ReadonlyArray<readonly [string, string]>;
  /** Contextual hints shown while Free Roam camera is active. */
  readonly freeRoamHints?: ReadonlyArray<readonly [string, string]>;
  readonly onPauseRequested: () => void;
  readonly onPeriscopeToggle: () => void;
  readonly onTorpedoDoorToggle?: () => void;
}

export const CAMERA_MODE_LABELS: Readonly<Record<string, string>> = {
  orbit: 'External · orbit',
  chase: 'External · chase',
  freeRoam: 'Free Roam',
};

interface Gauge {
  readonly value: HTMLElement;
  readonly order: HTMLElement;
  readonly orderValue: HTMLElement;
  lastValue: number;
  lastOrder: number;
}

const TEMPLATE = /* html */ `
<div class="hud" data-testid="hud">
  <header class="hud-top">
    <div class="hud-title">
      <span class="hud-brand">GREY WOLVES</span>
      <span class="hud-scenario" data-hud="scenario"></span>
    </div>
    <div class="hud-status">
      <span class="chip" data-hud="dive-state" role="status" aria-live="polite"></span>
      <button
        type="button"
        class="chip chip-toggle"
        data-hud="periscope"
        aria-pressed="false"
        aria-label="Toggle periscope"
      ></button>
      <button
        type="button"
        class="chip chip-toggle"
        data-hud="torpedo-door"
        aria-pressed="false"
        aria-label="Toggle outer torpedo doors"
      ></button>
      <span class="chip chip-muted" data-hud="torpedoes"></span>
      <span class="chip chip-muted" data-hud="stern-torpedo"></span>
      <span class="chip chip-muted" data-hud="camera"></span>
      <span class="chip chip-alert" data-hud="paused" hidden>Paused</span>
    </div>
    <button type="button" class="hud-button" data-hud="pause-button" aria-label="Pause and show menu">
      <span aria-hidden="true">&#10074;&#10074;</span><span class="hud-button-text">Menu</span><kbd>Esc</kbd>
    </button>
  </header>

  <section class="instruments" aria-label="Instruments">
    <div class="gauge" data-gauge="heading">
      <span class="gauge-label">Heading</span>
      <div class="compass" aria-hidden="true">
        <span class="compass-order" data-hud="compass-order"></span>
        <span class="compass-needle" data-hud="compass-needle"></span>
        <span class="compass-n">N</span>
      </div>
      <output class="gauge-value" data-hud="value"></output>
      <span class="gauge-order" data-hud="order" hidden>ORD <span data-hud="order-value"></span></span>
    </div>
    <div class="gauge" data-gauge="speed">
      <span class="gauge-label">Speed</span>
      <output class="gauge-value" data-hud="value"></output>
      <span class="gauge-order" data-hud="order" hidden>ORD <span data-hud="order-value"></span></span>
    </div>
    <div class="gauge" data-gauge="depth">
      <span class="gauge-label">Depth</span>
      <div class="depth-bar" aria-hidden="true">
        <span class="depth-fill" data-hud="depth-fill"></span>
        <span class="depth-order" data-hud="depth-order"></span>
      </div>
      <output class="gauge-value" data-hud="value"></output>
      <span class="gauge-order" data-hud="order" hidden>ORD <span data-hud="order-value"></span></span>
    </div>
  </section>

  <footer class="hud-hints" data-hud="hints"></footer>
</div>`;

/**
 * Heads-up display (HTML/CSS over the canvas). Shows actual values and, when they
 * differ, the ordered value with an "ORD" text label (never colour alone).
 * DOM writes happen only when a displayed value changes.
 */
export class Hud implements Disposable {
  readonly element: HTMLElement;
  readonly #bag = new DisposableBag();
  readonly #heading: Gauge;
  readonly #speed: Gauge;
  readonly #depth: Gauge;
  readonly #diveState: HTMLElement;
  readonly #periscope: HTMLButtonElement;
  readonly #torpedoDoor: HTMLButtonElement;
  readonly #torpedoes: HTMLElement;
  readonly #sternTorpedo: HTMLElement;
  readonly #camera: HTMLElement;
  readonly #paused: HTMLElement;
  readonly #hints: HTMLElement;
  readonly #compassNeedle: HTMLElement;
  readonly #compassOrder: HTMLElement;
  readonly #depthFill: HTMLElement;
  readonly #depthOrder: HTMLElement;
  readonly #maxDepthM: number;
  readonly #totalTorpedoes: number;
  readonly #totalSternTorpedoes: number;
  readonly #helmHints: ReadonlyArray<readonly [string, string]>;
  readonly #freeRoamHints: ReadonlyArray<readonly [string, string]>;

  #lastDiveState: DiveState | null = null;
  #lastAtPeriscopeDepth = false;
  readonly #periscopeMinM: number;
  readonly #periscopeMaxM: number;
  #lastPeriscopeStatus: PeriscopeStatus | null = null;
  #lastTorpedoDoor: TorpedoDoorState | null = null;
  #lastTorpedoes = -1;
  #lastSternTorpedoes = -1;
  #lastCameraLabel = '';
  #lastFreeRoam: boolean | null = null;
  #lastPaused: boolean | null = null;

  constructor(container: HTMLElement, options: HudOptions) {
    this.#maxDepthM = options.maxDepthM;
    this.#periscopeMinM = options.periscopeDepthMinM ?? DEFAULT_SUBMARINE_CONFIG.periscopeDepthMinM;
    this.#periscopeMaxM = options.periscopeDepthMaxM ?? DEFAULT_SUBMARINE_CONFIG.periscopeDepthMaxM;
    this.#totalTorpedoes = options.totalTorpedoes;
    this.#totalSternTorpedoes =
      options.totalSternTorpedoes ?? DEFAULT_SUBMARINE_CONFIG.initialSternTorpedoes;
    this.#helmHints = options.keyHints;
    this.#freeRoamHints = options.freeRoamHints ?? options.keyHints;
    const root = fromTemplate<HTMLElement>(TEMPLATE);
    this.element = root;

    setText(requireElement(root, '[data-hud="scenario"]', HTMLElement), options.scenarioTitle);
    this.#hints = requireElement(root, '[data-hud="hints"]', HTMLElement);
    this.#renderHints(this.#helmHints);

    this.#heading = createGauge(root, 'heading');
    this.#speed = createGauge(root, 'speed');
    this.#depth = createGauge(root, 'depth');
    this.#diveState = requireElement(root, '[data-hud="dive-state"]', HTMLElement);
    this.#periscope = requireElement(root, '[data-hud="periscope"]', HTMLButtonElement);
    this.#torpedoDoor = requireElement(root, '[data-hud="torpedo-door"]', HTMLButtonElement);
    this.#torpedoes = requireElement(root, '[data-hud="torpedoes"]', HTMLElement);
    this.#sternTorpedo = requireElement(root, '[data-hud="stern-torpedo"]', HTMLElement);
    this.#camera = requireElement(root, '[data-hud="camera"]', HTMLElement);
    this.#paused = requireElement(root, '[data-hud="paused"]', HTMLElement);
    this.#compassNeedle = requireElement(root, '[data-hud="compass-needle"]', HTMLElement);
    this.#compassOrder = requireElement(root, '[data-hud="compass-order"]', HTMLElement);
    this.#depthFill = requireElement(root, '[data-hud="depth-fill"]', HTMLElement);
    this.#depthOrder = requireElement(root, '[data-hud="depth-order"]', HTMLElement);

    this.#bag.listen(this.#periscope, 'click', () => {
      options.onPeriscopeToggle();
      this.#periscope.blur();
    });
    this.#bag.listen(this.#torpedoDoor, 'click', () => {
      options.onTorpedoDoorToggle?.();
      this.#torpedoDoor.blur();
    });
    const pauseButton = requireElement(root, '[data-hud="pause-button"]', HTMLButtonElement);
    this.#bag.listen(pauseButton, 'click', () => options.onPauseRequested());

    container.append(root);
    this.#bag.add(() => root.remove());
  }

  update(snapshot: SimulationSnapshot, cameraMode: string, freeRoamSpeedMps = 0): void {
    const sub = snapshot.submarine;

    const heading = headingDisplayUnits(sub.headingDeg);
    const headingOrder = headingDisplayUnits(sub.targetHeadingDeg);
    if (updateGauge(this.#heading, heading, headingOrder, formatHeading)) {
      this.#compassNeedle.style.setProperty('--angle', `${heading}deg`);
      this.#compassOrder.style.setProperty('--angle', `${headingOrder}deg`);
    }

    updateGauge(
      this.#speed,
      speedDisplayUnits(sub.speedMps),
      speedDisplayUnits(sub.targetSpeedMps),
      formatSpeed,
    );

    const depth = depthDisplayUnits(sub.depthM);
    // Depth is keel depth: a boat surfaced at trim reads its draught, which satisfies a
    // surface order (0), so no ORD label is shown then.
    const depthOrder =
      sub.targetDepthM === 0 && snapshot.diveState === 'surfaced'
        ? depth
        : depthDisplayUnits(sub.targetDepthM);
    if (updateGauge(this.#depth, depth, depthOrder, formatDepth)) {
      this.#depthFill.style.setProperty('--ratio', String(depth / this.#maxDepthM));
      this.#depthOrder.style.setProperty('--ratio', String(depthOrder / this.#maxDepthM));
    }

    const atPeriscopeDepth =
      snapshot.diveState === 'submerged' &&
      sub.depthM >= this.#periscopeMinM &&
      sub.depthM <= this.#periscopeMaxM;
    if (
      snapshot.diveState !== this.#lastDiveState ||
      atPeriscopeDepth !== this.#lastAtPeriscopeDepth
    ) {
      this.#lastDiveState = snapshot.diveState;
      this.#lastAtPeriscopeDepth = atPeriscopeDepth;
      setText(this.#diveState, formatDiveState(snapshot.diveState, atPeriscopeDepth));
      this.#diveState.dataset['state'] = snapshot.diveState;
    }

    const scopeStatus = getPeriscopeStatus(sub.periscopeRaised, sub.periscopeExtension);
    if (scopeStatus !== this.#lastPeriscopeStatus) {
      this.#lastPeriscopeStatus = scopeStatus;
      setText(this.#periscope, formatPeriscopeStatus(scopeStatus));
      this.#periscope.dataset['state'] = scopeStatus;
      this.#periscope.setAttribute('aria-pressed', String(sub.periscopeRaised));
    }

    if (sub.torpedoDoorState !== this.#lastTorpedoDoor) {
      this.#lastTorpedoDoor = sub.torpedoDoorState;
      setText(this.#torpedoDoor, formatTorpedoDoorState(sub.torpedoDoorState));
      this.#torpedoDoor.dataset['state'] = sub.torpedoDoorState.toLowerCase();
      this.#torpedoDoor.setAttribute(
        'aria-pressed',
        String(sub.torpedoDoorState === 'OPEN' || sub.torpedoDoorState === 'OPENING'),
      );
    }

    if (sub.torpedoesRemaining !== this.#lastTorpedoes) {
      this.#lastTorpedoes = sub.torpedoesRemaining;
      setText(this.#torpedoes, formatTorpedoCount(sub.torpedoesRemaining, this.#totalTorpedoes));
      this.#torpedoes.dataset['empty'] = String(sub.torpedoesRemaining === 0);
    }

    if (sub.sternTorpedoesRemaining !== this.#lastSternTorpedoes) {
      this.#lastSternTorpedoes = sub.sternTorpedoesRemaining;
      setText(
        this.#sternTorpedo,
        formatSternTorpedoCount(sub.sternTorpedoesRemaining, this.#totalSternTorpedoes),
      );
      this.#sternTorpedo.dataset['empty'] = String(sub.sternTorpedoesRemaining === 0);
    }

    const isFreeRoam = cameraMode === 'freeRoam';
    const cameraLabel = isFreeRoam
      ? `${CAMERA_MODE_LABELS['freeRoam']} · ${Math.round(freeRoamSpeedMps)} m/s`
      : (CAMERA_MODE_LABELS[cameraMode] ?? cameraMode);
    if (cameraLabel !== this.#lastCameraLabel) {
      this.#lastCameraLabel = cameraLabel;
      setText(this.#camera, cameraLabel);
      this.#camera.dataset['mode'] = cameraMode;
    }

    if (isFreeRoam !== this.#lastFreeRoam) {
      this.#lastFreeRoam = isFreeRoam;
      this.#renderHints(isFreeRoam ? this.#freeRoamHints : this.#helmHints);
    }

    if (snapshot.paused !== this.#lastPaused) {
      this.#lastPaused = snapshot.paused;
      this.#paused.hidden = !snapshot.paused;
      this.element.classList.toggle('is-paused', snapshot.paused);
    }
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #renderHints(items: ReadonlyArray<readonly [string, string]>): void {
    this.#hints.replaceChildren();
    for (const [keys, label] of items) {
      const item = document.createElement('span');
      item.className = 'hint';
      const kbd = document.createElement('kbd');
      kbd.textContent = keys;
      item.append(kbd, ` ${label}`);
      this.#hints.append(item);
    }
  }
}

function createGauge(root: HTMLElement, name: string): Gauge {
  const gauge = requireElement(root, `[data-gauge="${name}"]`, HTMLElement);
  return {
    value: requireElement(gauge, '[data-hud="value"]', HTMLElement),
    order: requireElement(gauge, '[data-hud="order"]', HTMLElement),
    orderValue: requireElement(gauge, '[data-hud="order-value"]', HTMLElement),
    lastValue: Number.NaN,
    lastOrder: Number.NaN,
  };
}

/** Returns true when anything visible changed. */
function updateGauge(
  gauge: Gauge,
  value: number,
  order: number,
  format: (units: number) => string,
): boolean {
  if (value === gauge.lastValue && order === gauge.lastOrder) return false;
  if (value !== gauge.lastValue) setText(gauge.value, format(value));
  if (order !== gauge.lastOrder) setText(gauge.orderValue, format(order));
  gauge.order.hidden = value === order;
  gauge.lastValue = value;
  gauge.lastOrder = order;
  return true;
}
