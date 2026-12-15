import type { InputAction } from '../core/input/actions.ts';
import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { t as tr, type MessageKey } from '../i18n/index.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { clamp, normalizeHeadingDeg } from '../simulation/math.ts';
import { ENGINE_ORDER_IDS, type PropulsionMode } from '../simulation/propulsion.ts';
import type { SimulationSnapshot, SubmarineState } from '../simulation/types.ts';
import {
  arcPath,
  lamp,
  pointerAngleDeg,
  polar,
  setDisabled,
  setLamp,
  setPressed,
  setTip,
  svg,
  unwrapDeg,
  type LampState,
} from './components.ts';
import { setText } from './dom.ts';
import { ENGINE_ORDERS, engineOrderPosition } from './helmController.ts';
import { knotsToMps, mpsToKnots } from './units.ts';

/**
 * Type VII-C naval navigation instrumentation (Silent Hunter III inspired, original art):
 *
 * 1. MASCHINEN — Engine Telegraph (10 discrete orders) <-> Analog Speedometer (knots).
 * 2. KURS      — 360° Gyro-Repeater Compass <-> Rudder Indicator & Manual Helm.
 * 3. TIEFE     — Authentic German Tiefenmesser with selectable Precision (0–25 m) and
 *                Deep Navigation (0–200 m) scales using real pressure-hull thresholds.
 * 4. Dive Controls — Five physical naval push-buttons with live order/availability states.
 *
 * Every SVG dial is constructed once (static layers separated from dynamic needles).
 * Needles advance via critically-damped mechanical interpolation with zero overshoot and
 * zero per-frame allocations; DOM transforms are only written when the angle changes.
 * Orders always flow through callbacks into the existing simulation; no state is duplicated.
 */

// ---------------------------------------------------------------------------
// Shared mechanical needle dynamics & shell helpers
// ---------------------------------------------------------------------------

/** Depth-gauge fallback warning bands as fractions of `maxDepthM` (provisional, configurable). */
export interface DepthGaugeZones {
  readonly warnFrom: number;
  readonly alertFrom: number;
}

export const DEFAULT_DEPTH_GAUGE_ZONES: DepthGaugeZones = Object.freeze({
  warnFrom: 0.75,
  alertFrom: 0.9,
});

/**
 * Critically-damped (zeta = 1) mechanical needle interpolator.
 * Moves smoothly toward `target` with zero bounce or oscillation and settles cleanly so
 * settled needles perform zero DOM writes.
 */
export class NeedleDamper {
  readonly #omega: number;
  readonly #epsilon: number;
  #value = Number.NaN;
  #velocity = 0;

  constructor(omegaRadPerS = 16, epsilonDeg = 0.025) {
    this.#omega = omegaRadPerS;
    this.#epsilon = epsilonDeg;
  }

  get value(): number {
    return this.#value;
  }

  /** Resets position and velocity (e.g. when snapping after a scale change if desired). */
  snap(value: number): number {
    this.#value = value;
    this.#velocity = 0;
    return value;
  }

  /**
   * Advances the damper toward `target` over `dtS`.
   * Snaps immediately on the first call or when `dtS <= 0` (e.g. initial frame or reduced motion).
   */
  step(target: number, dtS: number): number {
    if (!Number.isFinite(this.#value) || dtS <= 0 || !Number.isFinite(dtS)) {
      return this.snap(target);
    }
    const clampedDt = Math.min(dtS, 0.1);
    const x0 = this.#value - target;
    if (Math.abs(x0) < this.#epsilon && Math.abs(this.#velocity) < 0.08) {
      return this.snap(target);
    }
    const w = this.#omega;
    const exp = Math.exp(-w * clampedDt);
    const c2 = this.#velocity + w * x0;
    const x1 = (x0 + c2 * clampedDt) * exp;
    const v1 = (this.#velocity - w * c2 * clampedDt) * exp;
    if (Math.abs(x1) < this.#epsilon && Math.abs(v1) < 0.08) {
      return this.snap(target);
    }
    this.#value = target + x1;
    this.#velocity = v1;
    return this.#value;
  }

  /** Same as `step`, but unwraps `targetDeg` across 0°/360° to always take the shortest arc. */
  stepWrapped(targetDeg: number, dtS: number): number {
    const unwrapped = unwrapDeg(this.#value, targetDeg);
    return this.step(unwrapped, dtS);
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Rotates an SVG needle only when the quantized angle (0.01 deg) actually changes. */
class Rotator {
  readonly #element: SVGElement;
  #lastKey = Number.NaN;

  constructor(element: SVGElement) {
    this.#element = element;
  }

  apply(deg: number): void {
    const key = Math.round(deg * 100);
    if (key === this.#lastKey) return;
    this.#lastKey = key;
    this.#element.style.transform = `rotate(${(key / 100).toFixed(2)}deg)`;
  }
}

interface Readout {
  readonly root: HTMLElement;
  readonly lampEl: HTMLSpanElement;
  readonly tag: HTMLSpanElement;
  readonly value: HTMLOutputElement;
  readonly order: HTMLSpanElement;
  readonly orderValue: HTMLSpanElement;
}

function createReadout(tagText: string): Readout {
  const root = document.createElement('div');
  root.className = 'readout';
  const lampEl = lamp('off');
  lampEl.classList.add('readout-lamp');
  const tag = document.createElement('span');
  tag.className = 'readout-tag';
  tag.textContent = tagText;
  const value = document.createElement('output');
  value.className = 'gauge-value';
  value.dataset['hud'] = 'value';
  const order = document.createElement('span');
  order.className = 'gauge-order';
  order.dataset['hud'] = 'order';
  order.hidden = true;
  const orderValue = document.createElement('span');
  orderValue.dataset['hud'] = 'order-value';
  order.append(orderValue);
  root.append(lampEl, tag, value, order);
  return { root, lampEl, tag, value, order, orderValue };
}

interface InstrumentShell {
  readonly root: HTMLElement;
  readonly plateText: HTMLSpanElement;
  readonly well: HTMLElement;
  readonly dial: SVGSVGElement;
  readonly primaryLayer: SVGGElement;
  readonly secondaryLayer: SVGGElement;
  readonly footerLabel: HTMLSpanElement;
  readonly modeButton: HTMLButtonElement;
  readonly modeBadge: HTMLSpanElement;
}

/**
 * Builds the physical housing of a single independent instrument module:
 * engraved metallic nameplate, machined blued-steel bezel, recessed ivory dial face,
 * static glass reflection overlay, and footer mode switcher.
 */
function createShell(
  name: string,
  plateLabel: string,
  modeCaption: string,
  initialMode: string,
  toggleTip: string,
  onToggle: () => void,
  signal: AbortSignal,
): InstrumentShell {
  const root = document.createElement('div');
  root.className = 'instrument';
  root.dataset['gauge'] = name;
  root.dataset['mode'] = initialMode;

  // Engraved metallic nameplate
  const plate = document.createElement('div');
  plate.className = 'instrument-plate';
  const plateText = document.createElement('span');
  plateText.className = 'instrument-plate-text';
  plateText.textContent = plateLabel;
  plate.append(plateText);

  // Dial well (wraps SVG + optional out-of-range indicator)
  const well = document.createElement('div');
  well.className = 'dial-well';

  const dial = svg('svg', {
    viewBox: '-64 -64 128 128',
    class: 'dial',
    tabindex: 0,
    role: 'slider',
  });
  dial.dataset['uiControl'] = '';
  dial.dataset['interactive'] = '';

  // Static housing layers (outer blued-steel bezel, inner chamfer, thin brass ring, ivory face)
  svg('circle', { r: 62.5, class: 'bezel-outer' }, dial);
  svg('circle', { r: 56.5, class: 'bezel-inner' }, dial);
  svg('circle', { r: 52.6, class: 'bezel-brass' }, dial);
  svg('circle', { r: 51.2, class: 'face' }, dial);

  // Dual face layers (both mounted once, switched cleanly via CSS)
  const primaryLayer = svg('g', { class: 'face-layer face-primary' }, dial);
  const secondaryLayer = svg('g', { class: 'face-layer face-secondary' }, dial);

  // Static contact shadow beneath bezel + subtle static glass reflection (topmost non-interactive)
  svg('circle', { r: 51.2, class: 'face-shadow' }, dial);
  svg('circle', { r: 51.2, class: 'dial-glass' }, dial);
  svg('path', { d: arcPath(48.8, -58, 12), class: 'dial-glass-rim' }, dial);

  well.append(dial);

  // Footer: localized instrument name + discrete mechanical mode-switch button
  const footer = document.createElement('div');
  footer.className = 'instrument-footer';
  const footerLabel = document.createElement('span');
  footerLabel.className = 'instrument-mode-label';
  footerLabel.textContent = modeCaption;

  const modeButton = document.createElement('button');
  modeButton.type = 'button';
  modeButton.className = 'mode-toggle';
  modeButton.dataset['hud'] = 'mode-toggle';
  modeButton.setAttribute('aria-label', toggleTip);
  setTip(modeButton, toggleTip);
  const modeBadge = document.createElement('span');
  modeBadge.className = 'mode-toggle-badge';
  const arrow = document.createElement('span');
  arrow.className = 'mode-toggle-icon';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '⇄';
  modeButton.append(modeBadge, arrow);
  modeButton.addEventListener('click', onToggle, { signal });

  footer.append(footerLabel, modeButton);
  root.append(plate, well, footer);
  return {
    root,
    plateText,
    well,
    dial,
    primaryLayer,
    secondaryLayer,
    footerLabel,
    modeButton,
    modeBadge,
  };
}

/**
 * Authentic WWII German naval instrument needle:
 * tapered blued-steel blade, pierced ring counterweight tail, subtle offset drop shadow,
 * and machined center pivot hub (zero dynamic blur filters).
 */
function createMechanicalNeedle(
  parent: SVGElement,
  tipLength: number,
  style: 'standard' | 'tiefenmesser' | 'telegraph' | 'rudder' = 'standard',
): SVGGElement {
  const group = svg('g', { class: 'needle' }, parent);
  let bladePath: string;
  let tailPath: string;
  if (style === 'tiefenmesser') {
    // Classic Kriegsmarine Tiefenmesser spear-tip blade with pierced circular counterweight
    bladePath = `M0 ${-tipLength}L1.5 ${-tipLength + 9}L2.3 -3L1.7 5L-1.7 5L-2.3 -3L-1.5 ${-tipLength + 9}Z`;
    tailPath = 'M-1.5 5L1.5 5L2.4 13.5A4.2 4.2 0 1 1 -2.4 13.5Z';
  } else if (style === 'telegraph') {
    // Heavy Maschinentelegraf order handle pointer with spade counterweight
    bladePath = `M0 ${-tipLength}L2.8 ${-tipLength + 8}L2.3 -4L2.3 5L-2.3 5L-2.3 -4L-2.8 ${-tipLength + 8}Z`;
    tailPath = 'M-2.2 5L2.2 5L3.8 14L0 17.5L-3.8 14Z';
  } else if (style === 'rudder') {
    // Bold rudder helm indicator blade
    bladePath = `M0 ${-tipLength}L2.6 -6L2.1 5L-2.1 5L-2.6 -6Z`;
    tailPath = 'M-2 5L2 5L3 13L-3 13Z';
  } else {
    // Gyro-repeater compass needle
    bladePath = `M0 ${-tipLength}L2.3 -5L1.8 5L-1.8 5L-2.3 -5Z`;
    tailPath = 'M-1.6 5L1.6 5L2.6 14L0 17L-2.6 14Z';
  }
  // Offset shadow behind blade (no SVG blur filter cost)
  const shadow = svg('g', { class: 'needle-shadow', transform: 'translate(1.1, 1.5)' }, group);
  svg('path', { d: bladePath }, shadow);
  svg('path', { d: tailPath }, shadow);

  svg('path', { d: bladePath, class: 'needle-blade' }, group);
  svg('path', { d: tailPath, class: 'needle-tail' }, group);
  if (style === 'tiefenmesser') {
    // Pierced counterweight eye
    svg('circle', { cx: 0, cy: 14.2, r: 2.1, class: 'needle-counterweight-hole' }, group);
  }
  return group;
}

/** Independent aged-brass order bug riding along the outer dial rim. */
function createOrderBug(parent: SVGElement): SVGGElement {
  const group = svg('g', { class: 'order-marker' }, parent);
  svg('path', { d: 'M0 -49.5L-4.4 -57.2L4.4 -57.2Z', class: 'order-bug-body' }, group);
  svg('path', { d: 'M0 -50.8L-2.2 -55.8L2.2 -55.8Z', class: 'order-bug-core' }, group);
  return group;
}

/** Machined two-piece center pivot cap (steel collar + aged brass slotted nut). */
function createPivotHub(parent: SVGElement, radius = 5.4): void {
  svg('circle', { r: radius, class: 'hub' }, parent);
  svg('circle', { r: radius * 0.56, class: 'hub-brass' }, parent);
  svg(
    'line',
    {
      x1: -radius * 0.38,
      y1: -radius * 0.14,
      x2: radius * 0.38,
      y2: radius * 0.14,
      class: 'hub-slot',
    },
    parent,
  );
}

/** Mechanical stop pin drawn on limited-sweep dials (e.g. Tiefenmesser 25 m / 200 m stops). */
function createStopPin(parent: SVGElement, angleDeg: number): void {
  const p = polar(47.2, angleDeg);
  svg('circle', { cx: p.x.toFixed(2), cy: p.y.toFixed(2), r: 1.45, class: 'stop-pin' }, parent);
}

/** Drag-to-order helper shared by the dials. Returns the live drag angle via callbacks. */
function bindDialDrag(
  dial: SVGSVGElement,
  signal: AbortSignal,
  canDrag: (event: PointerEvent) => boolean,
  onMove: (angleDeg: number) => void,
  onCommit: (angleDeg: number) => void,
  onCancel: () => void,
): void {
  let pointer: number | null = null;
  dial.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0) return;
      if (!canDrag(event)) return;
      pointer = event.pointerId;
      dial.setPointerCapture?.(event.pointerId);
      onMove(pointerAngleDeg(dial, event.clientX, event.clientY));
      event.preventDefault();
    },
    { signal },
  );
  dial.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== pointer) return;
      onMove(pointerAngleDeg(dial, event.clientX, event.clientY));
    },
    { signal },
  );
  dial.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      onCommit(pointerAngleDeg(dial, event.clientX, event.clientY));
    },
    { signal },
  );
  const cancel = (event: PointerEvent): void => {
    if (event.pointerId !== pointer) return;
    pointer = null;
    onCancel();
  };
  dial.addEventListener('pointercancel', cancel, { signal });
  dial.addEventListener('lostpointercapture', cancel, { signal });
}

