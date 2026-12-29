import { FlakPanel } from './flakHud.ts';
import type { InputAction } from '../core/input/actions.ts';
import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type { ContactReport } from '../gameplay/missionRun.ts';
import { t, type MessageKey } from '../i18n/index.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import type { Command, DiveState, SimulationSnapshot } from '../simulation/types.ts';
import { CameraControlsBar } from './cameraControls.ts';
import { ChartStation, formatNauticalMiles, TrackRecorder } from './chartStation.ts';
import { CombatNotificationBanner } from './combatNotifications.ts';
import { CommsLog } from './commsLog.ts';
import { NavalContactHud } from './contactStatusHud.ts';
import { DeckGunPanel } from './deckGunHud.ts';
import {
  formatClock,
  lamp,
  mechButton,
  pictogram,
  setLamp,
  setPressed,
  setTip,
  sharedDefs,
  stopCameraPointerPropagation,
} from './components.ts';
import { setText } from './dom.ts';
import {
  depthDisplayUnits,
  formatDepth,
  formatHeading,
  formatSpeed,
  headingDisplayUnits,
  speedDisplayUnits,
} from './format.ts';
import { ENGINE_ORDERS } from './helmController.ts';
import {
  CompassInstrument,
  DEFAULT_DEPTH_GAUGE_ZONES,
  DepthGaugeInstrument,
  DiveControlsBar,
  rudderDisplayUnits,
  TelegraphInstrument,
  type DepthGaugeZones,
} from './instruments.ts';
import { ReportGenerator, type Report } from './reports.ts';
import { ShortcutHintsBar } from './shortcutHints.ts';
import {
  CompartmentPanel,
  HelpPanel,
  HydrophonePanel,
  LogPanel,
  OpticsOverlay,
  WeaponsPanel,
  type HudView,
  type PanelContext,
  type StationPanel,
} from './stationPanels.ts';
import { StationNav } from './stationNav.ts';
import { STATIONS, type StationId } from './stations.ts';
import { isIndicatorCameraCompatible } from './submarineIndicatorModel.ts';
import { SubmarinePositionIndicator } from './submarinePositionIndicator.ts';
import { SubmarineStatusHud } from './submarineStatusHud.ts';
import { TimeToolbar } from './timeToolbar.ts';
import type { PanelIllumination, UiPreferenceStore } from './uiPreferences.ts';

export type { HudView } from './stationPanels.ts';
export type HudMode = 'full' | 'minimal' | 'hidden';
export type UiSoundKind = 'click' | 'relay' | 'rotary' | 'lever';

/** What the HUD may ask of the session. Every gameplay effect goes through actions/commands. */
export interface HudHost {
  trigger(action: InputAction): void;
  issue(command: Command): void;
  selectStation(id: StationId): void;
  closeStation(): void;
  requestMenu(): void;
  toggleTacticalPause(): void;
  stepTimeScale(direction: 1 | -1): void;
  setOpticBearing(relativeDeg: number): void;
  setFlakTrigger?(held: boolean): void;
  cycleGunZoom?(): void;
  toggleDeckGunOptics?(): void;
  stepDeckGunOpticalZoom?(): void;
  focusGame(): void;
  playUi?(kind: UiSoundKind): void;
  /** Called whenever the bottom command strip height changes (keeps periscope optics aligned). */
  onStripInsetChange?(insetPx: number): void;
}

export interface HudOptions {
  readonly scenarioTitle: string;
  readonly scenarioSummary: string;
  readonly missionOrders?: string;
  readonly startTimeS?: number | undefined;
  readonly identificationRangeM?: number;
  readonly config: SubmarineConfig;
  readonly totalTorpedoes: number;
  readonly totalSternTorpedoes: number;
  readonly bindings: KeyBindings;
  /** Help rows: [group, keys, description]. */
  readonly controls: ReadonlyArray<readonly [string, string, string]>;
  readonly helmHints: ReadonlyArray<readonly [string, string]>;
  readonly freeRoamHints: ReadonlyArray<readonly [string, string]>;
  readonly prefs: UiPreferenceStore;
  readonly depthZones?: DepthGaugeZones;
  readonly host: HudHost;
}

const CAMERA_MODES = ['orbit', 'chase', 'freeRoam', 'bridge', 'periscope', 'deckGun'] as const;

/** Translated camera-mode placard (unknown modes show their id). */
export function cameraModeLabel(mode: string): string {
  return (CAMERA_MODES as readonly string[]).includes(mode)
    ? t(`camera.${mode as (typeof CAMERA_MODES)[number]}`)
    : mode;
}

