import type { FlakSight } from './flakSight.ts';
import type { InputAction } from '../core/input/actions.ts';
import type { SubmarineScreenProjection } from '../core/submarineProjection.ts';
import { formatInteger, t, type MessageKey } from '../i18n/index.ts';
import type { GraphicsQuality } from '../core/visualSettings.ts';
import { DEFAULT_SUBMARINE_CONFIG, type SubmarineConfig } from '../simulation/config.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import {
  SUBMARINE_SUBSYSTEM_IDS,
  areTorpedoTubesOperational,
  getSubmarineSubsystems,
  submarineHydrophoneEfficiency,
  type SubsystemStatus,
} from '../simulation/submarineDamage.ts';
import { tallySinkings } from '../simulation/ships.ts';
import {
  canLaunchSternTorpedo,
  canLaunchTorpedo,
  isTorpedoDepthExceeded,
} from '../simulation/torpedoes.ts';
import {
  findNextReadyBowTube,
  tubeReloadProgress,
  type TorpedoTubeStatus,
} from '../simulation/torpedoSystem.ts';
import type { SimulationSnapshot, SubmarineState } from '../simulation/types.ts';
import type { CameraLookPose } from './contactStatusModel.ts';
import type { DeckGunAimView } from './deckGunAimAssist.ts';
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
  formatTorpedoTubeStatus,
  headingDisplayUnits,
  speedDisplayUnits,
} from './format.ts';
import { PeriscopeOpticsView } from './periscopeOptics.ts';
import { formatOpticsState, periscopeOptics, STATIONS, type StationId } from './stations.ts';
import { TypeVIICBlueprint, type BlueprintTubeState } from './typeVIICBlueprint.ts';

/** Per-frame presentation state shared by the HUD and station panels (reused object). */
export interface HudView {
  cameraMode: string;
  freeRoamSpeedMps: number;
  station: StationId;
  opticBearingDeg: number;
  opticPitchDeg: number;
  magnification: number;
  binoculars: boolean;
  flakSight?: FlakSight;
  deckGunOptical?: boolean;
  deckGunMagnification?: number;
  /** Deck gun vertical field of view, radians (calibrates the sight's range stadia). */
  deckGunFovRad?: number;
  /** Actual barrel bore on screen in NDC (x right, y up); NaN when off-view. */
  deckGunBoreNdcX?: number;
  deckGunBoreNdcY?: number;
  /** True in darkness: the sight's reticle lamp is lit. */
  deckGunReticleLit?: boolean;
  /** Range and fall-of-shot readings of the deck gun sight (reused object). */
  deckGunAim?: Readonly<DeckGunAimView>;
  /** True while the mouse is captured for aiming. */
  deckGunPointerLocked?: boolean;
  quality: GraphicsQuality;
  stripInsetPx: number;
  timeScale: number;
  /** Latest World -> Clip/NDC projection of the submarine center (reused renderer object). */
  submarineProjection?: Readonly<SubmarineScreenProjection>;
  /** Real elapsed frame duration in seconds (drives smooth UI indicator transitions). */
  frameDtS?: number;
  /** True during cinematic sequences where HUD aids must stay disabled. */
  cinematic?: boolean;
  /** Decaying impact/concussion shock level in [0, 1] for mechanical instrument tremor. */
  impactShock?: number;
  /** Decaying periscope optical vibration level in [0, 1]. */
  periscopeOpticalShock?: number;
  /** Active camera eye and look direction in world space (reused renderer object). */
  cameraPose?: Readonly<CameraLookPose>;
}