// ---------------------------------------------------------------------------
// 1. Engine Telegraph <-> Analog Speedometer (MASCHINEN / FAHRTMESSER)
// ---------------------------------------------------------------------------

export type TelegraphMode = 'telegraph' | 'speedometer';

export interface TelegraphCallbacks {
  /** Index into ENGINE_ORDERS (0 = backEmergency ... 9 = aheadFlank). */
  readonly onEngineOrder: (index: number) => void;
  /** Optional direct speed order in m/s (from speedometer dial drag). */
  readonly onOrderSpeed?: (speedMps: number) => void;
  readonly onModeChange?: (mode: TelegraphMode) => void;
}

const TELEGRAPH_SWEEP_DEG = 125;
export const SPEEDOMETER_MIN_KN = -4;
export const SPEEDOMETER_MAX_KN = 20;
const SPEEDOMETER_SWEEP_DEG = 135;

/** Dial angle of a continuous telegraph position (0 = full astern ... 9 = flank). */
export function telegraphAngleDeg(position: number): number {
  const last = ENGINE_ORDERS.length - 1;
  return -TELEGRAPH_SWEEP_DEG + (position / last) * 2 * TELEGRAPH_SWEEP_DEG;
}

/** Dial angle for a knot reading on the analog speedometer (-4..20 kn across -135°..+135°). */
export function speedometerAngleDeg(knots: number): number {
  const clamped = clamp(knots, SPEEDOMETER_MIN_KN, SPEEDOMETER_MAX_KN);
  const ratio = (clamped - SPEEDOMETER_MIN_KN) / (SPEEDOMETER_MAX_KN - SPEEDOMETER_MIN_KN);
  return -SPEEDOMETER_SWEEP_DEG + ratio * 2 * SPEEDOMETER_SWEEP_DEG;
}

/** Converts a pointer angle on the speedometer face into an ordered speed in knots (whole knots). */
export function speedKnotsFromAngle(
  angleDeg: number,
  config: SubmarineConfig,
  mode: PropulsionMode,
): number {
  const signed = angleDeg > 180 ? angleDeg - 360 : angleDeg;
  const clamped = clamp(signed, -SPEEDOMETER_SWEEP_DEG, SPEEDOMETER_SWEEP_DEG);
  const ratio = (clamped + SPEEDOMETER_SWEEP_DEG) / (2 * SPEEDOMETER_SWEEP_DEG);
  const rawKn = SPEEDOMETER_MIN_KN + ratio * (SPEEDOMETER_MAX_KN - SPEEDOMETER_MIN_KN);
  const minKn = -mpsToKnots(config.maxReverseSpeedMps);
  const maxKn = mpsToKnots(
    mode === 'diesel' ? config.maxSpeedSurfacedMps : config.maxSpeedSubmergedMps,
  );
  const snapped = Math.round(rawKn);
  return clamp(snapped, Math.ceil(minKn), Math.floor(maxKn));
}

export class TelegraphInstrument {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #callbacks: TelegraphCallbacks;
  readonly #shell: InstrumentShell;
  readonly #readout: Readout;

  // Telegraph layer elements
  readonly #sectors: SVGPathElement[] = [];
  readonly #driveText: SVGTextElement;
  readonly #leverRot: Rotator;
  readonly #replyRot: Rotator;
  readonly #leverDamper = new NeedleDamper(22, 0.03);
  readonly #replyDamper = new NeedleDamper(15, 0.03);

  // Speedometer layer elements
  readonly #speedNeedleRot: Rotator;
  readonly #speedOrderRot: Rotator;
  readonly #speedDrag: SVGLineElement;
  readonly #speedNeedleDamper = new NeedleDamper(14, 0.03);
  readonly #speedOrderDamper = new NeedleDamper(20, 0.03);

  #mode: TelegraphMode = 'telegraph';
  #driveMode: PropulsionMode = 'diesel';
  #lastValueUnits = Number.NaN;
  #lastOrderUnits = Number.NaN;
  #orderPosition = 4;
  #activeSectorIndex = -1;
  #lastDriveText = '';

  constructor(config: SubmarineConfig, callbacks: TelegraphCallbacks, signal: AbortSignal) {
    this.#config = config;
    this.#callbacks = callbacks;

    this.#shell = createShell(
      'speed',
      tr('instr.telegraphPlate'),
      tr('instr.telegraphModeLabel'),
      'telegraph',
      tr('instr.switchToSpeedometer'),
      () => this.toggleMode(),
      signal,
    );
    this.element = this.#shell.root;

    const { dial, primaryLayer, secondaryLayer } = this.#shell;
    dial.setAttribute('aria-label', tr('instr.telegraphAria'));
    dial.setAttribute('aria-valuemin', '0');
    dial.setAttribute('aria-valuemax', String(ENGINE_ORDERS.length - 1));
    setTip(this.element, tr('instr.telegraphTip'));

    // --- Layer 1: Engine Telegraph (MASCHINEN) ---
    const step = (2 * TELEGRAPH_SWEEP_DEG) / (ENGINE_ORDERS.length - 1);
    const stopIndex = ENGINE_ORDERS.findIndex((o) => o.id === 'allStop');
    const stopAngle = telegraphAngleDeg(stopIndex >= 0 ? stopIndex : 4);
    const stopLo = stopAngle - step / 2;
    const stopHi = stopAngle + step / 2;