/**
 * Persistent naval command interface (HTML/SVG over the canvas). Shows actual simulation
 * values and, separately, the ordered ones; DOM writes happen only when a displayed value
 * changes. It never holds simulation truth: orders leave through `HudHost`.
 */
export class Hud implements Disposable {
  readonly element: HTMLElement;
  readonly log: CommsLog;
  readonly #bag = new DisposableBag();
  readonly #options: HudOptions;
  readonly #host: HudHost;
  readonly #uiRoot: HTMLElement;
  readonly #reports: ReportGenerator;
  readonly #onReport = (report: Report): void => this.log.add(report);
  readonly #track = new TrackRecorder();
  readonly #contactReports: ContactReport[] = [];
  readonly #compass: CompassInstrument;
  readonly #telegraph: TelegraphInstrument;
  readonly #depth: DepthGaugeInstrument;
  readonly #diveControls: DiveControlsBar;
  readonly #instruments: HTMLElement;
  readonly #combatAlerts: CombatNotificationBanner;
  readonly #contactStatus: NavalContactHud;
  readonly #strip: HTMLElement;
  readonly #stationLayer: HTMLElement;
  readonly #stationNav: StationNav;
  readonly #cameraControls: CameraControlsBar;
  readonly #context: HTMLElement;
  readonly #hints: ShortcutHintsBar;
  readonly #paused: HTMLElement;
  readonly #autopilotBar: HTMLElement;
  readonly #autopilotLamp: HTMLSpanElement;
  readonly #autopilotSummary: HTMLElement;
  readonly #autopilotLostTag: HTMLElement;
  readonly #statusHud: SubmarineStatusHud;
  readonly #timeToolbar: TimeToolbar;
  readonly #submarineIndicator: SubmarinePositionIndicator;
  readonly #panels = new Map<string, StationPanel>();
  readonly #panelContext: PanelContext;
  #logPanel: LogPanel | null = null;
  #activePanel: StationPanel | null = null;
  #helpOpen = false;
  #binocularButton: HTMLButtonElement | null = null;
  #zoomButton: HTMLButtonElement | null = null;

  #lastStation: StationId | null = null;
  #lastMode: HudMode | null = null;
  #gunOptical = false;
  #lastIllumination = '';
  #lastDiveState: DiveState | null = null;
  #lastDeckGunAvailabilityKey = '';
  #lastFreeRoam: boolean | null = null;
  #lastPaused: boolean | null = null;
  #lastSpeedOrder = Number.NaN;
  #lastHeadingOrder = Number.NaN;
  #lastRudderOrder = Number.NaN;
  #lastMagnification = -1;
  #lastBinoculars: boolean | null = null;
  #stripInsetPx = 0;
  #shockPhase = 0;
  #shockApplied = false;
  #lastElectricalFault = '';
  #lastInstrumentDisturbed = false;
  #lastAutopilotKey = '';