export interface PanelContext {
  readonly config: SubmarineConfig;
  readonly signal: AbortSignal;
  readonly trigger: (action: InputAction) => void;
  readonly log: CommsLog;
  readonly scenarioTitle: string;
  readonly startTimeS?: number | undefined;
  readonly scenarioSummary: string;
  readonly missionOrders?: string;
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
    {
      label: t('common.close'),
      keyHint: 'Esc',
      tip: t('common.returnToCommand'),
      onPress: ctx.onClose,
    },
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

/** Bow tube that fires next (first READY bow tube I–IV, or 0 if none loaded). */
export function nextBowTube(sub: SubmarineState, initialBow: number): number {
  if (sub.torpedoSystem) {
    return findNextReadyBowTube(sub.torpedoSystem)?.id ?? 0;
  }
  return (Math.max(0, initialBow - sub.torpedoesRemaining) % 4) + 1;
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];

export type TubeGroupState =
  | 'ready'
  | 'doorsShut'
  | 'doorsMoving'
  | 'interval'
  | 'reloading'
  | 'depthLocked'
  | 'disabled'
  | 'empty';

/** Firing readiness of a tube group, derived from the same rules the simulation checks. */
export function tubeGroupState(
  sub: SubmarineState,
  stern: boolean,
  config: Pick<SubmarineConfig, 'maxTorpedoOperationalDepth'> = DEFAULT_SUBMARINE_CONFIG,
): TubeGroupState {
  if (!areTorpedoTubesOperational(sub.damage)) return 'disabled';
  const remaining = stern ? sub.sternTorpedoesRemaining : sub.torpedoesRemaining;
  if (remaining <= 0) return 'empty';
  if (isTorpedoDepthExceeded(sub.depthM, config)) return 'depthLocked';
  if (sub.torpedoDoorState === 'OPENING' || sub.torpedoDoorState === 'CLOSING')
    return 'doorsMoving';
  if (sub.torpedoDoorState !== 'OPEN') return 'doorsShut';
  if (!stern && sub.torpedoSystem) {
    if (sub.torpedoSystem.bowTubes.every((slot) => slot.state === 'DISABLED')) return 'disabled';
    if (sub.torpedoCooldownS > 0) return 'interval';
    if (sub.torpedoSystem.loadedCount <= 0) {
      return sub.torpedoSystem.reloadingCount > 0 || sub.torpedoSystem.reserveAmmo > 0
        ? 'reloading'
        : 'empty';
    }
    return canLaunchTorpedo(sub, config) ? 'ready' : 'doorsShut';
  }
  if (sub.torpedoCooldownS > 0) return 'interval';
  return (stern ? canLaunchSternTorpedo(sub, config) : canLaunchTorpedo(sub, config))
    ? 'ready'
    : 'doorsShut';
}

function tubeStateText(state: TubeGroupState): string {
  return t(`tube.${state}`);
}

const TUBE_STATE_LAMP: Readonly<Record<TubeGroupState, LampState>> = {
  ready: 'ok',
  doorsShut: 'off',
  doorsMoving: 'warn',
  interval: 'warn',
  reloading: 'warn',
  depthLocked: 'alert',
  disabled: 'alert',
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
          label: t(stern ? 'tube.fireStern' : 'tube.fireBow'),
          keyHint: stern ? 'R' : 'T',
          tip: t(stern ? 'tube.fireSternTip' : 'tube.fireBowTip'),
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
      setText(
        r.name,
        r.stern
          ? t('tube.sternName', { count })
          : t('tube.bowName', { tube: ROMAN[nextBow] || '—', count }),
      );
      setText(r.state, tubeStateText(st));
      setDisabled(r.fire, st !== 'ready');
      setTip(
        r.fire,
        st === 'depthLocked' ? lockedMsg : t(r.stern ? 'tube.fireSternTip' : 'tube.fireBowTip'),
        st === 'depthLocked' ? undefined : r.stern ? 'R' : 'T',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Optics: periscope and bridge
// ---------------------------------------------------------------------------

/**
 * Optical overlay for the bridge watch and the attack periscope:
 * - Attack periscope delegates 100% of its circular aperture, optical vignetting, glass
 *   grading and UBOAT-inspired Zeiss reticle to the shared `PeriscopeOpticsView`.
 * - Bridge watch renders only its lightweight naked-eye reticle / twin-lens binocular mask.
 * - Context-specific gameplay instrumentation (observation notepad, torpedo firing panel,
 *   periscope status prompt) stays cleanly separate from the shared optical renderer.
 */
export class OpticsOverlay implements StationPanel {
  readonly element: HTMLElement;
  readonly #periscope: PeriscopeOpticsView;
  readonly #bridgeSvg: SVGSVGElement;
  readonly #bridgeMask: SVGPathElement;
  readonly #bridgeReticle: SVGGElement;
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
  #lastOptics = '';
  #lastKey = '';
  #lastDepthLocked: boolean | null = null;

  constructor(ctx: PanelContext) {
    this.#config = ctx.config;
    const root = document.createElement('div');
    root.className = 'optics';

    // Shared unified periscope optical viewport (identical core renderer to the main menu intro).
    this.#periscope = new PeriscopeOpticsView({ context: 'gameplay' });
    this.#periscope.update({ iris: 'hidden', shutter: 'open' });
    ctx.signal.addEventListener('abort', () => this.#periscope.dispose(), { once: true });

    // Bridge watch only (naked eye hairline or twin-lens binoculars).
    const bridgeSvg = svg('svg', {
      class: 'optics-mask optics-bridge-mask',
      'aria-hidden': 'true',
    });
    this.#bridgeSvg = bridgeSvg;
    this.#bridgeMask = svg('path', { class: 'mask-fill', 'fill-rule': 'nonzero' }, bridgeSvg);
    this.#bridgeReticle = svg('g', { class: 'reticle' }, bridgeSvg);

    this.#status = document.createElement('div');
    this.#status.className = 'optics-status';
    this.#status.setAttribute('role', 'status');

    const notepad = document.createElement('div');
    notepad.className = 'notepad paper';
    notepad.dataset['interactive'] = '';
    const h = document.createElement('h4');
    h.textContent = t('optics.observation');
    const dl = document.createElement('dl');
    const field = (label: MessageKey): HTMLElement => {
      const dt = document.createElement('dt');
      dt.textContent = t(label);
      const dd = document.createElement('dd');
      dl.append(dt, dd);
      return dd;
    };
    this.#fields = {
      rel: field('optics.relBearing'),
      true: field('optics.trueBearing'),
      zoom: field('optics.magnification'),
      course: field('optics.ownCourse'),
      speed: field('optics.ownSpeed'),
      depth: field('optics.keelDepth'),
      scope: field('optics.periscope'),
    };
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = t('optics.note');
    notepad.append(h, dl, note);

    const fire = document.createElement('div');
    fire.className = 'fire-panel hud-plate';
    fire.dataset['interactive'] = '';
    const fireTitle = document.createElement('span');
    fireTitle.className = 'engraved';
    fireTitle.textContent = t('optics.firing');
    this.#raise = mechButton(
      {
        label: t('optics.raise'),
        keyHint: 'P',
        tip: t('optics.raiseTip'),
        toggle: true,
        onPress: () => ctx.trigger('togglePeriscope'),
      },
      ctx.signal,
    );
    this.#zoom = mechButton(
      {
        label: t('optics.zoom'),
        keyHint: 'Tab',
        tip: t('optics.zoomTip'),
        onPress: () => ctx.trigger('opticZoom'),
      },
      ctx.signal,
    );
    this.#doors = mechButton(
      {
        label: t('optics.doors'),
        keyHint: 'G',
        tip: t('doors.tip'),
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

    root.append(this.#periscope.element, bridgeSvg, this.#status, notepad, fire);
    this.element = root;
  }

  /** Shared periscope optical viewport instance (diagnostics & tests). */
  get periscopeOptics(): PeriscopeOpticsView {
    return this.#periscope;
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
      this.element.dataset['mode'] = mode;
      this.#fire.hidden = mode !== 'periscope';
      this.#bridgeSvg.toggleAttribute('hidden', mode !== 'bridge');
      if (mode === 'bridge') {
        this.#periscope.update({ iris: 'hidden' });
        this.#layoutBridge(w, hgt, view.binoculars);
      } else {
        this.#periscope.resize(window.innerWidth || w, window.innerHeight || hgt);
      }
    }

    const sub = snapshot.submarine;
    const optics = mode === 'bridge' ? 'up' : periscopeOptics(snapshot);
    if (mode === 'periscope') {
      this.#periscope.setQuality(view.quality);
      this.#periscope.update({
        bearingDeg: view.opticBearingDeg,
        pitchDeg: view.opticPitchDeg,
        magnification: view.magnification,
        iris: 'open',
        shutter: optics === 'up' ? 'open' : optics === 'lowered' ? 'closed' : 'partial',
        bottomInsetPx: view.stripInsetPx,
        ...(view.periscopeOpticalShock !== undefined
          ? { opticalShock: view.periscopeOpticalShock }
          : {}),
        ...(view.frameDtS !== undefined ? { frameDtS: view.frameDtS } : {}),
      });
    }

    if (optics !== this.#lastOptics) {
      this.#lastOptics = optics;
      this.element.dataset['optics'] = optics;
      setText(
        this.#status,
        optics === 'lowered'
          ? t('optics.lowered')
          : optics === 'raising'
            ? t('optics.raising')
            : optics === 'lowering'
              ? t('optics.lowering')
              : '',
      );
      setText(
        this.#raise.firstElementChild!,
        t(sub.periscopeRaised ? 'optics.lower' : 'optics.raise'),
      );
      setPressed(this.#raise, sub.periscopeRaised);
    }

    const bearing = Math.round(view.opticBearingDeg * 2) / 2;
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
        mode === 'bridge'
          ? t(view.binoculars ? 'optics.binoculars' : 'optics.nakedEye')
          : formatOpticsState(optics),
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
          : t('doors.tip'),
        depthLocked ? undefined : 'G',
      );
    }
    this.#tubes.update(sub);
  }

  #layoutBridge(w: number, h: number, binoculars: boolean): void {
    this.#bridgeSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.max(80, Math.min(w, h) * 0.47);
    const frame = `M0 0H${w}V${h}H0Z`;
    if (binoculars) {
      // Two overlapping binocular eyepieces: dark surround minus the union of two circles.
      let defs = this.#bridgeSvg.querySelector('defs');
      if (!defs) defs = svg('defs', {}, this.#bridgeSvg);
      defs.replaceChildren();
      const m = svg('mask', { id: 'gw-bino' }, defs);
      svg('rect', { x: 0, y: 0, width: w, height: h, fill: 'white' }, m);
      const br = r * 0.78;
      const dx = br * 0.62;
      svg('circle', { cx: cx - dx, cy, r: br, fill: 'black' }, m);
      svg('circle', { cx: cx + dx, cy, r: br, fill: 'black' }, m);
      this.#bridgeMask.setAttribute('d', frame);
      this.#bridgeMask.setAttribute('mask', 'url(#gw-bino)');
    } else {
      this.#bridgeMask.setAttribute('d', '');
      this.#bridgeMask.removeAttribute('mask');
    }

    this.#bridgeReticle.replaceChildren();
    svg('path', { d: `M${cx - 14} ${cy}h28M${cx} ${cy - 8}v16` }, this.#bridgeReticle);
  }
}

