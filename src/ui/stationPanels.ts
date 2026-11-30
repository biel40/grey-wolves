import type { InputAction } from '../core/input/actions.ts';
import { DEFAULT_SUBMARINE_CONFIG, type SubmarineConfig } from '../simulation/config.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import {
  canLaunchSternTorpedo,
  canLaunchTorpedo,
  isTorpedoDepthExceeded,
} from '../simulation/torpedoes.ts';
import type { SimulationSnapshot, SubmarineState } from '../simulation/types.ts';
import type { CommsLog } from './commsLog.ts';
import {
  formatClock,
  lamp,
  mechButton,
  polar,
  setDisabled,
  setLamp,
  setPressed,
  setTip,
  svg,
  type LampState,
} from './components.ts';
import { setText } from './dom.ts';
import {
  formatDepth,
  formatHeading,
  formatSpeed,
  formatTorpedoDepthLimitMessage,
  headingDisplayUnits,
  speedDisplayUnits,
} from './format.ts';
import { periscopeOptics, STATIONS, type StationId } from './stations.ts';

/** Per-frame presentation state shared by the HUD and station panels (reused object). */
export interface HudView {
  cameraMode: string;
  freeRoamSpeedMps: number;
  station: StationId;
  opticBearingDeg: number;
  magnification: number;
  binoculars: boolean;
  timeScale: number;
}

export interface PanelContext {
  readonly config: SubmarineConfig;
  readonly signal: AbortSignal;
  readonly trigger: (action: InputAction) => void;
  readonly log: CommsLog;
  readonly scenarioTitle: string;
  readonly scenarioSummary: string;
  readonly initialBow: number;
  readonly initialStern: number;
  readonly controls: ReadonlyArray<readonly [string, string, string]>;
  readonly onClose: () => void;
}

export interface StationPanel {
  readonly element: HTMLElement;
  update(snapshot: SimulationSnapshot, view: HudView): void;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function panelShell(
  ctx: PanelContext,
  id: StationId,
  title: string,
  sub: string,
): { root: HTMLElement; body: HTMLElement; head: HTMLElement } {
  const root = document.createElement('section');
  root.className = `station-panel hud-plate panel-${id}`;
  root.setAttribute('aria-label', title);
  root.dataset['interactive'] = '';
  const head = document.createElement('header');
  head.className = 'panel-head';
  const h = document.createElement('h2');
  h.textContent = title;
  const s = document.createElement('span');
  s.className = 'panel-sub';
  s.textContent = sub;
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  const close = mechButton(
    { label: 'Close', keyHint: 'Esc', tip: 'Return to the command room', onPress: ctx.onClose },
    ctx.signal,
  );
  head.append(h, s, spacer, close);
  const body = document.createElement('div');
  body.className = 'panel-body';
  root.append(head, body);
  return { root, body, head };
}

function card(title: string, parent: HTMLElement): HTMLElement {
  const c = document.createElement('div');
  c.className = 'station-card';
  const h = document.createElement('h3');
  h.textContent = title;
  c.append(h);
  parent.append(c);
  return c;
}

function row(
  label: string,
  parent: HTMLElement,
  withLamp = false,
): { output: HTMLOutputElement; lamp: HTMLSpanElement | null } {
  const r = document.createElement('div');
  r.className = 'status-row';
  const l = withLamp ? lamp() : null;
  if (l) r.append(l);
  r.append(label);
  const output = document.createElement('output');
  r.append(output);
  parent.append(r);
  return { output, lamp: l };
}

type SystemStatus = 'operational' | 'degraded' | 'critical' | 'unavailable';

function statusChip(status: SystemStatus, text: string): HTMLSpanElement {
  const chip = document.createElement('span');
  chip.className = 'status-chip';
  chip.dataset['status'] = status;
  chip.textContent = text;
  return chip;
}

function setStatus(chip: HTMLElement, status: SystemStatus, text: string): void {
  if (chip.dataset['status'] !== status) chip.dataset['status'] = status;
  setText(chip, text);
}

/** Bow tube that fires next (mirrors `createLaunchedTorpedo`: I, II, III, IV in turn). */
export function nextBowTube(sub: SubmarineState, initialBow: number): number {
  return (Math.max(0, initialBow - sub.torpedoesRemaining) % 4) + 1;
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];

export type TubeGroupState =
  'ready' | 'doorsShut' | 'doorsMoving' | 'interval' | 'depthLocked' | 'empty';

/** Firing readiness of a tube group, derived from the same rules the simulation checks. */
export function tubeGroupState(
  sub: SubmarineState,
  stern: boolean,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> = DEFAULT_SUBMARINE_CONFIG,
): TubeGroupState {
  const remaining = stern ? sub.sternTorpedoesRemaining : sub.torpedoesRemaining;
  if (remaining <= 0) return 'empty';
  if (isTorpedoDepthExceeded(sub.depthM, config)) return 'depthLocked';
  if (sub.torpedoDoorState === 'OPENING' || sub.torpedoDoorState === 'CLOSING')
    return 'doorsMoving';
  if (sub.torpedoDoorState !== 'OPEN') return 'doorsShut';
  if (sub.torpedoCooldownS > 0) return 'interval';
  return (stern ? canLaunchSternTorpedo(sub, config) : canLaunchTorpedo(sub, config))
    ? 'ready'
    : 'doorsShut';
}

const TUBE_STATE_TEXT: Readonly<Record<TubeGroupState, string>> = {
  ready: 'Ready',
  doorsShut: 'Doors shut',
  doorsMoving: 'Doors moving',
  interval: 'Firing interval',
  depthLocked: 'Depth limit',
  empty: 'Empty',
};

const TUBE_STATE_LAMP: Readonly<Record<TubeGroupState, LampState>> = {
  ready: 'ok',
  doorsShut: 'off',
  doorsMoving: 'warn',
  interval: 'warn',
  depthLocked: 'alert',
  empty: 'alert',
};

/** Compact tube rows reused by the periscope fire panel and the weapons station. */
class TubeRows {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #rows: Array<{
    stern: boolean;
    lamp: HTMLSpanElement;
    state: HTMLOutputElement;
    fire: HTMLButtonElement;
    name: HTMLElement;
    lastKey: string;
  }> = [];
  readonly #initialBow: number;

