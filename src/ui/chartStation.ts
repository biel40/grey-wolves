import type { ContactReport } from '../gameplay/missionRun.ts';
import { t, type MessageKey } from '../i18n/index.ts';
import { IDLE_CONVOY_AUTOPILOT, type ConvoyAutopilotState } from '../simulation/convoyAutopilot.ts';
import { EMPTY_CONVOY_CONTACTS, type ConvoyContactRecord } from '../simulation/convoyContacts.ts';
import { EMPTY_ROUTE, etaS, routeRemainingM, type RouteState } from '../simulation/route.ts';
import type { Command, SimulationSnapshot } from '../simulation/types.ts';
import {
  formatClock,
  lamp,
  mechButton,
  polar,
  setDisabled,
  setLamp,
  setPressed,
  svg,
} from './components.ts';
import { setText } from './dom.ts';
import { formatHeading, formatSpeed, speedDisplayUnits } from './format.ts';
import type { PanelContext, StationPanel } from './stationPanels.ts';
import { attachTooltips } from './tooltipLayer.ts';

const NM_M = 1852;
/** Smallest chart side (px) trusted for fitting a report into view. */
const FIT_MIN_PX = 240;
/** Max pointer movement (px) that still counts as a click/tap on a convoy contact. */
const CONTACT_TAP_PX = 10;
/** Simulated/real seconds a discrete chart arrival notice remains visible. */
const CHART_NOTICE_DURATION_MS = 5500;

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

