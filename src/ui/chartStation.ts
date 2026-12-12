import type { ContactReport } from '../gameplay/missionRun.ts';
import { t } from '../i18n/index.ts';
import { EMPTY_ROUTE, etaS, routeRemainingM, type RouteState } from '../simulation/route.ts';
import type { Command, SimulationSnapshot } from '../simulation/types.ts';
import { formatClock, mechButton, polar, setDisabled, setPressed, svg } from './components.ts';
import { setText } from './dom.ts';
import { formatHeading, formatSpeed, speedDisplayUnits } from './format.ts';
import type { PanelContext, StationPanel } from './stationPanels.ts';

const NM_M = 1852;
/** Smallest chart side (px) trusted for fitting a report into view. */
const FIT_MIN_PX = 240;

export interface ChartPoint {
  x: number;
  z: number;
}

/** True course from `a` to `b` in degrees [0, 360) (0 = +Z north, 90 = +X east). */
export function bearingDeg(a: ChartPoint, b: ChartPoint): number {
  const deg = (Math.atan2(b.x - a.x, b.z - a.z) * 180) / Math.PI;
  return (deg + 360) % 360;
}

export function distanceM(a: ChartPoint, b: ChartPoint): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** Grid spacing (metres) so major lines stay at least `minPx` apart at `pxPerM`. */
export function gridSpacingM(pxPerM: number, minPx = 70): number {
  const candidates = [
    NM_M / 10,
    NM_M / 4,
    NM_M / 2,
    NM_M,
    2 * NM_M,
    5 * NM_M,
    10 * NM_M,
    20 * NM_M,
    50 * NM_M,
  ];
  for (const c of candidates) if (c * pxPerM >= minPx) return c;
  return candidates[candidates.length - 1]!;
}

export function formatRange(m: number): string {
  return m < NM_M
    ? `${Math.round(m)} m`
    : `${(m / NM_M).toFixed(m < 10 * NM_M ? 2 : 1)} ${t('unit.nm')}`;
}

/**
 * Own-track recorder (runs every frame while the session lives, chart open or not). Points
 * are added every `spacingM` of travel; the history is capped.
 */
export class TrackRecorder {
  readonly points: ChartPoint[] = [];
  version = 0;
  readonly #spacingM: number;
  readonly #limit: number;

  constructor(spacingM = 25, limit = 4000) {
    this.#spacingM = spacingM;
    this.#limit = limit;
  }

  record(x: number, z: number): void {
    const last = this.points.at(-1);
    if (last && Math.hypot(x - last.x, z - last.z) < this.#spacingM) return;
    this.points.push({ x, z });
    if (this.points.length > this.#limit) this.points.shift();
    this.version++;
  }
}

type Tool = 'pan' | 'waypoint' | 'ruler' | 'note';

/** Dead-reckoned position of a reported contact at `timeS` (course and speed held). */
export function estimatedPosition(report: ContactReport, timeS: number): ChartPoint {
  const runM = report.speedMps * Math.max(0, timeS - report.timeS);
  const rad = (report.courseDeg * Math.PI) / 180;
  return {
    x: report.positionM.x + Math.sin(rad) * runM,
    z: report.positionM.z + Math.cos(rad) * runM,
  };
}

/**
 * Full-screen navigation chart station. Own-ship data, plus radio contact reports when a mission
 * supplies them (pencilled fix and a dead-reckoned estimate); no sensor contacts are plotted.
 */
export class ChartStation implements StationPanel {
  readonly element: HTMLElement;
  readonly #svg: SVGSVGElement;
  readonly #grid: SVGGElement;
  readonly #track: SVGPolylineElement;
  readonly #route: SVGPolylineElement;
  readonly #marks: SVGGElement;
  readonly #estimate: SVGGElement;
  readonly #boat: SVGGElement;
  readonly #ruler: SVGGElement;
  readonly #rulerLine: SVGLineElement;
  readonly #rulerText: SVGTextElement;
  readonly #legend: Record<'scale' | 'scaleText' | 'grid' | 'pos' | 'route', HTMLElement>;
  readonly #tools: Record<Tool, HTMLButtonElement>;
  readonly #follow: HTMLButtonElement;
  readonly #delete: HTMLButtonElement;
  readonly #recorder: TrackRecorder;
  readonly #contactReports: readonly ContactReport[];
  readonly #contactsLegend: HTMLElement;
  #reportCount = 0;
  #estimateKey = '';
  #timeS = 0;
  #fitted = false;
  readonly #issue: (command: Command) => void;
  readonly #body: HTMLElement;
  readonly waypoints: ChartPoint[] = [];
  readonly notes: Array<ChartPoint & { text: string }> = [];
  #tool: Tool = 'pan';
  #cx = 0;
  #cz = 0;
  #k = 0.06; // px per metre (about 1 nm per major grid square)
  #w = 0;
  #h = 0;
  #boatPos: ChartPoint = { x: 0, z: 0 };
  #boatHeading = 0;
  #boatSpeedMps = 0;
  /** The simulation's route (active leg, following or not); `waypoints` is the edit buffer. */
  #routeState: RouteState = EMPTY_ROUTE;
  #followBoat = true;
  #selected = -1;
  #trackVersion = -1;
  #dirty = true;
  #lastBoatKey = '';
  readonly #pointers = new Map<number, { x: number; y: number }>();
  #drag: { kind: 'pan' | 'waypoint' | 'ruler'; index: number; start: ChartPoint } | null = null;
  #pinchDist = 0;