    // Outer colored bands: crimson astern, olive-green ahead, dark stop cap
    svg(
      'path',
      {
        d: arcPath(47.2, -TELEGRAPH_SWEEP_DEG - step / 2, stopLo),
        class: 'zone zone-astern',
        'stroke-width': 6.8,
      },
      primaryLayer,
    );
    svg(
      'path',
      {
        d: arcPath(47.2, stopHi, TELEGRAPH_SWEEP_DEG + step / 2),
        class: 'zone zone-ahead',
        'stroke-width': 6.8,
      },
      primaryLayer,
    );
    svg(
      'path',
      {
        d: arcPath(47.2, stopLo, stopHi),
        class: 'zone zone-stop',
        'stroke-width': 6.8,
      },
      primaryLayer,
    );

    // Inner & outer concentric engraved calibration rings
    svg('circle', { r: 50.6, class: 'dial-ring' }, primaryLayer);
    svg('circle', { r: 43.8, class: 'dial-ring-fine' }, primaryLayer);
    svg('circle', { r: 23.5, class: 'dial-ring-inner' }, primaryLayer);

    ENGINE_ORDERS.forEach((order, index) => {
      const angle = telegraphAngleDeg(index);
      const a1 = angle - step / 2;
      const a2 = angle + step / 2;
      const o1 = polar(50.6, a1);
      const o2 = polar(50.6, a2);
      const i1 = polar(19, a1);
      const i2 = polar(19, a2);
      const sector = svg(
        'path',
        {
          d: `M${i1.x.toFixed(2)} ${i1.y.toFixed(2)}L${o1.x.toFixed(2)} ${o1.y.toFixed(2)}A50.6 50.6 0 0 1 ${o2.x.toFixed(2)} ${o2.y.toFixed(2)}L${i2.x.toFixed(2)} ${i2.y.toFixed(2)}A19 19 0 0 0 ${i1.x.toFixed(2)} ${i1.y.toFixed(2)}Z`,
          class: 'sector',
        },
        primaryLayer,
      );
      sector.dataset['index'] = String(index);
      const title = svg('title', {}, sector);
      title.textContent = order.label;
      sector.addEventListener(
        'click',
        () => {
          if (this.#mode === 'telegraph') callbacks.onEngineOrder(index);
        },
        { signal },
      );
      this.#sectors.push(sector);

      // Radial sector divider line
      const d1 = polar(50.6, a1);
      const d2 = polar(24, a1);
      svg(
        'line',
        {
          x1: d1.x.toFixed(2),
          y1: d1.y.toFixed(2),
          x2: d2.x.toFixed(2),
          y2: d2.y.toFixed(2),
          class: 'sector-divider',
        },
        primaryLayer,
      );
      if (index === ENGINE_ORDERS.length - 1) {
        const e1 = polar(50.6, a2);
        const e2 = polar(24, a2);
        svg(
          'line',
          {
            x1: e1.x.toFixed(2),
            y1: e1.y.toFixed(2),
            x2: e2.x.toFixed(2),
            y2: e2.y.toFixed(2),
            class: 'sector-divider',
          },
          primaryLayer,
        );
      }

      // Detent tick
      const t1 = polar(50.5, angle);
      const t2 = polar(45.5, angle);
      svg(
        'line',
        {
          x1: t1.x.toFixed(2),
          y1: t1.y.toFixed(2),
          x2: t2.x.toFixed(2),
          y2: t2.y.toFixed(2),
          class: 'tick tick-major',
        },
        primaryLayer,
      );

      // Tangential readable sector engraving
      const p = polar(35.8, angle);
      const textAngle = angle > 95 ? angle - 180 : angle < -95 ? angle + 180 : angle;
      const toneClass = order.id.startsWith('back')
        ? 'sector-astern-text'
        : order.id === 'allStop'
          ? 'sector-stop-text'
          : 'sector-ahead-text';
      const text = svg(
        'text',
        {
          x: p.x.toFixed(2),
          y: p.y.toFixed(2),
          transform: `rotate(${textAngle.toFixed(1)} ${p.x.toFixed(2)} ${p.y.toFixed(2)})`,
          class: `dial-text dial-text-sector ${toneClass}`,
        },
        primaryLayer,
      );
      text.textContent = order.mark;
    });

    // Lower dial engraved unit & active propulsion drive plate
    const unitLabel = svg(
      'text',
      { x: 0, y: 24, class: 'dial-text dial-text-engraved' },
      primaryLayer,
    );
    unitLabel.textContent = tr('instr.telegraphUnit');
    this.#driveText = svg(
      'text',
      { x: 0, y: 34, class: 'dial-text dial-text-drive' },
      primaryLayer,
    );
    this.#driveText.textContent = tr('instr.driveDiesel');

    // Secondary reply/actual speed pointer + primary mechanical order lever
    const reply = svg('g', { class: 'reply-needle' }, primaryLayer);
    svg('path', { d: 'M0 -34L1.7 -4L-1.7 -4Z' }, reply);
    this.#replyRot = new Rotator(reply);

    const lever = createMechanicalNeedle(primaryLayer, 45.5, 'telegraph');
    lever.classList.add('lever');
    this.#leverRot = new Rotator(lever);
    createPivotHub(primaryLayer, 5.6);

    // --- Layer 2: Analog Speedometer (FAHRTMESSER) ---
    svg(
      'path',
      {
        d: arcPath(47.4, speedometerAngleDeg(SPEEDOMETER_MIN_KN), speedometerAngleDeg(0)),
        class: 'zone zone-astern',
        'stroke-width': 5.2,
      },
      secondaryLayer,
    );
    svg(
      'path',
      {
        d: arcPath(47.4, speedometerAngleDeg(0), speedometerAngleDeg(SPEEDOMETER_MAX_KN)),
        class: 'zone zone-ahead',
        'stroke-width': 3.6,
      },
      secondaryLayer,
    );
    svg('circle', { r: 50.6, class: 'dial-ring' }, secondaryLayer);
    svg('circle', { r: 44.6, class: 'dial-ring-fine' }, secondaryLayer);

    // Submerged electric-drive top-speed reference tick
    const submergedMaxKn = mpsToKnots(config.maxSpeedSubmergedMps);
    const subMaxAngle = speedometerAngleDeg(submergedMaxKn);
    const smA = polar(50.5, subMaxAngle);
    const smB = polar(42.5, subMaxAngle);
    svg(
      'line',
      {
        x1: smA.x.toFixed(2),
        y1: smA.y.toFixed(2),
        x2: smB.x.toFixed(2),
        y2: smB.y.toFixed(2),
        class: 'tick-reference',
      },
      secondaryLayer,
    );

    for (let kn = SPEEDOMETER_MIN_KN; kn <= SPEEDOMETER_MAX_KN; kn += 1) {
      const angle = speedometerAngleDeg(kn);
      const isMajor = kn % 4 === 0 || kn === 0;
      const isMid = kn % 2 === 0;
      const len = isMajor ? 7 : isMid ? 4.8 : 2.8;
      const a = polar(50.4, angle);
      const b = polar(50.4 - len, angle);
      svg(
        'line',
        {
          x1: a.x.toFixed(2),
          y1: a.y.toFixed(2),
          x2: b.x.toFixed(2),
          y2: b.y.toFixed(2),
          class: isMajor ? 'tick tick-major' : isMid ? 'tick tick-mid' : 'tick',
        },
        secondaryLayer,
      );
      if (isMajor) {
        const p = polar(35.8, angle);
        const text = svg(
          'text',
          {
            x: p.x.toFixed(2),
            y: p.y.toFixed(2),
            class: `dial-text dial-text-num ${kn < 0 ? 'sector-astern-text' : ''}`,
          },
          secondaryLayer,
        );
        text.textContent = String(kn);
      }
    }
    const speedUnit = svg(
      'text',
      { x: 0, y: 24, class: 'dial-text dial-text-engraved' },
      secondaryLayer,
    );
    speedUnit.textContent = tr('instr.speedUnit');

