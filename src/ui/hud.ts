import type { InputAction } from '../core/input/actions.ts';
import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import { isTorpedoDepthExceeded } from '../simulation/torpedoes.ts';
import type {
  Command,
  DiveState,
  SimulationSnapshot,
  TorpedoDoorState,
} from '../simulation/types.ts';
import { ChartStation, TrackRecorder } from './chartStation.ts';
import { CommsLog } from './commsLog.ts';
import {
  formatClock,
  lamp,
  mechButton,
  pictogram,
  setDisabled,
  setLamp,
  setPressed,
  setTip,
  sharedDefs,
  type LampState,
} from './components.ts';
import { setText } from './dom.ts';
import {
  depthDisplayUnits,
  formatDepth,
  formatDiveState,
  formatHeading,
  formatPeriscopeStatus,
  formatSpeed,
  formatSternTorpedoCount,
  formatTorpedoCount,
  formatTorpedoDepthLimitMessage,
  formatTorpedoDoorState,
  getPeriscopeStatus,
  headingDisplayUnits,
  speedDisplayUnits,
  type PeriscopeStatus,
} from './format.ts';
import { ENGINE_ORDERS } from './helmController.ts';
import {
  CompassInstrument,
  DEFAULT_DEPTH_GAUGE_ZONES,
  DepthGaugeInstrument,
  TelegraphInstrument,
  type DepthGaugeZones,
} from './instruments.ts';
import { ReportGenerator, type Report } from './reports.ts';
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
import {
  atPeriscopeDepth,
  STATION_IDS,
  STATIONS,
  stationAvailability,
  type StationId,
} from './stations.ts';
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
  focusGame(): void;
  playUi?(kind: UiSoundKind): void;
}

export interface HudOptions {
  readonly scenarioTitle: string;
  readonly scenarioSummary: string;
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

export const CAMERA_MODE_LABELS: Readonly<Record<string, string>> = {
  orbit: 'External · orbit',
  chase: 'External · chase',
  freeRoam: 'Free Roam',
  bridge: 'Bridge watch',
  periscope: 'Attack periscope',
};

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
  readonly #config: SubmarineConfig;
  readonly #zones: DepthGaugeZones;
  readonly #reports: ReportGenerator;
  readonly #onReport = (report: Report): void => this.log.add(report);
  readonly #track = new TrackRecorder();
  readonly #compass: CompassInstrument;
  readonly #telegraph: TelegraphInstrument;
  readonly #depth: DepthGaugeInstrument;
  readonly #strip: HTMLElement;
  readonly #stationLayer: HTMLElement;
  readonly #stationButtons = new Map<StationId, HTMLButtonElement>();
  readonly #context: HTMLElement;
  readonly #hints: HTMLElement;
  readonly #diveState: HTMLElement;
  readonly #camera: HTMLElement;
  readonly #paused: HTMLElement;
  readonly #periscope: HTMLButtonElement;
  readonly #torpedoDoor: HTMLButtonElement;
  readonly #torpedoes: HTMLElement;
  readonly #sternTorpedo: HTMLElement;
  readonly #status: Record<
    'propulsion' | 'ballast' | 'trim' | 'sounding' | 'hull' | 'depth',
    { output: HTMLOutputElement; lamp: HTMLSpanElement }
  >;
  readonly #pauseButton: HTMLButtonElement;
  readonly #timeScale: HTMLOutputElement;
  readonly #clock: HTMLOutputElement;
  readonly #slower: HTMLButtonElement;
  readonly #faster: HTMLButtonElement;
  readonly #panels = new Map<string, StationPanel>();
  readonly #panelContext: PanelContext;
  #logPanel: LogPanel | null = null;
  #activePanel: StationPanel | null = null;
  #helpOpen = false;
  #binocularButton: HTMLButtonElement | null = null;
  #zoomButton: HTMLButtonElement | null = null;