  constructor(container: HTMLElement, options: HudOptions) {
    this.#options = options;
    this.#host = options.host;
    this.#uiRoot = container;
    const zones = options.depthZones ?? DEFAULT_DEPTH_GAUGE_ZONES;
    this.#reports = new ReportGenerator(options.config);
    const signal = this.#bag.signal;
    const host = this.#host;
    const key = (action: InputAction): string => keyLabel(options.bindings, action);

    const root = document.createElement('div');
    root.className = 'hud';
    root.dataset['testid'] = 'hud';
    root.dataset['mode'] = 'full';
    root.append(sharedDefs());
    this.element = root;

    // --- Communications log (top left) ---
    this.log = new CommsLog(options.prefs, signal, { startTimeS: options.startTimeS });

    // --- Tactical combat & damage notifications (top center) ---
    this.#combatAlerts = new CombatNotificationBanner();

    // --- Contextual naval contact survival indicator (top right) ---
    this.#contactStatus = new NavalContactHud(signal, options.identificationRangeM);

    // --- Discrete convoy autopilot indicator (visible across exterior & interior views) ---
    const autopilotBar = document.createElement('div');
    autopilotBar.className = 'hud-autopilot hud-plate';
    autopilotBar.dataset['hud'] = 'convoy-autopilot';
    autopilotBar.setAttribute('role', 'status');
    autopilotBar.setAttribute('aria-label', t('hud.autopilot.aria'));
    autopilotBar.hidden = true;
    this.#autopilotLamp = lamp('ok');
    const apTitle = document.createElement('span');
    apTitle.className = 'hud-autopilot-title';
    apTitle.textContent = t('hud.autopilot.label');
    this.#autopilotLostTag = document.createElement('span');
    this.#autopilotLostTag.className = 'hud-autopilot-tag';
    this.#autopilotLostTag.textContent = t('hud.autopilot.lostTag');
    this.#autopilotLostTag.hidden = true;
    this.#autopilotSummary = document.createElement('span');
    this.#autopilotSummary.className = 'hud-autopilot-summary';
    const apCancel = document.createElement('button');
    apCancel.type = 'button';
    apCancel.className = 'hud-autopilot-cancel';
    apCancel.dataset['hud'] = 'convoy-autopilot-cancel';
    apCancel.textContent = t('hud.autopilot.cancel');
    setTip(apCancel, t('hud.autopilot.cancelTip'));
    apCancel.addEventListener('click', () => host.issue({ type: 'cancelConvoyAutopilot' }), {
      signal,
    });
    autopilotBar.append(
      this.#autopilotLamp,
      apTitle,
      this.#autopilotLostTag,
      this.#autopilotSummary,
      apCancel,
    );
    stopCameraPointerPropagation(autopilotBar, signal);
    this.#autopilotBar = autopilotBar;

    // --- Placards (top right) ---
    const placards = document.createElement('div');
    placards.className = 'hud-placards';
    this.#paused = document.createElement('span');
    this.#paused.className = 'placard placard-alert';
    this.#paused.dataset['hud'] = 'paused';
    this.#paused.textContent = t('hud.paused');
    this.#paused.hidden = true;
    const menu = mechButton(
      {
        label: t('hud.menu'),
        ariaLabel: t('hud.menuAria'),
        tip: t('hud.menuTip'),
        keyHint: key('togglePause'),
        onPress: () => host.requestMenu(),
      },
      signal,
    );
    menu.dataset['hud'] = 'pause-button';
    placards.append(this.#paused, menu);

    // --- Station layer (panels and optics) ---
    this.#stationLayer = document.createElement('div');
    this.#stationLayer.className = 'station-layer';
    this.#stationLayer.dataset['hud'] = 'station-layer';

    // --- Command strip ---
    const strip = document.createElement('footer');
    strip.className = 'command-strip';
    strip.setAttribute('aria-label', t('hud.commandStrip'));
    this.#strip = strip;

    const left = document.createElement('div');
    left.className = 'strip-left';

    this.#cameraControls = new CameraControlsBar({
      bindings: options.bindings,
      onCinematic: () => host.trigger('toggleHud'),
      onExitFreeRoam: () => host.trigger('toggleFreeRoam'),
      signal,
    });