    this.#speedDrag = svg(
      'line',
      { x1: 0, y1: 0, x2: 0, y2: -49, class: 'drag-marker' },
      secondaryLayer,
    );
    this.#speedDrag.style.display = 'none';
    const speedOrderBug = createOrderBug(secondaryLayer);
    this.#speedOrderRot = new Rotator(speedOrderBug);
    const speedNeedle = createMechanicalNeedle(secondaryLayer, 44, 'standard');
    this.#speedNeedleRot = new Rotator(speedNeedle);
    createPivotHub(secondaryLayer, 5.2);

    // Mount readout before footer
    this.#readout = createReadout(tr('instr.speedTag'));
    this.element.insertBefore(this.#readout.root, this.element.lastElementChild);

    // Drag-to-order speed when in speedometer mode
    bindDialDrag(
      dial,
      signal,
      (event) => {
        if (this.#mode === 'telegraph') {
          const target = event.target as Element | null;
          return !target?.classList.contains('sector');
        }
        return true;
      },
      (angle) => {
        if (this.#mode !== 'speedometer') return;
        const kn = speedKnotsFromAngle(angle, this.#config, this.#driveMode);
        this.#speedDrag.style.display = '';
        this.#speedDrag.style.transform = `rotate(${speedometerAngleDeg(kn).toFixed(1)}deg)`;
      },
      (angle) => {
        if (this.#mode !== 'speedometer') return;
        this.#speedDrag.style.display = 'none';
        const kn = speedKnotsFromAngle(angle, this.#config, this.#driveMode);
        callbacks.onOrderSpeed?.(knotsToMps(kn));
      },
      () => {
        this.#speedDrag.style.display = 'none';
      },
    );

    // Keyboard control (respects active mode)
    dial.addEventListener(
      'keydown',
      (event) => {
        const last = ENGINE_ORDERS.length - 1;
        let index: number | null = null;
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          index = Math.min(last, Math.floor(this.#orderPosition + 1e-6) + 1);
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          index = Math.max(0, Math.ceil(this.#orderPosition - 1e-6) - 1);
        } else if (event.key === 'Home') {
          index = 0;
        } else if (event.key === 'End') {
          index = last;
        }
        if (index === null) return;
        event.preventDefault();
        callbacks.onEngineOrder(index);
      },
      { signal },
    );

    this.#syncModeChrome();
  }

  get mode(): TelegraphMode {
    return this.#mode;
  }

  setMode(mode: TelegraphMode): void {
    if (this.#mode === mode) return;
    this.#mode = mode;
    this.#syncModeChrome();
    this.#callbacks.onModeChange?.(mode);
  }

  toggleMode(): void {
    this.setMode(this.#mode === 'telegraph' ? 'speedometer' : 'telegraph');
  }

  #syncModeChrome(): void {
    const isSpeed = this.#mode === 'speedometer';
    this.element.dataset['mode'] = this.#mode;
    setText(this.#shell.plateText, tr(isSpeed ? 'instr.speedometerPlate' : 'instr.telegraphPlate'));
    setText(this.#shell.modeBadge, isSpeed ? 'KN' : 'TEL');
    const toggleTip = tr(isSpeed ? 'instr.switchToTelegraph' : 'instr.switchToSpeedometer');
    this.#shell.modeButton.setAttribute('aria-label', toggleTip);
    setTip(this.#shell.modeButton, toggleTip);
    this.#shell.dial.setAttribute(
      'aria-label',
      tr(isSpeed ? 'instr.speedometerAria' : 'instr.telegraphAria'),
    );
    setTip(this.element, tr(isSpeed ? 'instr.speedometerTip' : 'instr.telegraphTip'));
  }

  /**
   * Updates both Telegraph and Speedometer views from the same propulsion state.
   * `valueUnits`/`orderUnits` are tenths of a knot (display quantization).
   */
  update(
    valueUnits: number,
    orderUnits: number,
    sub: SubmarineState,
    format: (units: number) => string,
    dtS = 0,
  ): void {
    const stepDt = prefersReducedMotion() ? 0 : dtS;
    const mode: PropulsionMode = sub.propulsion?.mode ?? 'diesel';
    this.#driveMode = mode;

    const engineOrder = sub.propulsion?.engineOrder;
    const leverPosition = engineOrder
      ? ENGINE_ORDER_IDS.indexOf(engineOrder)
      : engineOrderPosition(sub.targetSpeedMps, this.#config, mode);
    const actualPosition = engineOrderPosition(sub.speedMps, this.#config, mode);

    // Smoothly step both telegraph and speedometer needles (no-op once settled)
    this.#leverRot.apply(this.#leverDamper.step(telegraphAngleDeg(leverPosition), stepDt));
    this.#replyRot.apply(this.#replyDamper.step(telegraphAngleDeg(actualPosition), stepDt));

    const actualKn = mpsToKnots(sub.speedMps);
    const orderedKn = mpsToKnots(sub.targetSpeedMps);
    this.#speedNeedleRot.apply(this.#speedNeedleDamper.step(speedometerAngleDeg(actualKn), stepDt));
    this.#speedOrderRot.apply(this.#speedOrderDamper.step(speedometerAngleDeg(orderedKn), stepDt));

    // Update drive engraving only when drive switches
    const driveLabel = tr(mode === 'electric' ? 'instr.driveElectric' : 'instr.driveDiesel');
    if (driveLabel !== this.#lastDriveText) {
      this.#lastDriveText = driveLabel;
      setText(this.#driveText, driveLabel);
    }

    // Highlight active discrete sector when an exact engine order is engaged
    const nextSectorIndex = engineOrder ? leverPosition : -1;
    if (nextSectorIndex !== this.#activeSectorIndex) {
      if (this.#activeSectorIndex >= 0) {
        this.#sectors[this.#activeSectorIndex]?.classList.remove('is-active');
      }
      if (nextSectorIndex >= 0) {
        this.#sectors[nextSectorIndex]?.classList.add('is-active');
      }
      this.#activeSectorIndex = nextSectorIndex;
    }

    const leverMoved = leverPosition !== this.#orderPosition;
    if (valueUnits === this.#lastValueUnits && orderUnits === this.#lastOrderUnits && !leverMoved) {
      return;
    }

    if (valueUnits !== this.#lastValueUnits) {
      setText(this.#readout.value, format(valueUnits));
    }
    if (orderUnits !== this.#lastOrderUnits || leverMoved) {
      this.#orderPosition = leverPosition;
      setText(this.#readout.orderValue, format(orderUnits));
      const nearest = ENGINE_ORDERS[Math.round(this.#orderPosition)];
      this.#shell.dial.setAttribute('aria-valuenow', String(Math.round(this.#orderPosition)));
      this.#shell.dial.setAttribute(
        'aria-valuetext',
        this.#mode === 'speedometer'
          ? tr('instr.speedValue', { value: format(valueUnits), order: format(orderUnits) })
          : `${Number.isInteger(this.#orderPosition) && nearest ? nearest.label : tr('instr.ordered')} ${format(orderUnits)}`,
      );
    }

    this.#readout.order.hidden = valueUnits === orderUnits;
    const lampState: LampState =
      valueUnits === 0 && orderUnits === 0
        ? 'off'
        : Math.abs(valueUnits - orderUnits) > 2
          ? 'warn'
          : orderUnits < 0
            ? 'alert'
            : 'ok';
    setLamp(this.#readout.lampEl, lampState);

    this.#lastValueUnits = valueUnits;
    this.#lastOrderUnits = orderUnits;
  }
}

// ---------------------------------------------------------------------------
// 2. Gyro-Repeater Compass <-> Rudder Indicator & Control (KURS / RUDER)
// ---------------------------------------------------------------------------

export type CompassMode = 'compass' | 'rudder';

export interface CompassCallbacks {
  readonly onOrderHeading: (headingDeg: number) => void;
  /** Direct manual rudder order in degrees (+ = starboard, - = port). */
  readonly onOrderRudder?: (rudderDeg: number) => void;
  readonly onModeChange?: (mode: CompassMode) => void;
}

/** Authentic German Kriegsmarine cardinal engravings for the KURS gyro-repeater card. */
const COMPASS_CARDINALS = { 0: 'N', 90: 'O', 180: 'S', 270: 'W' } as const;
const RUDDER_SWEEP_DEG = 105;

function compassLabel(deg: number): string | undefined {
  return COMPASS_CARDINALS[deg as keyof typeof COMPASS_CARDINALS];
}

/**
 * Converts a screen dial angle (0° = 12 o'clock, clockwise) on the Heading-Up compass into an
 * absolute geographic heading in [0, 360), accounting for the current card rotation.
 */
export function compassHeadingFromDialAngle(
  dialAngleDeg: number,
  currentHeadingDeg: number,
): number {
  const base = Number.isFinite(currentHeadingDeg) ? currentHeadingDeg : 0;
  return normalizeHeadingDeg(Math.round(base + dialAngleDeg));
}

/** Maps a rudder deflection in [-maxRudderDeg, +maxRudderDeg] to a dial angle in [-105°, +105°]. */
export function rudderAngleToDialDeg(rudderDeg: number, maxRudderDeg: number): number {
  const limit = Math.max(1, maxRudderDeg);
  return (clamp(rudderDeg, -limit, limit) / limit) * RUDDER_SWEEP_DEG;
}

/** Converts a pointer angle on the rudder dial to a snapped rudder order in degrees. */
export function rudderDegFromDialAngle(angleDeg: number, maxRudderDeg: number): number {
  const signed = angleDeg > 180 ? angleDeg - 360 : angleDeg;
  const clamped = clamp(signed, -RUDDER_SWEEP_DEG, RUDDER_SWEEP_DEG);
  const raw = (clamped / RUDDER_SWEEP_DEG) * maxRudderDeg;
  if (Math.abs(raw) <= 2.5) return 0;
  const snapped = Math.round(raw / 5) * 5;
  return clamp(snapped, -maxRudderDeg, maxRudderDeg);
}

/** Rudder angle display units: half degrees. */
export function rudderDisplayUnits(deg: number): number {
  return Math.round(deg * 2) / 2 || 0;
}

export function formatRudder(deg: number): string {
  if (Math.abs(deg) < 0.5) return tr('instr.rudderAmidships');
  return `${Math.round(Math.abs(deg))}° ${tr(deg > 0 ? 'instr.rudderStbd' : 'instr.rudderPort')}`;
}

export class CompassInstrument {
  readonly element: HTMLElement;
  readonly #callbacks: CompassCallbacks;
  readonly #shell: InstrumentShell;
  readonly #readout: Readout;

  // Compass layers (Heading-Up: rotating card, independent amber target marker, fixed bow needle)
  readonly #compassCardRot: Rotator;
  readonly #headingOrderRot: Rotator;
  readonly #headingDrag: SVGLineElement;
  readonly #headingDamper = new NeedleDamper(16, 0.02);
  readonly #headingOrderDamper = new NeedleDamper(24, 0.02);

  // Rudder layer
  readonly #rudderGroup: SVGGElement;
  readonly #rudderNeedleRot: Rotator;
  readonly #rudderOrderRot: Rotator;
  readonly #rudderDrag: SVGLineElement;
  readonly #rudderDamper = new NeedleDamper(18, 0.03);
  readonly #rudderOrderDamper = new NeedleDamper(24, 0.03);

  #mode: CompassMode = 'compass';
  #maxRudderDeg = 35;
  #lastHeadingUnits = Number.NaN;
  #lastHeadingOrderUnits = Number.NaN;
  #lastHeadingText = '';
  #lastHeadingOrderText = '';
  #lastRudderUnits = Number.NaN;
  #lastRudderOrderUnits = Number.NaN;
  #lastRudderText = '';
  #lastRudderOrderText = '';

  constructor(callbacks: CompassCallbacks, signal: AbortSignal, maxRudderDeg = 35) {
    this.#callbacks = callbacks;
    this.#maxRudderDeg = maxRudderDeg;

    this.#shell = createShell(
      'heading',
      tr('instr.coursePlate'),
      tr('instr.courseModeLabel'),
      'compass',
      tr('instr.switchToRudder'),
      () => this.toggleMode(),
      signal,
    );
    this.element = this.#shell.root;

    const { dial, primaryLayer, secondaryLayer } = this.#shell;
    dial.setAttribute('aria-label', tr('instr.courseAria'));
    dial.setAttribute('aria-valuemin', '0');
    dial.setAttribute('aria-valuemax', '359');
    setTip(this.element, tr('instr.courseTip'));

    // --- Layer 1: 360° Heading-Up Gyro-Repeater Compass (KURS) ---
    // Independent layer 1a: rotating inner compass card (cardinals, graduations, numbers, rose)
    const compassCard = svg('g', { class: 'compass-card' }, primaryLayer);
    svg('circle', { r: 44.2, class: 'dial-ring-fine' }, compassCard);

    // Subtle engraved 8-point inner compass rose
    const rose = svg('g', { class: 'compass-rose', 'aria-hidden': 'true' }, compassCard);
    svg(
      'path',
      {
        d: 'M0 -24L4 -4L24 0L4 4L0 24L-4 4L-24 0L-4 -4Z',
        class: 'compass-rose-main',
      },
      rose,
    );
    svg(
      'path',
      {
        d: 'M0 -15L2.4 -2.4L15 0L2.4 2.4L0 15L-2.4 2.4L-15 0L-2.4 -2.4Z',
        transform: 'rotate(45)',
        class: 'compass-rose-sub',
      },
      rose,
    );
    svg('circle', { r: 16, class: 'dial-ring-inner' }, rose);

    for (let deg = 0; deg < 360; deg += 5) {
      const major = deg % 30 === 0;
      const mid = deg % 10 === 0;
      const len = major ? 6.8 : mid ? 4.4 : 2.5;
      const a = polar(50.5, deg);
      const b = polar(50.5 - len, deg);
      svg(
        'line',
        {
          x1: a.x.toFixed(2),
          y1: a.y.toFixed(2),
          x2: b.x.toFixed(2),
          y2: b.y.toFixed(2),
          class: major ? 'tick tick-major' : mid ? 'tick tick-mid' : 'tick',
        },
        compassCard,
      );
      if (major) {
        const cardinal = compassLabel(deg);
        const p = polar(cardinal ? 35.5 : 36.2, deg);
        const cls = cardinal
          ? deg === 0
            ? 'dial-text dial-text-cardinal dial-text-north'
            : 'dial-text dial-text-cardinal'
          : 'dial-text dial-text-num';
        const px = p.x.toFixed(2);
        const py = p.y.toFixed(2);
        const text = svg(
          'text',
          {
            x: px,
            y: py,
            transform: `rotate(${deg} ${px} ${py})`,
            class: cls,
          },
          compassCard,
        );
        text.textContent = cardinal ?? String(deg);
      }
    }
    this.#compassCardRot = new Rotator(compassCard);

    // Independent layer 1b: static outer dial rim and interactive drag preview
    const staticRim = svg('g', { class: 'compass-static-rim' }, primaryLayer);
    svg('circle', { r: 50.6, class: 'dial-ring' }, staticRim);
    this.#headingDrag = svg(
      'line',
      { x1: 0, y1: 0, x2: 0, y2: -50, class: 'drag-marker' },
      staticRim,
    );
    this.#headingDrag.style.display = 'none';

    // Independent layer 1c: amber triangular target heading marker
    const orderBug = createOrderBug(primaryLayer);
    orderBug.classList.add('compass-target-marker');
    this.#headingOrderRot = new Rotator(orderBug);

    // Independent layer 1d: fixed bow needle (always aligned vertically at 12 o'clock) + hub
    const bowNeedleLayer = svg('g', { class: 'compass-bow-needle' }, primaryLayer);
    createMechanicalNeedle(bowNeedleLayer, 44.5, 'standard');
    createPivotHub(bowNeedleLayer, 5.2);

    // --- Layer 2: Rudder Indicator & Manual Control (RUDER) ---
    secondaryLayer.dataset['hud'] = 'rudder';
    this.#rudderGroup = secondaryLayer;

    // Port (left, crimson) and Starboard (right, olive-green) arcs
    svg(
      'path',
      {
        d: arcPath(47.2, -RUDDER_SWEEP_DEG, 0),
        class: 'zone zone-astern',
        'stroke-width': 6,
      },
      secondaryLayer,
    );
    svg(
      'path',
      {
        d: arcPath(47.2, 0, RUDDER_SWEEP_DEG),
        class: 'zone zone-ahead',
        'stroke-width': 6,
      },
      secondaryLayer,
    );
    svg('circle', { r: 50.6, class: 'dial-ring' }, secondaryLayer);
    svg('circle', { r: 44.2, class: 'dial-ring-fine' }, secondaryLayer);

    // Rudder graduations every 5° respecting maxRudderDeg
    const maxStep = Math.floor(maxRudderDeg / 5) * 5;
    for (let deg = -maxStep; deg <= maxStep; deg += 5) {
      const dialAngle = rudderAngleToDialDeg(deg, maxRudderDeg);
      const isZero = deg === 0;
      const isMajor = deg % 10 === 0;
      const len = isZero ? 8.5 : isMajor ? 6.5 : 3.8;
      const a = polar(50.5, dialAngle);
      const b = polar(50.5 - len, dialAngle);
      svg(
        'line',
        {
          x1: a.x.toFixed(2),
          y1: a.y.toFixed(2),
          x2: b.x.toFixed(2),
          y2: b.y.toFixed(2),
          class: isZero || isMajor ? 'tick tick-major' : 'tick',
        },
        secondaryLayer,
      );
      if (isMajor) {
        const p = polar(35.8, dialAngle);
        const text = svg(
          'text',
          {
            x: p.x.toFixed(2),
            y: p.y.toFixed(2),
            class: `dial-text dial-text-num ${deg < 0 ? 'sector-astern-text' : deg > 0 ? 'sector-ahead-text' : ''}`,
          },
          secondaryLayer,
        );
        text.textContent = String(Math.abs(deg));
      }
    }

    // End-stop pins beyond maxRudderDeg
    createStopPin(secondaryLayer, -RUDDER_SWEEP_DEG - 5);
    createStopPin(secondaryLayer, RUDDER_SWEEP_DEG + 5);

    // Port / Starboard side engravings
    const portLabel = svg(
      'text',
      { x: -24, y: 24, class: 'dial-text dial-text-cardinal sector-astern-text' },
      secondaryLayer,
    );
    portLabel.textContent = tr('instr.rudderPort');
    const stbdLabel = svg(
      'text',
      { x: 24, y: 24, class: 'dial-text dial-text-cardinal sector-ahead-text' },
      secondaryLayer,
    );
    stbdLabel.textContent = tr('instr.rudderStbd');

    // Clickable center amidships (0°) target on lower rudder face
    const centerBtn = svg('g', { class: 'rudder-center-hit' }, secondaryLayer);
    svg(
      'rect',
      { x: -13, y: 20, width: 26, height: 13, rx: 2, class: 'rudder-center-plate' },
      centerBtn,
    );
    const centerText = svg('text', { x: 0, y: 26.8, class: 'dial-text dial-text-tiny' }, centerBtn);
    centerText.textContent = '0°';
    const centerTitle = svg('title', {}, centerBtn);
    centerTitle.textContent = tr('instr.rudderCenterTip');
    centerBtn.addEventListener(
      'click',
      (event) => {
        if (this.#mode !== 'rudder') return;
        event.stopPropagation();
        callbacks.onOrderRudder?.(0);
      },
      { signal },
    );

    this.#rudderDrag = svg(
      'line',
      { x1: 0, y1: 0, x2: 0, y2: -49, class: 'drag-marker' },
      secondaryLayer,
    );
    this.#rudderDrag.style.display = 'none';
    const rudderOrderBug = createOrderBug(secondaryLayer);
    this.#rudderOrderRot = new Rotator(rudderOrderBug);
    const rudderNeedle = createMechanicalNeedle(secondaryLayer, 44, 'rudder');
    this.#rudderNeedleRot = new Rotator(rudderNeedle);
    createPivotHub(secondaryLayer, 5.2);

    // Mount readout before footer
    this.#readout = createReadout(tr('instr.courseTag'));
    this.element.insertBefore(this.#readout.root, this.element.lastElementChild);

    // Drag interaction (heading in compass mode, direct rudder in rudder mode)
    bindDialDrag(
      dial,
      signal,
      (event) => {
        const target = event.target as Element | null;
        return !target?.closest('.rudder-center-hit');
      },
      (angle) => {
        if (this.#mode === 'compass') {
          this.#headingDrag.style.display = '';
          this.#headingDrag.style.transform = `rotate(${Math.round(angle)}deg)`;
        } else {
          const rDeg = rudderDegFromDialAngle(angle, this.#maxRudderDeg);
          this.#rudderDrag.style.display = '';
          this.#rudderDrag.style.transform = `rotate(${rudderAngleToDialDeg(rDeg, this.#maxRudderDeg).toFixed(1)}deg)`;
        }
      },
      (angle) => {
        if (this.#mode === 'compass') {
          this.#headingDrag.style.display = 'none';
          callbacks.onOrderHeading(compassHeadingFromDialAngle(angle, this.#headingDamper.value));
        } else {
          this.#rudderDrag.style.display = 'none';
          callbacks.onOrderRudder?.(rudderDegFromDialAngle(angle, this.#maxRudderDeg));
        }
      },
      () => {
        this.#headingDrag.style.display = 'none';
        this.#rudderDrag.style.display = 'none';
      },
    );

    // Keyboard control (respects active mode)
    dial.addEventListener(
      'keydown',
      (event) => {
        if (this.#mode === 'compass') {
          const base = Number.isFinite(this.#lastHeadingOrderUnits)
            ? this.#lastHeadingOrderUnits
            : 0;
          const big = event.shiftKey ? 10 : 1;
          let next: number | null = null;
          if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = base + big;
          else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = base - big;
          else if (event.key === 'PageUp') next = base + 10;
          else if (event.key === 'PageDown') next = base - 10;
          if (next === null) return;
          event.preventDefault();
          callbacks.onOrderHeading(((next % 360) + 360) % 360);
        } else {
          const base = Number.isFinite(this.#lastRudderOrderUnits) ? this.#lastRudderOrderUnits : 0;
          const step = event.shiftKey ? 1 : 5;
          let next: number | null = null;
          if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = base + step;
          else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = base - step;
          else if (event.key === 'Home' || event.key === '0') next = 0;
          if (next === null) return;
          event.preventDefault();
          callbacks.onOrderRudder?.(clamp(next, -this.#maxRudderDeg, this.#maxRudderDeg));
        }
      },
      { signal },
    );

    this.#syncModeChrome();
  }

  get mode(): CompassMode {
    return this.#mode;
  }

  setMode(mode: CompassMode): void {
    if (this.#mode === mode) return;
    this.#mode = mode;
    this.#syncModeChrome();
    this.#refreshReadout();
    this.#callbacks.onModeChange?.(mode);
  }

  toggleMode(): void {
    this.setMode(this.#mode === 'compass' ? 'rudder' : 'compass');
  }

  #syncModeChrome(): void {
    const isRudder = this.#mode === 'rudder';
    this.element.dataset['mode'] = this.#mode;
    setText(this.#shell.plateText, tr(isRudder ? 'instr.rudderPlate' : 'instr.coursePlate'));
    setText(this.#readout.tag, tr(isRudder ? 'instr.rudderTag' : 'instr.courseTag'));
    setText(this.#shell.modeBadge, isRudder ? tr('instr.rudderTag') : tr('instr.courseTag'));
    const toggleTip = tr(isRudder ? 'instr.switchToCompass' : 'instr.switchToRudder');
    this.#shell.modeButton.setAttribute('aria-label', toggleTip);
    setTip(this.#shell.modeButton, toggleTip);
    this.#shell.dial.setAttribute(
      'aria-label',
      tr(isRudder ? 'instr.rudderAria' : 'instr.courseAria'),
    );
    this.#shell.dial.setAttribute('aria-valuemin', isRudder ? String(-this.#maxRudderDeg) : '0');
    this.#shell.dial.setAttribute('aria-valuemax', isRudder ? String(this.#maxRudderDeg) : '359');
    setTip(this.element, tr(isRudder ? 'instr.rudderTip' : 'instr.courseTip'));
  }

  #refreshReadout(): void {
    if (this.#mode === 'compass') {
      if (this.#lastHeadingText) setText(this.#readout.value, this.#lastHeadingText);
      if (this.#lastHeadingOrderText) setText(this.#readout.orderValue, this.#lastHeadingOrderText);
      this.#readout.order.hidden = this.#lastHeadingUnits === this.#lastHeadingOrderUnits;
      setLamp(
        this.#readout.lampEl,
        this.#lastHeadingUnits === this.#lastHeadingOrderUnits ? 'ok' : 'warn',
      );
    } else {
      if (this.#lastRudderText) setText(this.#readout.value, this.#lastRudderText);
      if (this.#lastRudderOrderText) setText(this.#readout.orderValue, this.#lastRudderOrderText);
      this.#readout.order.hidden = this.#lastRudderUnits === this.#lastRudderOrderUnits;
      setLamp(
        this.#readout.lampEl,
        Math.abs(this.#lastRudderUnits) < 0.5 && Math.abs(this.#lastRudderOrderUnits) < 0.5
          ? 'ok'
          : 'warn',
      );
    }
  }

  /**
   * `valueUnits`/`orderUnits` are display units (whole degrees); optional continuous physical
   * `rawHeadingDeg`/`rawOrderDeg` feed smooth damped Heading-Up card rotation and target marker
   * tracking across 359° <-> 0°.
   */
  update(
    valueUnits: number,
    orderUnits: number,
    format: (units: number) => string,
    rawHeadingDeg = valueUnits,
    rawOrderDeg = orderUnits,
    dtS = 0,
  ): void {
    const stepDt = prefersReducedMotion() ? 0 : dtS;
    const displayHeadingDeg = this.#headingDamper.stepWrapped(rawHeadingDeg, stepDt);
    const displayOrderDeg = this.#headingOrderDamper.stepWrapped(rawOrderDeg, stepDt);
    this.#compassCardRot.apply(-displayHeadingDeg);
    this.#headingOrderRot.apply(displayOrderDeg - displayHeadingDeg);

    if (valueUnits === this.#lastHeadingUnits && orderUnits === this.#lastHeadingOrderUnits) return;
    if (valueUnits !== this.#lastHeadingUnits) {
      this.#lastHeadingText = format(valueUnits);
    }
    if (orderUnits !== this.#lastHeadingOrderUnits) {
      this.#lastHeadingOrderText = format(orderUnits);
    }
    this.#lastHeadingUnits = valueUnits;
    this.#lastHeadingOrderUnits = orderUnits;

    if (this.#mode === 'compass') {
      this.#refreshReadout();
      this.#shell.dial.setAttribute('aria-valuenow', String(orderUnits));
      this.#shell.dial.setAttribute(
        'aria-valuetext',
        tr('instr.courseValue', {
          order: this.#lastHeadingOrderText,
          value: this.#lastHeadingText,
        }),
      );
    }
  }

  /** Actual and ordered rudder angles in display units (half degrees), + = starboard. */
  updateRudder(
    actualUnits: number,
    orderUnits: number,
    maxDeg: number,
    rawActualDeg = actualUnits,
    rawOrderDeg = orderUnits,
    dtS = 0,
  ): void {
    this.#maxRudderDeg = maxDeg;
    const stepDt = prefersReducedMotion() ? 0 : dtS;
    this.#rudderNeedleRot.apply(
      this.#rudderDamper.step(rudderAngleToDialDeg(rawActualDeg, maxDeg), stepDt),
    );
    this.#rudderOrderRot.apply(
      this.#rudderOrderDamper.step(rudderAngleToDialDeg(rawOrderDeg, maxDeg), stepDt),
    );

    if (actualUnits === this.#lastRudderUnits && orderUnits === this.#lastRudderOrderUnits) return;
    this.#lastRudderText = formatRudder(actualUnits);
    this.#lastRudderOrderText = formatRudder(orderUnits);
    this.#lastRudderUnits = actualUnits;
    this.#lastRudderOrderUnits = orderUnits;

    this.#rudderGroup.setAttribute(
      'aria-label',
      tr('instr.rudderValue', { actual: this.#lastRudderText, order: this.#lastRudderOrderText }),
    );
    if (this.#mode === 'rudder') {
      this.#refreshReadout();
      this.#shell.dial.setAttribute('aria-valuenow', String(orderUnits));
      this.#shell.dial.setAttribute(
        'aria-valuetext',
        tr('instr.rudderValue', { actual: this.#lastRudderText, order: this.#lastRudderOrderText }),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Real German WWII Tiefenmesser (0–25 m Precision <-> 0–200 m Deep)
// ---------------------------------------------------------------------------

export type DepthScaleMode = 'deep' | 'precision';

export const DEPTH_PRECISION_MAX_M = 25;
export const DEPTH_DEEP_MAX_M = 200;

export interface DepthGaugeCallbacks {
  readonly onOrderDepth: (depthM: number) => void;
  /** +1 deeper / -1 shallower along the helm's depth-step grid. */
  readonly onStep: (direction: 1 | -1) => void;
  readonly onScaleChange?: (scale: DepthScaleMode) => void;
}

const DEPTH_SWEEP_DEG = 135;
/** Mechanical end-stop peg angle when actual depth exceeds the selected scale maximum. */
const DEPTH_OVERFLOW_STOP_DEG = 140;

export function depthScaleMaxM(maxDepthM: number): number {
  return Math.ceil(maxDepthM / 20) * 20;
}

export function depthAngleDeg(depthM: number, scaleMaxM: number): number {
  const ratio = Math.min(1, Math.max(0, depthM / scaleMaxM));
  return -DEPTH_SWEEP_DEG + ratio * 2 * DEPTH_SWEEP_DEG;
}

/**
 * Tiefenmesser needle angle for a scale (`25` or `200` m). When real depth exceeds `scaleMaxM`,
 * the needle rests against the mechanical stop pin at +140° without altering the real depth.
 */
export function depthAngleForScaleDeg(depthM: number, scaleMaxM: number): number {
  if (depthM <= 0) return -DEPTH_SWEEP_DEG;
  if (depthM > scaleMaxM) return DEPTH_OVERFLOW_STOP_DEG;
  return -DEPTH_SWEEP_DEG + (depthM / scaleMaxM) * 2 * DEPTH_SWEEP_DEG;
}

/** Depth for a dial angle, snapped like a dive officer would accept the order. */
export function depthFromAngle(
  angleDeg: number,
  scaleMaxM: number,
  config: SubmarineConfig,
): number {
  const a = angleDeg > 180 ? angleDeg - 360 : angleDeg;
  const clamped = Math.min(DEPTH_SWEEP_DEG, Math.max(-DEPTH_SWEEP_DEG, a));
  const raw = ((clamped + DEPTH_SWEEP_DEG) / (2 * DEPTH_SWEEP_DEG)) * scaleMaxM;
  const minSub = config.dive.minSubmergedDepthM;
  if (raw < minSub / 2) return 0;
  const snapped = Math.max(minSub, Math.round(raw / 5) * 5);
  return Math.min(config.maxDepthM, snapped);
}

/**
 * Depth order from a dial angle on either Tiefenmesser scale:
 * - Precision (0–25 m): 1 m steps for periscope-depth manoeuvres.
 * - Deep (0–200 m): 5 m steps up to the 200 m dial limit (clamped by `config.maxDepthM`).
 */
export function depthOrderFromScaleAngle(
  angleDeg: number,
  scale: DepthScaleMode,
  config: SubmarineConfig,
): number {
  const scaleMax = scale === 'precision' ? DEPTH_PRECISION_MAX_M : DEPTH_DEEP_MAX_M;
  const a = angleDeg > 180 ? angleDeg - 360 : angleDeg;
  const clamped = clamp(a, -DEPTH_SWEEP_DEG, DEPTH_SWEEP_DEG);
  const raw = ((clamped + DEPTH_SWEEP_DEG) / (2 * DEPTH_SWEEP_DEG)) * scaleMax;
  const minSub = config.dive.minSubmergedDepthM;
  if (raw < minSub / 2) return 0;
  const step = scale === 'precision' ? 1 : 5;
  const snapped = Math.max(minSub, Math.round(raw / step) * step);
  return Math.min(Math.min(config.maxDepthM, scaleMax), snapped);
}

export class DepthGaugeInstrument {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #callbacks: DepthGaugeCallbacks;
  readonly #shell: InstrumentShell;
  readonly #readout: Readout;
  readonly #oorButton: HTMLButtonElement;
  readonly #needleRot: Rotator;
  readonly #orderRot: Rotator;
  readonly #drag: SVGLineElement;
  readonly #needleDamper = new NeedleDamper(15, 0.025);
  readonly #orderDamper = new NeedleDamper(22, 0.025);

  #scale: DepthScaleMode = 'deep';
  #lastValueUnits = Number.NaN;
  #lastOrderUnits = Number.NaN;
  #lastRawDepthM = 0;
  #lastRawOrderM = 0;
  #lastOorState = '';

  constructor(
    config: SubmarineConfig,
    zones: DepthGaugeZones,
    callbacks: DepthGaugeCallbacks,
    signal: AbortSignal,
  ) {
    this.#config = config;
    this.#callbacks = callbacks;

    this.#shell = createShell(
      'depth',
      tr('instr.depthPlate'),
      tr('instr.depthModeLabel'),
      'deep',
      tr('instr.depthScaleTip'),
      () => this.toggleScale(),
      signal,
    );
    this.element = this.#shell.root;

    const { dial, primaryLayer, secondaryLayer, well } = this.#shell;
    dial.setAttribute('aria-label', tr('instr.depthAria'));
    dial.setAttribute('aria-valuemin', '0');
    dial.setAttribute('aria-valuemax', String(Math.min(config.maxDepthM, DEPTH_DEEP_MAX_M)));
    setTip(this.element, tr('instr.depthTip'));

    // --- Layer 1: Deep Tiefenmesser Scale (0–200 m) ---
    this.#buildDeepFace(primaryLayer, config, zones);

    // --- Layer 2: Precision Tiefenmesser Scale (0–25 m, Feintiefenmesser) ---
    this.#buildPrecisionFace(secondaryLayer, config);

    // Shared mechanical Tiefenmesser needle + brass order bug mounted above both scale faces
    // (inserted right before the contact shadow & glass reflection layers)
    const dynamicLayer = svg('g', { class: 'depth-dynamic-layer' });
    this.#drag = svg(
      'line',
      { x1: 0, y1: 0, x2: 0, y2: -49.5, class: 'drag-marker' },
      dynamicLayer,
    );
    this.#drag.style.display = 'none';
    const orderBug = createOrderBug(dynamicLayer);
    this.#orderRot = new Rotator(orderBug);
    const depthNeedle = createMechanicalNeedle(dynamicLayer, 44.5, 'tiefenmesser');
    this.#needleRot = new Rotator(depthNeedle);
    createPivotHub(dynamicLayer, 5.4);
    const shadowEl = dial.querySelector('.face-shadow');
    dial.insertBefore(dynamicLayer, shadowEl);

    // Out-of-range indicator button (switches straight to 0–200 m when exceeding 25 m)
    const oor = document.createElement('button');
    oor.type = 'button';
    oor.className = 'depth-oor-badge';
    oor.dataset['hud'] = 'depth-oor';
    oor.hidden = true;
    oor.addEventListener(
      'click',
      (event) => {
        event.stopPropagation();
        if (this.#scale === 'precision') this.setScale('deep');
      },
      { signal },
    );
    this.#oorButton = oor;
    well.append(oor);

    // Mount readout before footer
    this.#readout = createReadout(tr('instr.depthTag'));
    this.element.insertBefore(this.#readout.root, this.element.lastElementChild);

    bindDialDrag(
      dial,
      signal,
      () => true,
      (angle) => {
        const depth = depthOrderFromScaleAngle(angle, this.#scale, config);
        this.#drag.style.display = '';
        this.#drag.style.transform = `rotate(${depthAngleForScaleDeg(depth, this.scaleMaxM).toFixed(1)}deg)`;
      },
      (angle) => {
        this.#drag.style.display = 'none';
        callbacks.onOrderDepth(depthOrderFromScaleAngle(angle, this.#scale, config));
      },
      () => {
        this.#drag.style.display = 'none';
      },
    );

    dial.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') callbacks.onStep(1);
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') callbacks.onStep(-1);
        else return;
        event.preventDefault();
      },
      { signal },
    );

    this.#syncScaleChrome();
  }

  get scale(): DepthScaleMode {
    return this.#scale;
  }

  get scaleMaxM(): number {
    return this.#scale === 'precision' ? DEPTH_PRECISION_MAX_M : DEPTH_DEEP_MAX_M;
  }

  setScale(scale: DepthScaleMode): void {
    if (this.#scale === scale) return;
    this.#scale = scale;
    this.#syncScaleChrome();
    this.#syncOutOfRange(this.#lastRawDepthM, this.#lastRawOrderM);
    // Immediately update target angle on next frame (or now if stationary)
    this.#needleRot.apply(
      this.#needleDamper.step(depthAngleForScaleDeg(this.#lastRawDepthM, this.scaleMaxM), 0),
    );
    this.#orderRot.apply(
      this.#orderDamper.step(depthAngleForScaleDeg(this.#lastRawOrderM, this.scaleMaxM), 0),
    );
    this.#callbacks.onScaleChange?.(scale);
  }

  toggleScale(): void {
    this.setScale(this.#scale === 'deep' ? 'precision' : 'deep');
  }

  #buildDeepFace(parent: SVGGElement, config: SubmarineConfig, zones: DepthGaugeZones): void {
    const scaleMax = DEPTH_DEEP_MAX_M;
    const zoneArc = (fromM: number, toM: number, cls: string, width = 5.4): void => {
      const a = clamp(fromM, 0, scaleMax);
      const b = clamp(toM, 0, scaleMax);
      if (b <= a) return;
      svg(
        'path',
        {
          d: arcPath(47.2, depthAngleDeg(a, scaleMax), depthAngleDeg(b, scaleMax)),
          class: `zone ${cls}`,
          'stroke-width': width,
        },
        parent,
      );
    };

    // Periscope depth reference band
    zoneArc(config.periscopeDepthMinM, config.periscopeDepthMaxM, 'zone-ok', 4.4);

    // Real hydrostatic pressure-hull thresholds from simulation config (never hard-coded)
    const hull = config.pressureHull;
    const warnStartM = Math.min(scaleMax, hull.warningDepthM);
    const dangerStartM = Math.min(scaleMax, hull.dangerDepthM);
    const criticalStartM = Math.min(scaleMax, hull.criticalDepthM);

    if (warnStartM < dangerStartM) {
      zoneArc(warnStartM, dangerStartM, 'zone-warn', 5.4);
      if (dangerStartM < criticalStartM) {
        zoneArc(dangerStartM, criticalStartM, 'zone-danger', 5.8);
        zoneArc(criticalStartM, scaleMax, 'zone-alert', 6.4);
      } else {
        zoneArc(dangerStartM, scaleMax, 'zone-alert', 6);
      }
    } else {
      zoneArc(scaleMax * zones.warnFrom, scaleMax * zones.alertFrom, 'zone-warn', 5.4);
      zoneArc(scaleMax * zones.alertFrom, scaleMax, 'zone-alert', 6);
    }

    // Concentric engraved calibration rings
    svg('circle', { r: 50.6, class: 'dial-ring' }, parent);
    svg('circle', { r: 44.2, class: 'dial-ring-fine' }, parent);

    // Graduations: 5 m minor, 10 m mid, 20 m major with upright numerals (0..200)
    for (let d = 0; d <= scaleMax; d += 5) {
      const angle = depthAngleDeg(d, scaleMax);
      const major = d % 20 === 0;
      const mid = d % 10 === 0;
      const len = major ? 6.8 : mid ? 4.4 : 2.5;
      const a = polar(50.5, angle);
      const b = polar(50.5 - len, angle);
      svg(
        'line',
        {
          x1: a.x.toFixed(2),
          y1: a.y.toFixed(2),
          x2: b.x.toFixed(2),
          y2: b.y.toFixed(2),
          class:
            d === scaleMax
              ? 'tick tick-limit'
              : major
                ? 'tick tick-major'
                : mid
                  ? 'tick tick-mid'
                  : 'tick',
        },
        parent,
      );
      if (major) {
        const p = polar(35.8, angle);
        const text = svg(
          'text',
          {
            x: p.x.toFixed(2),
            y: p.y.toFixed(2),
            class: `dial-text dial-text-num ${d >= dangerStartM ? 'sector-astern-text' : ''}`,
          },
          parent,
        );
        text.textContent = String(d);
      }
    }

    // Mechanical stop pin beyond 200 m
    createStopPin(parent, DEPTH_OVERFLOW_STOP_DEG + 3);

    const unit = svg('text', { x: 0, y: 23, class: 'dial-text dial-text-engraved' }, parent);
    unit.textContent = tr('instr.depthUnit');
    const sub = svg('text', { x: 0, y: 33, class: 'dial-text dial-text-scale' }, parent);
    sub.textContent = tr('instr.depthScaleDeep');
  }

  #buildPrecisionFace(parent: SVGGElement, config: SubmarineConfig): void {
    const scaleMax = DEPTH_PRECISION_MAX_M;

    // Prominent periscope-depth green sector (11–14 m on Type VIIC)
    svg(
      'path',
      {
        d: arcPath(
          47.2,
          depthAngleDeg(config.periscopeDepthMinM, scaleMax),
          depthAngleDeg(config.periscopeDepthMaxM, scaleMax),
        ),
        class: 'zone zone-ok',
        'stroke-width': 6.2,
      },
      parent,
    );

    // Concentric engraved calibration rings
    svg('circle', { r: 50.6, class: 'dial-ring' }, parent);
    svg('circle', { r: 44.2, class: 'dial-ring-fine' }, parent);

    // Surfaced keel draught tick (e.g. 4.74 m)
    const draughtAngle = depthAngleDeg(config.dive.surfacedDraughtM, scaleMax);
    const da = polar(50.5, draughtAngle);
    const db = polar(41.5, draughtAngle);
    svg(
      'line',
      {
        x1: da.x.toFixed(2),
        y1: da.y.toFixed(2),
        x2: db.x.toFixed(2),
        y2: db.y.toFixed(2),
        class: 'tick-reference',
      },
      parent,
    );

    // Fine 0.5 m ticks, 1 m medium ticks, 5 m major ticks & numerals (0, 5, 10, 15, 20, 25)
    for (let half = 0; half <= scaleMax * 2; half += 1) {
      const d = half / 2;
      const angle = depthAngleDeg(d, scaleMax);
      const major = half % 10 === 0;
      const whole = half % 2 === 0;
      const len = major ? 7.2 : whole ? 4.6 : 2.4;
      const a = polar(50.5, angle);
      const b = polar(50.5 - len, angle);
      svg(
        'line',
        {
          x1: a.x.toFixed(2),
          y1: a.y.toFixed(2),
          x2: b.x.toFixed(2),
          y2: b.y.toFixed(2),
          class: major ? 'tick tick-major' : whole ? 'tick tick-mid' : 'tick',
        },
        parent,
      );
      if (major) {
        const p = polar(35.8, angle);
        const text = svg(
          'text',
          { x: p.x.toFixed(2), y: p.y.toFixed(2), class: 'dial-text dial-text-num' },
          parent,
        );
        text.textContent = String(d);
      }
    }

    // Mechanical stop pin beyond 25 m
    createStopPin(parent, DEPTH_OVERFLOW_STOP_DEG + 3);

    const unit = svg('text', { x: 0, y: 23, class: 'dial-text dial-text-engraved' }, parent);
    unit.textContent = tr('instr.depthUnit');
    const sub = svg('text', { x: 0, y: 33, class: 'dial-text dial-text-scale' }, parent);
    sub.textContent = tr('instr.depthScalePrecision');
  }

  #syncScaleChrome(): void {
    const isFine = this.#scale === 'precision';
    this.element.dataset['mode'] = this.#scale;
    setText(
      this.#shell.modeBadge,
      tr(isFine ? 'instr.depthScalePrecision' : 'instr.depthScaleDeep'),
    );
    this.#shell.dial.setAttribute(
      'aria-valuemax',
      String(Math.min(this.#config.maxDepthM, this.scaleMaxM)),
    );
    setTip(this.element, tr('instr.depthTip'));
  }

  #syncOutOfRange(rawDepthM: number, rawOrderM: number): void {
    const scaleMax = this.scaleMaxM;
    const exceeded = rawDepthM > scaleMax;
    const orderExceeded = this.#scale === 'precision' && rawOrderM > scaleMax;
    const show = exceeded || orderExceeded;
    const stateKey = `${this.#scale}:${show}:${exceeded}`;
    if (stateKey === this.#lastOorState) return;
    this.#lastOorState = stateKey;

    this.#oorButton.hidden = !show;
    if (!show) return;
    setText(this.#oorButton, tr('instr.depthOutOfRange', { max: scaleMax }));
    if (this.#scale === 'precision') {
      this.#oorButton.disabled = false;
      this.#oorButton.dataset['severity'] = exceeded ? 'alert' : 'warn';
      setTip(this.#oorButton, tr('instr.depthOutOfRangeTip', { max: scaleMax }));
    } else {
      this.#oorButton.disabled = true;
      this.#oorButton.dataset['severity'] = 'alert';
      setTip(this.#oorButton, tr('instr.depthOverLimitTip', { max: scaleMax }));
    }
  }

  /**
   * Whole metres (`valueUnits`/`orderUnits`) drive quantized text readouts; continuous
   * `rawDepthM`/`rawOrderM` drive the damped mechanical Tiefenmesser needle.
   */
  update(
    valueUnits: number,
    orderUnits: number,
    format: (units: number) => string,
    rawDepthM = valueUnits,
    rawOrderM = orderUnits,
    dtS = 0,
  ): void {
    this.#lastRawDepthM = rawDepthM;
    this.#lastRawOrderM = rawOrderM;
    const stepDt = prefersReducedMotion() ? 0 : dtS;
    const scaleMax = this.scaleMaxM;

    this.#needleRot.apply(
      this.#needleDamper.step(depthAngleForScaleDeg(rawDepthM, scaleMax), stepDt),
    );
    this.#orderRot.apply(
      this.#orderDamper.step(depthAngleForScaleDeg(rawOrderM, scaleMax), stepDt),
    );
    this.#syncOutOfRange(rawDepthM, rawOrderM);

    if (valueUnits === this.#lastValueUnits && orderUnits === this.#lastOrderUnits) return;
    if (valueUnits !== this.#lastValueUnits) {
      setText(this.#readout.value, format(valueUnits));
    }
    if (orderUnits !== this.#lastOrderUnits) {
      setText(this.#readout.orderValue, format(orderUnits));
      this.#shell.dial.setAttribute('aria-valuenow', String(orderUnits));
    }
    this.#readout.order.hidden = valueUnits === orderUnits;
    this.#shell.dial.setAttribute(
      'aria-valuetext',
      tr('instr.depthValue', { order: format(orderUnits), value: format(valueUnits) }),
    );

    const hull = this.#config.pressureHull;
    const lampState: LampState =
      rawDepthM >= hull.dangerDepthM || rawDepthM > DEPTH_DEEP_MAX_M
        ? 'alert'
        : rawDepthM >= hull.warningDepthM ||
            (this.#scale === 'precision' && rawDepthM > DEPTH_PRECISION_MAX_M)
          ? 'warn'
          : rawDepthM > this.#config.dive.surfacedDraughtM + 1
            ? 'ok'
            : 'off';
    setLamp(this.#readout.lampEl, lampState);

    this.#lastValueUnits = valueUnits;
    this.#lastOrderUnits = orderUnits;
  }
}

// ---------------------------------------------------------------------------
// 4. Physical Naval Dive Control Push-Buttons
// ---------------------------------------------------------------------------

export type DivePresetId = 'surface' | 'periscope' | 'hold' | 'dive' | 'crashDive';

export interface DivePresetState {
  readonly active: DivePresetId | null;
  readonly disabled: boolean;
}

/** Derives which dive push-button reflects the current simulation order (no duplicate state). */
export function resolveDivePresetState(
  snapshot: SimulationSnapshot,
  config: SubmarineConfig,
): DivePresetState {
  const sub = snapshot.submarine;
  const disabled = Boolean(sub.pressure?.imploded);
  if (disabled) return { active: null, disabled: true };

  if (sub.dive.emergency || snapshot.diveState === 'crashDiving') {
    return { active: 'crashDive', disabled: false };
  }
  if (sub.targetDepthM === 0) {
    return { active: 'surface', disabled: false };
  }
  if (
    sub.targetDepthM >= config.periscopeDepthMinM &&
    sub.targetDepthM <= config.periscopeDepthMaxM
  ) {
    return { active: 'periscope', disabled: false };
  }
  const settled =
    snapshot.diveState === 'submerged' &&
    Math.abs(sub.depthM - sub.targetDepthM) <= config.dive.depthToleranceM + 0.4;
  return { active: settled ? 'hold' : 'dive', disabled: false };
}

export interface DiveControlsOptions {
  readonly config: SubmarineConfig;
  readonly bindings: KeyBindings;
  readonly onTrigger: (action: InputAction) => void;
  readonly signal: AbortSignal;
}

interface DiveButtonSpec {
  readonly id: DivePresetId;
  readonly labelKey: MessageKey;
  readonly action: InputAction;
  readonly tipKey: MessageKey;
  readonly emergency?: boolean;
}

const DIVE_BUTTON_SPECS: readonly DiveButtonSpec[] = Object.freeze([
  { id: 'surface', labelKey: 'preset.surface', action: 'orderSurface', tipKey: 'order.surface' },
  {
    id: 'periscope',
    labelKey: 'preset.periscope',
    action: 'orderPeriscopeDepth',
    tipKey: 'order.periscopeDepth',
  },
  { id: 'hold', labelKey: 'preset.hold', action: 'orderHoldDepth', tipKey: 'order.hold' },
  { id: 'dive', labelKey: 'preset.dive', action: 'orderDive', tipKey: 'order.dive' },
  {
    id: 'crashDive',
    labelKey: 'preset.crashDive',
    action: 'crashDive',
    tipKey: 'order.crashDive',
    emergency: true,
  },
]);

export class DiveControlsBar {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #buttons = new Map<DivePresetId, HTMLButtonElement>();
  #lastKey = '';

  constructor(options: DiveControlsOptions) {
    this.#config = options.config;
    const root = document.createElement('div');
    root.className = 'dive-controls';
    root.dataset['hud'] = 'dive-controls';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', tr('instr.diveControls'));

    for (const spec of DIVE_BUTTON_SPECS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = spec.emergency ? 'dive-btn dive-btn-emergency' : 'dive-btn';
      btn.dataset['diveOrder'] = spec.id;
      btn.setAttribute('aria-pressed', 'false');
      const hint = keyLabel(options.bindings, spec.action);
      setTip(btn, tr(spec.tipKey), hint || undefined);

      const pip = document.createElement('span');
      pip.className = 'dive-btn-pip';
      pip.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'dive-btn-label';
      label.textContent = tr(spec.labelKey);
      btn.append(pip, label);

      btn.addEventListener('click', () => options.onTrigger(spec.action), {
        signal: options.signal,
      });
      this.#buttons.set(spec.id, btn);
      root.append(btn);
    }

    this.element = root;
  }

  update(snapshot: SimulationSnapshot): void {
    const state = resolveDivePresetState(snapshot, this.#config);
    const key = `${state.active ?? 'none'}:${state.disabled}`;
    if (key === this.#lastKey) return;
    this.#lastKey = key;
    for (const [id, btn] of this.#buttons) {
      setPressed(btn, state.active === id);
      setDisabled(btn, state.disabled);
    }
  }
}