  #lastStation: StationId | null = null;
  #lastMode: HudMode | null = null;
  #lastIllumination = '';
  #lastDiveState: DiveState | null = null;
  #lastAtPeriscopeDepth = false;
  #lastPeriscopeStatus: PeriscopeStatus | null = null;
  #lastTorpedoDoor: TorpedoDoorState | null = null;
  #lastTorpedoDepthLocked: boolean | null = null;
  #lastTorpedoes = -1;
  #lastSternTorpedoes = -1;
  #lastCameraLabel = '';
  #lastFreeRoam: boolean | null = null;
  #lastPaused: boolean | null = null;
  #lastStatusKey = '';
  #lastClock = -1;
  #lastTimeScale = -1;
  #lastSpeedOrder = Number.NaN;
  #lastHeadingOrder = Number.NaN;
  #lastMagnification = -1;
  #lastBinoculars: boolean | null = null;

  constructor(container: HTMLElement, options: HudOptions) {
    this.#options = options;
    this.#host = options.host;
    this.#uiRoot = container;
    this.#config = options.config;
    this.#zones = options.depthZones ?? DEFAULT_DEPTH_GAUGE_ZONES;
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
    this.log = new CommsLog(options.prefs, signal);

    // --- Placards (top right) ---
    const placards = document.createElement('div');
    placards.className = 'hud-placards';
    this.#diveState = document.createElement('span');
    this.#diveState.className = 'placard';
    this.#diveState.dataset['hud'] = 'dive-state';
    this.#diveState.setAttribute('role', 'status');
    this.#diveState.setAttribute('aria-live', 'polite');
    this.#camera = document.createElement('span');
    this.#camera.className = 'placard placard-muted';
    this.#camera.dataset['hud'] = 'camera';
    this.#paused = document.createElement('span');
    this.#paused.className = 'placard placard-alert';
    this.#paused.dataset['hud'] = 'paused';
    this.#paused.textContent = 'Paused';
    this.#paused.hidden = true;
    const help = mechButton(
      {
        label: '?',
        ariaLabel: 'Controls reference',
        tip: 'Controls reference',
        keyHint: key('help'),
        onPress: () => this.toggleHelp(),
      },
      signal,
    );
    const menu = mechButton(
      {
        label: 'Menu',
        ariaLabel: 'Pause and show menu',
        tip: 'Pause menu and settings',
        keyHint: key('togglePause'),
        onPress: () => host.requestMenu(),
      },
      signal,
    );
    menu.dataset['hud'] = 'pause-button';
    placards.append(this.#diveState, this.#camera, this.#paused, help, menu);

    // --- Station layer (panels and optics) ---
    this.#stationLayer = document.createElement('div');
    this.#stationLayer.className = 'station-layer';
    this.#stationLayer.dataset['hud'] = 'station-layer';

    // --- Command strip ---
    const strip = document.createElement('footer');
    strip.className = 'command-strip';
    strip.setAttribute('aria-label', 'Command strip');
    this.#strip = strip;

    const left = document.createElement('div');
    left.className = 'strip-left';
    left.dataset['collapsed'] = 'true';
    this.#context = document.createElement('div');
    this.#context.className = 'context-row';
    this.#context.dataset['hud'] = 'context';
    const selector = document.createElement('nav');
    selector.className = 'station-selector';
    selector.setAttribute('aria-label', 'Stations');
    for (const id of STATION_IDS) {
      const info = STATIONS[id];
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mech station-button';
      button.dataset['station'] = id;
      button.setAttribute('aria-label', info.label);
      const keyText = info.action ? key(info.action) : '';
      setTip(button, info.tooltip, keyText || undefined);
      const mark = document.createElement('span');
      mark.className = 'station-mark';
      mark.textContent = info.mark;
      button.append(pictogram(id), mark);
      if (keyText) {
        const k = document.createElement('span');
        k.className = 'station-key';
        k.textContent = keyText;
        button.append(k);
      }
      button.addEventListener('click', () => host.selectStation(id), { signal });
      selector.append(button);
      this.#stationButtons.set(id, button);
    }
    const collapse = mechButton(
      {
        label: '☰',
        ariaLabel: 'Show all stations',
        tip: 'Show or hide the station buttons',
        className: 'strip-collapse',
        toggle: true,
        onPress: () => {
          const collapsed = left.dataset['collapsed'] !== 'true';
          left.dataset['collapsed'] = String(collapsed);
          setPressed(collapse, !collapsed);
        },
      },
      signal,
    );
    this.#hints = document.createElement('div');
    this.#hints.className = 'hud-hints';
    this.#hints.dataset['hud'] = 'hints';
    const selectorRow = document.createElement('div');
    selectorRow.style.display = 'flex';
    selectorRow.style.gap = '0.3rem';
    selectorRow.style.alignItems = 'end';
    selectorRow.append(collapse, selector);
    left.append(this.#context, selectorRow, this.#hints);

    // Instruments
    const instruments = document.createElement('section');
    instruments.className = 'strip-instruments';
    instruments.setAttribute('aria-label', 'Instruments');
    this.#telegraph = new TelegraphInstrument(
      options.config,
      { onEngineOrder: (i) => host.trigger(ENGINE_ORDERS[i]!.action) },
      signal,
    );
    this.#compass = new CompassInstrument(
      { onOrderHeading: (deg) => host.issue({ type: 'setHeading', headingDeg: deg }) },
      signal,
    );
    const presets = document.createElement('div');
    presets.className = 'instrument-presets';
    const preset = (
      label: string,
      action: InputAction,
      tip: string,
      cls?: string,
    ): HTMLButtonElement =>
      mechButton(
        {
          label,
          tip,
          keyHint: key(action),
          onPress: () => host.trigger(action),
          ...(cls ? { className: cls } : {}),
        },
        signal,
      );
    presets.append(
      preset('Surf', 'orderSurface', 'Surface'),
      preset('Peri', 'orderPeriscopeDepth', 'Periscope depth'),
      preset('Hold', 'orderHoldDepth', 'Hold the current depth'),
      preset('Dive', 'orderDive', 'Dive (ordinary)'),
      preset('Alarm', 'crashDive', 'Alarm (crash) dive', 'mech-guarded'),
    );
    for (const b of presets.querySelectorAll('kbd')) b.remove();
    this.#depth = new DepthGaugeInstrument(
      options.config,
      this.#zones,
      {
        onOrderDepth: (depthM) => host.issue({ type: 'setDepth', depthM }),
        onStep: (dir) => host.trigger(dir > 0 ? 'depthDown' : 'depthUp'),
      },
      presets,
      signal,
    );
    instruments.append(this.#telegraph.element, this.#compass.element, this.#depth.element);

    // Right block: status, boat, time
    const right = document.createElement('div');
    right.className = 'strip-right';
    const status = document.createElement('div');
    status.className = 'status-block';
    status.setAttribute('aria-label', 'Boat status');
    const statusRow = (
      label: string,
      tip: string,
    ): { output: HTMLOutputElement; lamp: HTMLSpanElement } => {
      const r = document.createElement('div');
      r.className = 'status-row';
      setTip(r, tip);
      const l = lamp();
      const output = document.createElement('output');
      r.append(l, label, output);
      status.append(r);
      return { output, lamp: l };
    };
    this.#status = {
      propulsion: statusRow(
        'Drive',
        'Diesels surfaced, electric motors submerged (simulation speed limits)',
      ),
      ballast: statusRow('Ballast', 'Main ballast flooded'),
      trim: statusRow('Trim', 'Hull trim angle (+ bow down)'),
      sounding: statusRow('Seabed / UKC', 'Water depth beneath boat and under-keel clearance'),
      hull: statusRow('Hull', 'Pressure hull structural integrity'),
      depth: statusRow('Hull stress', 'Hydrostatic pressure load and structural stress warning'),
    };
    this.#status.sounding.output.dataset['hud'] = 'seabed-sounding';
    this.#status.hull.output.dataset['hud'] = 'hull-integrity';
    this.#status.depth.output.dataset['hud'] = 'hull-stress';