  constructor(ctx: PanelContext) {
    this.#config = ctx.config;
    this.#initialBow = ctx.initialBow;
    const root = document.createElement('div');
    root.className = 'tube-rows';
    for (const stern of [false, true]) {
      const r = document.createElement('div');
      r.className = 'tube-row';
      const l = lamp();
      const name = document.createElement('span');
      name.className = 'engraved';
      const state = document.createElement('output');
      state.className = 'status-row';
      const fire = mechButton(
        {
          label: stern ? 'Fire V' : 'Fire bow',
          keyHint: stern ? 'R' : 'T',
          tip: stern ? 'Fire stern tube V' : 'Fire the next bow tube',
          className: 'mech-guarded',
          onPress: () => ctx.trigger(stern ? 'launchSternTorpedo' : 'launchTorpedo'),
        },
        ctx.signal,
      );
      const label = document.createElement('div');
      label.append(name, document.createElement('br'), state);
      r.append(l, label, fire);
      root.append(r);
      this.#rows.push({ stern, lamp: l, state, fire, name, lastKey: '' });
    }
    this.element = root;
  }

  update(sub: SubmarineState): void {
    const lockedMsg = formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth);
    for (const r of this.#rows) {
      const st = tubeGroupState(sub, r.stern, this.#config);
      const count = r.stern ? sub.sternTorpedoesRemaining : sub.torpedoesRemaining;
      const nextBow = r.stern ? 5 : nextBowTube(sub, this.#initialBow);
      const key = `${st}|${count}|${nextBow}`;
      if (key === r.lastKey) continue;
      r.lastKey = key;
      setLamp(r.lamp, TUBE_STATE_LAMP[st]);
      setText(r.name, r.stern ? `Stern V · ${count}` : `Bow ${ROMAN[nextBow]} · ${count}`);
      setText(r.state, TUBE_STATE_TEXT[st]);
      setDisabled(r.fire, st !== 'ready');
      setTip(
        r.fire,
        st === 'depthLocked' ? lockedMsg : r.stern ? 'Fire stern tube V' : 'Fire the next bow tube',
        st === 'depthLocked' ? undefined : r.stern ? 'R' : 'T',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Optics: periscope and bridge
// ---------------------------------------------------------------------------

/**
 * Optical overlay for the bridge watch and the attack periscope: original circular mask,
 * reticle, rotating bearing ring, a notepad with real own-ship data and (periscope) a compact
 * firing panel. Contact data is not shown: the game has no detection model yet.
 */
export class OpticsOverlay implements StationPanel {
  readonly element: HTMLElement;
  readonly #svg: SVGSVGElement;
  readonly #mask: SVGPathElement;
  readonly #ring: SVGGElement;
  readonly #reticle: SVGGElement;
  readonly #shutter: SVGCircleElement;
  readonly #status: HTMLElement;
  readonly #fields: Record<
    'rel' | 'true' | 'zoom' | 'course' | 'speed' | 'depth' | 'scope',
    HTMLElement
  >;
  readonly #config: SubmarineConfig;
  readonly #fire: HTMLElement;
  readonly #tubes: TubeRows;
  readonly #raise: HTMLButtonElement;
  readonly #zoom: HTMLButtonElement;
  readonly #doors: HTMLButtonElement;
  readonly #depthNotice: HTMLElement;
  #width = 0;
  #height = 0;
  #mode: 'periscope' | 'bridge' | null = null;
  #binoculars: boolean | null = null;
  #lastBearing = Number.NaN;
  #lastOptics = '';
  #lastKey = '';
  #lastDepthLocked: boolean | null = null;

  constructor(ctx: PanelContext) {
    this.#config = ctx.config;
    const root = document.createElement('div');
    root.className = 'optics';
    const s = svg('svg', { class: 'optics-mask', 'aria-hidden': 'true' });
    this.#svg = s;
    this.#mask = svg('path', { class: 'mask-fill', 'fill-rule': 'evenodd' }, s);
    this.#shutter = svg('circle', { class: 'shutter' }, s);
    this.#reticle = svg('g', { class: 'reticle' }, s);
    this.#ring = svg('g', { class: 'bearing-ring' }, s);
    this.#status = document.createElement('div');
    this.#status.className = 'optics-status';
    this.#status.setAttribute('role', 'status');

    const notepad = document.createElement('div');
    notepad.className = 'notepad paper';
    notepad.dataset['interactive'] = '';
    const h = document.createElement('h4');
    h.textContent = 'Observation';
    const dl = document.createElement('dl');
    const field = (label: string): HTMLElement => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dl.append(dt, dd);
      return dd;
    };
    this.#fields = {
      rel: field('Rel. bearing'),
      true: field('True bearing'),
      zoom: field('Magnification'),
      course: field('Own course'),
      speed: field('Own speed'),
      depth: field('Keel depth'),
      scope: field('Periscope'),
    };
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = 'Target data: no contact or fire-control model in this build.';
    notepad.append(h, dl, note);

    const fire = document.createElement('div');
    fire.className = 'fire-panel hud-plate';
    fire.dataset['interactive'] = '';
    const fireTitle = document.createElement('span');
    fireTitle.className = 'engraved';
    fireTitle.textContent = 'Torpedo firing';
    this.#raise = mechButton(
      {
        label: 'Raise scope',
        keyHint: 'P',
        tip: 'Raise or lower the attack periscope',
        toggle: true,
        onPress: () => ctx.trigger('togglePeriscope'),
      },
      ctx.signal,
    );
    this.#zoom = mechButton(
      {
        label: 'Zoom',
        keyHint: 'Tab',
        tip: 'Change magnification (wheel also works)',
        onPress: () => ctx.trigger('opticZoom'),
      },
      ctx.signal,
    );
    this.#doors = mechButton(
      {
        label: 'Tube doors',
        keyHint: 'G',
        tip: 'Open or close the outer torpedo doors',
        onPress: () => ctx.trigger('toggleTorpedoDoor'),
      },
      ctx.signal,
    );
    const controls = document.createElement('div');
    controls.className = 'card-actions';
    controls.append(this.#raise, this.#zoom, this.#doors);
    this.#depthNotice = document.createElement('p');
    this.#depthNotice.className = 'depth-lock-notice';
    this.#depthNotice.setAttribute('role', 'status');
    this.#depthNotice.textContent = formatTorpedoDepthLimitMessage(
      ctx.config.maxTorpedoOperationalDepth,
    );
    this.#depthNotice.hidden = true;
    this.#tubes = new TubeRows(ctx);
    fire.append(fireTitle, controls, this.#depthNotice, this.#tubes.element);
    this.#fire = fire;

    root.append(s, this.#status, notepad, fire);
    this.element = root;
  }

  update(snapshot: SimulationSnapshot, view: HudView): void {
    const mode = view.station === 'bridge' ? 'bridge' : 'periscope';
    const w = this.element.clientWidth || window.innerWidth;
    const hgt = this.element.clientHeight || window.innerHeight;
    if (
      mode !== this.#mode ||
      w !== this.#width ||
      hgt !== this.#height ||
      view.binoculars !== this.#binoculars
    ) {
      this.#mode = mode;
      this.#width = w;
      this.#height = hgt;
      this.#binoculars = view.binoculars;
      this.#layout(w, hgt, mode, view.binoculars);
      this.#fire.hidden = mode !== 'periscope';
      this.#lastBearing = Number.NaN;
    }
    const sub = snapshot.submarine;
    const bearing = Math.round(view.opticBearingDeg * 2) / 2;
    if (bearing !== this.#lastBearing) {
      this.#lastBearing = bearing;
      this.#ring.style.transform = `rotate(${-bearing}deg)`;
    }
    const optics = mode === 'bridge' ? 'up' : periscopeOptics(snapshot);
    if (optics !== this.#lastOptics) {
      this.#lastOptics = optics;
      this.element.dataset['optics'] = optics;
      setText(
        this.#status,
        optics === 'lowered'
          ? 'Periscope lowered — raise it [P]'
          : optics === 'raising'
            ? 'Raising…'
            : optics === 'lowering'
              ? 'Lowering…'
              : '',
      );
      setText(this.#raise.firstElementChild!, sub.periscopeRaised ? 'Lower scope' : 'Raise scope');
      setPressed(this.#raise, sub.periscopeRaised);
    }
    const trueBearing = (sub.headingDeg + view.opticBearingDeg) % 360;
    const key = `${bearing}|${Math.round(trueBearing)}|${view.magnification}|${headingDisplayUnits(sub.headingDeg)}|${speedDisplayUnits(sub.speedMps)}|${Math.round(sub.depthM)}|${optics}`;
    if (key !== this.#lastKey) {
      this.#lastKey = key;
      setText(this.#fields.rel, formatHeading(headingDisplayUnits(view.opticBearingDeg)));
      setText(this.#fields.true, formatHeading(headingDisplayUnits(trueBearing)));
      setText(this.#fields.zoom, `${view.magnification}×`);
      setText(this.#fields.course, formatHeading(headingDisplayUnits(sub.headingDeg)));
      setText(this.#fields.speed, formatSpeed(speedDisplayUnits(sub.speedMps)));
      setText(this.#fields.depth, formatDepth(Math.round(sub.depthM)));
      setText(
        this.#fields.scope,
        mode === 'bridge' ? (view.binoculars ? 'Binoculars' : 'Naked eye') : optics,
      );
    }
    const depthLocked = isTorpedoDepthExceeded(sub.depthM, this.#config);
    if (depthLocked !== this.#lastDepthLocked) {
      this.#lastDepthLocked = depthLocked;
      setDisabled(this.#doors, depthLocked);
      this.#depthNotice.hidden = !depthLocked;
      setTip(
        this.#doors,
        depthLocked
          ? formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth)
          : 'Open or close the outer torpedo doors',
        depthLocked ? undefined : 'G',
      );
    }
    this.#tubes.update(sub);
  }

  #layout(w: number, h: number, mode: 'periscope' | 'bridge', binoculars: boolean): void {
    this.#svg.setAttribute('viewBox', `0 0 ${w} ${this.#height}`);
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.max(80, Math.min(w, h) * 0.47);
    const frame = `M0 0H${w}V${this.#height}H0Z`;
    let hole = '';
    if (mode === 'periscope') {
      hole = `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
    } else if (binoculars) {
      const br = r * 0.78;
      const dx = br * 0.62;
      hole = `M${cx - dx - br} ${cy}a${br} ${br} 0 1 0 ${2 * br} 0a${br} ${br} 0 1 0 ${-2 * br} 0ZM${cx + dx - br} ${cy}a${br} ${br} 0 1 0 ${2 * br} 0a${br} ${br} 0 1 0 ${-2 * br} 0Z`;
    }
    this.#mask.setAttribute('d', hole ? frame + hole : '');
    this.#mask.setAttribute('fill-rule', mode === 'bridge' ? 'nonzero' : 'evenodd');
    if (mode === 'bridge' && binoculars) {
      // Two overlapping lenses: draw the dark frame minus the union with a mask element.
      this.#mask.setAttribute('d', '');
      this.#mask.removeAttribute('mask');
      let defs = this.#svg.querySelector('defs');
      if (!defs) defs = svg('defs', {}, this.#svg);
      defs.replaceChildren();
      const m = svg('mask', { id: 'gw-bino' }, defs);
      svg('rect', { x: 0, y: 0, width: w, height: this.#height, fill: 'white' }, m);
      const br = r * 0.78;
      const dx = br * 0.62;
      svg('circle', { cx: cx - dx, cy, r: br, fill: 'black' }, m);
      svg('circle', { cx: cx + dx, cy, r: br, fill: 'black' }, m);
      this.#mask.setAttribute('d', frame);
      this.#mask.setAttribute('mask', 'url(#gw-bino)');
    } else {
      this.#mask.removeAttribute('mask');
    }
    this.#shutter.setAttribute('cx', String(cx));
    this.#shutter.setAttribute('cy', String(cy));
    this.#shutter.setAttribute('r', mode === 'periscope' ? String(r + 1) : '0');

    this.#reticle.replaceChildren();
    if (mode === 'periscope') {
      svg('line', { x1: cx - r, y1: cy, x2: cx + r, y2: cy }, this.#reticle);
      svg('line', { x1: cx, y1: cy - r, x2: cx, y2: cy + r * 0.12 }, this.#reticle);
      for (let i = -8; i <= 8; i++) {
        if (i === 0) continue;
        const x = cx + (i * r) / 9;
        const tall = i % 2 === 0 ? 10 : 5;
        svg('line', { x1: x, y1: cy - tall, x2: x, y2: cy }, this.#reticle);
      }
      for (let i = 1; i <= 4; i++) {
        const y = cy - (i * r) / 5;
        svg('line', { x1: cx - 6, y1: y, x2: cx + 6, y2: y }, this.#reticle);
      }
    } else {
      svg('path', { d: `M${cx - 14} ${cy}h28M${cx} ${cy - 8}v16` }, this.#reticle);
    }

    this.#ring.replaceChildren();
    this.#ring.style.transformOrigin = `${cx}px ${cy}px`;
    const ringR = mode === 'periscope' ? r + 16 : Math.min(w, h) * 0.5 - 10;
    if (mode === 'periscope') {
      const bezel = svg('circle', { cx, cy, r: r + 4, class: 'ring' });
      this.#ring.append(bezel);
      for (let d = 0; d < 360; d += 10) {
        const a = polar(ringR, d);
        const b = polar(ringR + (d % 30 === 0 ? 9 : 5), d);
        svg('line', { x1: cx + a.x, y1: cy + a.y, x2: cx + b.x, y2: cy + b.y }, this.#ring);
        if (d % 30 === 0) {
          const t = polar(ringR + 20, d);
          const text = svg('text', { x: cx + t.x, y: cy + t.y }, this.#ring);
          text.textContent = String(d).padStart(3, '0');
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Weapons management
// ---------------------------------------------------------------------------

export class WeaponsPanel implements StationPanel {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #initialBow: number;
  readonly #tubes: SVGLineElement[] = [];
  readonly #doors: SVGRectElement[] = [];
  readonly #rows: TubeRows;
  readonly #doorState: { output: HTMLOutputElement; lamp: HTMLSpanElement | null };
  readonly #doorMeter: HTMLSpanElement;
  readonly #doorButton: HTMLButtonElement;
  readonly #depthNotice: HTMLElement;
  readonly #interval: { output: HTMLOutputElement; lamp: HTMLSpanElement | null };
  readonly #intervalMeter: HTMLSpanElement;
  readonly #bow: HTMLOutputElement;
  readonly #stern: HTMLOutputElement;
  readonly #next: HTMLOutputElement;
  #lastKey = '';

  constructor(ctx: PanelContext) {
    this.#config = ctx.config;
    this.#initialBow = ctx.initialBow;
    const { root, body } = panelShell(
      ctx,
      'weapons',
      'Torpedo management',
      'Bow tubes I–IV · stern tube V',
    );
    const schematic = svg('svg', {
      viewBox: '0 0 400 90',
      class: 'schematic',
      role: 'img',
      'aria-label': 'Torpedo tube schematic',
    });
    svg(
      'path',
      {
        d: 'M20 50 Q30 32 80 30 L330 30 Q380 34 392 50 Q380 64 330 68 L80 68 Q30 66 20 50Z',
        class: 'hull',
      },
      schematic,
    );
    svg('path', { d: 'M180 30 L186 12 L232 12 L238 30Z', class: 'tower' }, schematic);
    const tubeY = [42, 47, 53, 58];
    tubeY.forEach((y, i) => {
      this.#tubes.push(svg('line', { x1: 335, y1: y, x2: 382, y2: y, class: 'tube' }, schematic));
      const label = svg('text', { x: 325, y: y + 2, class: 'schematic-label' }, schematic);
      label.textContent = ROMAN[i + 1]!;
    });
    this.#tubes.push(svg('line', { x1: 28, y1: 50, x2: 70, y2: 50, class: 'tube' }, schematic));
    const vLabel = svg('text', { x: 78, y: 52, class: 'schematic-label' }, schematic);
    vLabel.textContent = 'V';
    this.#doors.push(
      svg('rect', { x: 384, y: 38, width: 5, height: 24, class: 'door' }, schematic),
    );
    this.#doors.push(svg('rect', { x: 21, y: 44, width: 5, height: 12, class: 'door' }, schematic));
    body.append(schematic);

    const grid = document.createElement('div');
    grid.className = 'station-grid';
    const inventory = card('Inventory', grid);
    this.#bow = row('Bow reserve', inventory).output;
    this.#stern = row('Stern reserve', inventory).output;
    this.#next = row('Next bow tube', inventory).output;
    const doors = card('Outer doors', grid);
    this.#doorState = row('Doors', doors, true);
    const meter = document.createElement('div');
    meter.className = 'meter';
    this.#doorMeter = document.createElement('span');
    meter.append(this.#doorMeter);
    doors.append(meter);
    const doorActions = document.createElement('div');
    doorActions.className = 'card-actions';
    this.#doorButton = mechButton(
      {
        label: 'Open / close',
        keyHint: 'G',
        tip: 'Operate all outer torpedo doors together',
        onPress: () => ctx.trigger('toggleTorpedoDoor'),
      },
      ctx.signal,
    );
    doorActions.append(this.#doorButton);
    this.#depthNotice = document.createElement('p');
    this.#depthNotice.className = 'depth-lock-notice';
    this.#depthNotice.setAttribute('role', 'status');
    this.#depthNotice.textContent = formatTorpedoDepthLimitMessage(
      ctx.config.maxTorpedoOperationalDepth,
    );
    this.#depthNotice.hidden = true;
    doors.append(doorActions, this.#depthNotice);
    const firing = card('Firing', grid);
    this.#interval = row('Interval', firing, true);
    const im = document.createElement('div');
    im.className = 'meter';
    this.#intervalMeter = document.createElement('span');
    im.append(this.#intervalMeter);
    firing.append(im);
    this.#rows = new TubeRows(ctx);
    firing.append(this.#rows.element);
    const note = card('Not simulated', grid);
    note.append(
      statusChip('unavailable', 'Reloading from reserve · torpedo types · depth/speed settings'),
    );
    body.append(grid);
    this.element = root;
  }

  update(snapshot: SimulationSnapshot): void {
    const sub = snapshot.submarine;
    this.#rows.update(sub);
    const depthLocked = isTorpedoDepthExceeded(sub.depthM, this.#config);
    const key = `${sub.torpedoesRemaining}|${sub.sternTorpedoesRemaining}|${sub.torpedoDoorState}|${sub.torpedoDoorProgress.toFixed(2)}|${sub.torpedoCooldownS.toFixed(1)}|${depthLocked}`;
    if (key === this.#lastKey) return;
    this.#lastKey = key;
    setText(this.#bow, String(sub.torpedoesRemaining));
    setText(this.#stern, String(sub.sternTorpedoesRemaining));
    setText(
      this.#next,
      sub.torpedoesRemaining > 0 ? `Tube ${ROMAN[nextBowTube(sub, this.#initialBow)]}` : '—',
    );
    const lockedClosed = depthLocked && sub.torpedoDoorState === 'CLOSED';
    setText(
      this.#doorState.output,
      lockedClosed ? 'locked (depth)' : sub.torpedoDoorState.toLowerCase(),
    );
    if (this.#doorState.lamp)
      setLamp(
        this.#doorState.lamp,
        depthLocked
          ? 'alert'
          : sub.torpedoDoorState === 'OPEN'
            ? 'ok'
            : sub.torpedoDoorState === 'CLOSED'
              ? 'off'
              : 'warn',
      );
    setDisabled(this.#doorButton, depthLocked);
    setTip(
      this.#doorButton,
      depthLocked
        ? formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth)
        : 'Operate all outer torpedo doors together',
      depthLocked ? undefined : 'G',
    );
    this.#depthNotice.hidden = !depthLocked;
    this.#doorMeter.style.setProperty('--v', sub.torpedoDoorProgress.toFixed(3));
    const interval = this.#config.torpedoLaunchCooldownS;
    setText(
      this.#interval.output,
      sub.torpedoCooldownS > 0 ? `${sub.torpedoCooldownS.toFixed(1)} s` : 'clear',
    );
    if (this.#interval.lamp) setLamp(this.#interval.lamp, sub.torpedoCooldownS > 0 ? 'warn' : 'ok');
    this.#intervalMeter.style.setProperty(
      '--v',
      String(interval > 0 ? 1 - sub.torpedoCooldownS / interval : 1),
    );
    const next = nextBowTube(sub, this.#initialBow) - 1;
    const bowState = tubeGroupState(sub, false, this.#config);
    this.#tubes.forEach((tube, i) => {
      const stern = i === 4;
      const st = stern ? tubeGroupState(sub, true, this.#config) : bowState;
      const state =
        st === 'empty'
          ? 'empty'
          : st === 'ready' && (stern || i === next)
            ? 'ready'
            : st === 'interval'
              ? 'loading'
              : '';
      if (tube.dataset['state'] !== state) tube.dataset['state'] = state;
    });
    const door =
      sub.torpedoDoorState === 'OPEN' ? 'open' : sub.torpedoDoorState === 'CLOSED' ? '' : 'moving';
    for (const d of this.#doors) if (d.dataset['state'] !== door) d.dataset['state'] = door;
  }
}

// ---------------------------------------------------------------------------
// Crew and damage (compartment schematic)
// ---------------------------------------------------------------------------

interface Compartment {
  readonly id: string;
  readonly name: string;
  readonly x0: number;
  readonly x1: number;
}

/** Type VIIC compartments, stern (left) to bow (right) on a 400-unit side profile. */
const COMPARTMENTS: readonly Compartment[] = [
  { id: 'stern', name: 'Stern torpedo / E-motors', x0: 40, x1: 95 },
  { id: 'diesel', name: 'Diesel room', x0: 95, x1: 150 },
  { id: 'galley', name: 'Aft quarters & galley', x0: 150, x1: 182 },
  { id: 'control', name: 'Control room', x0: 182, x1: 232 },
  { id: 'officers', name: 'Officers & radio/sound', x0: 232, x1: 275 },
  { id: 'forward', name: 'Forward quarters', x0: 275, x1: 310 },
  { id: 'bow', name: 'Bow torpedo room', x0: 310, x1: 365 },
];

interface SystemLine {
  readonly name: string;
  read(snapshot: SimulationSnapshot): readonly [SystemStatus, string];
}

function systemsFor(id: string, config: SubmarineConfig): readonly SystemLine[] {
  const notSim = (name: string): SystemLine => ({
    name,
    read: () => ['unavailable', 'not simulated'],
  });
  switch (id) {
    case 'stern':
      return [
        {
          name: 'E-motors',
          read: (s) => [
            'operational',
            isSubmergedPhase(s.diveState) && Math.abs(s.submarine.speedMps) > 0.05
              ? 'driving'
              : 'idle',
          ],
        },
        {
          name: 'Tube V',
          read: (s) => {
            const st = tubeGroupState(s.submarine, true, config);
            return [
              st === 'depthLocked'
                ? 'degraded'
                : s.submarine.sternTorpedoesRemaining > 0
                  ? 'operational'
                  : 'degraded',
              TUBE_STATE_TEXT[st].toLowerCase(),
            ];
          },
        },
        {
          name: 'Rudders & stern planes',
          read: (s) => ['operational', `planes ${Math.round(s.submarine.dive.planeAngle * 100)}%`],
        },
      ];
    case 'diesel':
      return [
        {
          name: 'Diesels',
          read: (s) => [
            'operational',
            !isSubmergedPhase(s.diveState) && Math.abs(s.submarine.speedMps) > 0.05
              ? 'running'
              : 'stopped',
          ],
        },
        notSim('Fuel'),
      ];
    case 'galley':
      return [notSim('Provisions'), notSim('Air quality')];
    case 'control':
      return [
        { name: 'Attack periscope', read: (s) => ['operational', periscopeOptics(s)] },
        {
          name: 'Main ballast',
          read: (s) => ['operational', `${Math.round(s.submarine.dive.ballast * 100)}% flooded`],
        },
        {
          name: 'Trim',
          read: (s) => [
            'operational',
            `${s.submarine.dive.pitchDeg.toFixed(1)}° bow ${s.submarine.dive.pitchDeg >= 0 ? 'down' : 'up'}`,
          ],
        },
        notSim('Compressed air'),
        notSim('Battery'),
      ];
    case 'officers':
      return [notSim('Hydrophone (GHG)'), notSim('Radio')];
    case 'forward':
      return [notSim('Torpedo reserve reload')];
    case 'bow':
      return [
        {
          name: 'Tubes I–IV',
          read: (s) => {
            const st = tubeGroupState(s.submarine, false, config);
            return [
              st === 'depthLocked'
                ? 'degraded'
                : s.submarine.torpedoesRemaining > 0
                  ? 'operational'
                  : 'degraded',
              `${s.submarine.torpedoesRemaining} left · ${TUBE_STATE_TEXT[st].toLowerCase()}`,
            ];
          },
        },
        {
          name: 'Outer doors',
          read: (s) =>
            isTorpedoDepthExceeded(s.submarine.depthM, config) &&
            s.submarine.torpedoDoorState === 'CLOSED'
              ? ['degraded', 'locked (depth limit)']
              : ['operational', s.submarine.torpedoDoorState.toLowerCase()],
        },
        {
          name: 'Bow planes',
          read: (s) => ['operational', `planes ${Math.round(s.submarine.dive.planeAngle * 100)}%`],
        },
      ];
    default:
      return [];
  }
}

export class CompartmentPanel implements StationPanel {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #segments = new Map<string, SVGRectElement>();
  readonly #detail: HTMLElement;
  readonly #title: HTMLElement;
  readonly #tabs: Record<'crew' | 'damage', HTMLButtonElement>;
  #selected = 'control';
  #tab: 'crew' | 'damage' = 'damage';
  #lines: Array<{ line: SystemLine; chip: HTMLSpanElement }> = [];

  constructor(ctx: PanelContext) {
    this.#config = ctx.config;
    const { root, body, head } = panelShell(
      ctx,
      'crew',
      'Crew & damage control',
      'Type VIIC compartments',
    );
    this.#title = head.querySelector('h2')!;
    const tabs = document.createElement('div');
    tabs.className = 'doc-tabs';
    this.#tabs = {
      damage: mechButton(
        { label: 'Damage control', toggle: true, onPress: () => this.setTab('damage') },
        ctx.signal,
      ),
      crew: mechButton(
        { label: 'Crew', toggle: true, onPress: () => this.setTab('crew') },
        ctx.signal,
      ),
    };
    tabs.append(this.#tabs.damage, this.#tabs.crew);
    const schematic = svg('svg', {
      viewBox: '0 0 400 100',
      class: 'schematic',
      role: 'group',
      'aria-label': 'Compartments',
    });
    svg(
      'path',
      {
        d: 'M22 58 Q30 40 60 38 L340 38 Q378 42 392 58 Q378 72 340 76 L60 76 Q30 74 22 58Z',
        class: 'hull',
      },
      schematic,
    );
    svg('path', { d: 'M178 38 L186 16 L236 16 L242 38Z', class: 'tower' }, schematic);
    for (const c of COMPARTMENTS) {
      const seg = svg(
        'rect',
        {
          x: c.x0,
          y: 42,
          width: c.x1 - c.x0,
          height: 30,
          class: 'compartment',
          tabindex: 0,
          role: 'button',
          'aria-label': c.name,
          'aria-pressed': 'false',
        },
        schematic,
      );
      seg.dataset['uiControl'] = '';
      const select = (): void => this.select(c.id);
      seg.addEventListener('click', select, { signal: ctx.signal });
      seg.addEventListener(
        'keydown',
        (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            select();
          }
        },
        { signal: ctx.signal },
      );
      this.#segments.set(c.id, seg);
      const label = svg(
        'text',
        { x: (c.x0 + c.x1) / 2, y: 88, class: 'schematic-label' },
        schematic,
      );
      label.textContent = c.name.split(' ')[0]!.toUpperCase();
    }
    this.#detail = document.createElement('div');
    this.#detail.className = 'station-grid';
    const legend = document.createElement('div');
    legend.className = 'status-legend';
    legend.append(
      statusChip('operational', 'Operational'),
      statusChip('degraded', 'Degraded'),
      statusChip('critical', 'Critical'),
      statusChip('unavailable', 'Unavailable / not simulated'),
    );
    body.append(tabs, schematic, legend, this.#detail);
    this.element = root;
    this.setTab('damage');
  }

  setTab(tab: 'crew' | 'damage'): void {
    this.#tab = tab;
    setPressed(this.#tabs.crew, tab === 'crew');
    setPressed(this.#tabs.damage, tab === 'damage');
    setText(this.#title, tab === 'crew' ? 'Crew management' : 'Damage control');
    this.select(this.#selected);
  }

  select(id: string): void {
    this.#selected = id;
    for (const [cid, seg] of this.#segments) seg.setAttribute('aria-pressed', String(cid === id));
    const comp = COMPARTMENTS.find((c) => c.id === id)!;
    this.#detail.replaceChildren();
    this.#lines = [];
    const c = card(comp.name, this.#detail);
    if (this.#tab === 'crew') {
      c.append(
        statusChip('unavailable', 'Crew assignments, fatigue and qualifications are not simulated'),
      );
    } else {
      for (const line of systemsFor(id, this.#config)) {
        const r = document.createElement('div');
        r.className = 'status-row';
        r.append(line.name);
        const chip = statusChip('unavailable', '');
        chip.style.marginLeft = 'auto';
        r.append(chip);
        c.append(r);
        this.#lines.push({ line, chip });
      }
      const hull = card('Pressure hull & sounding', this.#detail);
      const hullLines: readonly SystemLine[] = [
        {
          name: 'Hull integrity',
          read: (s) => {
            const p = s.submarine.pressure;
            if (!p) return ['unavailable', 'not simulated'];
            const pct = Math.round(p.hullIntegrity * 100);
            const st: SystemStatus = pct <= 45 ? 'critical' : pct < 80 ? 'degraded' : 'operational';
            return [st, `${pct}%`];
          },
        },
        {
          name: 'Structural stress',
          read: (s) => {
            const p = s.submarine.pressure;
            if (!p) return ['unavailable', 'not simulated'];
            const st: SystemStatus =
              p.stressLevel === 'critical' || p.stressLevel === 'imploded'
                ? 'critical'
                : p.stressLevel === 'dangerous' || p.stressLevel === 'warning'
                  ? 'degraded'
                  : 'operational';
            return [st, p.stressLevel === 'none' ? 'normal' : p.stressLevel];
          },
        },
        {
          name: 'Water ingress',
          read: (s) => {
            const p = s.submarine.pressure;
            if (!p) return ['unavailable', 'not simulated'];
            const pct = Math.round(p.flooding * 100);
            const st: SystemStatus = pct >= 35 ? 'critical' : pct > 0 ? 'degraded' : 'operational';
            return [st, pct > 0 ? `${pct}% flooding` : 'dry'];
          },
        },
        {
          name: 'Diving control',
          read: (s) => {
            const p = s.submarine.pressure;
            if (!p) return ['operational', '100%'];
            const pct = Math.round(p.controlAuthority * 100);
            const st: SystemStatus = pct <= 50 ? 'critical' : pct < 90 ? 'degraded' : 'operational';
            return [st, `${pct}%`];
          },
        },
        {
          name: 'Sounding / UKC',
          read: (s) => {
            const c = s.submarine.seabedContact;
            if (!c) return ['unavailable', 'no sounding'];
            const st: SystemStatus = c.grounded
              ? 'critical'
              : c.underKeelClearanceM <= 12
                ? 'degraded'
                : 'operational';
            return [
              st,
              c.grounded
                ? `${Math.round(c.waterDepthM)} m · GROUNDED`
                : `${Math.round(c.waterDepthM)} m (UKC ${Math.round(c.underKeelClearanceM)} m)`,
            ];
          },
        },
      ];
      for (const line of hullLines) {
        const r = document.createElement('div');
        r.className = 'status-row';
        r.append(line.name);
        const chip = statusChip('unavailable', '');
        chip.style.marginLeft = 'auto';
        r.append(chip);
        hull.append(r);
        this.#lines.push({ line, chip });
      }
      hull.append(statusChip('unavailable', 'Repair parties are not simulated'));
    }
  }

  update(snapshot: SimulationSnapshot): void {
    for (const { line, chip } of this.#lines) {
      const [status, text] = line.read(snapshot);
      setStatus(chip, status, text);
    }
  }
}

// ---------------------------------------------------------------------------
// Hydrophone (station shell: no acoustic model yet)
// ---------------------------------------------------------------------------

export class HydrophonePanel implements StationPanel {
  readonly element: HTMLElement;
  readonly #state: HTMLOutputElement;
  readonly #lamp: HTMLSpanElement | null;

  constructor(ctx: PanelContext) {
    const { root, body } = panelShell(
      ctx,
      'hydrophone',
      'Hydrophone',
      'GHG group listening apparatus',
    );
    const face = svg('svg', {
      viewBox: '-60 -60 120 120',
      class: 'hydrophone-face',
      role: 'img',
      'aria-label': 'Hydrophone bearing dial, no contacts',
    });
    svg('circle', { r: 56, class: 'face' }, face);
    for (let d = 0; d < 360; d += 10) {
      const a = polar(54, d);
      const b = polar(d % 30 === 0 ? 46 : 50, d);
      svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'tick' }, face);
      if (d % 30 === 0) {
        const t = polar(39, d);
        const text = svg('text', { x: t.x, y: t.y, class: 'dial-text' }, face);
        text.textContent = d === 0 ? 'BUG' : d === 180 ? 'HECK' : String(d);
      }
    }
    svg('circle', { r: 4, fill: '#3a403c' }, face);
    const status = card('Operator', body);
    const r = row('Listening watch', status, true);
    this.#state = r.output;
    this.#lamp = r.lamp;
    status.append(
      statusChip(
        'unavailable',
        'No acoustic model yet: contacts are not simulated, so none are shown',
      ),
    );
    body.prepend(face);
    this.element = root;
  }

  update(snapshot: SimulationSnapshot): void {
    const submerged = isSubmergedPhase(snapshot.diveState);
    setText(this.#state, submerged ? 'manned — no data' : 'surfaced — limited');
    if (this.#lamp) setLamp(this.#lamp, 'off');
  }
}

// ---------------------------------------------------------------------------
// Captain's log, mission orders and patrol summary
// ---------------------------------------------------------------------------

export class LogPanel implements StationPanel {
  readonly element: HTMLElement;
  readonly #ctx: PanelContext;
  readonly #content: HTMLElement;
  readonly #tabs: Record<'orders' | 'journal' | 'summary' | 'radio', HTMLButtonElement>;
  #tab: 'orders' | 'journal' | 'summary' | 'radio' = 'orders';
  #summary: Record<string, HTMLElement> = {};
  #journal: HTMLOListElement | null = null;
  #journalCount = -1;
  #distanceM = 0;
  #lastX = Number.NaN;
  #lastZ = 0;

  constructor(ctx: PanelContext) {
    this.#ctx = ctx;
    const { root, body } = panelShell(
      ctx,
      'log',
      "Captain's log",
      'Kriegstagebuch · mission orders',
    );
    const doc = document.createElement('article');
    doc.className = 'doc paper';
    const tabs = document.createElement('div');
    tabs.className = 'doc-tabs';
    this.#tabs = {
      orders: mechButton(
        { label: 'Orders', keyHint: 'F8', toggle: true, onPress: () => this.setTab('orders') },
        ctx.signal,
      ),
      journal: mechButton(
        { label: 'Journal', keyHint: 'K', toggle: true, onPress: () => this.setTab('journal') },
        ctx.signal,
      ),
      summary: mechButton(
        { label: 'Patrol summary', toggle: true, onPress: () => this.setTab('summary') },
        ctx.signal,
      ),
      radio: mechButton(
        { label: 'Radio', toggle: true, onPress: () => this.setTab('radio') },
        ctx.signal,
      ),
    };
    tabs.append(this.#tabs.orders, this.#tabs.journal, this.#tabs.summary, this.#tabs.radio);
    this.#content = document.createElement('div');
    doc.append(tabs, this.#content);
    body.append(doc);
    this.element = root;
    this.setTab('orders');
  }

  setTab(tab: 'orders' | 'journal' | 'summary' | 'radio'): void {
    this.#tab = tab;
    for (const [id, button] of Object.entries(this.#tabs)) setPressed(button, id === tab);
    this.#content.replaceChildren();
    this.#journal = null;
    this.#journalCount = -1;
    this.#summary = {};
    const h = document.createElement('h3');
    const c = this.#content;
    if (tab === 'orders') {
      h.textContent = 'Mission orders';
      const stamp = document.createElement('span');
      stamp.className = 'stamp';
      stamp.textContent = 'Training';
      const title = document.createElement('h4');
      title.textContent = this.#ctx.scenarioTitle;
      const p = document.createElement('p');
      p.textContent = this.#ctx.scenarioSummary;
      const objectives = document.createElement('p');
      objectives.textContent =
        'Objectives: none assigned — free sandbox patrol. Mission objectives, scoring and results arrive with the mission milestones.';
      c.append(h, stamp, title, p, objectives);
    } else if (tab === 'journal') {
      h.textContent = 'War diary';
      this.#journal = document.createElement('ol');
      this.#journal.className = 'journal';
      c.append(h, this.#journal);
    } else if (tab === 'summary') {
      h.textContent = 'Patrol summary';
      const dl = document.createElement('dl');
      for (const [key, label] of [
        ['time', 'Time on patrol'],
        ['distance', 'Distance run'],
        ['maxDepth', 'Maximum depth'],
        ['bow', 'Bow torpedoes expended'],
        ['stern', 'Stern torpedoes expended'],
        ['hits', 'Hits'],
        ['sunk', 'Ships sunk'],
        ['tonnage', 'Tonnage sunk'],
      ] as const) {
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dl.append(dt, dd);
        this.#summary[key] = dd;
      }
      c.append(h, dl);
    } else {
      h.textContent = 'Wireless room';
      const p = document.createElement('p');
      p.textContent =
        'No radio traffic received. Radio communications are not simulated in this build.';
      c.append(h, p);
    }
  }

  /** Distance run is integrated even while the panel is closed (called every frame). */
  track(snapshot: SimulationSnapshot): void {
    const { x, z } = snapshot.submarine.positionM;
    if (Number.isFinite(this.#lastX))
      this.#distanceM += Math.hypot(x - this.#lastX, z - this.#lastZ);
    this.#lastX = x;
    this.#lastZ = z;
  }

  update(snapshot: SimulationSnapshot): void {
    if (this.#tab === 'journal' && this.#journal) {
      const entries = this.#ctx.log.entries;
      if (entries.length !== this.#journalCount) {
        this.#journalCount = entries.length;
        this.#journal.replaceChildren(
          ...entries.map((e) => {
            const li = document.createElement('li');
            const t = document.createElement('span');
            t.textContent = formatClock(e.timeS);
            const s = document.createElement('span');
            s.textContent = e.source;
            const m = document.createElement('span');
            m.textContent = e.count > 1 ? `${e.message} (×${e.count})` : e.message;
            li.append(t, s, m);
            return li;
          }),
        );
      }
    } else if (this.#tab === 'summary') {
      const sub = snapshot.submarine;
      const s = this.#summary;
      const distM = snapshot.patrol?.distanceTravelledM ?? this.#distanceM;
      const maxDepthM = snapshot.patrol?.maxDepthReachedM ?? sub.depthM;
      const sunkShips = snapshot.ships.filter((ship) => ship.damageState === 'sunk');
      const sunkTonnage = sunkShips.reduce((acc, ship) => acc + (ship.tonnageGrt ?? 0), 0);
      setText(s['time']!, formatClock(snapshot.timeS));
      setText(s['distance']!, `${(distM / 1852).toFixed(2)} nm`);
      setText(s['maxDepth']!, `${Math.round(maxDepthM)} m`);
      setText(s['bow']!, String(this.#ctx.initialBow - sub.torpedoesRemaining));
      setText(s['stern']!, String(this.#ctx.initialStern - sub.sternTorpedoesRemaining));
      setText(s['hits']!, String(snapshot.ships.reduce((n, ship) => n + ship.hitCount, 0)));
      setText(s['sunk']!, String(sunkShips.length));
      setText(s['tonnage']!, `${sunkTonnage.toLocaleString('en-US')} GRT`);
    }
  }
}

// ---------------------------------------------------------------------------
// Help (F1)
// ---------------------------------------------------------------------------

export class HelpPanel implements StationPanel {
  readonly element: HTMLElement;

  constructor(ctx: PanelContext) {
    const { root, body } = panelShell(
      ctx,
      'command',
      'Controls reference',
      'All keys have on-screen equivalents',
    );
    root.classList.add('panel-help');
    const columns = document.createElement('div');
    columns.className = 'help-columns';
    const groups = new Map<string, HTMLDListElement>();
    for (const [group, keys, text] of ctx.controls) {
      let dl = groups.get(group);
      if (!dl) {
        const section = document.createElement('section');
        const h = document.createElement('h3');
        h.className = 'engraved';
        h.textContent = group;
        dl = document.createElement('dl');
        section.append(h, dl);
        columns.append(section);
        groups.set(group, dl);
      }
      const dt = document.createElement('dt');
      for (const k of keys.split(' ')) {
        const kbd = document.createElement('kbd');
        kbd.textContent = k;
        dt.append(kbd);
      }
      const dd = document.createElement('dd');
      dd.textContent = text;
      dl.append(dt, dd);
    }
    body.append(columns);
    this.element = root;
  }

  update(): void {}
}

export function stationTitle(id: StationId): string {
  return STATIONS[id].label;
}
