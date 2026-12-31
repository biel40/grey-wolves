import type { UiSound } from '../audio/uiSounds.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { MENU_SCORE, nextMenuBeatS } from '../core/menuTiming.ts';
import type { GraphicsQuality } from '../core/visualSettings.ts';
import { fromTemplate, requireElement, translateTree } from './dom.ts';
import { MISSIONS, type MissionDefinition } from '../gameplay/missions.ts';
import { missionSelection } from './missionViews.ts';
import { t } from '../i18n/index.ts';
import { PeriscopeOpticsView } from './periscopeOptics.ts';
import type { ControlsReferenceRow } from './controlsGuide.ts';
import { SettingsPanel, type PlayerSettingsAdapter } from './settingsPanel.ts';
import { hash01, TitleBackdrop } from './titleBackdrop.ts';

export type MainMenuPhase = 'gate' | 'menu' | 'departing' | 'lifting';

/** Deterministic cinematic state flow for the two-shot Silent Hunter style intro. */
export type MainMenuCinematicState =
  'PERISCOPE_IDLE' | 'CINEMATIC_TRANSITION' | 'SUBMARINE_REVEAL' | 'MAIN_MENU_IDLE';

const CINEMATIC_DATA_ATTR: Readonly<Record<MainMenuCinematicState, string>> = Object.freeze({
  PERISCOPE_IDLE: 'periscope',
  CINEMATIC_TRANSITION: 'transition',
  SUBMARINE_REVEAL: 'reveal',
  MAIN_MENU_IDLE: 'idle',
});

/** Minimum time for the optical shutter to conceal the cut, also used without audio. */
const transitionS = 0.54;

/** Title-screen choreography in seconds (presentation only). */
export const TITLE_TIMING = Object.freeze({
  /** Cinematic black fade-in before revealing the initial attack periscope view. */
  introFadeInS: MENU_SCORE.firstBeatS + 4 * MENU_SCORE.beatS,
  /** Peak optical iris closure where the camera switches invisibly from merchant to U-boat. */
  cameraSwitchS: transitionS - MENU_SCORE.cutLeadS,
  /** Closed optical iris begins blooming open onto the Type VIIC U-boat reveal. */
  transitionS,
  /** Unscored gate -> menu duration. A playing theme can stretch the shutter close. */
  revealS: transitionS + Math.round(MENU_SCORE.pullbackS * 1000) / 1000,
  skipGateRevealS: 0.9,
  /** "Begin patrol" -> live 3D alarm dive & blackout complete before patrol creation. */
  departS: 6,
  /** Patrol renders behind full black (orders still on screen) while it warms up. */
  liftHoldS: 1.6,
  /** Blackout then fades slowly off the patrol. */
  liftS: 2.8,
});

export type MainMenuSettingsAdapter = PlayerSettingsAdapter;

export interface MainMenuOptions {
  readonly host?: Window;
  /** Skip "press any key" (returning from a patrol already carries a user gesture). */
  readonly skipGate?: boolean;
  readonly reducedMotion?: boolean;
  /** True when the 3D Babylon menu scene is rendering behind the UI. */
  readonly use3DBackdrop?: boolean;
  readonly getControls?: () => ReadonlyArray<ControlsReferenceRow>;
  readonly quality: GraphicsQuality;
  readonly settings: MainMenuSettingsAdapter;
  /** Current Legionnaire playback position in seconds, or null without audible playback. */
  readonly getThemeTime?: () => number | null;
  /** The player answered the periscope gate: begins the optical transition and theme swell. */
  readonly onEngage: () => void;
  /** Fires at the darkest, completely obscured moment of the iris transition to swap cameras. */
  readonly onCameraSwitch?: () => void;
  /** Fires once the Type VIIC reveal and title presentation settle into MAIN_MENU_IDLE. */
  readonly onRevealComplete?: () => void;
  /** "Begin patrol" pressed: the theme fades, alarm sounds and the 3D boat crash-dives. */
  readonly onDepart: () => void;
  /** The screen is black: create the patrol, then call `lift()`. */
  readonly onStart: (mission?: MissionDefinition, school?: boolean) => void;
  readonly schoolPhase?: () => string;
  readonly openMissions?: boolean;
  /** A side panel opened (`options`, `credits`) or closed (`null`); the credits get their own music. */
  readonly onPanelChange?: (panel: 'options' | 'credits' | 'missions' | null) => void;
  readonly playSound?: (sound: UiSound) => void;
}