// ---------------------------------------------------------------------------
// Weapons management
// ---------------------------------------------------------------------------

export class WeaponsPanel implements StationPanel {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #initialBow: number;
  readonly #blueprint: TypeVIICBlueprint;
  readonly #rows: TubeRows;
  readonly #doorState: { output: HTMLOutputElement; lamp: HTMLSpanElement | null };
  readonly #doorMeter: HTMLSpanElement;
  readonly #doorButton: HTMLButtonElement;
  readonly #depthNotice: HTMLElement;
  readonly #interval: { output: HTMLOutputElement; lamp: HTMLSpanElement | null };
  readonly #intervalMeter: HTMLSpanElement;
  readonly #bowLoaded: HTMLOutputElement;
  readonly #bow: HTMLOutputElement;
  readonly #stern: HTMLOutputElement;
  readonly #next: HTMLOutputElement;
  readonly #reload: HTMLOutputElement;
  #lastKey = '';

  constructor(ctx: PanelContext) {
    this.#config = ctx.config;
    this.#initialBow = ctx.initialBow;
    const { root, body } = panelShell(ctx, 'weapons', t('weapons.title'), t('weapons.sub'));
    this.#blueprint = new TypeVIICBlueprint();
    body.append(this.#blueprint.element);

    const grid = document.createElement('div');
    grid.className = 'station-grid';
    const inventory = card(t('weapons.inventory'), grid);
    this.#bowLoaded = row(t('weapons.bowLoaded'), inventory).output;
    this.#bow = row(t('weapons.bowReserve'), inventory).output;
    this.#stern = row(t('weapons.sternReserve'), inventory).output;
    this.#next = row(t('weapons.nextBow'), inventory).output;
    this.#reload = row(t('system.torpedoReload'), inventory).output;
    const doors = card(t('weapons.outerDoors'), grid);
    this.#doorState = row(t('weapons.doors'), doors, true);
    const meter = document.createElement('div');
    meter.className = 'meter';
    this.#doorMeter = document.createElement('span');
    meter.append(this.#doorMeter);
    doors.append(meter);
    const doorActions = document.createElement('div');
    doorActions.className = 'card-actions';
    this.#doorButton = mechButton(
      {
        label: t('weapons.openClose'),
        keyHint: 'G',
        tip: t('weapons.openCloseTip'),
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
    const firing = card(t('weapons.firing'), grid);
    this.#interval = row(t('weapons.interval'), firing, true);
    const im = document.createElement('div');
    im.className = 'meter';
    this.#intervalMeter = document.createElement('span');
    im.append(this.#intervalMeter);
    firing.append(im);
    this.#rows = new TubeRows(ctx);
    firing.append(this.#rows.element);
    const note = card(t('weapons.notSimulated'), grid);
    note.append(statusChip('unavailable', t('weapons.notSimulatedList')));
    body.append(grid);
    this.element = root;
  }

  update(snapshot: SimulationSnapshot): void {
    const sub = snapshot.submarine;
    this.#rows.update(sub);
    const arm = sub.torpedoSystem;
    const depthLocked = isTorpedoDepthExceeded(sub.depthM, this.#config);
    const tubeSummary = arm
      ? arm.bowTubes.map((slot) => `${slot.state}:${Math.ceil(slot.reloadRemainingS)}`).join(',')
      : '';
    const key = `${sub.torpedoesRemaining}|${sub.sternTorpedoesRemaining}|${sub.torpedoDoorState}|${sub.torpedoDoorProgress.toFixed(2)}|${sub.torpedoCooldownS.toFixed(1)}|${depthLocked}|${tubeSummary}|${arm?.reserveAmmo ?? -1}`;
    if (key === this.#lastKey) return;
    this.#lastKey = key;
    const loadedBow = arm ? arm.loadedCount : Math.min(4, sub.torpedoesRemaining);
    const reserveBow = arm ? arm.reserveAmmo : Math.max(0, sub.torpedoesRemaining - loadedBow);
    setText(this.#bowLoaded, `${loadedBow}/4`);
    setText(this.#bow, String(reserveBow));
    setText(this.#stern, String(sub.sternTorpedoesRemaining));
    const nextIdx = nextBowTube(sub, this.#initialBow);
    setText(this.#next, nextIdx > 0 ? t('weapons.tube', { tube: ROMAN[nextIdx] ?? '' }) : '—');
    const reloadingSlot = arm?.bowTubes.find((slot) => slot.state === 'RELOADING');
    setText(
      this.#reload,
      reloadingSlot
        ? t('weapons.reloadingTube', {
            tube: ROMAN[reloadingSlot.id] ?? '',
            seconds: Math.max(1, Math.ceil(reloadingSlot.reloadRemainingS)),
          })
        : t('weapons.reloadIdle'),
    );
    const lockedClosed = depthLocked && sub.torpedoDoorState === 'CLOSED';
    setText(
      this.#doorState.output,
      lockedClosed ? t('weapons.lockedDepth') : t(`doorState.${sub.torpedoDoorState}`),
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
        : t('weapons.openCloseTip'),
      depthLocked ? undefined : 'G',
    );
    this.#depthNotice.hidden = !depthLocked;
    this.#doorMeter.style.setProperty('--v', sub.torpedoDoorProgress.toFixed(3));
    const interval = this.#config.torpedoLaunchCooldownS;
    setText(
      this.#interval.output,
      sub.torpedoCooldownS > 0 ? `${sub.torpedoCooldownS.toFixed(1)} s` : t('weapons.clear'),
    );
    if (this.#interval.lamp) setLamp(this.#interval.lamp, sub.torpedoCooldownS > 0 ? 'warn' : 'ok');
    this.#intervalMeter.style.setProperty(
      '--v',
      String(interval > 0 ? 1 - sub.torpedoCooldownS / interval : 1),
    );
    this.#updateBlueprint(sub, depthLocked, reserveBow);
  }

  /** Feeds the blueprint indicators from the same state the cards read (no new rules). */
  #updateBlueprint(sub: SubmarineState, depthLocked: boolean, reserveBow: number): void {
    const bp = this.#blueprint;
    const arm = sub.torpedoSystem;
    for (let i = 0; i < 4; i++) {
      const slot = arm?.bowTubes[i];
      const status: TorpedoTubeStatus = slot
        ? slot.state
        : tubeGroupState(sub, false, this.#config) === 'empty'
          ? 'EMPTY'
          : 'READY';
      const reloading = status === 'RELOADING' && slot !== undefined;
      const seconds = reloading ? Math.max(1, Math.ceil(slot.reloadRemainingS)) : 0;
      const tube = ROMAN[i + 1]!;
      bp.setTube(i, {
        state: BOW_BLUEPRINT_STATE[status],
        progress: reloading ? tubeReloadProgress(slot) : 0,
        seconds,
        tip: reloading
          ? t('hud.torpedoes.tubeReloadingTip', { tube, seconds })
          : t('hud.torpedoes.tubeStateTip', { tube, state: formatTorpedoTubeStatus(status) }),
      });
    }
    const stern = tubeGroupState(sub, true, this.#config);
    bp.setTube(4, {
      state: stern === 'empty' ? 'empty' : stern === 'disabled' ? 'disabled' : 'ready',
      progress: 0,
      seconds: 0,
      tip: `${t('system.tubeV')} · ${tubeStateText(stern)}`,
    });
    bp.setDoors(
      depthLocked && sub.torpedoDoorState === 'CLOSED'
        ? 'locked'
        : sub.torpedoDoorState === 'OPEN'
          ? 'open'
          : sub.torpedoDoorState === 'CLOSED'
            ? 'closed'
            : 'moving',
    );
    bp.setReserve(reserveBow, `${t('weapons.bowReserve')}: ${reserveBow}`);
  }
}

const BOW_BLUEPRINT_STATE: Readonly<Record<TorpedoTubeStatus, BlueprintTubeState>> = {
  READY: 'ready',
  FIRING: 'firing',
  RELOADING: 'reloading',
  EMPTY: 'empty',
  DISABLED: 'disabled',
};

// ---------------------------------------------------------------------------
// Crew and damage (compartment schematic)
// ---------------------------------------------------------------------------

type CompartmentId = 'stern' | 'diesel' | 'galley' | 'control' | 'officers' | 'forward' | 'bow';

interface Compartment {
  readonly id: CompartmentId;
  readonly x0: number;
  readonly x1: number;
}

/** Type VIIC compartments, stern (left) to bow (right) on a 400-unit side profile. */
const COMPARTMENTS: readonly Compartment[] = [
  { id: 'stern', x0: 40, x1: 95 },
  { id: 'diesel', x0: 95, x1: 150 },
  { id: 'galley', x0: 150, x1: 182 },
  { id: 'control', x0: 182, x1: 232 },
  { id: 'officers', x0: 232, x1: 275 },
  { id: 'forward', x0: 275, x1: 310 },
  { id: 'bow', x0: 310, x1: 365 },
];

interface SystemLine {
  readonly name: string;
  read(snapshot: SimulationSnapshot): readonly [SystemStatus, string];
}

function systemsFor(id: string, config: SubmarineConfig): readonly SystemLine[] {
  const notSim = (name: MessageKey): SystemLine => ({
    name: t(name),
    read: () => ['unavailable', t('common.notSimulated')],
  });
  switch (id) {
    case 'stern':
      return [
        {
          name: t('system.emotors'),
          read: (s) => [
            'operational',
            t(
              isSubmergedPhase(s.diveState) && Math.abs(s.submarine.speedMps) > 0.05
                ? 'value.driving'
                : 'value.idle',
            ),
          ],
        },
        {
          name: t('system.tubeV'),
          read: (s) => {
            const st = tubeGroupState(s.submarine, true, config);
            return [
              st === 'depthLocked'
                ? 'degraded'
                : s.submarine.sternTorpedoesRemaining > 0
                  ? 'operational'
                  : 'degraded',
              tubeStateText(st).toLowerCase(),
            ];
          },
        },
        {
          name: t('system.sternPlanes'),
          read: (s) => [
            'operational',
            t('value.planes', { pct: Math.round(s.submarine.dive.bowPlaneAngle * 100) }),
          ],
        },
      ];
    case 'diesel':
      return [
        {
          name: t('system.diesels'),
          read: (s) => {
            const eng = s.submarine.damage?.engines ?? 1;
            const st: SystemStatus =
              eng <= 0.4 ? 'critical' : eng < 0.95 ? 'degraded' : 'operational';
            return [
              st,
              t(
                !isSubmergedPhase(s.diveState) && Math.abs(s.submarine.speedMps) > 0.05
                  ? 'value.running'
                  : 'value.stopped',
              ),
            ];
          },
        },
        {
          name: t('system.engineCondition'),
          read: (s) => {
            const pct = Math.round((s.submarine.damage?.engines ?? 1) * 100);
            const st: SystemStatus = pct <= 40 ? 'critical' : pct < 95 ? 'degraded' : 'operational';
            return [st, `${pct}%`];
          },
        },
        notSim('system.fuel'),
      ];
    case 'galley':
      return [notSim('system.provisions'), notSim('system.airQuality')];
    case 'control':
      return [
        {
          name: t('system.attackPeriscope'),
          read: (s) => ['operational', formatOpticsState(periscopeOptics(s))],
        },
        {
          name: t('system.mainBallast'),
          read: (s) => [
            'operational',
            t('value.flooded', { pct: Math.round(s.submarine.dive.ballast * 100) }),
          ],
        },
        {
          name: t('system.trim'),
          read: (s) => [
            'operational',
            t(s.submarine.dive.pitchDeg >= 0 ? 'value.trimDown' : 'value.trimUp', {
              angle: s.submarine.dive.pitchDeg.toFixed(1),
            }),
          ],
        },
        notSim('system.compressedAir'),
        notSim('system.battery'),
      ];
    case 'officers':
      return [notSim('system.hydrophone'), notSim('system.radio')];
    case 'forward':
      return [
        {
          name: t('system.torpedoReload'),
          read: (s) => {
            const arm = s.submarine.torpedoSystem;
            if (!arm) return ['operational', t('weapons.reloadIdle')];
            if (!areTorpedoTubesOperational(s.submarine.damage)) {
              return ['critical', t('tube.disabled').toLowerCase()];
            }
            const active = arm.bowTubes.find((slot) => slot.state === 'RELOADING');
            if (active) {
              return [
                'operational',
                t('weapons.reloadingTube', {
                  tube: ROMAN[active.id] ?? '',
                  seconds: Math.max(1, Math.ceil(active.reloadRemainingS)),
                }),
              ];
            }
            return [
              arm.reserveAmmo > 0 ? 'operational' : 'degraded',
              `${t('hud.torpedoes.reserve')}: ${arm.reserveAmmo}`,
            ];
          },
        },
      ];
    case 'bow':
      return [
        {
          name: t('system.bowTubes'),
          read: (s) => {
            const st = tubeGroupState(s.submarine, false, config);
            return [
              st === 'depthLocked'
                ? 'degraded'
                : s.submarine.torpedoesRemaining > 0
                  ? 'operational'
                  : 'degraded',
              t('value.tubesLeft', {
                count: s.submarine.torpedoesRemaining,
                state: tubeStateText(st).toLowerCase(),
              }),
            ];
          },
        },
        {
          name: t('system.outerDoors'),
          read: (s) =>
            isTorpedoDepthExceeded(s.submarine.depthM, config) &&
            s.submarine.torpedoDoorState === 'CLOSED'
              ? ['degraded', t('value.lockedDepthLimit')]
              : ['operational', t(`doorState.${s.submarine.torpedoDoorState}`)],
        },
        {
          name: t('system.bowPlanes'),
          read: (s) => [
            'operational',
            t('value.planes', { pct: Math.round(s.submarine.dive.bowPlaneAngle * 100) }),
          ],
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
    const { root, body, head } = panelShell(ctx, 'crew', t('crew.title'), t('crew.sub'));
    this.#title = head.querySelector('h2')!;
    const tabs = document.createElement('div');
    tabs.className = 'doc-tabs';
    this.#tabs = {
      damage: mechButton(
        { label: t('crew.tabDamage'), toggle: true, onPress: () => this.setTab('damage') },
        ctx.signal,
      ),
      crew: mechButton(
        { label: t('crew.tabCrew'), toggle: true, onPress: () => this.setTab('crew') },
        ctx.signal,
      ),
    };
    tabs.append(this.#tabs.damage, this.#tabs.crew);
    const schematic = svg('svg', {
      viewBox: '0 0 400 100',
      class: 'schematic',
      role: 'group',
      'aria-label': t('crew.compartments'),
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
          'aria-label': t(`compartment.${c.id}`),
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
      label.textContent = t(`compartmentShort.${c.id}`);
    }
    this.#detail = document.createElement('div');
    this.#detail.className = 'station-grid';
    const legend = document.createElement('div');
    legend.className = 'status-legend';
    legend.append(
      statusChip('operational', t('crew.legend.operational')),
      statusChip('degraded', t('crew.legend.degraded')),
      statusChip('critical', t('crew.legend.critical')),
      statusChip('unavailable', t('crew.legend.unavailable')),
    );
    body.append(tabs, schematic, legend, this.#detail);
    this.element = root;
    this.setTab('damage');
  }

  setTab(tab: 'crew' | 'damage'): void {
    this.#tab = tab;
    setPressed(this.#tabs.crew, tab === 'crew');
    setPressed(this.#tabs.damage, tab === 'damage');
    setText(this.#title, t(tab === 'crew' ? 'crew.crewTitle' : 'crew.damageTitle'));
    this.select(this.#selected);
  }

  select(id: string): void {
    this.#selected = id;
    for (const [cid, seg] of this.#segments) seg.setAttribute('aria-pressed', String(cid === id));
    const comp = COMPARTMENTS.find((c) => c.id === id)!;
    this.#detail.replaceChildren();
    this.#lines = [];
    const c = card(t(`compartment.${comp.id}`), this.#detail);
    if (this.#tab === 'crew') {
      c.append(statusChip('unavailable', t('crew.crewNotSimulated')));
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
      const hull = card(t('system.hullCard'), this.#detail);
      const hullLines: readonly SystemLine[] = [
        {
          name: t('system.hullIntegrity'),
          read: (s) => {
            const p = s.submarine.pressure;
            if (!p) return ['unavailable', t('common.notSimulated')];
            const pct = Math.round(p.hullIntegrity * 100);
            const st: SystemStatus = pct <= 45 ? 'critical' : pct < 80 ? 'degraded' : 'operational';
            return [st, `${pct}%`];
          },
        },
        {
          name: t('system.structuralStress'),
          read: (s) => {
            const p = s.submarine.pressure;
            if (!p) return ['unavailable', t('common.notSimulated')];
            const st: SystemStatus =
              p.stressLevel === 'critical' || p.stressLevel === 'imploded'
                ? 'critical'
                : p.stressLevel === 'dangerous' || p.stressLevel === 'warning'
                  ? 'degraded'
                  : 'operational';
            return [st, t(`stress.${p.stressLevel}`)];
          },
        },
        {
          name: t('system.waterIngress'),
          read: (s) => {
            const p = s.submarine.pressure;
            if (!p) return ['unavailable', t('common.notSimulated')];
            const pct = Math.round(p.flooding * 100);
            const st: SystemStatus = pct >= 35 ? 'critical' : pct > 0 ? 'degraded' : 'operational';
            return [st, pct > 0 ? t('value.flooding', { pct }) : t('value.dry')];
          },
        },
        {
          name: t('system.divingControl'),
          read: (s) => {
            const p = s.submarine.pressure;
            const diveHealth = s.submarine.damage?.diving ?? 1;
            const auth = (p ? p.controlAuthority : 1) * (0.45 + 0.55 * diveHealth);
            const pct = Math.round(auth * 100);
            const st: SystemStatus = pct <= 50 ? 'critical' : pct < 90 ? 'degraded' : 'operational';
            return [st, `${pct}%`];
          },
        },
        {
          name: t('system.steeringCondition'),
          read: (s) => {
            const pct = Math.round((s.submarine.damage?.steering ?? 1) * 100);
            const st: SystemStatus = pct <= 45 ? 'critical' : pct < 95 ? 'degraded' : 'operational';
            return [st, `${pct}%`];
          },
        },
        {
          name: t('system.topsideFire'),
          read: (s) => {
            const pct = Math.round((s.submarine.damage?.fireIntensity ?? 0) * 100);
            const st: SystemStatus = pct >= 40 ? 'critical' : pct > 0 ? 'degraded' : 'operational';
            return [st, pct > 0 ? t('value.fireActive', { pct }) : t('value.noFire')];
          },
        },
        {
          name: t('system.sounding'),
          read: (s) => {
            const c = s.submarine.seabedContact;
            if (!c) return ['unavailable', t('value.noSounding')];
            const st: SystemStatus = c.grounded
              ? 'critical'
              : c.underKeelClearanceM <= 12
                ? 'degraded'
                : 'operational';
            return [
              st,
              c.grounded
                ? t('value.grounded', { depth: Math.round(c.waterDepthM) })
                : t('value.sounding', {
                    depth: Math.round(c.waterDepthM),
                    ukc: Math.round(c.underKeelClearanceM),
                  }),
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
      hull.append(statusChip('unavailable', t('crew.repairNotSimulated')));

      const subsystemsCard = card(t('subsystems.cardTitle'), this.#detail);
      for (const subId of SUBMARINE_SUBSYSTEM_IDS) {
        const subLine: SystemLine = {
          name: t(`subsystem.${subId}` as MessageKey),
          read: (s) => {
            const st = getSubmarineSubsystems(s.submarine.damage)[subId];
            const pct = Math.round(st.health * 100);
            const badge: SystemStatus =
              st.status === 'inoperative'
                ? 'unavailable'
                : st.status === 'critical'
                  ? 'critical'
                  : st.status === 'damaged'
                    ? 'degraded'
                    : 'operational';
            return [badge, t(`subsystemStatus.${st.status}` as MessageKey, { pct })];
          },
        };
        const r = document.createElement('div');
        r.className = 'status-row';
        r.append(subLine.name);
        const chip = statusChip('operational', '');
        chip.style.marginLeft = 'auto';
        r.append(chip);
        subsystemsCard.append(r);
        this.#lines.push({ line: subLine, chip });
      }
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
      STATIONS.hydrophone.label,
      t('hydrophone.sub'),
    );
    const face = svg('svg', {
      viewBox: '-60 -60 120 120',
      class: 'hydrophone-face',
      role: 'img',
      'aria-label': t('hydrophone.dial'),
    });
    svg('circle', { r: 56, class: 'face' }, face);
    for (let d = 0; d < 360; d += 10) {
      const a = polar(54, d);
      const b = polar(d % 30 === 0 ? 46 : 50, d);
      svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'tick' }, face);
      if (d % 30 === 0) {
        const at = polar(39, d);
        const text = svg('text', { x: at.x, y: at.y, class: 'dial-text' }, face);
        text.textContent = d === 0 ? 'BUG' : d === 180 ? 'HECK' : String(d);
      }
    }
    svg('circle', { r: 4, fill: '#3a403c' }, face);
    const status = card(t('hydrophone.operator'), body);
    const r = row(t('hydrophone.watch'), status, true);
    this.#state = r.output;
    this.#lamp = r.lamp;
    status.append(statusChip('unavailable', t('hydrophone.noModel')));
    body.prepend(face);
    this.element = root;
  }

  update(snapshot: SimulationSnapshot): void {
    const submerged = isSubmergedPhase(snapshot.diveState);
    const eff = submarineHydrophoneEfficiency(snapshot.submarine.damage);
    const status: SubsystemStatus = getSubmarineSubsystems(snapshot.submarine.damage).hydrophones
      .status;
    if (status === 'inoperative') {
      setText(this.#state, t('subsystemStatus.inoperative'));
      if (this.#lamp) setLamp(this.#lamp, 'alert');
      return;
    }
    const baseText = t(submerged ? 'hydrophone.manned' : 'hydrophone.surfaced');
    setText(
      this.#state,
      status === 'operational' ? baseText : `${baseText} (${Math.round(eff * 100)}%)`,
    );
    if (this.#lamp) {
      setLamp(
        this.#lamp,
        status === 'critical' ? 'alert' : status === 'damaged' ? 'warn' : submerged ? 'ok' : 'off',
      );
    }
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
    const { root, body } = panelShell(ctx, 'log', STATIONS.log.label, t('log.sub'));
    const doc = document.createElement('article');
    doc.className = 'doc paper';
    const tabs = document.createElement('div');
    tabs.className = 'doc-tabs';
    this.#tabs = {
      orders: mechButton(
        {
          label: t('log.tabOrders'),
          keyHint: 'F8',
          toggle: true,
          onPress: () => this.setTab('orders'),
        },
        ctx.signal,
      ),
      journal: mechButton(
        {
          label: t('log.tabJournal'),
          keyHint: 'K',
          toggle: true,
          onPress: () => this.setTab('journal'),
        },
        ctx.signal,
      ),
      summary: mechButton(
        { label: t('log.tabSummary'), toggle: true, onPress: () => this.setTab('summary') },
        ctx.signal,
      ),
      radio: mechButton(
        { label: t('log.tabRadio'), toggle: true, onPress: () => this.setTab('radio') },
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

  get tab(): 'orders' | 'journal' | 'summary' | 'radio' {
    return this.#tab;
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
      h.textContent = t('log.missionOrders');
      const stamp = document.createElement('span');
      stamp.className = 'stamp';
      stamp.textContent = t(this.#ctx.missionOrders ? 'menu.missions' : 'log.stamp');
      const title = document.createElement('h4');
      title.textContent = this.#ctx.scenarioTitle;
      const p = document.createElement('p');
      p.textContent = this.#ctx.scenarioSummary;
      const objectives = document.createElement('p');
      objectives.textContent = this.#ctx.missionOrders ?? t('log.objectives');
      c.append(h, stamp, title, p, objectives);
    } else if (tab === 'journal') {
      h.textContent = t('log.warDiary');
      this.#journal = document.createElement('ol');
      this.#journal.className = 'journal';
      c.append(h, this.#journal);
    } else if (tab === 'summary') {
      h.textContent = t('log.patrolSummary');
      const dl = document.createElement('dl');
      for (const key of [
        'time',
        'distance',
        'maxDepth',
        'bow',
        'stern',
        'hits',
        'sunk',
        'tonnage',
      ] as const) {
        const dt = document.createElement('dt');
        dt.textContent = t(`log.summary.${key}`);
        const dd = document.createElement('dd');
        dl.append(dt, dd);
        this.#summary[key] = dd;
      }
      c.append(h, dl);
    } else {
      h.textContent = t('log.wireless');
      const p = document.createElement('p');
      p.textContent = t('log.noRadio');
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
            const time = document.createElement('span');
            time.textContent = formatClock(e.timeS, this.#ctx.startTimeS);
            const s = document.createElement('span');
            s.textContent = e.source;
            const m = document.createElement('span');
            m.textContent = e.count > 1 ? `${e.message} (×${e.count})` : e.message;
            li.append(time, s, m);
            return li;
          }),
        );
      }
    } else if (this.#tab === 'summary') {
      const sub = snapshot.submarine;
      const s = this.#summary;
      const distM = snapshot.patrol?.distanceTravelledM ?? this.#distanceM;
      const maxDepthM = snapshot.patrol?.maxDepthReachedM ?? sub.depthM;
      const tally = tallySinkings(snapshot.ships, snapshot.wrecks);
      setText(s['time']!, formatClock(snapshot.timeS));
      setText(s['distance']!, `${(distM / 1852).toFixed(2)} ${t('unit.nm')}`);
      setText(s['maxDepth']!, `${Math.round(maxDepthM)} m`);
      setText(
        s['bow']!,
        String(sub.torpedoSystem?.launchedCount ?? this.#ctx.initialBow - sub.torpedoesRemaining),
      );
      setText(s['stern']!, String(this.#ctx.initialStern - sub.sternTorpedoesRemaining));
      setText(s['hits']!, String(tally.hits));
      setText(s['sunk']!, String(tally.sunk));
      setText(s['tonnage']!, `${formatInteger(tally.tonnageGrt)} ${t('unit.grt')}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Help (F1)
// ---------------------------------------------------------------------------

export class HelpPanel implements StationPanel {
  readonly element: HTMLElement;

  constructor(ctx: PanelContext) {
    const { root, body } = panelShell(ctx, 'command', t('help.title'), t('help.sub'));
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