/** Formats a distance always in nautical miles (for autopilot telemetry and contact info). */
export function formatNauticalMiles(m: number): string {
  const nm = Math.max(0, m) / NM_M;
  return `${nm.toFixed(nm < 10 ? 2 : 1)} ${t('unit.nm')}`;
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
 * supplies them (pencilled fix and a dead-reckoned estimate), plus recent lookout and radio fixes.
 */
export class ChartStation implements StationPanel {
  readonly element: HTMLElement;
  readonly #svg: SVGSVGElement;
  readonly #grid: SVGGElement;
  readonly #track: SVGPolylineElement;
  readonly #route: SVGPolylineElement;
  readonly #convoyRoute: SVGGElement;
  readonly #marks: SVGGElement;
  readonly #estimate: SVGGElement;
  readonly #convoyContactsLayer: SVGGElement;
  readonly #airLayer: SVGGElement;
  readonly #packLayer: SVGGElement;
  #packKey = '';
  readonly #packLegend: HTMLElement;
  #airKey = '';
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
  readonly #startTimeS: number | undefined;
  readonly #contactsLegend: HTMLElement;
  readonly #contactMenu: HTMLElement;
  readonly #menuTitle: HTMLElement;
  readonly #menuStatus: HTMLElement;
  readonly #menuInfoBtn: HTMLButtonElement;
  readonly #menuNavBtn: HTMLButtonElement;
  readonly #menuCancelBtn: HTMLButtonElement;
  readonly #menuInfoBox: HTMLDListElement;
  readonly #infoFields: Record<
    | 'status'
    | 'source'
    | 'bearingRange'
    | 'courseSpeed'
    | 'updated'
    | 'uncertainty'
    | 'vessels'
    | 'escorts',
    { readonly term: HTMLElement; readonly value: HTMLElement }
  >;
  readonly #autopilotBar: HTMLElement;
  readonly #autopilotLamp: HTMLSpanElement;
  readonly #autopilotTitle: HTMLElement;
  readonly #autopilotReadout: HTMLElement;
  readonly #chartNotice: HTMLElement;
  #noticeTimer: ReturnType<typeof setTimeout> | null = null;
  #reportCount = 0;
  #estimateKey = '';
  #convoyContactsKey = '';
  #convoyRouteKey = '';
  #autopilotBarKey = '';
  #contacts: readonly ConvoyContactRecord[] = EMPTY_CONVOY_CONTACTS;
  #convoyAutopilot: ConvoyAutopilotState = IDLE_CONVOY_AUTOPILOT;
  #selectedContactId: string | null = null;
  #menuOpen = false;
  #menuInfoOpen = false;
  #handledContactClick = false;
  #arrivalRadiusM: number;
  #estimatedArrivalRadiusM: number;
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
  #imploded = false;
  /** The simulation's route (active leg, following or not); `waypoints` is the edit buffer. */
  #routeState: RouteState = EMPTY_ROUTE;
  #followBoat = true;
  #selected = -1;
  #trackVersion = -1;
  #dirty = true;
  #lastBoatKey = '';
  readonly #pointers = new Map<number, { x: number; y: number }>();
  #drag: {
    kind: 'pan' | 'waypoint' | 'ruler' | 'contact';
    index: number;
    start: ChartPoint;
    contactId?: string;
    startClientX?: number;
    startClientY?: number;
    moved?: boolean;
  } | null = null;
  #pinchDist = 0;

  constructor(
    ctx: PanelContext,
    recorder: TrackRecorder,
    issue: (command: Command) => void,
    reports: readonly ContactReport[] = [],
  ) {
    this.#recorder = recorder;
    this.#contactReports = reports;
    this.#startTimeS = ctx.startTimeS;
    this.#issue = issue;
    this.#arrivalRadiusM = ctx.config.convoyAutopilot.arrivalDistanceM;
    this.#estimatedArrivalRadiusM = ctx.config.convoyAutopilot.estimatedArrivalDistanceM;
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
    sub.textContent = ctx.missionOrders ? ctx.scenarioTitle : t('chart.sub');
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
    this.#convoyRoute = svg('g', { class: 'convoy-route-layer' }, s);
    this.#marks = svg('g', {}, s);
    this.#estimate = svg('g', { class: 'contact-estimate' }, s);
    this.#convoyContactsLayer = svg('g', { class: 'convoy-contacts-layer' }, s);
    this.#packLayer = svg('g', { 'pointer-events': 'none', class: 'pack-layer' }, s);
    this.#airLayer = svg('g', { 'pointer-events': 'none' }, s);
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
    this.#packLegend = document.createElement('div');
    this.#packLegend.textContent = t('chart.packLegend');
    this.#packLegend.hidden = true;
    legend.append(this.#packLegend);

    // --- Contextual convoy contact menu (WWII paper card, non-intrusive) ---
    const menu = document.createElement('div');
    menu.className = 'chart-contact-menu paper';
    menu.dataset['chartMenu'] = 'convoy';
    menu.setAttribute('role', 'dialog');
    menu.hidden = true;
    const menuHead = document.createElement('div');
    menuHead.className = 'chart-contact-menu-head';
    const menuHeadText = document.createElement('div');
    menuHeadText.className = 'chart-contact-menu-title-wrap';
    this.#menuTitle = document.createElement('h3');
    this.#menuStatus = document.createElement('span');
    this.#menuStatus.className = 'chart-contact-status';
    menuHeadText.append(this.#menuTitle, this.#menuStatus);
    const menuClose = document.createElement('button');
    menuClose.type = 'button';
    menuClose.className = 'chart-contact-close';
    menuClose.setAttribute('aria-label', t('common.close'));
    menuClose.textContent = '×';
    menuClose.addEventListener('click', () => this.#closeContactMenu(), { signal: ctx.signal });
    menuHead.append(menuHeadText, menuClose);

    const menuActions = document.createElement('div');
    menuActions.className = 'chart-contact-actions';
    this.#menuInfoBtn = document.createElement('button');
    this.#menuInfoBtn.type = 'button';
    this.#menuInfoBtn.className = 'chart-contact-action';
    this.#menuInfoBtn.dataset['action'] = 'info';
    this.#menuInfoBtn.setAttribute('aria-expanded', 'false');
    this.#menuInfoBtn.textContent = t('chart.convoy.actionInfo');
    this.#menuInfoBtn.addEventListener(
      'click',
      () => {
        this.#menuInfoOpen = !this.#menuInfoOpen;
        this.#syncContactMenu();
      },
      { signal: ctx.signal },
    );

    this.#menuNavBtn = document.createElement('button');
    this.#menuNavBtn.type = 'button';
    this.#menuNavBtn.className = 'chart-contact-action chart-contact-action-primary';
    this.#menuNavBtn.dataset['action'] = 'navigate';
    this.#menuNavBtn.textContent = t('chart.convoy.actionNavigate');
    this.#menuNavBtn.addEventListener(
      'click',
      () => {
        if (!this.#selectedContactId) return;
        this.#issue({ type: 'engageConvoyAutopilot', contactId: this.#selectedContactId });
        this.#closeContactMenu(false);
      },
      { signal: ctx.signal },
    );

    this.#menuCancelBtn = document.createElement('button');
    this.#menuCancelBtn.type = 'button';
    this.#menuCancelBtn.className = 'chart-contact-action chart-contact-action-cancel';
    this.#menuCancelBtn.dataset['action'] = 'cancel';
    this.#menuCancelBtn.textContent = t('chart.convoy.actionCancel');
    this.#menuCancelBtn.hidden = true;
    this.#menuCancelBtn.addEventListener(
      'click',
      () => {
        this.#issue({ type: 'cancelConvoyAutopilot' });
        this.#closeContactMenu(false);
      },
      { signal: ctx.signal },
    );
    menuActions.append(this.#menuInfoBtn, this.#menuNavBtn, this.#menuCancelBtn);

    const infoBox = document.createElement('dl');
    infoBox.className = 'chart-contact-info';
    infoBox.hidden = true;
    const makeInfoRow = (labelKey: MessageKey) => {
      const term = document.createElement('dt');
      term.textContent = t(labelKey);
      const value = document.createElement('dd');
      infoBox.append(term, value);
      return { term, value };
    };
    this.#infoFields = {
      status: makeInfoRow('chart.convoy.infoStatus'),
      source: makeInfoRow('chart.convoy.infoSource'),
      bearingRange: makeInfoRow('chart.convoy.infoBearingRange'),
      courseSpeed: makeInfoRow('chart.convoy.infoCourseSpeed'),
      updated: makeInfoRow('chart.convoy.infoUpdated'),
      uncertainty: makeInfoRow('chart.convoy.infoUncertainty'),
      vessels: makeInfoRow('chart.convoy.infoVessels'),
      escorts: makeInfoRow('chart.convoy.infoEscorts'),
    };
    this.#menuInfoBox = infoBox;

    menu.append(menuHead, menuActions, infoBox);
    menu.addEventListener(
      'pointerdown',
      (e) => {
        e.stopPropagation();
      },
      { signal: ctx.signal },
    );
    menu.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          this.#closeContactMenu();
        }
      },
      { signal: ctx.signal },
    );
    this.#contactMenu = menu;

    // --- Chart autopilot status bar (bottom-left, visible when convoy autopilot is active) ---
    const apBar = document.createElement('div');
    apBar.className = 'chart-autopilot-bar paper';
    apBar.dataset['chartAutopilot'] = 'true';
    apBar.setAttribute('role', 'status');
    apBar.hidden = true;
    this.#autopilotLamp = lamp('ok');
    const apText = document.createElement('div');
    apText.className = 'chart-autopilot-copy';
    this.#autopilotTitle = document.createElement('strong');
    this.#autopilotReadout = document.createElement('span');
    apText.append(this.#autopilotTitle, this.#autopilotReadout);
    const apCancel = mechButton(
      {
        label: t('hud.autopilot.cancel'),
        tip: t('hud.autopilot.cancelTip'),
        onPress: () => this.#issue({ type: 'cancelConvoyAutopilot' }),
      },
      ctx.signal,
    );
    apCancel.dataset['action'] = 'cancel-autopilot';
    apBar.append(this.#autopilotLamp, apText, apCancel);
    apBar.addEventListener('pointerdown', (e) => e.stopPropagation(), { signal: ctx.signal });
    this.#autopilotBar = apBar;

    // --- Discrete chart notice for arrival / lost datum while chart is open ---
    const notice = document.createElement('div');
    notice.className = 'chart-notice paper';
    notice.dataset['chartNotice'] = 'true';
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    this.#chartNotice = notice;

    ctx.signal.addEventListener(
      'abort',
      () => {
        if (this.#noticeTimer !== null) {
          clearTimeout(this.#noticeTimer);
          this.#noticeTimer = null;
        }
      },
      { once: true },
    );

    body.append(s, rose, tools, legend, apBar, notice, menu);
    root.append(head, body);
    attachTooltips(root, ctx.signal);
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
    this.#imploded = Boolean(sub.pressure?.imploded);
    const nextContacts = snapshot.convoyContacts ?? EMPTY_CONVOY_CONTACTS;
    const prevAuto = this.#convoyAutopilot;
    const nextAuto = sub.convoyAutopilot ?? IDLE_CONVOY_AUTOPILOT;
    this.#contacts = nextContacts;
    this.#convoyAutopilot = nextAuto;

    // Discrete in-chart notice when convoy autopilot finishes while viewing the chart.
    if (prevAuto.status === 'active' && nextAuto.status !== 'active') {
      const name = nextAuto.targetName || prevAuto.targetName;
      if (nextAuto.status === 'arrived') {
        const heading = formatHeading(Math.round(sub.targetHeadingDeg) % 360);
        this.#showChartNotice(t('report.convoyAutopilotArrived', { name, heading }), 'ok');
      } else if (nextAuto.status === 'reachedEstimateNoContact') {
        this.#showChartNotice(t('report.convoyAutopilotReachedEstimate', { name }), 'warn');
      } else if (nextAuto.status === 'targetDissolved') {
        this.#showChartNotice(t('report.convoyAutopilotDissolved', { name }), 'warn');
      }
    }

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
    } else if (this.#reportCount === 0 && this.#contacts.length > 0) {
      setText(this.#contactsLegend, t('chart.contactsDetected'));
    }
    // Wait for the laid-out panel: a first frame can measure a still-collapsed chart.
    if (
      !this.#fitted &&
      (this.#reportCount > 0 || this.#contacts.length > 0) &&
      Math.min(w, h) >= FIT_MIN_PX
    ) {
      this.#fitReport();
    }
    if (this.#dirty) this.#redraw();
    if (this.#recorder.version !== this.#trackVersion) this.#drawTrack();
    this.#drawEstimate();
    this.#drawAirContacts(snapshot);
    this.#drawPack(snapshot);
    this.#drawConvoyContacts();
    this.#drawConvoyRoute();
    this.#updateAutopilotBar();
    if (this.#menuOpen) this.#syncContactMenu();
    const key = `${Math.round(this.#sx(sub.positionM.x))}|${Math.round(this.#sy(sub.positionM.z))}|${Math.round(sub.headingDeg)}|${nextAuto.status}|${Math.round(nextAuto.remainingDistanceM / 20)}`;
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
    this.#convoyContactsKey = '';
    this.#convoyRouteKey = '';
    this.#drawConvoyContacts();
    this.#drawConvoyRoute();
    if (this.#menuOpen) this.#positionContactMenu();
  }

  #drawTrack(): void {
    this.#trackVersion = this.#recorder.version;
    const pts = this.#recorder.points;
    let out = '';
    for (const p of pts) out += `${this.#sx(p.x).toFixed(1)},${this.#sy(p.z).toFixed(1)} `;
    this.#track.setAttribute('points', out);
  }

  #drawRoute(): void {
    const auto = this.#convoyAutopilot;
    if (this.waypoints.length === 0) {
      this.#route.setAttribute('points', '');
    } else {
      // The pending route: from the boat through the waypoints not yet reached.
      const active = Math.min(this.#routeState.activeIndex, this.waypoints.length);
      let out = `${this.#sx(this.#boatPos.x).toFixed(1)},${this.#sy(this.#boatPos.z).toFixed(1)} `;
      for (let i = active; i < this.waypoints.length; i++) {
        const p = this.waypoints[i]!;
        out += `${this.#sx(p.x).toFixed(1)},${this.#sy(p.z).toFixed(1)} `;
      }
      this.#route.setAttribute('points', active < this.waypoints.length ? out : '');
    }
    if (auto.status === 'active') {
      const course = formatHeading(Math.round(auto.orderedHeadingDeg ?? this.#boatHeading) % 360);
      setText(
        this.#legend.route,
        t('chart.autopilot.summary', {
          name: auto.targetName,
          course,
          distance: formatNauticalMiles(auto.remainingDistanceM),
          eta: auto.etaS === null ? '—' : formatClock(auto.etaS),
        }),
      );
      return;
    }
    if (this.waypoints.length === 0) {
      setText(this.#legend.route, t('chart.noRoute'));
      return;
    }
    const active = Math.min(this.#routeState.activeIndex, this.waypoints.length);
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
        time: formatClock(report.timeS, this.#startTimeS),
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
    // When simulation convoy contacts already represent this convoy, avoid duplicating the estimate circle.
    const coveredByConvoy = this.#contacts.some(
      (c) => (report.groupId && c.id === report.groupId) || c.name === report.name,
    );
    if (coveredByConvoy) {
      if (this.#estimateKey !== 'covered') {
        this.#estimateKey = 'covered';
        this.#estimate.replaceChildren();
      }
      return;
    }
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

  /** Allied boats where they last signalled or were last seen, never where they are. */
  #drawPack(snapshot: SimulationSnapshot): void {
    const known = snapshot.wolfpack?.known;
    if (!known) return;
    let key = '';
    for (const { id, positionM, timeS, condition, courseDeg } of known) {
      const minutes = Math.floor((snapshot.timeS - timeS) / 60);
      key += `${id}/${condition}/${minutes}/${Math.round(courseDeg)}/${Math.round(this.#sx(positionM.x))}/${Math.round(this.#sy(positionM.z))}|`;
    }
    if (key === this.#packKey) return;
    this.#packKey = key;
    this.#packLegend.hidden = false;
    this.#packLayer.replaceChildren();
    for (const { id, name, positionM, timeS, condition, courseDeg } of known) {
      const g = svg(
        'g',
        {
          class: 'pack-boat',
          transform: `translate(${this.#sx(positionM.x).toFixed(1)} ${this.#sy(positionM.z).toFixed(1)})`,
        },
        this.#packLayer,
      );
      g.dataset['boat'] = id;
      g.dataset['condition'] = condition;
      if (condition === 'lost') svg('path', { d: 'M-7 -7L7 7M-7 7L7 -7' }, g);
      else {
        const boat = svg('g', { transform: `rotate(${courseDeg.toFixed(0)})` }, g);
        svg('line', { x1: 0, y1: -11, x2: 0, y2: -24, class: 'pack-course' }, boat);
        svg('path', { d: 'M0 -11C3.4 -5 3.4 5 0 11C-3.4 5 -3.4 -5 0 -11Z' }, boat);
        svg('circle', { r: 1.6, class: 'pack-tower' }, boat);
      }
      const minutes = Math.floor((snapshot.timeS - timeS) / 60);
      // Write to the left when another boat lies where the label would go.
      const crowded = known.some((other) => {
        const dx = (other.positionM.x - positionM.x) * this.#k;
        const dy = (other.positionM.z - positionM.z) * this.#k;
        return dx > 1 && dx < 140 && Math.abs(dy) < 22;
      });
      const at = { x: crowded ? -13 : 13, 'text-anchor': crowded ? 'end' : 'start' };
      const label = svg('text', { ...at, y: -2, class: 'chart-label', 'font-size': 11 }, g);
      label.textContent = name;
      const state = svg('text', { ...at, y: 10, class: 'chart-label', 'font-size': 9.5 }, g);
      state.textContent =
        t(`pack.condition.${condition}`) +
        ' · ' +
        (minutes < 1 ? t('chart.packNow') : t('chart.packAge', { minutes }));
    }
  }

  /** Air fixes are independent of the renderer's live flight poses. */
  #drawAirContacts(snapshot: SimulationSnapshot): void {
    const fixes = snapshot.aviation?.contacts;
    if (!fixes?.length) {
      if (this.#airKey) this.#airLayer.replaceChildren();
      this.#airKey = '';
      return;
    }
    let key = '';
    for (const c of fixes)
      key += `${c.id}/${c.timeS}/${this.#sx(c.positionM.x)}/${this.#sy(c.positionM.z)}|`;
    if (key === this.#airKey) return;
    this.#airKey = key;
    this.#airLayer.replaceChildren();
    for (const c of fixes) {
      const g = svg(
        'g',
        {
          class: 'air-contact',
          transform: `translate(${this.#sx(c.positionM.x)} ${this.#sy(c.positionM.z)})`,
        },
        this.#airLayer,
      );
      const ink = c.model === 'condor' ? '#215453' : '#882f22';
      svg(
        'path',
        {
          d: 'M0 -12 Q2 -11 2 -4 L12 1 V3 L2 1 L1 7 L5 9 V10 L0 9 L-5 10 V9 L-1 7 L-2 1 L-12 3 V1 L-2 -4 Q-2 -11 0 -12Z',
          fill: ink,
          stroke: '#e9dcb6',
          'stroke-width': 0.7,
          transform: `rotate(${c.headingDeg})`,
        },
        g,
      );
      svg('text', { x: 15, y: 4, class: 'chart-label', 'font-size': 11 }, g).textContent = t(
        `air.${c.model}`,
      );
    }
  }

  /** Renders all player-discovered convoys (detected, radio or lost) with differentiated symbology. */
  #drawConvoyContacts(): void {
    const contacts = this.#contacts;
    if (contacts.length === 0) {
      if (this.#convoyContactsKey !== '') {
        this.#convoyContactsKey = '';
        this.#convoyContactsLayer.replaceChildren();
      }
      return;
    }
    const autoId =
      this.#convoyAutopilot.status === 'active' ? this.#convoyAutopilot.targetContactId : null;
    const bx = Math.round(this.#boatPos.x / 20);
    const bz = Math.round(this.#boatPos.z / 20);
    let key = `${bx}|${bz}|${this.#selectedContactId ?? ''}|${autoId ?? ''}|${this.#k.toFixed(4)}`;
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i]!;
      key += `;${c.id}:${c.status}:${Math.round(this.#sx(c.estimatedPositionM.x))},${Math.round(this.#sy(c.estimatedPositionM.z))}:${Math.round(c.uncertaintyRadiusM * this.#k)}:${Math.round(c.estimatedCourseDeg ?? -1)}`;
    }
    if (key === this.#convoyContactsKey) return;
    this.#convoyContactsKey = key;

    const layer = this.#convoyContactsLayer;
    layer.replaceChildren();

    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i]!;
      const ex = this.#sx(c.estimatedPositionM.x);
      const ey = this.#sy(c.estimatedPositionM.z);
      const lx = this.#sx(c.lastKnownPositionM.x);
      const ly = this.#sy(c.lastKnownPositionM.z);
      const selected = c.id === this.#selectedContactId;
      const isAutopilotTarget = c.id === autoId;

      // 1. Dead-reckoning track and uncertainty ring for radio / lost contacts.
      if (c.status === 'radio' || c.status === 'lost') {
        const uncPx = Math.max(12, c.uncertaintyRadiusM * this.#k);
        svg(
          'circle',
          {
            cx: ex,
            cy: ey,
            r: uncPx.toFixed(1),
            class: 'convoy-uncertainty',
            'data-status': c.status,
          },
          layer,
        );
        if (Math.hypot(ex - lx, ey - ly) >= 3) {
          svg(
            'line',
            {
              x1: lx,
              y1: ly,
              x2: ex,
              y2: ey,
              class: 'convoy-dr-track',
              'data-status': c.status,
            },
            layer,
          );
          svg(
            'path',
            {
              d: `M${(lx - 4).toFixed(1)} ${(ly - 4).toFixed(1)}L${(lx + 4).toFixed(1)} ${(ly + 4).toFixed(1)}M${(lx - 4).toFixed(1)} ${(ly + 4).toFixed(1)}L${(lx + 4).toFixed(1)} ${(ly - 4).toFixed(1)}`,
              class: 'convoy-fix-mark',
              'data-status': c.status,
            },
            layer,
          );
        }
      }

      // 2. Interactive convoy contact marker group.
      const bearing = formatHeading(
        Math.round(bearingDeg(this.#boatPos, c.estimatedPositionM)) % 360,
      );
      const range = formatNauticalMiles(distanceM(this.#boatPos, c.estimatedPositionM));
      const labelText = t(c.status === 'lost' ? 'chart.convoy.lostLabel' : 'chart.convoy.label', {
        name: c.name,
        bearing,
        range,
      });

      const g = svg(
        'g',
        {
          class: 'convoy-contact',
          transform: `translate(${ex.toFixed(1)} ${ey.toFixed(1)})`,
          tabindex: 0,
          role: 'button',
          'aria-label': `${c.name} · ${t(`chart.convoy.status.${c.status}` as MessageKey)} · ${bearing} · ${range}`,
        },
        layer,
      );
      g.dataset['contactId'] = c.id;
      g.dataset['status'] = c.status;
      g.dataset['selected'] = String(selected);
      g.dataset['autopilot'] = String(isAutopilotTarget);

      // Generous invisible hit circle for easy mouse and touch selection.
      svg('circle', { r: 22, class: 'convoy-hit' }, g);

      if (selected || isAutopilotTarget) {
        svg('circle', { r: 15, class: 'convoy-selection-ring' }, g);
      }

      // Course vector arrow when estimated course is known.
      if (c.estimatedCourseDeg !== null) {
        const tip = polar(20, c.estimatedCourseDeg);
        svg(
          'line',
          {
            x1: 0,
            y1: 0,
            x2: tip.x.toFixed(1),
            y2: tip.y.toFixed(1),
            class: 'convoy-course-vec',
          },
          g,
        );
      }

      if (c.status === 'detected') {
        svg('path', { d: 'M0 -9L8 0L0 9L-8 0Z', class: 'convoy-symbol' }, g);
        svg('circle', { r: 2.3, class: 'convoy-symbol-core' }, g);
      } else if (c.status === 'radio') {
        svg('circle', { r: 7.5, class: 'convoy-symbol' }, g);
        svg('path', { d: 'M-5 0H5M0 -5V5', class: 'convoy-symbol-cross' }, g);
      } else {
        svg('path', { d: 'M0 -9L8 0L0 9L-8 0Z', class: 'convoy-symbol' }, g);
        svg('circle', { r: 2, class: 'convoy-symbol-core' }, g);
      }

      const label = svg(
        'text',
        { x: 12, y: -10, class: 'chart-label convoy-label', 'font-size': 11 },
        g,
      );
      label.textContent = labelText;
    }
  }

  /** Renders the active convoy autopilot dashed route and cartographic destination reticle. */
  #drawConvoyRoute(): void {
    const auto = this.#convoyAutopilot;
    if (auto.status !== 'active' || !auto.destinationM) {
      if (this.#convoyRouteKey !== '') {
        this.#convoyRouteKey = '';
        this.#convoyRoute.replaceChildren();
      }
      return;
    }
    const x0 = this.#sx(this.#boatPos.x);
    const y0 = this.#sy(this.#boatPos.z);
    const x1 = this.#sx(auto.destinationM.x);
    const y1 = this.#sy(auto.destinationM.z);
    const zoneRadiusM =
      auto.contactStatus === 'detected' ? this.#arrivalRadiusM : this.#estimatedArrivalRadiusM;
    const zonePx = Math.max(10, Math.min(90, zoneRadiusM * this.#k));
    const key = `${Math.round(x0)}|${Math.round(y0)}|${Math.round(x1)}|${Math.round(y1)}|${auto.contactStatus ?? ''}|${Math.round(zonePx)}|${auto.targetName}`;
    if (key === this.#convoyRouteKey) return;
    this.#convoyRouteKey = key;

    const layer = this.#convoyRoute;
    layer.replaceChildren();
    const isEstimate = auto.contactStatus === 'lost' || auto.contactStatus === 'radio';

    // Dashed cartographic autopilot course line.
    svg(
      'line',
      {
        x1: x0.toFixed(1),
        y1: y0.toFixed(1),
        x2: x1.toFixed(1),
        y2: y1.toFixed(1),
        class: 'convoy-route-line',
        'data-estimate': String(isEstimate),
      },
      layer,
    );

    // Midpoint course chevron so direction of travel reads immediately.
    const segLen = Math.hypot(x1 - x0, y1 - y0);
    if (segLen >= 44) {
      const mx = (x0 + x1) * 0.5;
      const my = (y0 + y1) * 0.5;
      const angleDeg = (Math.atan2(x1 - x0, -(y1 - y0)) * 180) / Math.PI;
      svg(
        'path',
        {
          d: 'M0 -6L4.5 4L0 1.5L-4.5 4Z',
          class: 'convoy-route-chevron',
          transform: `translate(${mx.toFixed(1)} ${my.toFixed(1)}) rotate(${angleDeg.toFixed(1)})`,
        },
        layer,
      );
    }

    // Destination reticle & safe-zone ring.
    const dest = svg(
      'g',
      {
        class: 'convoy-destination',
        transform: `translate(${x1.toFixed(1)} ${y1.toFixed(1)})`,
        'data-estimate': String(isEstimate),
      },
      layer,
    );
    svg('circle', { r: zonePx.toFixed(1), class: 'convoy-destination-zone' }, dest);
    svg('circle', { r: 7, class: 'convoy-destination-ring' }, dest);
    svg('path', { d: 'M-11 0H-4M4 0H11M0 -11V-4M0 4V11', class: 'convoy-destination-cross' }, dest);
    const label = svg(
      'text',
      { x: 12, y: 15, class: 'chart-label convoy-dest-label', 'font-size': 11 },
      dest,
    );
    label.textContent = t('chart.convoy.destination', { name: auto.targetName });
  }

  #updateAutopilotBar(): void {
    const auto = this.#convoyAutopilot;
    if (auto.status !== 'active') {
      if (this.#autopilotBarKey !== '') {
        this.#autopilotBarKey = '';
        this.#autopilotBar.hidden = true;
      }
      return;
    }
    const course = formatHeading(Math.round(auto.orderedHeadingDeg ?? this.#boatHeading) % 360);
    const distance = formatNauticalMiles(auto.remainingDistanceM);
    const eta = auto.etaS === null ? '—' : formatClock(auto.etaS);
    const isEstimate = auto.contactStatus === 'lost' || auto.contactStatus === 'radio';
    const key = `${auto.targetName}|${course}|${distance}|${eta}|${auto.contactStatus ?? ''}`;
    if (key === this.#autopilotBarKey) return;
    this.#autopilotBarKey = key;
    this.#autopilotBar.hidden = false;
    this.#autopilotBar.dataset['contactStatus'] = auto.contactStatus ?? 'detected';
    setLamp(this.#autopilotLamp, isEstimate ? 'warn' : 'ok');
    setText(this.#autopilotTitle, t('chart.autopilot.active', { name: auto.targetName }));
    setText(this.#autopilotReadout, t('chart.autopilot.readout', { course, distance, eta }));
  }

  #showChartNotice(message: string, tone: 'ok' | 'warn'): void {
    if (this.#noticeTimer !== null) clearTimeout(this.#noticeTimer);
    this.#chartNotice.dataset['tone'] = tone;
    setText(this.#chartNotice, message);
    this.#chartNotice.hidden = false;
    this.#noticeTimer = setTimeout(() => {
      this.#chartNotice.hidden = true;
      this.#noticeTimer = null;
    }, CHART_NOTICE_DURATION_MS);
  }

  #selectConvoy(contactId: string, openMenu: boolean): void {
    const contact = this.#contacts.find((c) => c.id === contactId);
    if (!contact) return;
    const switched = this.#selectedContactId !== contactId;
    this.#selectedContactId = contactId;
    if (switched) this.#menuInfoOpen = false;
    this.#menuOpen = openMenu;
    this.#convoyContactsKey = '';
    this.#drawConvoyContacts();
    this.#syncContactMenu();
    if (openMenu) this.#positionContactMenu();
  }

  #closeContactMenu(clearSelection = true): void {
    if (!this.#menuOpen && (!clearSelection || this.#selectedContactId === null)) return;
    this.#menuOpen = false;
    this.#menuInfoOpen = false;
    this.#contactMenu.hidden = true;
    if (clearSelection) {
      this.#selectedContactId = null;
      this.#convoyContactsKey = '';
      this.#drawConvoyContacts();
    }
  }

  #syncContactMenu(): void {
    if (!this.#menuOpen || !this.#selectedContactId) {
      this.#contactMenu.hidden = true;
      return;
    }
    const contact = this.#contacts.find((c) => c.id === this.#selectedContactId);
    if (!contact) {
      this.#closeContactMenu();
      return;
    }
    this.#contactMenu.hidden = false;
    this.#contactMenu.setAttribute(
      'aria-label',
      t('chart.convoy.menuAria', { name: contact.name }),
    );
    setText(this.#menuTitle, contact.name);
    this.#menuStatus.dataset['status'] = contact.status;
    setText(this.#menuStatus, t(`chart.convoy.status.${contact.status}` as MessageKey));

    const autoActive = this.#convoyAutopilot.status === 'active';
    setDisabled(this.#menuNavBtn, this.#imploded);
    this.#menuCancelBtn.hidden = !autoActive;
    this.#menuInfoBtn.setAttribute('aria-expanded', String(this.#menuInfoOpen));
    setPressed(this.#menuInfoBtn, this.#menuInfoOpen);
    this.#menuInfoBox.hidden = !this.#menuInfoOpen;

    if (!this.#menuInfoOpen) return;

    const bearing = formatHeading(
      Math.round(bearingDeg(this.#boatPos, contact.estimatedPositionM)) % 360,
    );
    const range = formatNauticalMiles(distanceM(this.#boatPos, contact.estimatedPositionM));
    const courseSpeed =
      contact.estimatedCourseDeg !== null && contact.estimatedSpeedMps !== null
        ? `${formatHeading(Math.round(contact.estimatedCourseDeg) % 360)} · ${formatSpeed(speedDisplayUnits(contact.estimatedSpeedMps))}`
        : t('chart.convoy.unknown');

    setText(
      this.#infoFields.status.value,
      t(`chart.convoy.status.${contact.status}` as MessageKey),
    );
    setText(
      this.#infoFields.source.value,
      t(contact.source === 'visual' ? 'chart.convoy.sourceVisual' : 'chart.convoy.sourceRadio'),
    );
    setText(this.#infoFields.bearingRange.value, `${bearing} · ${range}`);
    setText(this.#infoFields.courseSpeed.value, courseSpeed);
    setText(
      this.#infoFields.updated.value,
      formatClock(contact.lastDetectedTimeS, this.#startTimeS),
    );
    setText(this.#infoFields.uncertainty.value, `±${formatRange(contact.uncertaintyRadiusM)}`);

    // Strictly non-omniscient: vessel count and escort presence are shown ONLY when visually observed.
    const showVessels = contact.sightedVesselCount !== null;
    this.#infoFields.vessels.term.hidden = !showVessels;
    this.#infoFields.vessels.value.hidden = !showVessels;
    if (showVessels) setText(this.#infoFields.vessels.value, String(contact.sightedVesselCount));

    const showEscorts = contact.escortsSighted !== null;
    this.#infoFields.escorts.term.hidden = !showEscorts;
    this.#infoFields.escorts.value.hidden = !showEscorts;
    if (showEscorts) {
      setText(
        this.#infoFields.escorts.value,
        t(contact.escortsSighted ? 'chart.convoy.escortsYes' : 'chart.convoy.escortsNone'),
      );
    }
  }

  #positionContactMenu(): void {
    const contact = this.#contacts.find((c) => c.id === this.#selectedContactId);
    if (!contact) return;
    const sx = this.#sx(contact.estimatedPositionM.x);
    const sy = this.#sy(contact.estimatedPositionM.z);
    const bodyW = this.#w || this.#body.clientWidth || 800;
    const bodyH = this.#h || this.#body.clientHeight || 600;
    const menuW = this.#contactMenu.offsetWidth || 245;
    const menuH = this.#contactMenu.offsetHeight || 220;
    const left = Math.max(10, Math.min(bodyW - menuW - 10, sx + 18));
    const top = Math.max(54, Math.min(bodyH - menuH - 10, sy - 16));
    this.#contactMenu.style.left = `${left.toFixed(0)}px`;
    this.#contactMenu.style.top = `${top.toFixed(0)}px`;
  }

  /** On the first report or contact, zooms out (never in) so the boat and the contact share the view. */
  #fitReport(): void {
    this.#fitted = true;
    const report = this.#contactReports.at(-1);
    const target = report
      ? estimatedPosition(report, this.#timeS)
      : this.#contacts[0]?.estimatedPositionM;
    if (!target) return;
    const span = distanceM(this.#boatPos, target);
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
          this.#closeContactMenu();
          this.#selected = Number(wp.dataset['index']);
          this.#drag = { kind: 'waypoint', index: this.#selected, start: at };
          this.#drawMarks();
          return;
        }
        const convoyEl = (e.target as Element).closest?.('.convoy-contact') as SVGGElement | null;
        if (convoyEl && this.#tool === 'pan') {
          const contactId = convoyEl.dataset['contactId'];
          if (contactId) {
            this.#drag = {
              kind: 'contact',
              index: -1,
              contactId,
              start: at,
              startClientX: e.clientX,
              startClientY: e.clientY,
              moved: false,
            };
            return;
          }
        }
        if (this.#tool === 'waypoint') {
          this.#closeContactMenu();
          this.waypoints.push(at);
          this.#selected = this.waypoints.length - 1;
          this.#sendRoute();
          this.#drawMarks();
        } else if (this.#tool === 'ruler') {
          this.#closeContactMenu();
          this.#drag = { kind: 'ruler', index: -1, start: at };
          this.#ruler.style.display = '';
          this.#updateRuler(at, at);
        } else if (this.#tool === 'note') {
          this.#closeContactMenu();
          e.preventDefault();
          this.#placeNote(at, e.clientX, e.clientY, signal);
        } else {
          this.#drag = {
            kind: 'pan',
            index: -1,
            start: at,
            startClientX: e.clientX,
            startClientY: e.clientY,
            moved: false,
          };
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
        if (drag.kind === 'contact') {
          const movedPx = Math.hypot(
            e.clientX - (drag.startClientX ?? e.clientX),
            e.clientY - (drag.startClientY ?? e.clientY),
          );
          if (movedPx <= CONTACT_TAP_PX) return;
          // Dragging past tap threshold smoothly transitions to panning the chart.
          drag.kind = 'pan';
          drag.moved = true;
          this.#followBoat = false;
          this.#handledContactClick = true;
          queueMicrotask(() => {
            this.#handledContactClick = false;
          });
        }
        if (drag.kind === 'pan') {
          if (
            !drag.moved &&
            Math.hypot(
              e.clientX - (drag.startClientX ?? e.clientX),
              e.clientY - (drag.startClientY ?? e.clientY),
            ) > CONTACT_TAP_PX
          ) {
            drag.moved = true;
          }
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
      const drag = this.#drag;
      if (drag?.kind === 'ruler' && e.type !== 'pointerup') this.#ruler.style.display = 'none';
      if (drag?.kind === 'waypoint') this.#sendRoute();
      if (drag?.kind === 'contact' && e.type === 'pointerup' && drag.contactId) {
        this.#handledContactClick = true;
        queueMicrotask(() => {
          this.#handledContactClick = false;
        });
        this.#selectConvoy(drag.contactId, true);
      } else if (drag?.kind === 'pan' && e.type === 'pointerup' && !drag.moved) {
        this.#closeContactMenu();
      }
      this.#drag = null;
    };
    s.addEventListener('pointerup', end, { signal });
    s.addEventListener('pointercancel', end, { signal });
    // Support synthetic clicks (keyboard/assistive tech/tests) without duplicating pointer taps.
    s.addEventListener(
      'click',
      (e) => {
        if (this.#handledContactClick) return;
        const convoyEl = (e.target as Element).closest?.('.convoy-contact') as SVGGElement | null;
        const contactId = convoyEl?.dataset['contactId'];
        if (contactId && this.#tool === 'pan') {
          this.#selectConvoy(contactId, true);
        }
      },
      { signal },
    );
    s.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && this.#menuOpen) {
          e.stopPropagation();
          this.#closeContactMenu();
          return;
        }
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const convoyEl = (e.target as Element).closest?.('.convoy-contact') as SVGGElement | null;
        const contactId = convoyEl?.dataset['contactId'];
        if (contactId) {
          e.preventDefault();
          this.#selectConvoy(contactId, true);
        }
      },
      { signal },
    );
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

  get boatHeadingDeg(): number {
    return this.#boatHeading;
  }
}