/** Small subtle 35 mm film grain tile as a data URL ('' where canvas is unavailable). */
function grainTile(doc: Document): string {
  const size = 128;
  const canvas = doc.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = Math.round(hash01(i + 977) * 255);
    image.data[i * 4] = v;
    image.data[i * 4 + 1] = v;
    image.data[i * 4 + 2] = v;
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  try {
    return canvas.toDataURL('image/png');
  } catch {
    return '';
  }
}

const TEMPLATE = /* html */ `
<section class="title-screen" data-phase="gate" data-cinematic="periscope" data-backdrop="fallback" aria-labelledby="title-heading">
  <canvas class="title-backdrop" aria-hidden="true"></canvas>
  <div class="title-scrim" aria-hidden="true"></div>
  <div class="title-grain" aria-hidden="true"></div>
  <div class="title-periscope-host" aria-hidden="true"></div>

  <div class="title-shell">
    <header class="title-brand">
      <h1 id="title-heading" class="title-logo">
        <span class="title-logo-word">Grey</span>
        <span class="title-logo-word">Wolves</span>
        <svg class="title-wolf" aria-hidden="true" viewBox="0 0 100 80" fill="currentColor">
          <path fill-rule="evenodd" d="M3 77 19 57 7 61 24 43 15 46 32 32 24 15 40 22 40 12 49 21 59 20 69 14 74 13 89 2 96 4 95 10 87 18 73 30 88 23 85 29 68 42 65 51 59 48 60 63 54 57 49 76 41 65 29 79 32 66 16 77 22 65Z
            M54 27 66 22 61 28 57 29Z M31 22 37 32 42 28Z
            M18 66 45 38 38 51 54 41 39 61 41 53Z M68 20 83 11 76 18Z"/>
        </svg>
      </h1>
      <div class="title-rule" aria-hidden="true"></div>
    </header>

    <div class="title-footer">
      <button type="button" class="title-gate" data-title="gate">
        <span class="title-gate-text" data-i18n="menu.pressAnyKey"></span>
      </button>

      <nav class="title-nav" data-i18n-aria-label="menu.navLabel" data-title="nav">
        <ul class="title-nav-list">
          <li><button type="button" class="title-item title-item-primary" data-action="start" data-i18n="menu.begin"></button></li>
          <li><button type="button" class="title-item" data-action="school" data-i18n="school.title"></button></li>
          <li><button type="button" class="title-item" data-action="guide" data-i18n="pause.controls"></button></li>
          <li><button type="button" class="title-item" data-action="missions" data-i18n="menu.missions"></button></li>
          <li><button type="button" class="title-item" data-action="options" data-i18n="menu.options"></button></li>
          <li><button type="button" class="title-item" data-action="credits" data-i18n="menu.credits"></button></li>
        </ul>
      </nav>
    </div>
  </div>

  <section class="title-panel" data-panel="credits" aria-labelledby="title-credits-heading" hidden>
    <h2 id="title-credits-heading" class="title-panel-heading" data-i18n="menu.credits"></h2>
    <dl class="title-credits">
      <dt data-i18n="credits.creator"></dt>
      <dd data-i18n="credits.creatorValue"></dd>
      <dt data-i18n="credits.soundtrack"></dt>
      <dd data-i18n="credits.soundtrackValue"></dd>
      <dt data-i18n="credits.game"></dt>
      <dd data-i18n="credits.gameValue"></dd>
      <dt data-i18n="credits.sfx"></dt>
      <dd>
        <span data-i18n="credits.sfxValue"></span>
        <a class="title-audio-credits" href="${import.meta.env.BASE_URL}AUDIO_CREDITS.md" download data-i18n="credits.audioManifest"></a>
      </dd>
      <dt data-i18n="credits.engine"></dt>
      <dd data-i18n="credits.engineValue"></dd>
    </dl>
    <button type="button" class="settings-btn settings-btn-secondary title-back" data-action="back" data-i18n="common.back"></button>
  </section>

  <div class="title-intro-fade" aria-hidden="true"></div>
  <div class="title-blackout" aria-hidden="true"></div>
  <div class="title-orders" data-title="orders" aria-live="polite">
    <p class="title-orders-alert" data-i18n="menu.ordersAlert"></p>
    <p class="title-orders-text" data-i18n="menu.ordersText"></p>
  </div>
</section>`;