  constructor(
    ctx: PanelContext,
    recorder: TrackRecorder,
    issue: (command: Command) => void,
    reports: readonly ContactReport[] = [],
  ) {
    this.#recorder = recorder;
    this.#contactReports = reports;
    this.#issue = issue;
    const root = document.createElement('section');
    root.className = 'station-panel hud-plate chart-panel';
    root.setAttribute('aria-label', t('station.chart.label'));
    root.dataset['interactive'] = '';
    const head = document.createElement('header');
    head.className = 'panel-head';
    const h = document.createElement('h2');
    h.textContent = t('station.chart.label');
    const sub = document.createElement('span');
    sub.className = 'panel-sub';
    sub.textContent = t('chart.sub');
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    head.append(
      h,
      sub,
      spacer,
      mechButton(
        {
          label: t('common.close'),
          keyHint: 'Esc',
          tip: t('common.returnToCommand'),
          onPress: ctx.onClose,
        },
        ctx.signal,
      ),
    );
    const body = document.createElement('div');
    body.className = 'panel-body';
    this.#body = body;

    const s = svg('svg', {
      class: 'chart-svg',
      role: 'application',
      'aria-label': t('chart.aria'),
    });
    s.dataset['uiControl'] = '';
    this.#svg = s;
    this.#grid = svg('g', {}, s);
    this.#track = svg('polyline', { class: 'track' }, s);
    this.#route = svg('polyline', { class: 'route' }, s);
    this.#marks = svg('g', {}, s);
    this.#estimate = svg('g', { class: 'contact-estimate' }, s);
    this.#boat = svg('g', { class: 'own-boat' }, s);
    svg('path', { d: 'M0 -11L5 7L0 4L-5 7Z' }, this.#boat);
    this.#ruler = svg('g', { class: 'ruler' }, s);
    this.#rulerLine = svg('line', {}, this.#ruler);
    this.#rulerText = svg('text', { class: 'chart-label', 'font-size': 12 }, this.#ruler);
    this.#ruler.style.display = 'none';

    const rose = svg('svg', {
      viewBox: '-50 -50 100 100',
      class: 'chart-rose',
      'aria-hidden': 'true',
    });
    svg('circle', { r: 46, fill: 'none', stroke: '#1f1c16', 'stroke-width': 0.8 }, rose);
    svg('circle', { r: 40, fill: 'none', stroke: '#1f1c16', 'stroke-width': 0.4 }, rose);
    for (let d = 0; d < 360; d += 10) {
      const a = polar(46, d);
      const b = polar(d % 90 === 0 ? 36 : 42, d);
      svg(
        'line',
        { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: '#1f1c16', 'stroke-width': 0.6 },
        rose,
      );
    }
    svg(
      'path',
      {
        d: 'M0 -34L6 0L0 34L-6 0Z',
        fill: 'rgb(31 28 22 / 0.25)',
        stroke: '#1f1c16',
        'stroke-width': 0.6,
      },
      rose,
    );
    svg(
      'path',
      {
        d: 'M-34 0L0 -5L34 0L0 5Z',
        fill: 'rgb(31 28 22 / 0.12)',
        stroke: '#1f1c16',
        'stroke-width': 0.6,
      },
      rose,
    );
    const n = svg(
      'text',
      {
        x: 0,
        y: -40,
        'text-anchor': 'middle',
        'font-size': 10,
        'font-weight': 700,
        fill: '#1f1c16',
      },
      rose,
    );
    n.textContent = 'N';

    const tools = document.createElement('div');
    tools.className = 'chart-tools hud-plate';
    const tool = (id: Tool, label: string, tip: string): HTMLButtonElement =>
      mechButton({ label, tip, toggle: true, onPress: () => this.setTool(id) }, ctx.signal);
    this.#tools = {
      pan: tool('pan', t('chart.pan'), t('chart.panTip')),
      waypoint: tool('waypoint', t('chart.waypoint'), t('chart.waypointTip')),
      ruler: tool('ruler', t('chart.ruler'), t('chart.rulerTip')),
      note: tool('note', t('chart.note'), t('chart.noteTip')),
    };
    this.#follow = mechButton(
      {
        label: t('chart.follow'),
        tip: t('chart.followTip'),
        toggle: true,
        onPress: () => this.#issue({ type: 'followRoute', following: !this.#routeState.engaged }),
      },
      ctx.signal,
    );
    this.#delete = mechButton(
      {
        label: t('chart.delete'),
        tip: t('chart.deleteTip'),
        onPress: () => this.#deleteSelected(),
      },
      ctx.signal,
    );
    const centre = mechButton(
      {
        label: t('chart.centre'),
        tip: t('chart.centreTip'),
        onPress: () => this.centreOnBoat(),
      },
      ctx.signal,
    );
    const clear = mechButton(
      { label: t('chart.clear'), tip: t('chart.clearTip'), onPress: () => this.#clear() },
      ctx.signal,
    );
    tools.append(
      this.#tools.pan,
      this.#tools.waypoint,
      this.#tools.ruler,
      this.#tools.note,
      centre,
      this.#follow,
      this.#delete,
      clear,
    );

    const legend = document.createElement('div');
    legend.className = 'chart-legend paper';
    const line = (label: string): HTMLElement => {
      const p = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = `${label} `;
      const v = document.createElement('span');
      p.append(b, v);
      legend.append(p);
      return v;
    };
    const scale = document.createElement('div');
    scale.className = 'scale-bar';
    const scaleText = document.createElement('div');
    legend.append(scale, scaleText);
    this.#legend = {
      scale,
      scaleText,
      grid: line(t('chart.grid')),
      pos: line(t('chart.ownShip')),
      route: line(t('chart.route')),
    };
    const contacts = document.createElement('div');
    contacts.textContent = t('chart.contacts');
    legend.append(contacts);
    this.#contactsLegend = contacts;

