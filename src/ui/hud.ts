import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type { DiveState, SimulationSnapshot } from '../simulation/types.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';
import {
  depthDisplayUnits,
  formatDepth,
  formatDiveState,
  formatHeading,
  formatSpeed,
  headingDisplayUnits,
  speedDisplayUnits,
} from './format.ts';

export interface HudOptions {
  readonly scenarioTitle: string;
  readonly maxDepthM: number;
  /** Short key hints, e.g. [['W/S', 'Speed'], ...]. */
  readonly keyHints: ReadonlyArray<readonly [string, string]>;
  readonly onPauseRequested: () => void;
}

export const CAMERA_MODE_LABELS: Readonly<Record<string, string>> = {
  orbit: 'External · orbit',
  chase: 'External · chase',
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
  readonly #camera: HTMLElement;
  readonly #paused: HTMLElement;
  readonly #compassNeedle: HTMLElement;
  readonly #compassOrder: HTMLElement;
  readonly #depthFill: HTMLElement;
  readonly #depthOrder: HTMLElement;
  readonly #maxDepthM: number;
  #lastDiveState: DiveState | null = null;
  #lastCameraMode = '';
  #lastPaused: boolean | null = null;

  constructor(container: HTMLElement, options: HudOptions) {
    this.#maxDepthM = options.maxDepthM;
    const root = fromTemplate<HTMLElement>(TEMPLATE);
    this.element = root;

    setText(requireElement(root, '[data-hud="scenario"]', HTMLElement), options.scenarioTitle);
    const hints = requireElement(root, '[data-hud="hints"]', HTMLElement);
    for (const [keys, label] of options.keyHints) {
      const item = document.createElement('span');
      item.className = 'hint';
      const kbd = document.createElement('kbd');
      kbd.textContent = keys;
      item.append(kbd, ` ${label}`);
      hints.append(item);
    }

    this.#heading = createGauge(root, 'heading');
    this.#speed = createGauge(root, 'speed');
    this.#depth = createGauge(root, 'depth');
    this.#diveState = requireElement(root, '[data-hud="dive-state"]', HTMLElement);
    this.#camera = requireElement(root, '[data-hud="camera"]', HTMLElement);
    this.#paused = requireElement(root, '[data-hud="paused"]', HTMLElement);
    this.#compassNeedle = requireElement(root, '[data-hud="compass-needle"]', HTMLElement);
    this.#compassOrder = requireElement(root, '[data-hud="compass-order"]', HTMLElement);
    this.#depthFill = requireElement(root, '[data-hud="depth-fill"]', HTMLElement);
    this.#depthOrder = requireElement(root, '[data-hud="depth-order"]', HTMLElement);

    const pauseButton = requireElement(root, '[data-hud="pause-button"]', HTMLButtonElement);
    this.#bag.listen(pauseButton, 'click', () => options.onPauseRequested());

    container.append(root);
    this.#bag.add(() => root.remove());
  }

  update(snapshot: SimulationSnapshot, cameraMode: string): void {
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
    const depthOrder = depthDisplayUnits(sub.targetDepthM);
    if (updateGauge(this.#depth, depth, depthOrder, formatDepth)) {
      this.#depthFill.style.setProperty('--ratio', String(depth / this.#maxDepthM));
      this.#depthOrder.style.setProperty('--ratio', String(depthOrder / this.#maxDepthM));
    }

    if (snapshot.diveState !== this.#lastDiveState) {
      this.#lastDiveState = snapshot.diveState;
      setText(this.#diveState, formatDiveState(snapshot.diveState));
      this.#diveState.dataset['state'] = snapshot.diveState;
    }
    if (cameraMode !== this.#lastCameraMode) {
      this.#lastCameraMode = cameraMode;
      setText(this.#camera, CAMERA_MODE_LABELS[cameraMode] ?? cameraMode);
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