    this.#context = document.createElement('div');
    this.#context.className = 'context-row';
    this.#context.dataset['hud'] = 'context';
    stopCameraPointerPropagation(this.#context, signal);

    this.#stationNav = new StationNav({
      bindings: options.bindings,
      onSelect: (id) => host.selectStation(id),
      signal,
    });

    this.#hints = new ShortcutHintsBar({
      prefs: options.prefs,
      signal,
      onVisibilityChange: () => this.#measureStrip(),
    });

    left.append(
      this.#cameraControls.element,
      this.#context,
      this.#stationNav.element,
      this.#hints.element,
    );

    // Instruments console (Type VII-C navigation panel: dials row + physical dive push-buttons)
    const instruments = document.createElement('section');
    instruments.className = 'strip-instruments';
    instruments.setAttribute('aria-label', t('hud.instruments'));
    this.#instruments = instruments;

    const dialsRow = document.createElement('div');
    dialsRow.className = 'instruments-row';

    this.#telegraph = new TelegraphInstrument(
      options.config,
      {
        onEngineOrder: (i) => {
          const order = ENGINE_ORDERS[i];
          if (order) host.trigger(order.action);
        },
        onOrderSpeed: (speedMps) => host.issue({ type: 'setSpeed', speedMps }),
      },
      signal,
    );
    this.#compass = new CompassInstrument(
      {
        onOrderHeading: (deg) => host.issue({ type: 'setHeading', headingDeg: deg }),
        onOrderRudder: (rudderDeg) => host.issue({ type: 'setRudder', rudderDeg }),
      },
      signal,
      options.config.steering.maxRudderDeg,
    );
    this.#depth = new DepthGaugeInstrument(
      options.config,
      zones,
      {
        onOrderDepth: (depthM) => host.issue({ type: 'setDepth', depthM }),
        onStep: (dir) => host.trigger(dir > 0 ? 'depthDown' : 'depthUp'),
      },
      signal,
    );
    dialsRow.append(this.#telegraph.element, this.#compass.element, this.#depth.element);

    this.#diveControls = new DiveControlsBar({
      config: options.config,
      bindings: options.bindings,
      onTrigger: (action) => host.trigger(action),
      signal,
    });

    instruments.append(dialsRow, this.#diveControls.element);
    stopCameraPointerPropagation(instruments, signal);

    // Right column: independent time compression toolbar + compact submarine operational status HUD
    const right = document.createElement('div');
    right.className = 'strip-right';

    this.#timeToolbar = new TimeToolbar({
      startTimeS: options.startTimeS,
      bindings: options.bindings,
      onTogglePause: () => host.toggleTacticalPause(),
      onStepTimeScale: (dir) => host.stepTimeScale(dir),
      signal,
    });

    this.#statusHud = new SubmarineStatusHud({
      config: options.config,
      zones,
      totalTorpedoes: options.totalTorpedoes,
      totalSternTorpedoes: options.totalSternTorpedoes,
      bindings: options.bindings,
      onTogglePeriscope: () => host.trigger('togglePeriscope'),
      onToggleTorpedoDoor: () => host.trigger('toggleTorpedoDoor'),
      signal,
    });

    right.append(this.#timeToolbar.element, this.#statusHud.element);
    strip.append(left, instruments, right);

    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'hud-restore';
    restore.dataset['hud'] = 'cinematic-exit';
    restore.setAttribute('aria-label', t('hud.restoreTip'));
    const restoreKey = key('toggleHud');
    setTip(restore, t('hud.restoreTip'), restoreKey || undefined);
    const restoreIcon = pictogram('cinematic');
    restoreIcon.classList.add('hud-action-icon');
    const restoreLabel = document.createElement('span');
    restoreLabel.textContent = t('hud.exitCinematic');
    restore.append(restoreIcon, restoreLabel);
    if (restoreKey) {
      const kbd = document.createElement('kbd');
      kbd.className = 'hud-kbd';
      kbd.textContent = restoreKey;
      restore.append(kbd);
    }
    restore.addEventListener('click', () => host.trigger('toggleHud'), { signal });
    stopCameraPointerPropagation(restore, signal);
    const orientation = document.createElement('div');
    orientation.className = 'orientation-hint paper';
    orientation.textContent = t('hud.orientation');

    this.#submarineIndicator = new SubmarinePositionIndicator({
      prefs: options.prefs,
      viewport: root,
      signal,
    });

    root.append(
      this.#submarineIndicator.element,
      this.#stationLayer,
      this.log.element,
      this.#combatAlerts.element,
      this.#contactStatus.element,
      this.#autopilotBar,
      placards,
      strip,
      restore,
      orientation,
    );

    this.#panelContext = {
      config: options.config,
      signal,
      trigger: (a) => host.trigger(a),
      log: this.log,
      scenarioTitle: options.scenarioTitle,
      startTimeS: options.startTimeS,
      scenarioSummary: options.scenarioSummary,
      ...(options.missionOrders ? { missionOrders: options.missionOrders } : {}),
      initialBow: options.totalTorpedoes,
      initialStern: options.totalSternTorpedoes,
      controls: options.controls,
      onClose: () => (this.#helpOpen ? this.toggleHelp() : host.closeStation()),
    };

    // UI sounds and focus: buttons click, then the keyboard goes back to the game.
    root.addEventListener(
      'click',
      (event) => {
        if ((event.target as Element).closest?.('button')) host.playUi?.('click');
      },
      { signal },
    );
    root.addEventListener(
      'pointerup',
      (event) => {
        const target = event.target as Element;
        if (target.closest?.('input, textarea, .chart-note-input')) return;
        queueMicrotask(() => {
          const active = document.activeElement;
          if (
            active &&
            active !== document.body &&
            root.contains(active) &&
            !active.matches('input, textarea')
          )
            host.focusGame();
        });
      },
      { signal },
    );

    // Strip height drives the station layer and optics placement.
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.#measureStrip());
      observer.observe(strip);
      this.#bag.add(() => observer.disconnect());
    }

    container.append(root);
    this.#bag.add(() => {
      root.remove();
      delete container.dataset['illumination'];
      container.removeAttribute('data-gun-optical');
      container.style.removeProperty('--strip-h');
    });
    this.#hints.setHints(options.helmHints);
  }

  /** Whether a full-screen panel or help is open (Esc closes it before opening the menu). */
  get overlayOpen(): boolean {
    return (
      this.#helpOpen ||
      (this.#activePanel !== null &&
        !(this.#activePanel instanceof OpticsOverlay) &&
        !(this.#activePanel instanceof DeckGunPanel) &&
        !(this.#activePanel instanceof FlakPanel))
    );
  }

  get helpOpen(): boolean {
    return this.#helpOpen;
  }

  /** Measured bottom command-strip height in CSS px (0 when HUD is hidden). */
  get stripInsetPx(): number {
    return this.#stripInsetPx;
  }

  toggleHelp(): void {
    this.#helpOpen = !this.#helpOpen;
    this.#lastStation = null; // re-mount panels on next update
  }

  /** Active tab of the captain's log ('orders' by default before the panel is created). */
  get logTab(): 'orders' | 'journal' | 'summary' | 'radio' {
    return this.#logPanel?.tab ?? 'orders';
  }

  /** Opens a tab of the captain's log (F8 orders, K journal). */
  openLogTab(tab: 'orders' | 'journal'): void {
    this.#ensureLog().setTab(tab);
  }

  toggleCommsHistory(): void {
    this.log.toggleExpanded();
  }

  update(
    snapshot: SimulationSnapshot,
    view: HudView,
    mode: HudMode,
    illumination: PanelIllumination | 'emergency',
  ): void {
    const sub = snapshot.submarine;
    this.#reports.observe(snapshot, this.#onReport);
    this.#combatAlerts.update(snapshot);
    this.#track.record(sub.positionM.x, sub.positionM.z);
    this.#ensureLog().track(snapshot);

    if (illumination !== this.#lastIllumination) {
      this.#lastIllumination = illumination;
      this.#uiRoot.dataset['illumination'] = illumination;
    }

    const isFreeRoam = view.cameraMode === 'freeRoam';
    const effectiveMode: HudMode = mode === 'hidden' ? 'hidden' : isFreeRoam ? 'minimal' : mode;
    if (view.station !== this.#lastStation) this.#applyStation(view.station);
    const gunOptical =
      this.#activePanel instanceof FlakPanel ||
      (this.#activePanel instanceof DeckGunPanel && view.deckGunOptical === true);
    if (effectiveMode !== this.#lastMode || gunOptical !== this.#gunOptical) {
      this.#gunOptical = gunOptical;
      this.#uiRoot.toggleAttribute('data-gun-optical', gunOptical);
      this.#lastMode = effectiveMode;
      this.element.dataset['mode'] = effectiveMode;
      this.#measureStrip();
    }

    // Instruments (continuous physical values drive damped needles; quantized values drive text)
    const frameDtS = view.frameDtS ?? 0;
    const heading = headingDisplayUnits(sub.headingDeg);
    const headingOrder = headingDisplayUnits(sub.targetHeadingDeg);
    this.#compass.update(
      heading,
      headingOrder,
      formatHeading,
      sub.headingDeg,
      sub.targetHeadingDeg,
      frameDtS,
    );
    // Rudder: the simulated blade angle, and what the helmsman (or autopilot) is ordering.
    const rawRudderActual = sub.steering?.rudderAngleDeg ?? 0;
    const rawRudderOrder = sub.steering?.rudderOrderDeg ?? 0;
    const rudderOrderUnits = rudderDisplayUnits(rawRudderOrder);
    this.#compass.updateRudder(
      rudderDisplayUnits(rawRudderActual),
      rudderOrderUnits,
      this.#options.config.steering.maxRudderDeg,
      rawRudderActual,
      rawRudderOrder,
      frameDtS,
    );
    const speed = speedDisplayUnits(sub.speedMps);
    const speedOrder = speedDisplayUnits(sub.targetSpeedMps);
    this.#telegraph.update(speed, speedOrder, sub, formatSpeed, frameDtS);
    const depth = depthDisplayUnits(sub.depthM);
    // Keel depth: a boat surfaced at trim reads its draught, which satisfies a surface order.
    const rawDepthOrderM =
      sub.targetDepthM === 0 && snapshot.diveState === 'surfaced' ? sub.depthM : sub.targetDepthM;
    const depthOrder =
      sub.targetDepthM === 0 && snapshot.diveState === 'surfaced'
        ? depth
        : depthDisplayUnits(sub.targetDepthM);
    this.#depth.update(depth, depthOrder, formatDepth, sub.depthM, rawDepthOrderM, frameDtS);
    this.#diveControls.update(snapshot);

    // Contextual mechanical instrument shock, temporary needle/dial disturbance & electrical flicker.
    const motionScale = this.#options.prefs.value.reducedCameraMotion ? 0.25 : 1;
    const simVib = sub.blastDynamics?.structuralVibration ?? 0;
    const isInteriorStation =
      view.station !== 'external' &&
      view.station !== 'bridge' &&
      view.station !== 'deckGun' &&
      view.station !== 'flak';
    const rawShock = Math.min(1, Math.max(view.impactShock ?? 0, simVib * 0.92));
    const shock = !snapshot.paused ? rawShock * motionScale * (isInteriorStation ? 1.12 : 0.72) : 0;
    if (shock > 0.015) {
      this.#shockPhase += Math.max(0.016, frameDtS) * 48;
      const sx = (Math.sin(this.#shockPhase) * 3.1 * shock).toFixed(2);
      const sy = (Math.cos(this.#shockPhase * 1.37) * 2.4 * shock).toFixed(2);
      const sr = (Math.sin(this.#shockPhase * 0.91 + 0.5) * 0.62 * shock).toFixed(2);
      this.#instruments.style.transform = `translate(${sx}px, ${sy}px) rotate(${sr}deg)`;
      this.#shockApplied = true;
    } else if (this.#shockApplied) {
      this.#instruments.style.transform = '';
      this.#shockApplied = false;
    }
    const elecStatus = sub.damage?.subsystems?.electricalSystems.status ?? 'operational';
    const transientFlicker = (sub.damage?.instrumentFlickerS ?? 0) > 0.05;
    const elecFlag =
      elecStatus === 'inoperative'
        ? 'offline'
        : elecStatus === 'critical' || transientFlicker
          ? 'critical'
          : '';
    if (elecFlag !== this.#lastElectricalFault) {
      this.#lastElectricalFault = elecFlag;
      if (elecFlag) {
        this.#instruments.dataset['electricalFault'] = elecFlag;
        this.#stationLayer.dataset['electricalFault'] = elecFlag;
      } else {
        delete this.#instruments.dataset['electricalFault'];
        delete this.#stationLayer.dataset['electricalFault'];
      }
    }
    const disturbed =
      !snapshot.paused && (transientFlicker || elecStatus === 'inoperative' || simVib > 0.35);
    if (disturbed !== this.#lastInstrumentDisturbed) {
      this.#lastInstrumentDisturbed = disturbed;
      if (disturbed) this.#instruments.dataset['instrumentDisturbed'] = 'true';
      else delete this.#instruments.dataset['instrumentDisturbed'];
    }
    if (Number.isFinite(this.#lastSpeedOrder) && speedOrder !== this.#lastSpeedOrder)
      this.#host.playUi?.('lever');
    if (Number.isFinite(this.#lastHeadingOrder) && headingOrder !== this.#lastHeadingOrder)
      this.#host.playUi?.('rotary');
    if (
      sub.steering?.mode === 'manual' &&
      Number.isFinite(this.#lastRudderOrder) &&
      rudderOrderUnits !== this.#lastRudderOrder
    )
      this.#host.playUi?.('rotary');
    this.#lastSpeedOrder = speedOrder;
    this.#lastHeadingOrder = headingOrder;
    this.#lastRudderOrder = rudderOrderUnits;

    const deckGunAvailKey = `${snapshot.diveState}:${sub.targetDepthM > 0}:${sub.deckGun?.state === 'DESTROYED'}:${sub.flak?.state === 'DESTROYED'}`;
    if (
      snapshot.diveState !== this.#lastDiveState ||
      deckGunAvailKey !== this.#lastDeckGunAvailabilityKey
    ) {
      this.#lastDiveState = snapshot.diveState;
      this.#lastDeckGunAvailabilityKey = deckGunAvailKey;
      this.#stationNav.syncAvailability(snapshot);
    }

    this.#statusHud.update(snapshot);
    this.#updateAutopilotBar(snapshot, effectiveMode, view.station);

    const cameraModeText = cameraModeLabel(view.cameraMode);
    if (this.#cameraControls.update(view.cameraMode, cameraModeText, view.freeRoamSpeedMps)) {
      this.#measureStrip();
    }
    if (isFreeRoam !== this.#lastFreeRoam) {
      this.#lastFreeRoam = isFreeRoam;
      this.#hints.setHints(isFreeRoam ? this.#options.freeRoamHints : this.#options.helmHints);
    }

    if (snapshot.paused !== this.#lastPaused) {
      this.#lastPaused = snapshot.paused;
      this.#paused.hidden = !snapshot.paused;
      this.element.classList.toggle('is-paused', snapshot.paused);
    }
    this.#timeToolbar.update(snapshot.paused, view.timeScale, snapshot.timeS);
    if (
      view.magnification !== this.#lastMagnification ||
      view.binoculars !== this.#lastBinoculars
    ) {
      this.#lastMagnification = view.magnification;
      this.#lastBinoculars = view.binoculars;
      if (this.#binocularButton) setPressed(this.#binocularButton, view.binoculars);
      if (this.#zoomButton)
        setText(
          this.#zoomButton.firstElementChild!,
          t('hud.ctx.zoomLevel', { mag: view.magnification }),
        );
    }

    this.#activePanel?.update(snapshot, view);
    this.#contactStatus.update(snapshot, view, this.overlayOpen || effectiveMode === 'hidden');

    if (view.submarineProjection) {
      this.#submarineIndicator.update(
        view.submarineProjection,
        isIndicatorCameraCompatible(
          view.cameraMode,
          view.station,
          effectiveMode === 'hidden',
          this.#helpOpen,
          Boolean(view.cinematic),
        ),
        this.#stripInsetPx,
        view.frameDtS ?? 0,
      );
    }
  }

  /** Time-compression buttons reflect the available range. */
  setTimeScaleLimits(canSlower: boolean, canFaster: boolean): void {
    this.#timeToolbar.setLimits(canSlower, canFaster);
  }

  /** Writes a report into the communications log (session-level events). */
  report(
    source: string,
    message: string,
    timeS: number,
    category: Report['category'] = 'report',
  ): void {
    this.log.add({ timeS, source, message, category });
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #measureStrip(): void {
    const h = this.#strip.offsetHeight;
    const visible = this.element.dataset['mode'] !== 'hidden';
    const insetPx = visible && h > 0 ? h + 12 : 0;
    this.#stripInsetPx = insetPx;
    this.#uiRoot.style.setProperty('--strip-h', `${insetPx}px`);
    this.#host.onStripInsetChange?.(insetPx);
  }

  #ensureLog(): LogPanel {
    this.#logPanel ??= new LogPanel(this.#panelContext);
    return this.#logPanel;
  }

  /** Pencils a radio contact report onto the chart (kept for the session). */
  addContactReport(report: ContactReport): void {
    this.#contactReports.push(report);
  }

  #updateAutopilotBar(snapshot: SimulationSnapshot, mode: HudMode, station: StationId): void {
    const auto = snapshot.submarine.convoyAutopilot;
    const show =
      auto?.status === 'active' && mode !== 'hidden' && station !== 'chart' && !this.#helpOpen;
    if (!show || !auto) {
      if (this.#lastAutopilotKey !== '') {
        this.#lastAutopilotKey = '';
        this.#autopilotBar.hidden = true;
      }
      return;
    }
    const distText = formatNauticalMiles(auto.remainingDistanceM);
    const etaText = auto.etaS === null ? '—' : formatClock(auto.etaS);
    const isEstimate = auto.contactStatus === 'lost' || auto.contactStatus === 'radio';
    const key = `${auto.targetName}|${distText}|${etaText}|${auto.contactStatus ?? ''}`;
    if (key === this.#lastAutopilotKey) return;
    this.#lastAutopilotKey = key;
    this.#autopilotBar.hidden = false;
    this.#autopilotBar.dataset['contactStatus'] = auto.contactStatus ?? 'detected';
    setLamp(this.#autopilotLamp, isEstimate ? 'warn' : 'ok');
    this.#autopilotLostTag.hidden = !isEstimate;
    setText(
      this.#autopilotSummary,
      t('hud.autopilot.summary', {
        name: auto.targetName,
        distance: distText,
        eta: etaText,
      }),
    );
  }

  #panelFor(id: StationId): StationPanel | null {
    if (this.#helpOpen) {
      let help = this.#panels.get('help');
      if (!help) {
        help = new HelpPanel(this.#panelContext);
        this.#panels.set('help', help);
      }
      return help;
    }
    const key = id === 'bridge' || id === 'periscope' ? 'optics' : id === 'damage' ? 'crew' : id;
    let panel = this.#panels.get(key) ?? null;
    if (panel) return panel;
    const ctx = this.#panelContext;
    switch (id) {
      case 'bridge':
      case 'periscope':
        panel = new OpticsOverlay(ctx);
        break;
      case 'flak':
        panel = new FlakPanel(
          ctx,
          (held) => this.#host.setFlakTrigger?.(held),
          () => this.#host.cycleGunZoom?.(),
          keyLabel(this.#options.bindings, 'fireDeckGun'),
          () =>
            this.#options.prefs.value.showHints &&
            this.#options.prefs.value.navalAimAssist !== 'simulation',
        );
        break;
      case 'deckGun':
        panel = new DeckGunPanel(ctx, {
          onFire: () => this.#host.issue({ type: 'fireDeckGun' }),
          onToggleOptics: () => this.#host.toggleDeckGunOptics?.(),
          onStepZoom: () => this.#host.stepDeckGunOpticalZoom?.(),
          opticalHint: t('deckGun.opticalHint', {
            fire: keyLabel(this.#options.bindings, 'fireDeckGun'),
            zoom: keyLabel(this.#options.bindings, 'opticZoom'),
            exit: keyLabel(this.#options.bindings, 'togglePause'),
          }),
          showHints: () => this.#options.prefs.value.showHints,
        });
        break;
      case 'chart':
        panel = new ChartStation(
          ctx,
          this.#track,
          (c) => this.#host.issue(c),
          this.#contactReports,
        );
        break;
      case 'hydrophone':
        panel = new HydrophonePanel(ctx);
        break;
      case 'weapons':
        panel = new WeaponsPanel(ctx);
        break;
      case 'crew':
      case 'damage':
        panel = new CompartmentPanel(ctx);
        break;
      case 'log':
        panel = this.#ensureLog();
        break;
      default:
        return null;
    }
    this.#panels.set(key, panel);
    return panel;
  }

  #applyStation(id: StationId): void {
    const changed = this.#lastStation !== null && this.#lastStation !== id;
    this.#lastStation = id;
    this.#stationNav.setActive(id);
    const panel = this.#panelFor(id);
    if (panel instanceof CompartmentPanel) panel.setTab(id === 'crew' ? 'crew' : 'damage');
    if (panel !== this.#activePanel) {
      this.#activePanel?.element.remove();
      this.#activePanel = panel;
      if (panel) this.#stationLayer.append(panel.element);
    }
    this.element.dataset['station'] = id;
    this.#buildContext(id);
    if (changed) this.#host.playUi?.('relay');
  }

  #buildContext(id: StationId): void {
    this.#binocularButton = null;
    this.#zoomButton = null;
    if (id === 'external') {
      // Free Roam camera controls live in the dedicated CameraControlsBar component.
      this.#context.hidden = true;
      this.#context.replaceChildren();
      this.#lastMagnification = -1;
      return;
    }
    this.#context.hidden = false;
    const signal = this.#bag.signal;
    const host = this.#host;
    const key = (action: InputAction): string => keyLabel(this.#options.bindings, action);
    const button = (
      label: MessageKey,
      tip: MessageKey,
      onPress: () => void,
      action?: InputAction,
      toggle = false,
    ): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-action-btn';
      const keyHint = action ? key(action) : '';
      const text = document.createElement('span');
      text.className = 'hud-action-label';
      text.textContent = t(label);
      btn.append(text);
      if (keyHint) {
        const kbd = document.createElement('kbd');
        kbd.className = 'hud-kbd';
        kbd.textContent = keyHint;
        btn.append(kbd);
      }
      setTip(btn, t(tip), keyHint || undefined);
      if (toggle) btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', onPress, { signal });
      return btn;
    };
    const title = document.createElement('span');
    title.className = 'context-title';
    title.textContent = this.#helpOpen ? t('help.short') : STATIONS[id].label;
    const items: HTMLElement[] = [title];
    if (id === 'command') {
      items.push(
        button(
          'hud.ctx.cycleCamera',
          'hud.ctx.cycleCameraTip',
          () => host.trigger('cycleCamera'),
          'cycleCamera',
        ),
        button(
          'hud.ctx.nightLights',
          'hud.ctx.nightLightsTip',
          () => host.trigger('toggleIllumination'),
          'toggleIllumination',
        ),
        button(
          'hud.ctx.hideHud',
          'hud.ctx.hideHudTip',
          () => host.trigger('toggleHud'),
          'toggleHud',
        ),
      );
    } else if (id === 'bridge' || id === 'periscope') {
      if (id === 'bridge') {
        this.#binocularButton = button(
          'hud.ctx.binoculars',
          'hud.ctx.binocularsTip',
          () => host.trigger('binoculars'),
          'binoculars',
          true,
        );
        items.push(this.#binocularButton);
      } else {
        this.#zoomButton = button(
          'hud.ctx.zoom',
          'hud.ctx.zoomTip',
          () => host.trigger('opticZoom'),
          'opticZoom',
        );
        items.push(this.#zoomButton);
      }
      items.push(
        button('hud.ctx.ahead', 'hud.ctx.aheadTip', () => host.setOpticBearing(0)),
        button('hud.ctx.beam', 'hud.ctx.beamTip', () => host.setOpticBearing(90)),
        button('hud.ctx.astern', 'hud.ctx.asternTip', () => host.setOpticBearing(180)),
      );
      const train = document.createElement('span');
      train.className = 'context-note';
      train.textContent = t('hud.ctx.trainHint', {
        left: key('trainLeft'),
        right: key('trainRight'),
      });
      items.push(train);
    } else if (id === 'deckGun') {
      items.push(
        button(
          'deckGun.optics',
          'deckGun.opticsTip',
          () => host.toggleDeckGunOptics?.(),
          'opticZoom',
        ),
        button('common.close', 'common.returnToCommand', () => host.closeStation(), 'togglePause'),
      );
      const hint = document.createElement('span');
      hint.className = 'context-note';
      hint.textContent = t('deckGun.ctxHint', { fire: key('fireDeckGun') });
      items.push(hint);
    } else {
      items.push(
        button('common.close', 'common.returnToCommand', () => host.closeStation(), 'togglePause'),
      );
    }
    this.#context.replaceChildren(...items);
    this.#lastMagnification = -1;
  }
}