    const boat = document.createElement('div');
    boat.className = 'boat-block';
    this.#periscope = document.createElement('button');
    this.#periscope.type = 'button';
    this.#periscope.className = 'mech';
    this.#periscope.dataset['hud'] = 'periscope';
    this.#periscope.setAttribute('aria-pressed', 'false');
    this.#periscope.setAttribute('aria-label', 'Toggle periscope');
    setTip(this.#periscope, 'Raise or lower the attack periscope', key('togglePeriscope'));
    this.#periscope.addEventListener('click', () => host.trigger('togglePeriscope'), { signal });
    this.#torpedoDoor = document.createElement('button');
    this.#torpedoDoor.type = 'button';
    this.#torpedoDoor.className = 'mech';
    this.#torpedoDoor.dataset['hud'] = 'torpedo-door';
    this.#torpedoDoor.setAttribute('aria-pressed', 'false');
    this.#torpedoDoor.setAttribute('aria-label', 'Toggle outer torpedo doors');
    setTip(this.#torpedoDoor, 'Open or close the outer torpedo doors', key('toggleTorpedoDoor'));
    this.#torpedoDoor.addEventListener('click', () => host.trigger('toggleTorpedoDoor'), {
      signal,
    });
    this.#torpedoes = document.createElement('span');
    this.#torpedoes.className = 'count';
    this.#torpedoes.dataset['hud'] = 'torpedoes';
    this.#sternTorpedo = document.createElement('span');
    this.#sternTorpedo.className = 'count';
    this.#sternTorpedo.dataset['hud'] = 'stern-torpedo';
    boat.append(this.#periscope, this.#torpedoDoor, this.#torpedoes, this.#sternTorpedo);

    const time = document.createElement('div');
    time.className = 'time-block';
    time.setAttribute('aria-label', 'Time controls');
    this.#pauseButton = mechButton(
      {
        label: '❚❚',
        ariaLabel: 'Pause or resume',
        tip: 'Pause / resume the simulation',
        keyHint: key('tacticalPause'),
        toggle: true,
        onPress: () => host.toggleTacticalPause(),
      },
      signal,
    );
    this.#slower = mechButton(
      {
        label: '−',
        ariaLabel: 'Slower time compression',
        tip: 'Decrease time compression',
        keyHint: key('timeSlower'),
        onPress: () => host.stepTimeScale(-1),
      },
      signal,
    );
    this.#faster = mechButton(
      {
        label: '+',
        ariaLabel: 'Faster time compression',
        tip: 'Increase time compression',
        keyHint: key('timeFaster'),
        onPress: () => host.stepTimeScale(1),
      },
      signal,
    );
    for (const b of [this.#pauseButton, this.#slower, this.#faster])
      b.querySelector('kbd')?.remove();
    this.#timeScale = document.createElement('output');
    this.#timeScale.setAttribute('aria-label', 'Time compression');
    this.#clock = document.createElement('output');
    this.#clock.className = 'clock';
    this.#clock.setAttribute('aria-label', 'Elapsed simulated time');
    setTip(this.#clock, 'Elapsed patrol time (the calendar date is not simulated)');
    time.append(this.#pauseButton, this.#slower, this.#timeScale, this.#faster, this.#clock);

    right.append(status, boat, time);
    strip.append(left, instruments, right);

    const restore = mechButton(
      {
        label: 'Interface',
        keyHint: key('toggleHud'),
        tip: 'Show the interface again',
        className: 'hud-restore',
        onPress: () => host.trigger('toggleHud'),
      },
      signal,
    );
    const orientation = document.createElement('div');
    orientation.className = 'orientation-hint paper';
    orientation.textContent = 'Turn the device to landscape for the full command strip.';

    root.append(this.#stationLayer, this.log.element, placards, strip, restore, orientation);

    this.#panelContext = {
      config: options.config,
      signal,
      trigger: (a) => host.trigger(a),
      log: this.log,
      scenarioTitle: options.scenarioTitle,
      scenarioSummary: options.scenarioSummary,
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
      container.style.removeProperty('--strip-h');
    });
    this.#renderHints(options.helmHints);
  }

  /** Whether a full-screen panel or help is open (Esc closes it before opening the menu). */
  get overlayOpen(): boolean {
    return (
      this.#helpOpen ||
      (this.#activePanel !== null && !(this.#activePanel instanceof OpticsOverlay))
    );
  }

  get helpOpen(): boolean {
    return this.#helpOpen;
  }

  toggleHelp(): void {
    this.#helpOpen = !this.#helpOpen;
    this.#lastStation = null; // re-mount panels on next update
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
    this.#track.record(sub.positionM.x, sub.positionM.z);
    this.#ensureLog().track(snapshot);

    if (illumination !== this.#lastIllumination) {
      this.#lastIllumination = illumination;
      this.#uiRoot.dataset['illumination'] = illumination;
    }

    const isFreeRoam = view.cameraMode === 'freeRoam';
    const effectiveMode: HudMode = mode === 'hidden' ? 'hidden' : isFreeRoam ? 'minimal' : mode;
    if (effectiveMode !== this.#lastMode) {
      this.#lastMode = effectiveMode;
      this.element.dataset['mode'] = effectiveMode;
      this.#measureStrip();
    }

    if (view.station !== this.#lastStation) this.#applyStation(view.station);

    // Instruments
    const heading = headingDisplayUnits(sub.headingDeg);
    const headingOrder = headingDisplayUnits(sub.targetHeadingDeg);
    this.#compass.update(heading, headingOrder, formatHeading);
    const speed = speedDisplayUnits(sub.speedMps);
    const speedOrder = speedDisplayUnits(sub.targetSpeedMps);
    this.#telegraph.update(speed, speedOrder, sub.speedMps, sub.targetSpeedMps, formatSpeed);
    const depth = depthDisplayUnits(sub.depthM);
    // Keel depth: a boat surfaced at trim reads its draught, which satisfies a surface order.
    const depthOrder =
      sub.targetDepthM === 0 && snapshot.diveState === 'surfaced'
        ? depth
        : depthDisplayUnits(sub.targetDepthM);
    this.#depth.update(depth, depthOrder, formatDepth);
    if (Number.isFinite(this.#lastSpeedOrder) && speedOrder !== this.#lastSpeedOrder)
      this.#host.playUi?.('lever');
    if (Number.isFinite(this.#lastHeadingOrder) && headingOrder !== this.#lastHeadingOrder)
      this.#host.playUi?.('rotary');
    this.#lastSpeedOrder = speedOrder;
    this.#lastHeadingOrder = headingOrder;

    const atPeri = atPeriscopeDepth(snapshot, this.#config);
    if (snapshot.diveState !== this.#lastDiveState || atPeri !== this.#lastAtPeriscopeDepth) {
      const phaseChanged = snapshot.diveState !== this.#lastDiveState;
      this.#lastDiveState = snapshot.diveState;
      this.#lastAtPeriscopeDepth = atPeri;
      setText(this.#diveState, formatDiveState(snapshot.diveState, atPeri));
      this.#diveState.dataset['state'] = snapshot.diveState;
      if (phaseChanged) this.#refreshAvailability(snapshot);
    }

    const scopeStatus = getPeriscopeStatus(sub.periscopeRaised, sub.periscopeExtension);
    if (scopeStatus !== this.#lastPeriscopeStatus) {
      this.#lastPeriscopeStatus = scopeStatus;
      setText(this.#periscope, formatPeriscopeStatus(scopeStatus));
      this.#periscope.dataset['state'] = scopeStatus;
      setPressed(this.#periscope, sub.periscopeRaised);
    }
    const torpedoDepthLocked = isTorpedoDepthExceeded(sub.depthM, this.#config);
    if (
      sub.torpedoDoorState !== this.#lastTorpedoDoor ||
      torpedoDepthLocked !== this.#lastTorpedoDepthLocked
    ) {
      this.#lastTorpedoDoor = sub.torpedoDoorState;
      this.#lastTorpedoDepthLocked = torpedoDepthLocked;
      const lockedClosed = torpedoDepthLocked && sub.torpedoDoorState === 'CLOSED';
      setText(
        this.#torpedoDoor,
        lockedClosed ? 'Tube doors · locked' : formatTorpedoDoorState(sub.torpedoDoorState),
      );
      this.#torpedoDoor.dataset['state'] = lockedClosed
        ? 'locked'
        : sub.torpedoDoorState.toLowerCase();
      this.#torpedoDoor.dataset['locked'] = String(torpedoDepthLocked);
      setDisabled(this.#torpedoDoor, torpedoDepthLocked);
      setPressed(
        this.#torpedoDoor,
        sub.torpedoDoorState === 'OPEN' || sub.torpedoDoorState === 'OPENING',
      );
      setTip(
        this.#torpedoDoor,
        torpedoDepthLocked
          ? formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth)
          : 'Open or close the outer torpedo doors',
        torpedoDepthLocked ? undefined : keyLabel(this.#options.bindings, 'toggleTorpedoDoor'),
      );
    }
    if (sub.torpedoesRemaining !== this.#lastTorpedoes) {
      this.#lastTorpedoes = sub.torpedoesRemaining;
      setText(
        this.#torpedoes,
        formatTorpedoCount(sub.torpedoesRemaining, this.#options.totalTorpedoes),
      );
      this.#torpedoes.dataset['empty'] = String(sub.torpedoesRemaining === 0);
    }
    if (sub.sternTorpedoesRemaining !== this.#lastSternTorpedoes) {
      this.#lastSternTorpedoes = sub.sternTorpedoesRemaining;
      setText(
        this.#sternTorpedo,
        formatSternTorpedoCount(sub.sternTorpedoesRemaining, this.#options.totalSternTorpedoes),
      );
      this.#sternTorpedo.dataset['empty'] = String(sub.sternTorpedoesRemaining === 0);
    }

    this.#updateStatus(snapshot);

    const cameraLabel = isFreeRoam
      ? `${CAMERA_MODE_LABELS['freeRoam']} · ${Math.round(view.freeRoamSpeedMps)} m/s`
      : view.station === 'bridge' || view.station === 'periscope'
        ? `${CAMERA_MODE_LABELS[view.cameraMode] ?? view.cameraMode} · ${view.magnification}×`
        : (CAMERA_MODE_LABELS[view.cameraMode] ?? view.cameraMode);
    if (cameraLabel !== this.#lastCameraLabel) {
      this.#lastCameraLabel = cameraLabel;
      setText(this.#camera, cameraLabel);
      this.#camera.dataset['mode'] = view.cameraMode;
    }
    if (isFreeRoam !== this.#lastFreeRoam) {
      this.#lastFreeRoam = isFreeRoam;
      this.#renderHints(isFreeRoam ? this.#options.freeRoamHints : this.#options.helmHints);
    }

    if (snapshot.paused !== this.#lastPaused) {
      this.#lastPaused = snapshot.paused;
      this.#paused.hidden = !snapshot.paused;
      this.element.classList.toggle('is-paused', snapshot.paused);
      setPressed(this.#pauseButton, snapshot.paused);
      setText(this.#pauseButton.firstElementChild!, snapshot.paused ? '▶' : '❚❚');
    }
    const clock = Math.floor(snapshot.timeS);
    if (clock !== this.#lastClock) {
      this.#lastClock = clock;
      setText(this.#clock, formatClock(clock));
    }
    if (view.timeScale !== this.#lastTimeScale) {
      this.#lastTimeScale = view.timeScale;
      setText(this.#timeScale, `×${view.timeScale}`);
    }
    if (
      view.magnification !== this.#lastMagnification ||
      view.binoculars !== this.#lastBinoculars
    ) {
      this.#lastMagnification = view.magnification;
      this.#lastBinoculars = view.binoculars;
      if (this.#binocularButton) setPressed(this.#binocularButton, view.binoculars);
      if (this.#zoomButton)
        setText(this.#zoomButton.firstElementChild!, `Zoom ${view.magnification}×`);
    }

    this.#activePanel?.update(snapshot, view);
  }

  /** Time-compression buttons reflect the available range. */
  setTimeScaleLimits(canSlower: boolean, canFaster: boolean): void {
    setDisabled(this.#slower, !canSlower);
    setDisabled(this.#faster, !canFaster);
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
    this.#uiRoot.style.setProperty('--strip-h', visible && h > 0 ? `${h + 12}px` : '0px');
  }

  #ensureLog(): LogPanel {
    this.#logPanel ??= new LogPanel(this.#panelContext);
    return this.#logPanel;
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
      case 'chart':
        panel = new ChartStation(ctx, this.#track, (c) => this.#host.issue(c));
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
    for (const [sid, button] of this.#stationButtons) {
      const selected = sid === id;
      if (button.getAttribute('aria-current') !== String(selected))
        button.setAttribute('aria-current', String(selected));
    }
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

  #refreshAvailability(snapshot: SimulationSnapshot): void {
    for (const [id, button] of this.#stationButtons) {
      const availability = stationAvailability(id, snapshot);
      setDisabled(button, !availability.available);
      const info = STATIONS[id];
      const keyText = info.action ? keyLabel(this.#options.bindings, info.action) : '';
      setTip(
        button,
        availability.available ? info.tooltip : `${info.label}: ${availability.reason}`,
        keyText || undefined,
      );
    }
  }

  #buildContext(id: StationId): void {
    const signal = this.#bag.signal;
    const host = this.#host;
    const key = (action: InputAction): string => keyLabel(this.#options.bindings, action);
    const button = (
      label: string,
      tip: string,
      onPress: () => void,
      action?: InputAction,
      toggle = false,
    ): HTMLButtonElement =>
      mechButton(
        { label, tip, onPress, toggle, ...(action ? { keyHint: key(action) } : {}) },
        signal,
      );
    const title = document.createElement('span');
    title.className = 'engraved context-title';
    title.textContent = this.#helpOpen ? 'Help' : STATIONS[id].label;
    const items: HTMLElement[] = [title];
    this.#binocularButton = null;
    this.#zoomButton = null;
    if (id === 'command') {
      items.push(
        button(
          'Orbit / chase',
          'Switch the external follow camera',
          () => host.trigger('cycleCamera'),
          'cycleCamera',
        ),
        button(
          'Night lights',
          'Red night illumination for the panels',
          () => host.trigger('toggleIllumination'),
          'toggleIllumination',
        ),
        button(
          'Hide HUD',
          'Hide the interface (cinematic view)',
          () => host.trigger('toggleHud'),
          'toggleHud',
        ),
      );
    } else if (id === 'bridge' || id === 'periscope') {
      if (id === 'bridge') {
        this.#binocularButton = button(
          'Binoculars',
          'Raise or lower the binoculars',
          () => host.trigger('binoculars'),
          'binoculars',
          true,
        );
        items.push(this.#binocularButton);
      } else {
        this.#zoomButton = button(
          'Zoom',
          'Change periscope magnification',
          () => host.trigger('opticZoom'),
          'opticZoom',
        );
        items.push(this.#zoomButton);
      }
      items.push(
        button('Ahead', 'Train the optic dead ahead', () => host.setOpticBearing(0)),
        button('Beam', 'Train to the starboard beam', () => host.setOpticBearing(90)),
        button('Astern', 'Train the optic astern', () => host.setOpticBearing(180)),
      );
      const train = document.createElement('span');
      train.className = 'hud-hints';
      train.textContent = `${key('trainLeft')}/${key('trainRight')} or drag to train · wheel zoom`;
      items.push(train);
    } else if (id === 'external') {
      items.push(
        button(
          'Exit camera',
          'Leave the free camera',
          () => host.trigger('toggleFreeRoam'),
          'toggleFreeRoam',
        ),
        button(
          'Cinematic',
          'Hide the whole interface',
          () => host.trigger('toggleHud'),
          'toggleHud',
        ),
      );
    } else {
      items.push(
        button('Close', 'Return to the command room', () => host.closeStation(), 'togglePause'),
      );
    }
    this.#context.replaceChildren(...items);
    this.#lastMagnification = -1;
  }

  #updateStatus(snapshot: SimulationSnapshot): void {
    const sub = snapshot.submarine;
    const pressure = sub.pressure;
    const seabed = sub.seabedContact;
    const submerged = isSubmergedPhase(snapshot.diveState);
    const moving = Math.abs(sub.speedMps) > 0.05;
    const propulsion = pressure?.imploded
      ? 'Offline'
      : moving
        ? submerged
          ? 'E-motors'
          : 'Diesels'
        : 'Stopped';
    const ballast = Math.round(sub.dive.ballast * 100);
    const trim = Math.round(sub.dive.pitchDeg * 10) / 10;

    const waterDepth = seabed ? Math.round(seabed.waterDepthM) : 0;
    const ukc = seabed ? Math.round(seabed.underKeelClearanceM) : 0;
    const grounded = Boolean(seabed?.grounded);
    const soundingText = seabed
      ? grounded
        ? `${waterDepth}m · GND`
        : `${waterDepth}m · ${ukc}m`
      : '—';
    const soundingLamp: LampState = grounded ? 'alert' : seabed && ukc <= 12 ? 'warn' : 'off';

    const hullPct = pressure ? Math.round(pressure.hullIntegrity * 100) : 100;
    const hullLamp: LampState = hullPct <= 45 ? 'alert' : hullPct < 80 ? 'warn' : 'ok';

    const stressLevel = pressure?.stressLevel ?? 'none';
    const ratio = sub.depthM / this.#config.maxDepthM;
    const depthState: LampState = pressure
      ? stressLevel === 'critical' || stressLevel === 'imploded' || stressLevel === 'dangerous'
        ? 'alert'
        : stressLevel === 'warning'
          ? 'warn'
          : 'off'
      : ratio >= this.#zones.alertFrom
        ? 'alert'
        : ratio >= this.#zones.warnFrom
          ? 'warn'
          : 'off';
    const stressText = pressure
      ? stressLevel === 'none'
        ? sub.dive.emergency
          ? 'ALARM'
          : 'normal'
        : stressLevel === 'warning'
          ? 'strain'
          : stressLevel === 'dangerous'
            ? 'danger'
            : stressLevel === 'critical'
              ? 'CRITICAL'
              : 'LOST'
      : depthState === 'off'
        ? 'normal'
        : depthState === 'warn'
          ? 'deep'
          : 'critical';

    const key = `${propulsion}|${ballast}|${trim}|${soundingText}|${soundingLamp}|${hullPct}|${stressText}|${depthState}`;
    if (key === this.#lastStatusKey) return;
    this.#lastStatusKey = key;
    const s = this.#status;
    setText(s.propulsion.output, propulsion);
    setLamp(s.propulsion.lamp, pressure?.imploded ? 'alert' : moving ? 'ok' : 'off');
    setText(s.ballast.output, `${ballast}%`);
    setLamp(s.ballast.lamp, ballast > 2 ? 'on' : 'off');
    setText(s.trim.output, `${trim > 0 ? '+' : ''}${trim.toFixed(1)}°`);
    setLamp(s.trim.lamp, Math.abs(trim) >= 5 ? 'warn' : 'off');
    setText(s.sounding.output, soundingText);
    setLamp(s.sounding.lamp, soundingLamp);
    setText(s.hull.output, `${hullPct}%`);
    setLamp(s.hull.lamp, hullLamp);
    setText(s.depth.output, stressText);
    setLamp(s.depth.lamp, sub.dive.emergency && depthState === 'off' ? 'alert' : depthState);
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
