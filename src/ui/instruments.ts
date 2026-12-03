import { t as tr } from '../i18n/index.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { ENGINE_ORDER_IDS } from '../simulation/propulsion.ts';
import type { SubmarineState } from '../simulation/types.ts';
import { arcPath, pointerAngleDeg, polar, setTip, svg, unwrapDeg } from './components.ts';
import { setText } from './dom.ts';
import { ENGINE_ORDERS, engineOrderPosition } from './helmController.ts';

/**
 * Functional analog instruments (engine telegraph, compass, depth gauge). Each is an SVG
 * control built once: needles move by CSS transform only when the displayed value changes
 * (quantized), so the per-frame cost is a few number comparisons. Orders go through
 * callbacks that issue the same commands as the keyboard; the simulation stays the only
 * source of truth for actual values.
 */

/** Depth-gauge warning bands as fractions of `maxDepthM` (provisional, configurable). */
export interface DepthGaugeZones {
  readonly warnFrom: number;
  readonly alertFrom: number;
}

export const DEFAULT_DEPTH_GAUGE_ZONES: DepthGaugeZones = Object.freeze({
  warnFrom: 0.75,
  alertFrom: 0.9,
});

interface Readout {
  readonly root: HTMLElement;
  readonly value: HTMLElement;
  readonly order: HTMLElement;
  readonly orderValue: HTMLElement;
}

function createReadout(tag: string): Readout {
  const root = document.createElement('div');
  root.className = 'readout';
  const label = document.createElement('span');
  label.className = 'readout-tag';
  label.textContent = tag;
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
  root.append(label, value, order);
  return { root, value, order, orderValue };
}

function createShell(name: string, label: string): { root: HTMLElement; dial: SVGSVGElement } {
  const root = document.createElement('div');
  root.className = 'instrument';
  root.dataset['gauge'] = name;
  const caption = document.createElement('span');
  caption.className = 'instrument-label';
  caption.textContent = label;
  const dial = svg('svg', {
    viewBox: '-60 -60 120 120',
    class: 'dial',
    tabindex: 0,
    role: 'slider',
  });
  dial.dataset['uiControl'] = '';
  dial.dataset['interactive'] = '';
  svg('circle', { r: 59, class: 'bezel' }, dial);
  svg('circle', { r: 51, class: 'face' }, dial);
  root.append(caption, dial);
  return { root, dial };
}

function needle(parent: SVGElement, length: number): SVGGElement {
  const group = svg('g', { class: 'needle' }, parent);
  svg('path', { d: `M0 ${-length}L2.6 -4L1.6 7L-1.6 7L-2.6 -4Z` }, group);
  svg('path', { d: 'M-2.4 7L2.4 7L1.6 13L-1.6 13Z', class: 'needle-tail' }, group);
  return group;
}

function rotate(element: SVGElement, deg: number): void {
  element.style.transform = `rotate(${deg}deg)`;
}

/** Drag-to-order helper shared by the dials. Returns the live drag angle via callbacks. */
function bindDialDrag(
  dial: SVGSVGElement,
  signal: AbortSignal,
  onMove: (angleDeg: number) => void,
  onCommit: (angleDeg: number) => void,
  onCancel: () => void,
): void {
  let pointer: number | null = null;
  let lastAngle = 0;
  dial.addEventListener(
    'pointerdown',
    (event) => {
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (target?.classList.contains('sector')) return; // sectors handle their own click
      pointer = event.pointerId;
      dial.setPointerCapture?.(event.pointerId);
      lastAngle = pointerAngleDeg(dial, event.clientX, event.clientY);
      onMove(lastAngle);
      event.preventDefault();
    },
    { signal },
  );
  dial.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== pointer) return;
      lastAngle = pointerAngleDeg(dial, event.clientX, event.clientY);
      onMove(lastAngle);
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
// Compass and helm
// ---------------------------------------------------------------------------

export interface CompassCallbacks {
  readonly onOrderHeading: (headingDeg: number) => void;
}