/**
 * Main menu overlay: periscope hunt gate with optical iris transition hiding the camera
 * switch to the Type VIIC U-boat reveal, restrained WWII naval typography and vertical
 * navigation over either the live 3D North Atlantic scene or its lightweight 2D fallback,
 * plus the two-column Settings panel, Credits panel and an alarm-dive patrol hand-off.
 */
export class MainMenu implements Disposable {
  readonly element: HTMLElement;
  readonly #options: MainMenuOptions;
  readonly #host: Window;
  readonly #bag = new DisposableBag();
  readonly #items: HTMLButtonElement[];
  readonly #nav: HTMLElement;
  readonly #canvas: HTMLCanvasElement;
  readonly #periscope: PeriscopeOpticsView;
  readonly #settingsPanel: SettingsPanel;
  readonly #creditsPanel: HTMLElement;
  readonly #timers = new Set<number>();
  #phase: MainMenuPhase = 'gate';
  #cinematicState: MainMenuCinematicState = 'PERISCOPE_IDLE';
  #panel: 'options' | 'credits' | 'missions' | null = null;
  #ready = false;
  #cameraSwitched = false;
  #backdrop: TitleBackdrop | null = null;
  #gamepadFrame = 0;

  constructor(container: HTMLElement, options: MainMenuOptions) {
    this.#options = options;
    this.#host = options.host ?? window;
    const root = fromTemplate<HTMLElement>(TEMPLATE);
    this.element = root;
    root.classList.toggle('is-reduced-motion', options.reducedMotion ?? false);
    root.style.setProperty('--title-intro-fade', `${TITLE_TIMING.introFadeInS}s`);
    root.style.setProperty('--title-beat', `${MENU_SCORE.beatS}s`);
    root.style.setProperty('--title-reveal', `${MENU_SCORE.pullbackS}s`);
    root.style.setProperty('--title-depart', `${TITLE_TIMING.departS}s`);
    root.style.setProperty('--title-lift', `${TITLE_TIMING.liftS}s`);
    root.style.setProperty('--title-lift-hold', `${TITLE_TIMING.liftHoldS}s`);
    const grain = grainTile(root.ownerDocument);
    if (grain.startsWith('data:image/')) root.style.setProperty('--title-grain', `url("${grain}")`);

    this.#items = [...root.querySelectorAll<HTMLButtonElement>('.title-item:not([disabled])')];
    // Out of the accessibility tree and tab order until the reveal settles.
    this.#nav = requireElement(root, '[data-title="nav"]', HTMLElement);
    this.#nav.inert = true;
    this.#canvas = requireElement(root, '.title-backdrop', HTMLCanvasElement);
    const periscopeHost = requireElement(root, '.title-periscope-host', HTMLElement);
    this.#periscope = this.#bag.use(
      new PeriscopeOpticsView({
        context: 'cinematic',
        quality: options.quality,
        reducedMotion: options.reducedMotion ?? false,
        host: this.#host,
      }),
    );
    periscopeHost.append(this.#periscope.element);
    this.#periscope.update({
      bearingDeg: 0,
      iris: options.skipGate ? 'hidden' : 'open',
      shutter: 'open',
    });

    this.#creditsPanel = requireElement(root, '[data-panel="credits"]', HTMLElement);
    this.#settingsPanel = this.#bag.use(
      new SettingsPanel({
        host: this.#host,
        ...(options.getControls ? { getControls: options.getControls } : {}),
        readSettings: options.settings.read,
        ...(options.settings.onAudioPreview
          ? { onAudioPreview: options.settings.onAudioPreview }
          : {}),
        onApply: (next) => {
          this.#periscope.setQuality(next.graphics.quality);
          options.settings.onApply(next);
          translateTree(this.element);
          this.#settingsPanel.refreshLanguage();
        },
        onClose: () => {
          if (this.#panel === 'options') this.#finishPanelClose('options');
        },
        ...(options.playSound ? { playSound: options.playSound } : {}),
      }),
    );
    root.insertBefore(this.#settingsPanel.element, this.#creditsPanel);

    this.#bag.listen(root, 'click', this.#onClick);
    this.#bag.listen(root, 'pointerover', this.#onHover, { passive: true });
    this.#bag.listen(this.#host, 'keydown', this.#onKeyDown);
    this.#bag.listen(this.#host, 'pointerdown', this.#onPointerDown, { passive: true });
    this.#bag.listen(this.#host, 'gamepadconnected', this.#onGamepadConnected);

    container.append(root);
    this.#periscope.resize();
    this.setBackdropMode(options.use3DBackdrop ?? false);

    this.#bag.add(() => {
      this.#stopGamepadWatch();
      for (const timer of this.#timers) this.#host.clearTimeout(timer);
      this.#timers.clear();
      this.#backdrop?.dispose();
      this.#backdrop = null;
      root.remove();
    });

    if (options.skipGate) {
      root.dataset['skipGate'] = '';
      this.#engage(true);
    } else {
      requireElement(root, '[data-title="gate"]', HTMLButtonElement).focus({ preventScroll: true });
      this.#maybeWatchGamepads();
    }
  }

  get phase(): MainMenuPhase {
    return this.#phase;
  }

  get cinematicState(): MainMenuCinematicState {
    return this.#cinematicState;
  }

  get openPanel(): 'options' | 'credits' | 'missions' | null {
    return this.#panel;
  }

  /** Active SettingsPanel instance (diagnostics & tests). */
  get settingsPanel(): SettingsPanel {
    return this.#settingsPanel;
  }

  /** Shared periscope optical viewport instance (diagnostics & tests). */
  get periscopeOptics(): PeriscopeOpticsView {
    return this.#periscope;
  }

  /**
   * Switches between transparent 3D scene pass-through and the lightweight 2D fallback.
   * Ensures only one backdrop loop is ever active.
   */
  setBackdropMode(use3DBackdrop: boolean): void {
    if (this.#bag.disposed) return;
    if (use3DBackdrop) {
      this.#backdrop?.dispose();
      this.#backdrop = null;
      this.element.dataset['backdrop'] = '3d';
    } else {
      this.element.dataset['backdrop'] = 'fallback';
      const view = this.#cameraSwitched ? 'submarine' : 'periscope';
      if (!this.#backdrop) {
        this.#backdrop = new TitleBackdrop(
          this.#canvas,
          this.#host,
          this.#options.reducedMotion ?? false,
          view,
        );
      } else {
        this.#backdrop.setView(view);
      }
    }
  }

  /** Fades the blackout off the freshly created patrol, then removes the title screen. */
  lift(): void {
    if (this.#bag.disposed || this.#phase !== 'departing') return;
    this.#backdrop?.dispose();
    this.#backdrop = null;
    this.#setPhase('lifting');
    this.#after(TITLE_TIMING.liftHoldS + TITLE_TIMING.liftS, () => this.dispose());
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #engage(skipTransition = false): void {
    if (this.#phase !== 'gate') return;
    this.#stopGamepadWatch();
    requireElement(this.element, '[data-title="gate"]', HTMLButtonElement).inert = true;
    this.#options.onEngage();
    this.#setPhase('menu');

    const reducedMotion = this.#options.reducedMotion ?? false;
    if (skipTransition || reducedMotion) {
      this.#performCameraSwitch();
      this.#setCinematicState('SUBMARINE_REVEAL');
      const settleS = reducedMotion ? 0.05 : TITLE_TIMING.skipGateRevealS;
      this.#after(settleS, () => this.#finishReveal());
      return;
    }

    // Sample after onEngage so a browser that required a gesture starts at the first accent.
    const startS = this.#options.getThemeTime?.() ?? null;
    const { beatS, cutLeadS, pullbackS } = MENU_SCORE;
    const cueS = startS === null ? transitionS : nextMenuBeatS(startS + transitionS);
    const switchS = cueS - (startS ?? 0) - cutLeadS;
    this.element.style.setProperty('--title-close', `${switchS - 0.04}s`);
    this.#setCinematicState('CINEMATIC_TRANSITION');
    this.#after(switchS, () => {
      this.#performCameraSwitch();
      // Recheck after the cut for decoding latency. Never wait on a stalled or looping track.
      const nowS = this.#options.getThemeTime?.() ?? null;
      const remaining = startS !== null && nowS !== null && nowS > startS ? cueS - nowS : cutLeadS;
      const holdS = Math.max(0, Math.min(remaining, beatS / 3));
      this.#after(holdS, () => {
        this.#setCinematicState('SUBMARINE_REVEAL');
        this.#after(pullbackS, () => this.#finishReveal());
      });
    });
  }

  #performCameraSwitch(): void {
    if (this.#cameraSwitched) return;
    this.#cameraSwitched = true;
    this.#backdrop?.setView('submarine');
    this.#options.onCameraSwitch?.();
  }

  #finishReveal(): void {
    this.#setCinematicState('MAIN_MENU_IDLE');
    this.#options.onRevealComplete?.();
    // Until the title has landed, a click from the gate gesture must not hit a menu item.
    this.#ready = true;
    this.element.dataset['ready'] = '';
    this.#nav.inert = false;
    if (this.#options.openMissions) this.#openPanel('missions');
    if (this.#phase === 'menu' && !this.#panel) this.#items[0]?.focus({ preventScroll: true });
  }

  #depart(mission?: MissionDefinition, school = false): void {
    if (this.#phase !== 'menu' || !this.#ready) return;
    this.#closePanel();
    this.#options.playSound?.('lever');
    if (school) {
      this.element.querySelector('.title-orders-alert')!.textContent = t('school.title');
      this.element.querySelector('.title-orders-text')!.textContent =
        this.#options.schoolPhase?.() ?? t('school.watch');
    }
    if (mission) {
      this.element.querySelector('.title-orders-alert')!.textContent = t(mission.title);
      this.element.querySelector('.title-orders-text')!.textContent = t(mission.location);
    }
    this.#options.onDepart();
    this.#setPhase('departing');
    this.#after(TITLE_TIMING.departS, () =>
      school
        ? this.#options.onStart(undefined, true)
        : mission
          ? this.#options.onStart(mission)
          : this.#options.onStart(),
    );
  }

  #setPhase(phase: MainMenuPhase): void {
    this.#phase = phase;
    this.element.dataset['phase'] = phase;
  }

  #setCinematicState(state: MainMenuCinematicState): void {
    this.#cinematicState = state;
    this.element.dataset['cinematic'] = CINEMATIC_DATA_ATTR[state];
    // The optical layer exists only for the periscope shot and its iris bloom: once the exterior
    // menu settles it is removed (display: none) so no surround, rim shadow or composited layer
    // can linger over the submarine.
    if (this.#options.skipGate || state === 'MAIN_MENU_IDLE') {
      this.#periscope.update({ iris: 'hidden' });
    } else if (state === 'PERISCOPE_IDLE') {
      this.#periscope.update({ iris: 'open' });
    } else if (state === 'CINEMATIC_TRANSITION') {
      this.#periscope.update({ iris: 'closing' });
    } else {
      this.#periscope.update({ iris: 'expanding' });
    }
  }

  #after(seconds: number, run: () => void): void {
    const timer = this.#host.setTimeout(
      () => {
        this.#timers.delete(timer);
        if (!this.#bag.disposed) run();
      },
      Math.round(seconds * 1000),
    );
    this.#timers.add(timer);
  }

  #openPanel(panel: 'options' | 'credits' | 'missions', guide = false): void {
    this.#closePanel();
    this.#panel = panel;
    this.element.dataset['panel'] = panel;
    this.#options.onPanelChange?.(panel);
    this.#options.playSound?.('relay');
    if (panel === 'missions') {
      this.#nav.inert = true;
      const selection = missionSelection();
      this.element.append(selection);
      selection
        .querySelector<HTMLButtonElement>('.mission-tabs button, [data-action="deploy"]')
        ?.focus({ preventScroll: true });
    } else if (panel === 'options') {
      this.#nav.inert = true;
      this.#settingsPanel.open(guide ? 'controls' : undefined);
    } else {
      this.#creditsPanel.hidden = false;
      this.#creditsPanel.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    }
  }

  #closePanel(): void {
    if (!this.#panel) return;
    const previous = this.#panel;
    if (previous === 'missions') this.element.querySelector('.mission-selection')?.remove();
    else if (previous === 'options') {
      this.#settingsPanel.cancelAndClose(false);
    } else {
      this.#creditsPanel.hidden = true;
    }
    this.#finishPanelClose(previous);
  }

  #finishPanelClose(previous: 'options' | 'credits' | 'missions'): void {
    this.#panel = null;
    delete this.element.dataset['panel'];
    this.#options.onPanelChange?.(null);
    if (this.#ready) this.#nav.inert = false;
    this.element
      .querySelector<HTMLButtonElement>(`.title-item[data-action="${previous}"]`)
      ?.focus({ preventScroll: true });
  }

  #hasConnectedGamepad(): boolean {
    try {
      const pads = this.#host.navigator?.getGamepads?.();
      if (!pads) return false;
      for (const pad of pads) {
        if (pad) return true;
      }
    } catch {
      // Gamepad API unavailable or blocked by permissions policy.
    }
    return false;
  }

  #maybeWatchGamepads(): void {
    if (this.#bag.disposed || this.#phase !== 'gate' || this.#gamepadFrame !== 0) return;
    if (!this.#hasConnectedGamepad()) return;
    this.#gamepadFrame = this.#host.requestAnimationFrame(this.#pollGamepad);
  }

  #stopGamepadWatch(): void {
    if (this.#gamepadFrame === 0) return;
    this.#host.cancelAnimationFrame(this.#gamepadFrame);
    this.#gamepadFrame = 0;
  }

  readonly #onGamepadConnected = (): void => {
    this.#maybeWatchGamepads();
  };

  readonly #pollGamepad = (): void => {
    this.#gamepadFrame = 0;
    if (this.#bag.disposed || this.#phase !== 'gate') return;
    try {
      const pads = this.#host.navigator?.getGamepads?.();
      if (pads) {
        for (const pad of pads) {
          if (!pad) continue;
          if (pad.buttons.some((b) => b.pressed)) {
            this.#engage();
            return;
          }
        }
      }
    } catch {
      return;
    }
    if (this.#hasConnectedGamepad()) {
      this.#gamepadFrame = this.#host.requestAnimationFrame(this.#pollGamepad);
    }
  };

  readonly #onClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-title="gate"]')) {
      this.#engage();
      return;
    }
    const action = target.closest<HTMLElement>('[data-action]')?.dataset['action'];
    if (this.#phase !== 'menu' || !this.#ready || !action) return;
    if (action === 'start') this.#depart();
    else if (action === 'school') this.#depart(undefined, true);
    else if (action === 'guide') this.#openPanel('options', true);
    else if (action === 'deploy' && this.#panel === 'missions') {
      const id = target.closest('button')?.value;
      const mission = MISSIONS.find((m) => m.id === id);
      if (mission) this.#depart(mission);
    } else if (action === 'options' || action === 'credits' || action === 'missions')
      this.#openPanel(action);
    else if (action === 'back') {
      this.#options.playSound?.('click');
      this.#closePanel();
    }
  };

  readonly #onHover = (event: PointerEvent): void => {
    if (
      this.#phase !== 'menu' ||
      !this.#ready ||
      this.#panel !== null ||
      event.pointerType === 'touch' ||
      !(event.target instanceof Element)
    ) {
      return;
    }
    const item = event.target.closest<HTMLButtonElement>('.title-item');
    if (item && !item.disabled && item !== this.element.ownerDocument.activeElement) {
      item.focus({ preventScroll: true });
      this.#options.playSound?.('click');
    }
  };

  readonly #onPointerDown = (): void => {
    if (this.#phase === 'gate') this.#engage();
  };

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (this.#phase === 'gate') {
      if (event.repeat || ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(event.key)) return;
      // Swallow the key so it cannot also activate whatever gains focus next.
      event.preventDefault();
      this.#engage();
      return;
    }
    if (this.#phase !== 'menu' || !this.#ready) return;
    if (event.key === 'Escape' && this.#panel) {
      event.preventDefault();
      this.#options.playSound?.('click');
      this.#closePanel();
      return;
    }
    if (this.#panel || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const current = this.#items.indexOf(
      this.element.ownerDocument.activeElement as HTMLButtonElement,
    );
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = (current < 0 ? 0 : current + step + this.#items.length) % this.#items.length;
    this.#items[next]?.focus({ preventScroll: true });
    this.#options.playSound?.('click');
  };
}