    body.append(s, rose, tools, legend);
    root.append(head, body);
    this.element = root;
    this.setTool('pan');
    this.#bindPointer(ctx.signal);
  }

  setTool(tool: Tool): void {
    this.#tool = tool;
    this.#svg.dataset['tool'] = tool;
    for (const [id, button] of Object.entries(this.#tools)) setPressed(button, id === tool);
  }

  centreOnBoat(): void {
    this.#followBoat = true;
    this.#cx = this.#boatPos.x;
    this.#cz = this.#boatPos.z;
    this.#dirty = true;
  }

  update(snapshot: SimulationSnapshot): void {
    const sub = snapshot.submarine;
    this.#timeS = snapshot.timeS;
    this.#boatPos = { x: sub.positionM.x, z: sub.positionM.z };
    this.#boatHeading = sub.headingDeg;
    this.#boatSpeedMps = Math.max(0, sub.speedMps);
    const route = sub.route ?? EMPTY_ROUTE;
    if (
      route.activeIndex !== this.#routeState.activeIndex ||
      route.engaged !== this.#routeState.engaged
    ) {
      this.#routeState = route;
      this.#drawMarks();
    }
    this.#routeState = route;
    const w = this.#svg.clientWidth;
    const h = this.#svg.clientHeight;
    if (w !== this.#w || h !== this.#h) {
      this.#w = w;
      this.#h = h;
      this.#svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      this.#dirty = true;
    }
    if (this.#followBoat) {
      const sx = this.#sx(this.#boatPos.x);
      const sy = this.#sy(this.#boatPos.z);
      if (Math.abs(sx - w / 2) > w * 0.3 || Math.abs(sy - h / 2) > h * 0.3) {
        this.#cx = this.#boatPos.x;
        this.#cz = this.#boatPos.z;
        this.#dirty = true;
      }
    }
    if (this.#contactReports.length !== this.#reportCount) {
      this.#reportCount = this.#contactReports.length;
      setText(this.#contactsLegend, t('chart.contactsReported'));
      this.#drawMarks();
    }
    // Wait for the laid-out panel: a first frame can measure a still-collapsed chart.
    if (!this.#fitted && this.#reportCount > 0 && Math.min(w, h) >= FIT_MIN_PX) this.#fitReport();
    if (this.#dirty) this.#redraw();
    if (this.#recorder.version !== this.#trackVersion) this.#drawTrack();
    this.#drawEstimate();
    const key = `${Math.round(this.#sx(sub.positionM.x))}|${Math.round(this.#sy(sub.positionM.z))}|${Math.round(sub.headingDeg)}`;
    if (key !== this.#lastBoatKey) {
      this.#lastBoatKey = key;
      this.#boat.setAttribute(
        'transform',
        `translate(${this.#sx(sub.positionM.x).toFixed(1)} ${this.#sy(sub.positionM.z).toFixed(1)}) rotate(${sub.headingDeg.toFixed(0)})`,
      );
      this.#drawRoute();
      setText(
        this.#legend.pos,
        t('chart.position', {
          ns: formatRange(Math.abs(sub.positionM.z)),
          nsDir: t(sub.positionM.z >= 0 ? 'dir.n' : 'dir.s'),
          ew: formatRange(Math.abs(sub.positionM.x)),
          ewDir: t(sub.positionM.x >= 0 ? 'dir.e' : 'dir.w'),
        }),
      );
    }
    setDisabled(this.#follow, this.waypoints.length === 0);
    setPressed(this.#follow, route.engaged);
    setDisabled(this.#delete, this.#selected < 0);
  }

  #sx(x: number): number {
    return this.#w / 2 + (x - this.#cx) * this.#k;
  }

  #sy(z: number): number {
    return this.#h / 2 - (z - this.#cz) * this.#k;
  }

  #world(clientX: number, clientY: number): ChartPoint {
    const rect = this.#svg.getBoundingClientRect();
    return {
      x: this.#cx + (clientX - rect.left - this.#w / 2) / this.#k,
      z: this.#cz - (clientY - rect.top - this.#h / 2) / this.#k,
    };
  }

  #redraw(): void {
    this.#dirty = false;
    this.#lastBoatKey = '';
    const g = this.#grid;
    g.replaceChildren();
    const major = gridSpacingM(this.#k);
    const minor = major / 5;
    const x0 = this.#cx - this.#w / 2 / this.#k;
    const x1 = this.#cx + this.#w / 2 / this.#k;
    const z0 = this.#cz - this.#h / 2 / this.#k;
    const z1 = this.#cz + this.#h / 2 / this.#k;
    if (minor * this.#k >= 10) {
      for (let x = Math.ceil(x0 / minor) * minor; x <= x1; x += minor) {
        if (Math.abs(x / major - Math.round(x / major)) < 1e-6) continue;
        svg(
          'line',
          { x1: this.#sx(x), y1: 0, x2: this.#sx(x), y2: this.#h, class: 'grid-minor' },
          g,
        );
      }
      for (let z = Math.ceil(z0 / minor) * minor; z <= z1; z += minor) {
        if (Math.abs(z / major - Math.round(z / major)) < 1e-6) continue;
        svg(
          'line',
          { x1: 0, y1: this.#sy(z), x2: this.#w, y2: this.#sy(z), class: 'grid-minor' },
          g,
        );
      }
    }
    for (let x = Math.ceil(x0 / major) * major; x <= x1; x += major) {
      svg('line', { x1: this.#sx(x), y1: 0, x2: this.#sx(x), y2: this.#h, class: 'grid-major' }, g);
    }
    for (let z = Math.ceil(z0 / major) * major; z <= z1; z += major) {
      svg('line', { x1: 0, y1: this.#sy(z), x2: this.#w, y2: this.#sy(z), class: 'grid-major' }, g);
    }
    setText(this.#legend.grid, formatRange(major));
    const barM = major;
    this.#legend.scale.style.width = `${Math.min(12 * 16, barM * this.#k)}px`;
    setText(this.#legend.scaleText, `0 — ${formatRange(barM)}`);
    this.#drawTrack();
    this.#drawMarks();
  }

  #drawTrack(): void {
    this.#trackVersion = this.#recorder.version;
    const pts = this.#recorder.points;
    let out = '';
    for (const p of pts) out += `${this.#sx(p.x).toFixed(1)},${this.#sy(p.z).toFixed(1)} `;
    this.#track.setAttribute('points', out);
  }

  #drawRoute(): void {
    if (this.waypoints.length === 0) {
      this.#route.setAttribute('points', '');
      setText(this.#legend.route, t('chart.noRoute'));
      return;
    }
    // The pending route: from the boat through the waypoints not yet reached.
    const active = Math.min(this.#routeState.activeIndex, this.waypoints.length);
    let out = `${this.#sx(this.#boatPos.x).toFixed(1)},${this.#sy(this.#boatPos.z).toFixed(1)} `;
    for (let i = active; i < this.waypoints.length; i++) {
      const p = this.waypoints[i]!;
      out += `${this.#sx(p.x).toFixed(1)},${this.#sy(p.z).toFixed(1)} `;
    }
    this.#route.setAttribute('points', active < this.waypoints.length ? out : '');
    const next = this.waypoints[active];
    if (!next) {
      setText(this.#legend.route, t('chart.routeDone'));
      return;
    }
    const remaining = routeRemainingM(
      { waypoints: this.waypoints, activeIndex: active, engaged: false },
      this.#boatPos,
    );
    const eta = etaS(remaining, this.#boatSpeedMps);
    setText(
      this.#legend.route,
      t('chart.routeSummary', {
        n: active + 1,
        bearing: formatHeading(Math.round(bearingDeg(this.#boatPos, next)) % 360),
        range: formatRange(distanceM(this.#boatPos, next)),
        total: formatRange(remaining),
        eta: eta === null ? '—' : formatClock(eta),
      }),
    );
  }

  #drawMarks(): void {
    this.#marks.replaceChildren();
    this.waypoints.forEach((p, i) => {
      const g = svg(
        'g',
        { class: 'waypoint', transform: `translate(${this.#sx(p.x)} ${this.#sy(p.z)})` },
        this.#marks,
      );
      g.dataset['index'] = String(i);
      g.dataset['selected'] = String(i === this.#selected);
      g.dataset['leg'] =
        i < this.#routeState.activeIndex
          ? 'passed'
          : i === this.#routeState.activeIndex
            ? 'active'
            : 'pending';
      svg('circle', { r: 6 }, g);
      const label = svg('text', { x: 9, y: -7, class: 'chart-label', 'font-size': 11 }, g);
      label.textContent = t('chart.waypointMark', { n: i + 1 });
    });
    this.#contactReports.forEach((report, i) => {
      const g = svg(
        'g',
        {
          class: 'contact-report',
          transform: `translate(${this.#sx(report.positionM.x)} ${this.#sy(report.positionM.z)})`,
        },
        this.#marks,
      );
      g.dataset['latest'] = String(i === this.#contactReports.length - 1);
      svg('path', { d: 'M-5 -5L5 5M-5 5L5 -5' }, g);
      const label = svg('text', { x: 8, y: 14, class: 'chart-label', 'font-size': 11 }, g);
      label.textContent = t('chart.report', {
        name: report.name,
        course: formatHeading(report.courseDeg),
        speed: formatSpeed(speedDisplayUnits(report.speedMps)),
        time: formatClock(report.timeS),
      });
    });
    this.#estimateKey = '';
    for (const note of this.notes) {
      const label = svg(
        'text',
        {
          x: this.#sx(note.x),
          y: this.#sy(note.z),
          class: 'chart-label',
          'font-size': 12,
          'font-style': 'italic',
        },
        this.#marks,
      );
      label.textContent = note.text;
    }
    this.#lastBoatKey = '';
  }

  /** Pencils the latest report's dead-reckoned track and estimated position (changes only). */
  #drawEstimate(): void {
    const report = this.#contactReports.at(-1);
    if (!report) return;
    const at = estimatedPosition(report, this.#timeS);
    const x0 = this.#sx(report.positionM.x);
    const y0 = this.#sy(report.positionM.z);
    const x1 = this.#sx(at.x);
    const y1 = this.#sy(at.z);
    const key = `${Math.round(x0)}|${Math.round(y0)}|${Math.round(x1)}|${Math.round(y1)}`;
    if (key === this.#estimateKey) return;
    this.#estimateKey = key;
    const g = this.#estimate;
    g.replaceChildren();
    svg('line', { x1: x0, y1: y0, x2: x1, y2: y1 }, g);
    svg('circle', { cx: x1, cy: y1, r: 7 }, g);
    const label = svg('text', { x: x1 + 10, y: y1 - 8, class: 'chart-label', 'font-size': 11 }, g);
    label.textContent = t('chart.estimate', {
      bearing: formatHeading(Math.round(bearingDeg(this.#boatPos, at)) % 360),
      range: formatRange(distanceM(this.#boatPos, at)),
    });
  }

  /** On the first report, zooms out (never in) so the boat and the estimate share the view. */
  #fitReport(): void {
    this.#fitted = true;
    const report = this.#contactReports.at(-1)!;
    const span = distanceM(this.#boatPos, estimatedPosition(report, this.#timeS));
    const fit = (0.36 * Math.min(this.#w, this.#h)) / Math.max(1, span);
    if (fit < this.#k) this.#zoom(fit / this.#k);
  }

  /** Hands the edited route to the navigator (it keeps following it if it was). */
  #sendRoute(activeIndex = this.#routeState.activeIndex): void {
    this.#issue({
      type: 'setRoute',
      waypoints: this.waypoints.map((p) => ({ x: p.x, z: p.z })),
      activeIndex,
    });
  }

  #deleteSelected(): void {
    if (this.#selected < 0) return;
    const removed = this.#selected;
    this.waypoints.splice(removed, 1);
    this.#selected = -1;
    const active = this.#routeState.activeIndex;
    this.#sendRoute(removed < active ? active - 1 : active);
    this.#drawMarks();
  }

  #clear(): void {
    this.waypoints.length = 0;
    this.notes.length = 0;
    this.#selected = -1;
    this.#sendRoute(0);
    this.#drawMarks();
  }

  #placeNote(at: ChartPoint, clientX: number, clientY: number, signal: AbortSignal): void {
    const input = document.createElement('input');
    input.className = 'chart-note-input';
    input.maxLength = 60;
    input.placeholder = t('chart.notePlaceholder');
    const rect = this.#body.getBoundingClientRect();
    input.style.left = `${clientX - rect.left}px`;
    input.style.top = `${clientY - rect.top}px`;
    this.#body.append(input);
    input.focus();
    let done = false;
    const finish = (commit: boolean): void => {
      if (done) return;
      done = true;
      const text = input.value.trim();
      input.remove();
      if (commit && text) {
        this.notes.push({ ...at, text });
        this.#drawMarks();
      }
    };
    input.addEventListener(
      'keydown',
      (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      },
      { signal },
    );
    input.addEventListener('blur', () => finish(true), { signal });
  }

  #bindPointer(signal: AbortSignal): void {
    const s = this.#svg;
    s.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        this.#pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        s.setPointerCapture?.(e.pointerId);
        if (this.#pointers.size === 2) {
          const [a, b] = [...this.#pointers.values()];
          this.#pinchDist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
          this.#drag = null;
          return;
        }
        const at = this.#world(e.clientX, e.clientY);
        const wp = (e.target as Element).closest?.('.waypoint') as SVGGElement | null;
        if (wp) {
          this.#selected = Number(wp.dataset['index']);
          this.#drag = { kind: 'waypoint', index: this.#selected, start: at };
          this.#drawMarks();
          return;
        }
        if (this.#tool === 'waypoint') {
          this.waypoints.push(at);
          this.#selected = this.waypoints.length - 1;
          this.#sendRoute();
          this.#drawMarks();
        } else if (this.#tool === 'ruler') {
          this.#drag = { kind: 'ruler', index: -1, start: at };
          this.#ruler.style.display = '';
          this.#updateRuler(at, at);
        } else if (this.#tool === 'note') {
          e.preventDefault();
          this.#placeNote(at, e.clientX, e.clientY, signal);
        } else {
          this.#drag = { kind: 'pan', index: -1, start: at };
          this.#followBoat = false;
          if (this.#selected >= 0) {
            this.#selected = -1;
            this.#drawMarks();
          }
        }
      },
      { signal },
    );
    s.addEventListener(
      'pointermove',
      (e) => {
        const p = this.#pointers.get(e.pointerId);
        if (!p) return;
        const dx = e.clientX - p.x;
        const dy = e.clientY - p.y;
        p.x = e.clientX;
        p.y = e.clientY;
        if (this.#pointers.size === 2) {
          const [a, b] = [...this.#pointers.values()];
          const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
          if (this.#pinchDist > 0) this.#zoom(dist / this.#pinchDist);
          this.#pinchDist = dist;
          return;
        }
        const drag = this.#drag;
        if (!drag) return;
        if (drag.kind === 'pan') {
          this.#cx -= dx / this.#k;
          this.#cz += dy / this.#k;
          this.#dirty = true;
          this.#redraw();
        } else if (drag.kind === 'waypoint') {
          const wp = this.waypoints[drag.index];
          if (!wp) return;
          const at = this.#world(e.clientX, e.clientY);
          wp.x = at.x;
          wp.z = at.z;
          this.#drawMarks();
        } else {
          this.#updateRuler(drag.start, this.#world(e.clientX, e.clientY));
        }
      },
      { signal },
    );
    const end = (e: PointerEvent): void => {
      this.#pointers.delete(e.pointerId);
      if (this.#pointers.size < 2) this.#pinchDist = 0;
      if (this.#drag?.kind === 'ruler' && e.type !== 'pointerup')
        this.#ruler.style.display = 'none';
      if (this.#drag?.kind === 'waypoint') this.#sendRoute();
      this.#drag = null;
    };
    s.addEventListener('pointerup', end, { signal });
    s.addEventListener('pointercancel', end, { signal });
    s.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.#zoom(e.deltaY < 0 ? 1.25 : 0.8);
      },
      { signal, passive: false },
    );
  }

  #zoom(factor: number): void {
    this.#k = Math.min(4, Math.max(0.002, this.#k * factor));
    this.#dirty = true;
    this.#redraw();
  }

  #updateRuler(a: ChartPoint, b: ChartPoint): void {
    this.#rulerLine.setAttribute('x1', String(this.#sx(a.x)));
    this.#rulerLine.setAttribute('y1', String(this.#sy(a.z)));
    this.#rulerLine.setAttribute('x2', String(this.#sx(b.x)));
    this.#rulerLine.setAttribute('y2', String(this.#sy(b.z)));
    this.#rulerText.setAttribute('x', String(this.#sx(b.x) + 8));
    this.#rulerText.setAttribute('y', String(this.#sy(b.z) - 8));
    this.#rulerText.textContent = `${formatRange(distanceM(a, b))} · ${formatHeading(Math.round(bearingDeg(a, b)) % 360)}`;
  }

  /** Heading of the boat (degrees); exposed for tests. */
  get boatHeadingDeg(): number {
    return this.#boatHeading;
  }
}