const COMPASS_LABEL_KEYS = { 0: 'dir.n', 90: 'dir.e', 180: 'dir.s', 270: 'dir.w' } as const;

function compassLabel(deg: number): string | undefined {
  const key = COMPASS_LABEL_KEYS[deg as keyof typeof COMPASS_LABEL_KEYS];
  return key ? tr(key) : undefined;
}

export class CompassInstrument {
  readonly element: HTMLElement;
  readonly #dial: SVGSVGElement;
  readonly #needle: SVGGElement;
  readonly #order: SVGGElement;
  readonly #drag: SVGLineElement;
  readonly #readout: Readout;
  readonly #rudderStrip: SVGSVGElement;
  readonly #rudderPointer: SVGGElement;
  readonly #rudderOrder: SVGGElement;
  #needleDeg = Number.NaN;
  #orderDeg = Number.NaN;
  #lastValue = Number.NaN;
  #lastOrder = Number.NaN;
  #lastRudder = Number.NaN;
  #lastRudderOrder = Number.NaN;

  constructor(callbacks: CompassCallbacks, signal: AbortSignal) {
    const { root, dial } = createShell('heading', tr('instr.course'));
    this.element = root;
    this.#dial = dial;
    dial.setAttribute('aria-label', tr('instr.courseAria'));
    dial.setAttribute('aria-valuemin', '0');
    dial.setAttribute('aria-valuemax', '359');
    setTip(root, tr('instr.courseTip'));

    for (let deg = 0; deg < 360; deg += 5) {
      const major = deg % 30 === 0;
      const len = major ? 6 : deg % 10 === 0 ? 4 : 2.5;
      const a = polar(50, deg);
      const b = polar(50 - len, deg);
      svg(
        'line',
        { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: major ? 'tick tick-major' : 'tick' },
        dial,
      );
      if (major) {
        const p = polar(37, deg);
        const text = svg(
          'text',
          {
            x: p.x,
            y: p.y,
            class: compassLabel(deg) ? 'dial-text' : 'dial-text dial-text-small',
          },
          dial,
        );
        text.textContent = compassLabel(deg) ?? String(deg / 10).padStart(2, '0');
      }
    }
    this.#drag = svg('line', { x1: 0, y1: 0, x2: 0, y2: -50, class: 'drag-marker' }, dial);
    this.#drag.style.display = 'none';
    this.#order = svg('g', { class: 'order-marker' }, dial);
    svg('path', { d: 'M0 -50L-4.5 -58.5L4.5 -58.5Z' }, this.#order);
    this.#needle = needle(dial, 44);
    svg('circle', { r: 4.2, class: 'hub' }, dial);

    // Rudder angle indicator: port left, starboard right; pointer = actual, brass = ordered.
    const strip = svg('svg', {
      viewBox: `${-RUDDER_STRIP_HALF - 8} -7 ${2 * RUDDER_STRIP_HALF + 16} 14`,
      class: 'rudder-strip',
      role: 'img',
    });
    strip.dataset['hud'] = 'rudder';
    strip.dataset['tip'] = tr('instr.rudderTip');
    svg(
      'rect',
      {
        x: -RUDDER_STRIP_HALF - 8,
        y: -7,
        width: 2 * RUDDER_STRIP_HALF + 16,
        height: 14,
        rx: 3,
        class: 'strip-face',
      },
      strip,
    );
    svg(
      'line',
      { x1: -RUDDER_STRIP_HALF, y1: 0, x2: RUDDER_STRIP_HALF, y2: 0, class: 'tick' },
      strip,
    );
    for (let i = -RUDDER_STRIP_TICKS; i <= RUDDER_STRIP_TICKS; i++) {
      const x = (i / RUDDER_STRIP_TICKS) * RUDDER_STRIP_HALF;
      const len = i === 0 ? 4 : 2.2;
      svg(
        'line',
        { x1: x, y1: -len, x2: x, y2: len, class: i === 0 ? 'tick tick-major' : 'tick' },
        strip,
      );
    }
    const sideLabel = (x: number, text: string): void => {
      const label = svg('text', { x, y: 0.5, class: 'dial-text dial-text-small' }, strip);
      label.textContent = text;
    };
    sideLabel(-RUDDER_STRIP_HALF - 5, tr('instr.rudderPort'));
    sideLabel(RUDDER_STRIP_HALF + 5, tr('instr.rudderStbd'));
    this.#rudderOrder = svg('g', { class: 'order-marker' }, strip);
    svg('path', { d: 'M0 -2L-2.6 -6.5L2.6 -6.5Z' }, this.#rudderOrder);
    this.#rudderPointer = svg('g', { class: 'needle' }, strip);
    svg('path', { d: 'M0 -1.5L2.6 6.5L-2.6 6.5Z' }, this.#rudderPointer);
    this.#rudderStrip = strip;

    this.#readout = createReadout(tr('instr.courseTag'));
    root.append(strip, this.#readout.root);

    bindDialDrag(
      dial,
      signal,
      (angle) => {
        this.#drag.style.display = '';
        rotate(this.#drag, Math.round(angle));
      },
      (angle) => {
        this.#drag.style.display = 'none';
        callbacks.onOrderHeading(Math.round(angle) % 360);
      },
      () => {
        this.#drag.style.display = 'none';
      },
    );
    dial.addEventListener(
      'keydown',
      (event) => {
        const base = Number.isFinite(this.#lastOrder) ? this.#lastOrder : 0;
        const big = event.shiftKey ? 10 : 1;
        let next: number | null = null;
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = base + big;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = base - big;
        else if (event.key === 'PageUp') next = base + 10;
        else if (event.key === 'PageDown') next = base - 10;
        if (next === null) return;
        event.preventDefault();
        callbacks.onOrderHeading(((next % 360) + 360) % 360);
      },
      { signal },
    );
  }

  /** `value`/`order` are display units (whole degrees). */
  update(value: number, order: number, format: (units: number) => string): void {
    if (value === this.#lastValue && order === this.#lastOrder) return;
    if (value !== this.#lastValue) {
      this.#needleDeg = unwrapDeg(this.#needleDeg, value);
      rotate(this.#needle, this.#needleDeg);
      setText(this.#readout.value, format(value));
    }
    if (order !== this.#lastOrder) {
      this.#orderDeg = unwrapDeg(this.#orderDeg, order);
      rotate(this.#order, this.#orderDeg);
      setText(this.#readout.orderValue, format(order));
      this.#dial.setAttribute('aria-valuenow', String(order));
    }
    this.#readout.order.hidden = value === order;
    this.#dial.setAttribute(
      'aria-valuetext',
      tr('instr.courseValue', { order: format(order), value: format(value) }),
    );
    this.#lastValue = value;
    this.#lastOrder = order;
  }

  /** Actual and ordered rudder angles in display units (half degrees), + = starboard. */
  updateRudder(actual: number, order: number, maxDeg: number): void {
    if (actual === this.#lastRudder && order === this.#lastRudderOrder) return;
    const x = (deg: number): number =>
      (Math.max(-maxDeg, Math.min(maxDeg, deg)) / maxDeg) * RUDDER_STRIP_HALF;
    if (actual !== this.#lastRudder) {
      this.#rudderPointer.style.transform = `translateX(${x(actual).toFixed(2)}px)`;
    }
    if (order !== this.#lastRudderOrder) {
      this.#rudderOrder.style.transform = `translateX(${x(order).toFixed(2)}px)`;
    }
    this.#rudderStrip.setAttribute(
      'aria-label',
      tr('instr.rudderValue', { actual: formatRudder(actual), order: formatRudder(order) }),
    );
    this.#lastRudder = actual;
    this.#lastRudderOrder = order;
  }
}

const RUDDER_STRIP_HALF = 44;
/** Ticks each side of amidships (one per 10° of a 35° rudder, roughly). */
const RUDDER_STRIP_TICKS = 4;

/** Rudder angle display units: half degrees. */
export function rudderDisplayUnits(deg: number): number {
  return Math.round(deg * 2) / 2 || 0;
}

export function formatRudder(deg: number): string {
  if (Math.abs(deg) < 0.5) return tr('instr.rudderAmidships');
  return `${Math.round(Math.abs(deg))}° ${tr(deg > 0 ? 'instr.rudderStbd' : 'instr.rudderPort')}`;
}

// ---------------------------------------------------------------------------
// Engine telegraph
// ---------------------------------------------------------------------------

export interface TelegraphCallbacks {
  /** Index into ENGINE_ORDERS. */
  readonly onEngineOrder: (index: number) => void;
}

const TELEGRAPH_SWEEP_DEG = 125;

/** Dial angle of a continuous telegraph position (0 = full astern ... 9 = flank). */
export function telegraphAngleDeg(position: number): number {
  const last = ENGINE_ORDERS.length - 1;
  return -TELEGRAPH_SWEEP_DEG + (position / last) * 2 * TELEGRAPH_SWEEP_DEG;
}

export class TelegraphInstrument {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #dial: SVGSVGElement;
  readonly #lever: SVGGElement;
  readonly #reply: SVGGElement;
  readonly #readout: Readout;
  #lastValue = Number.NaN;
  #lastOrder = Number.NaN;
  #orderPosition = 4;

  constructor(config: SubmarineConfig, callbacks: TelegraphCallbacks, signal: AbortSignal) {
    this.#config = config;
    const { root, dial } = createShell('speed', tr('instr.telegraph'));
    this.element = root;
    this.#dial = dial;
    dial.setAttribute('aria-label', tr('instr.telegraphAria'));
    dial.setAttribute('aria-valuemin', '0');
    dial.setAttribute('aria-valuemax', String(ENGINE_ORDERS.length - 1));
    setTip(root, tr('instr.telegraphTip'));

    const step = (2 * TELEGRAPH_SWEEP_DEG) / (ENGINE_ORDERS.length - 1);
    ENGINE_ORDERS.forEach((order, index) => {
      const angle = telegraphAngleDeg(index);
      const a1 = angle - step / 2;
      const a2 = angle + step / 2;
      const o1 = polar(50, a1);
      const o2 = polar(50, a2);
      const i1 = polar(20, a1);
      const i2 = polar(20, a2);
      const sector = svg(
        'path',
        {
          d: `M${i1.x} ${i1.y}L${o1.x} ${o1.y}A50 50 0 0 1 ${o2.x} ${o2.y}L${i2.x} ${i2.y}A20 20 0 0 0 ${i1.x} ${i1.y}Z`,
          class: 'sector',
        },
        dial,
      );
      sector.dataset['index'] = String(index);
      const title = svg('title', {}, sector);
      title.textContent = order.label;
      sector.addEventListener('click', () => callbacks.onEngineOrder(index), { signal });
      const t = polar(50, angle);
      const u = polar(46, angle);
      svg('line', { x1: t.x, y1: t.y, x2: u.x, y2: u.y, class: 'tick tick-major' }, dial);
      const p = polar(40, angle);
      const text = svg(
        'text',
        {
          x: p.x,
          y: p.y,
          class: `dial-text dial-text-tiny ${order.id.startsWith('back') ? 'sector-astern-text' : 'sector-ahead-text'}`,
        },
        dial,
      );
      text.textContent = order.mark;
    });
    const astern = svg(
      'text',
      { x: -15, y: 30, class: 'dial-text dial-text-tiny sector-astern-text' },
      dial,
    );
    astern.textContent = tr('instr.astern');
    const ahead = svg(
      'text',
      { x: 15, y: 30, class: 'dial-text dial-text-tiny sector-ahead-text' },
      dial,
    );
    ahead.textContent = tr('instr.ahead');
    svg(
      'path',
      { d: arcPath(52.5, -TELEGRAPH_SWEEP_DEG, 0), class: 'zone zone-alert', 'stroke-width': 1.5 },
      dial,
    );
    svg(
      'path',
      { d: arcPath(52.5, 0, TELEGRAPH_SWEEP_DEG), class: 'zone zone-ok', 'stroke-width': 1.5 },
      dial,
    );

    this.#reply = svg('g', { class: 'reply-needle' }, dial);
    svg('path', { d: 'M0 -33L1.4 -4L-1.4 -4Z' }, this.#reply);
    this.#lever = svg('g', { class: 'lever' }, dial);
    svg('path', { d: 'M-2.2 2L-1.6 -44L0 -48L1.6 -44L2.2 2Z' }, this.#lever);
    svg('circle', { r: 5, class: 'hub' }, dial);

    this.#readout = createReadout(tr('instr.speedTag'));
    root.append(this.#readout.root);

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
  }

  /**
   * `valueUnits`/`orderUnits` are tenths of a knot (display quantization). The lever shows the
   * engine order (a speed order sits between notches); the reply pointer the speed made good,
   * both on the scale of the drive in use.
   */
  update(
    valueUnits: number,
    orderUnits: number,
    sub: SubmarineState,
    format: (units: number) => string,
  ): void {
    const mode = sub.propulsion?.mode ?? 'diesel';
    const engineOrder = sub.propulsion?.engineOrder;
    const leverPosition = engineOrder
      ? ENGINE_ORDER_IDS.indexOf(engineOrder)
      : engineOrderPosition(sub.targetSpeedMps, this.#config, mode);
    const leverMoved = leverPosition !== this.#orderPosition;
    if (valueUnits === this.#lastValue && orderUnits === this.#lastOrder && !leverMoved) return;
    if (valueUnits !== this.#lastValue) {
      rotate(this.#reply, telegraphAngleDeg(engineOrderPosition(sub.speedMps, this.#config, mode)));
      setText(this.#readout.value, format(valueUnits));
    }
    if (orderUnits !== this.#lastOrder || leverMoved) {
      this.#orderPosition = leverPosition;
      rotate(this.#lever, telegraphAngleDeg(this.#orderPosition));
      setText(this.#readout.orderValue, format(orderUnits));
      const nearest = ENGINE_ORDERS[Math.round(this.#orderPosition)];
      this.#dial.setAttribute('aria-valuenow', String(Math.round(this.#orderPosition)));
      this.#dial.setAttribute(
        'aria-valuetext',
        `${Number.isInteger(this.#orderPosition) && nearest ? nearest.label : tr('instr.ordered')} ${format(orderUnits)}`,
      );
    }
    this.#readout.order.hidden = valueUnits === orderUnits;
    this.#lastValue = valueUnits;
    this.#lastOrder = orderUnits;
  }
}

// ---------------------------------------------------------------------------
// Depth gauge
// ---------------------------------------------------------------------------

export interface DepthGaugeCallbacks {
  readonly onOrderDepth: (depthM: number) => void;
  /** +1 deeper / -1 shallower along the helm's depth-step grid. */
  readonly onStep: (direction: 1 | -1) => void;
}

const DEPTH_SWEEP_DEG = 135;

export function depthScaleMaxM(maxDepthM: number): number {
  return Math.ceil(maxDepthM / 20) * 20;
}

export function depthAngleDeg(depthM: number, scaleMaxM: number): number {
  const ratio = Math.min(1, Math.max(0, depthM / scaleMaxM));
  return -DEPTH_SWEEP_DEG + ratio * 2 * DEPTH_SWEEP_DEG;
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

export class DepthGaugeInstrument {
  readonly element: HTMLElement;
  readonly #dial: SVGSVGElement;
  readonly #needle: SVGGElement;
  readonly #order: SVGGElement;
  readonly #drag: SVGLineElement;
  readonly #readout: Readout;
  readonly #scaleMaxM: number;
  #lastValue = Number.NaN;
  #lastOrder = Number.NaN;

  constructor(
    config: SubmarineConfig,
    zones: DepthGaugeZones,
    callbacks: DepthGaugeCallbacks,
    presets: HTMLElement,
    signal: AbortSignal,
  ) {
    const { root, dial } = createShell('depth', tr('instr.depth'));
    this.element = root;
    this.#dial = dial;
    const scaleMax = depthScaleMaxM(config.maxDepthM);
    this.#scaleMaxM = scaleMax;
    dial.setAttribute('aria-label', tr('instr.depthAria'));
    dial.setAttribute('aria-valuemin', '0');
    dial.setAttribute('aria-valuemax', String(config.maxDepthM));
    setTip(root, tr('instr.depthTip'));

    const zone = (from: number, to: number, cls: string): void => {
      svg(
        'path',
        {
          d: arcPath(47, depthAngleDeg(from, scaleMax), depthAngleDeg(to, scaleMax)),
          class: `zone ${cls}`,
        },
        dial,
      );
    };
    const warnStartM = Math.min(config.maxDepthM, config.pressureHull.warningDepthM);
    const alertStartM = Math.min(config.maxDepthM, config.pressureHull.dangerDepthM);
    zone(config.periscopeDepthMinM, config.periscopeDepthMaxM, 'zone-ok');
    if (warnStartM < alertStartM) {
      zone(warnStartM, alertStartM, 'zone-warn');
      zone(alertStartM, config.maxDepthM, 'zone-alert');
    } else {
      zone(config.maxDepthM * zones.warnFrom, config.maxDepthM * zones.alertFrom, 'zone-warn');
      zone(config.maxDepthM * zones.alertFrom, config.maxDepthM, 'zone-alert');
    }

    const labelStep = scaleMax > 200 ? 40 : 20;
    for (let d = 0; d <= scaleMax; d += 5) {
      const angle = depthAngleDeg(d, scaleMax);
      const major = d % 20 === 0;
      const len = major ? 6 : d % 10 === 0 ? 4 : 2.5;
      const a = polar(50, angle);
      const b = polar(50 - len, angle);
      svg(
        'line',
        { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: major ? 'tick tick-major' : 'tick' },
        dial,
      );
      if (d % labelStep === 0) {
        const p = polar(37.5, angle);
        const text = svg('text', { x: p.x, y: p.y, class: 'dial-text dial-text-small' }, dial);
        text.textContent = String(d);
      }
    }
    const unit = svg('text', { x: 0, y: 26, class: 'dial-text dial-text-small' }, dial);
    unit.textContent = tr('instr.depthUnit');

    this.#drag = svg('line', { x1: 0, y1: 0, x2: 0, y2: -50, class: 'drag-marker' }, dial);
    this.#drag.style.display = 'none';
    this.#order = svg('g', { class: 'order-marker' }, dial);
    svg('path', { d: 'M0 -50L-4.5 -58.5L4.5 -58.5Z' }, this.#order);
    this.#needle = needle(dial, 43);
    svg('circle', { r: 4.2, class: 'hub' }, dial);

    this.#readout = createReadout(tr('instr.depthTag'));
    root.append(this.#readout.root, presets);

    bindDialDrag(
      dial,
      signal,
      (angle) => {
        const depth = depthFromAngle(angle, scaleMax, config);
        this.#drag.style.display = '';
        rotate(this.#drag, depthAngleDeg(depth, scaleMax));
      },
      (angle) => {
        this.#drag.style.display = 'none';
        callbacks.onOrderDepth(depthFromAngle(angle, scaleMax, config));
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
  }

  /** Whole metres (display units). */
  update(value: number, order: number, format: (units: number) => string): void {
    if (value === this.#lastValue && order === this.#lastOrder) return;
    if (value !== this.#lastValue) {
      rotate(this.#needle, depthAngleDeg(value, this.#scaleMaxM));
      setText(this.#readout.value, format(value));
    }
    if (order !== this.#lastOrder) {
      rotate(this.#order, depthAngleDeg(order, this.#scaleMaxM));
      setText(this.#readout.orderValue, format(order));
      this.#dial.setAttribute('aria-valuenow', String(order));
    }
    this.#readout.order.hidden = value === order;
    this.#dial.setAttribute(
      'aria-valuetext',
      tr('instr.depthValue', { order: format(order), value: format(value) }),
    );
    this.#lastValue = value;
    this.#lastOrder = order;
  }
}
