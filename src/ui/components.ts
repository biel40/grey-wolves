/**
 * Reusable naval UI primitives: mechanical buttons, indicator lamps, SVG helpers and the
 * original station pictograms. Pure DOM, no framework; created once, updated in place.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Readonly<Record<string, string | number>> = {},
  parent?: Element,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  parent?.append(element);
  return element;
}

export interface MechButtonOptions {
  readonly label: string;
  /** Accessible name when the visible label is an abbreviation or icon. */
  readonly ariaLabel?: string;
  readonly tip?: string;
  readonly keyHint?: string;
  readonly className?: string;
  /** Toggle buttons expose aria-pressed. */
  readonly toggle?: boolean;
  readonly onPress: () => void;
}

/** A recessed mechanical push-button with an optional key cap and tooltip. */
export function mechButton(options: MechButtonOptions, signal: AbortSignal): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = options.className ? `mech ${options.className}` : 'mech';
  const text = document.createElement('span');
  text.textContent = options.label;
  button.append(text);
  if (options.keyHint) {
    const kbd = document.createElement('kbd');
    kbd.textContent = options.keyHint;
    button.append(kbd);
  }
  if (options.ariaLabel) button.setAttribute('aria-label', options.ariaLabel);
  if (options.tip) setTip(button, options.tip, options.keyHint);
  if (options.toggle) button.setAttribute('aria-pressed', 'false');
  button.addEventListener(
    'click',
    () => {
      options.onPress();
    },
    { signal },
  );
  return button;
}

/** Tooltip text (CSS-rendered) including the key binding when there is one. */
export function setTip(element: HTMLElement, tip: string, keyHint?: string): void {
  const text = keyHint ? `${tip} [${keyHint}]` : tip;
  if (element.dataset['tip'] !== text) element.dataset['tip'] = text;
}

export type LampState = 'off' | 'on' | 'ok' | 'warn' | 'alert';

export function lamp(state: LampState = 'off'): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = 'lamp';
  element.dataset['lamp'] = state;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

export function setLamp(element: HTMLElement, state: LampState): void {
  if (element.dataset['lamp'] !== state) element.dataset['lamp'] = state;
}

export function setPressed(element: Element, pressed: boolean): void {
  const value = String(pressed);
  if (element.getAttribute('aria-pressed') !== value) element.setAttribute('aria-pressed', value);
}

export function setDisabled(button: HTMLButtonElement, disabled: boolean): void {
  if (button.disabled !== disabled) button.disabled = disabled;
}

/**
 * Continuous needle angle: returns the angle equivalent to `targetDeg` (mod 360) closest to
 * `previousDeg`, so a CSS rotation from 359 deg to 1 deg turns 2 deg instead of 358.
 */
export function unwrapDeg(previousDeg: number, targetDeg: number): number {
  if (!Number.isFinite(previousDeg)) return targetDeg;
  const delta = ((((targetDeg - previousDeg) % 360) + 540) % 360) - 180;
  return previousDeg + delta;
}

/** Point on a circle; 0 deg is up (north), clockwise positive. */
export function polar(radius: number, deg: number): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180;
  return { x: radius * Math.sin(rad), y: -radius * Math.cos(rad) };
}

/** SVG arc path between two dial angles (0 = up, clockwise). */
export function arcPath(radius: number, fromDeg: number, toDeg: number): string {
  const a = polar(radius, fromDeg);
  const b = polar(radius, toDeg);
  const large = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0;
  const sweep = toDeg > fromDeg ? 1 : 0;
  return `M${a.x.toFixed(2)} ${a.y.toFixed(2)}A${radius} ${radius} 0 ${large} ${sweep} ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

/** Dial angle (0 = up, clockwise) of a pointer event relative to an element's centre. */
export function pointerAngleDeg(element: Element, clientX: number, clientY: number): number {
  const rect = element.getBoundingClientRect();
  const dx = clientX - (rect.left + rect.width / 2);
  const dy = clientY - (rect.top + rect.height / 2);
  const deg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/** Shared SVG material gradients (blued steel, aged brass, ivory face, glass) mounted once per HUD. */
export function sharedDefs(): SVGSVGElement {
  const root = svg('svg', { width: 0, height: 0, 'aria-hidden': 'true', focusable: 'false' });
  root.style.position = 'absolute';
  const defs = svg('defs', {}, root);

  const addLinear = (
    id: string,
    coords: readonly [number, number, number, number],
    stops: ReadonlyArray<readonly [string, string, number?]>,
  ): void => {
    const grad = svg(
      'linearGradient',
      { id, x1: coords[0], y1: coords[1], x2: coords[2], y2: coords[3] },
      defs,
    );
    for (const [offset, color, opacity] of stops) {
      const stop = svg('stop', { offset }, grad);
      stop.style.stopColor = color;
      if (opacity !== undefined) stop.style.stopOpacity = String(opacity);
    }
  };

  const addRadial = (
    id: string,
    attrs: Readonly<Record<string, string | number>>,
    stops: ReadonlyArray<readonly [string, string, number?]>,
  ): void => {
    const grad = svg('radialGradient', { id, ...attrs }, defs);
    for (const [offset, color, opacity] of stops) {
      const stop = svg('stop', { offset }, grad);
      stop.style.stopColor = color;
      if (opacity !== undefined) stop.style.stopOpacity = String(opacity);
    }
  };

  // Aged brass (markers, retaining cap, fine hardware)
  addLinear(
    'gw-brass',
    [0, 0, 1, 1],
    [
      ['0', 'var(--inst-brass-hi, #cbb279)'],
      ['0.48', 'var(--inst-brass-mid, #967e4c)'],
      ['1', 'var(--inst-brass-lo, #554629)'],
    ],
  );

  // Outer blued-steel / gunmetal housing bezel
  addLinear(
    'gw-bezel-outer',
    [0.14, 0.08, 0.86, 0.92],
    [
      ['0', 'var(--inst-bezel-hi, #565d58)'],
      ['0.35', 'var(--inst-bezel-mid, #2c312e)'],
      ['0.72', 'var(--inst-bezel-lo, #161a18)'],
      ['1', 'var(--inst-bezel-edge, #343a36)'],
    ],
  );

  // Recessed inner chamfer ring (lit from bottom-right to read as deeply inset)
  addLinear(
    'gw-bezel-inner',
    [0.18, 0.14, 0.82, 0.86],
    [
      ['0', '#090b0a'],
      ['0.45', '#171b19'],
      ['0.82', 'var(--inst-bezel-mid, #2e3430)'],
      ['1', 'var(--inst-bezel-hi, #4e5550)'],
    ],
  );

  // Warm aged ivory dial face with subtle off-centre studio lighting & perimeter darkening
  addRadial('gw-face', { cx: '44%', cy: '38%', r: '62%', fx: '40%', fy: '34%' }, [
    ['0', 'var(--inst-face-hi, #dfd4b4)'],
    ['0.58', 'var(--inst-face-mid, #d0c39d)'],
    ['0.86', 'var(--inst-face-lo, #b3a47d)'],
    ['1', 'var(--inst-face-rim, #8a7c5b)'],
  ]);

  // Deep bezel-to-face contact shadow (recessed dial under thick glass)
  addRadial('gw-face-shadow', { cx: '50%', cy: '50%', r: '50%' }, [
    ['0.76', '#000000', 0],
    ['0.90', '#000000', 0.16],
    ['0.97', '#000000', 0.42],
    ['1', '#000000', 0.62],
  ]);

  // Static subtle diagonal glass reflection (never animated)
  addLinear(
    'gw-glass',
    [0.12, 0.06, 0.78, 0.88],
    [
      ['0', 'var(--inst-glass-hi, #ffffff)', 0.14],
      ['0.28', 'var(--inst-glass-hi, #ffffff)', 0.05],
      ['0.46', 'var(--inst-glass-hi, #ffffff)', 0],
      ['0.82', '#000000', 0],
      ['1', '#000000', 0.12],
    ],
  );

  // Blued-steel pivot hub cap
  addRadial('gw-hub', { cx: '36%', cy: '32%', r: '68%' }, [
    ['0', 'var(--inst-hub-hi, #8a836e)'],
    ['0.45', 'var(--inst-hub-mid, #3c3a32)'],
    ['1', '#141513'],
  ]);

  return root;
}

/**
 * Original station pictograms (stroke-only, 24 x 24 grid). Drawn for this project; they
 * evoke period stencilled plates without copying any existing game icon.
 */
export const PICTOGRAMS: Readonly<Record<string, string>> = {
  dive: '<path d="M2.5 9.5h15c2.4 0 4-.8 4-1.8S19.9 6 17.5 6H13l-.8-3H9l-.8 3H4L2.5 7.5z"/><path d="M12 12.5v8M8.5 17l3.5 3.5 3.5-3.5M3 13.5h4M17 13.5h4"/>',
  binoculars:
    '<path d="M8 5H5.5L3 15.5M16 5h2.5L21 15.5M8 5v11M16 5v11M8 8h8M8 12h8"/><circle cx="5.5" cy="17" r="3"/><circle cx="18.5" cy="17" r="3"/>',
  gauge:
    '<circle cx="12" cy="12" r="9"/><path d="M12 12l4-4.5M12 5v1.8M5 12h1.8M17.2 12H19M7 7l1.2 1.2M8.5 17h7"/><circle cx="12" cy="12" r="1.3"/>',
  chronometer:
    '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 6V3M9.5 3h5M18 7l1.5-1.5M12 9v4.5l3 2"/>',
  lifebuoy:
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M10 3.3v5.2M14 3.3v5.2M10 15.5v5.2M14 15.5v5.2M3.3 10h5.2M3.3 14h5.2M15.5 10h5.2M15.5 14h5.2"/>',
  medal:
    '<path d="M8 2.5l2.5 7M16 2.5l-2.5 7M8 2.5h8"/><circle cx="12" cy="15.5" r="6"/><path d="M12 12v6.5M9.5 16.5c.5 1.5 1.5 2 2.5 2s2-.5 2.5-2M10.5 13.5h3"/>',
  collapse: '<path d="M6 15l6-6 6 6"/>',
  expand: '<path d="M6 9l6 6 6-6"/>',
  command:
    '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5M5 5l3.5 3.5M15.5 15.5L19 19M19 5l-3.5 3.5M8.5 15.5L5 19"/>',
  bridge:
    '<path d="M4 19h16M6 19l1.5-8h9L18 19M9 11V7h6v4"/><circle cx="10" cy="15" r="1.4"/><circle cx="14" cy="15" r="1.4"/>',
  flak: '<circle cx="12" cy="12" r="9"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M12 6l1 4 5 3-5-.6-.3 3.6 1.8 1.5h-5l1.8-1.5-.3-3.6-5 .6 5-3z"/>',
  deckGun:
    '<path d="M4 19h16M7 19l1.5-5h4l1.5 5M8.5 14v-3.5h4.5v3.5M13 11.5l8-3.5M13 13l7.5-3.2M6 11.5h2.5"/><circle cx="10.5" cy="12" r="1.2"/>',
  periscope:
    '<path d="M9 21V8h-4V4h8v17"/><path d="M13 7h5"/><circle cx="19" cy="7" r="1.5"/><path d="M6 21h10"/>',
  chart:
    '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/><path d="M5.5 12.5l2 1.5 3-4 3 2.5 3-3.5"/>',
  hydrophone:
    '<path d="M5 14v-2a7 7 0 0 1 14 0v2"/><rect x="3" y="13" width="4" height="6" rx="1"/><rect x="17" y="13" width="4" height="6" rx="1"/>',
  weapons:
    '<path d="M3 12h13l3-2v4l-3-2"/><path d="M3 10v4"/><path d="M19.5 9.5l1.5-1.5M19.5 14.5l1.5 1.5"/><path d="M7 10.5v3M11 10.5v3"/>',
  crew: '<circle cx="12" cy="7.5" r="3"/><path d="M6 20v-3a6 6 0 0 1 12 0v3"/><path d="M8.5 5.5h7l-1-2h-5z"/>',
  damage:
    '<path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3l-2.4 2.4-2.6-.6-.6-2.6z"/>',
  log: '<path d="M6 3h10l3 3v15H6z"/><path d="M16 3v3h3"/><path d="M9 10h7M9 13h7M9 16h5"/>',
  external:
    '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.6"/><path d="M12 3V1.5M20 5l1-1M4 5L3 4"/>',
  viewMode:
    '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><circle cx="12" cy="12" r="2.75"/>',
  cinematic:
    '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M7.5 5v14M16.5 5v14M3 9.5h4.5M3 14.5h4.5M16.5 9.5H21M16.5 14.5H21"/>',
  exitCamera:
    '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4"/><path d="M15 8l4 4-4 4"/><path d="M9 12h10"/>',
  diesel:
    '<rect x="6" y="8" width="12" height="10" rx="1.5"/><path d="M9 8V5h6v3M12 5V3M4 11h2M4 15h2M18 11h2M18 15h2M9.5 13h5"/>',
  electric: '<path d="M13 2.5L5.5 13.5h5.5l-1 8 8.5-11.5H13z"/>',
  stopped: '<circle cx="12" cy="12" r="7.5"/><path d="M8.5 12h7"/>',
  offline: '<circle cx="12" cy="12" r="7.5"/><path d="M7.5 16.5l9-9"/>',
  torpedoDoors:
    '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M12 5v14M8 9.5v5M16 9.5v5"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/><circle cx="12" cy="15.5" r="1"/>',
  warn: '<path d="M12 3.5L2.8 19.5h18.4z"/><path d="M12 10v4.2"/><circle cx="12" cy="16.9" r="0.6"/>',
  pauseCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M9.5 8.5v7M14.5 8.5v7"/>',
  playCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M10 8.5l6 3.5-6 3.5z"/>',
  trimSub:
    '<path d="M3 13.5h14.5c2 0 3.5-.7 3.5-1.5s-1.5-1.5-3.5-1.5H13l-1-3H9.5l-.8 3H4.5L3 11.5z"/>',
  comms:
    '<rect x="3.5" y="7" width="17" height="12" rx="1.5"/><path d="M8 7V4.5M12 7V3.5M16 7V5"/><circle cx="8.5" cy="13" r="2.2"/><path d="M13 11h4.5M13 13.5h4.5M13 16h3"/>',
};

export function pictogram(name: string): SVGSVGElement {
  const icon = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
  icon.innerHTML = PICTOGRAMS[name] ?? '';
  return icon;
}

function stopEventPropagation(event: Event): void {
  event.stopPropagation();
}

/** Prevents pointer and wheel interactions inside interactive HUD panels from reaching 3D cameras. */
export function stopCameraPointerPropagation(element: HTMLElement, signal: AbortSignal): void {
  element.addEventListener('pointerdown', stopEventPropagation, { signal });
  element.addEventListener('mousedown', stopEventPropagation, { signal });
  element.addEventListener('touchstart', stopEventPropagation, { signal, passive: true });
  element.addEventListener('wheel', stopEventPropagation, { signal, passive: true });
}

/** Elapsed times can exceed a day. Only a mission's local clock wraps at midnight. */
export function formatClock(totalS: number, startTimeS?: number): string {
  const elapsed = Math.max(0, Math.floor(totalS));
  const s = startTimeS === undefined ? elapsed : (elapsed + startTimeS) % 86400;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
