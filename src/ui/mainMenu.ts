import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  GRAPHICS_QUALITIES,
  LIGHTING_LABELS,
  LIGHTING_PRESETS,
  QUALITY_LABELS,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import type { UiSound } from '../audio/uiSounds.ts';
import { fromTemplate, requireElement, setText } from './dom.ts';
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

/** Title-screen choreography in seconds (presentation only). */
export const TITLE_TIMING = Object.freeze({
  /** Cinematic black fade-in before revealing the initial attack periscope view. */
  introFadeInS: 4.2,
  /** Peak optical iris closure where the camera switches invisibly from merchant to U-boat. */
  cameraSwitchS: 0.46,
  /** Closed optical iris begins blooming open onto the Type VIIC U-boat reveal. */
  transitionS: 0.54,
  /** Gate -> menu: full transition + submarine reveal + title landing before nav takes focus. */
  revealS: 2.15,
  /** Shorter reveal when returning from a patrol (`skipGate: true`). */
  skipGateRevealS: 0.9,
  /** "Begin patrol" -> live 3D alarm dive & blackout complete before patrol creation. */
  departS: 3.1,
  /** Blackout fades off the first frame of the patrol. */
  liftS: 1.4,
});

export interface MainMenuOptions {
  readonly host?: Window;
  /** Skip "press any key" (returning from a patrol already carries a user gesture). */
  readonly skipGate?: boolean;
  readonly reducedMotion?: boolean;
  /** True when the 3D Babylon menu scene is rendering behind the UI. */
  readonly use3DBackdrop?: boolean;
  readonly audio: {
    readonly volume: number;
    readonly muted: boolean;
    readonly onVolumeChange: (volume: number) => void;
    readonly onMutedChange: (muted: boolean) => void;
  };
  readonly quality: GraphicsQuality;
  readonly lighting: LightingPreset;
  readonly onQualityChange: (quality: GraphicsQuality) => void;
  readonly onLightingChange: (lighting: LightingPreset) => void;
  /** The player answered the periscope gate: begins the optical transition and theme swell. */
  readonly onEngage: () => void;
  /** Fires at the darkest, completely obscured moment of the iris transition to swap cameras. */
  readonly onCameraSwitch?: () => void;
  /** Fires once the Type VIIC reveal and title presentation settle into MAIN_MENU_IDLE. */
  readonly onRevealComplete?: () => void;
  /** "Begin patrol" pressed: the theme fades, alarm sounds and the 3D boat crash-dives. */
  readonly onDepart: () => void;
  /** The screen is black: create the patrol, then call `lift()`. */
  readonly onStart: () => void;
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
  <div class="title-iris" aria-hidden="true">
    <div class="title-iris-lens"></div>
    <svg class="title-reticle" viewBox="0 0 200 200" focusable="false">
      <!-- Outer optical housing & machined Zeiss eyepiece ring -->
      <circle class="title-reticle-bezel" cx="100" cy="100" r="98.2" />
      <circle class="title-reticle-ring" cx="100" cy="100" r="95.2" />

      <!-- Upper relative-bearing scale arc (Angriffssehrohr azimuth window) -->
      <path class="title-reticle-arc" d="M 66 15.5 A 91 91 0 0 1 134 15.5" />
      <polygon class="title-reticle-index" points="100,14.8 98.1,10.6 101.9,10.6" />
      <line class="title-reticle-tick-fine" x1="72" y1="15.2" x2="73.2" y2="18.6" />
      <line class="title-reticle-tick-fine" x1="78.8" y1="13.2" x2="79.7" y2="16.4" />
      <line class="title-reticle-tick-major" x1="85.8" y1="11.6" x2="86.5" y2="16" />
      <line class="title-reticle-tick-fine" x1="92.9" y1="10.8" x2="93.2" y2="14" />
      <line class="title-reticle-tick-fine" x1="107.1" y1="10.8" x2="106.8" y2="14" />
      <line class="title-reticle-tick-major" x1="114.2" y1="11.6" x2="113.5" y2="16" />
      <line class="title-reticle-tick-fine" x1="121.2" y1="13.2" x2="120.3" y2="16.4" />
      <line class="title-reticle-tick-fine" x1="128" y1="15.2" x2="126.8" y2="18.6" />
      <text class="title-reticle-label" x="85.8" y="21.5" text-anchor="middle">350</text>
      <text class="title-reticle-label" x="100" y="20.4" text-anchor="middle">000</text>
      <text class="title-reticle-label" x="114.2" y="21.5" text-anchor="middle">010</text>

      <!-- Heavy outer horizon acquisition bars (Type VIIC Zeiss Strichplatte) -->
      <line class="title-reticle-bar" x1="5" y1="100" x2="34" y2="100" />
      <line class="title-reticle-bar" x1="166" y1="100" x2="195" y2="100" />
      <line class="title-reticle-bar" x1="100" y1="24" x2="100" y2="44" />

      <!-- Fine etched center crosshairs with precision center gap -->
      <line class="title-reticle-hair" x1="34" y1="100" x2="96.5" y2="100" />
      <line class="title-reticle-hair" x1="103.5" y1="100" x2="166" y2="100" />
      <line class="title-reticle-hair" x1="100" y1="44" x2="100" y2="96.5" />
      <line class="title-reticle-hair" x1="100" y1="103.5" x2="100" y2="144" />
      <circle class="title-reticle-center" cx="100" cy="100" r="0.9" />

      <!-- Horizontal mil/degree graduation ticks (Strich scale) -->
      <line class="title-reticle-tick-major" x1="40" y1="95.2" x2="40" y2="100" />
      <line class="title-reticle-tick-fine" x1="46" y1="97.8" x2="46" y2="100" />
      <line class="title-reticle-tick" x1="52" y1="96.8" x2="52" y2="100" />
      <line class="title-reticle-tick-fine" x1="58" y1="97.8" x2="58" y2="100" />
      <line class="title-reticle-tick-major" x1="64" y1="95.2" x2="64" y2="100" />
      <line class="title-reticle-tick-fine" x1="70" y1="97.8" x2="70" y2="100" />
      <line class="title-reticle-tick" x1="76" y1="96.8" x2="76" y2="100" />
      <line class="title-reticle-tick-fine" x1="82" y1="97.8" x2="82" y2="100" />
      <line class="title-reticle-tick-major" x1="88" y1="95.2" x2="88" y2="100" />
      <line class="title-reticle-tick-fine" x1="94" y1="97.8" x2="94" y2="100" />

      <line class="title-reticle-tick-fine" x1="106" y1="97.8" x2="106" y2="100" />
      <line class="title-reticle-tick-major" x1="112" y1="95.2" x2="112" y2="100" />
      <line class="title-reticle-tick-fine" x1="118" y1="97.8" x2="118" y2="100" />
      <line class="title-reticle-tick" x1="124" y1="96.8" x2="124" y2="100" />
      <line class="title-reticle-tick-fine" x1="130" y1="97.8" x2="130" y2="100" />
      <line class="title-reticle-tick-major" x1="136" y1="95.2" x2="136" y2="100" />
      <line class="title-reticle-tick-fine" x1="142" y1="97.8" x2="142" y2="100" />
      <line class="title-reticle-tick" x1="148" y1="96.8" x2="148" y2="100" />
      <line class="title-reticle-tick-fine" x1="154" y1="97.8" x2="154" y2="100" />
      <line class="title-reticle-tick-major" x1="160" y1="95.2" x2="160" y2="100" />

      <!-- Etched horizontal scale numerals -->
      <text class="title-reticle-label" x="40" y="106.2" text-anchor="middle">30</text>
      <text class="title-reticle-label" x="64" y="106.2" text-anchor="middle">20</text>
      <text class="title-reticle-label" x="88" y="106.2" text-anchor="middle">10</text>
      <text class="title-reticle-label" x="112" y="106.2" text-anchor="middle">10</text>
      <text class="title-reticle-label" x="136" y="106.2" text-anchor="middle">20</text>
      <text class="title-reticle-label" x="160" y="106.2" text-anchor="middle">30</text>

      <!-- Vertical stadimeter ticks (mast-height rangefinding scale) -->
      <line class="title-reticle-tick-fine" x1="98" y1="92" x2="102" y2="92" />
      <line class="title-reticle-tick-major" x1="96.5" y1="84" x2="103.5" y2="84" />
      <line class="title-reticle-tick-fine" x1="98" y1="76" x2="102" y2="76" />
      <line class="title-reticle-tick-major" x1="96.5" y1="68" x2="103.5" y2="68" />
      <line class="title-reticle-tick-fine" x1="98" y1="60" x2="102" y2="60" />
      <line class="title-reticle-tick-major" x1="96.5" y1="52" x2="103.5" y2="52" />
      <text class="title-reticle-label" x="106.5" y="85.2" text-anchor="start">10</text>
      <text class="title-reticle-label" x="106.5" y="69.2" text-anchor="start">20</text>
      <text class="title-reticle-label" x="106.5" y="53.2" text-anchor="start">30</text>

      <!-- Lower keel/waterline reference ticks -->
      <line class="title-reticle-tick-fine" x1="98" y1="112" x2="102" y2="112" />
      <line class="title-reticle-tick" x1="97" y1="124" x2="103" y2="124" />
      <line class="title-reticle-tick-fine" x1="98" y1="136" x2="102" y2="136" />
    </svg>
    <div class="title-iris-shutter"></div>
  </div>

  <div class="title-shell">
    <header class="title-brand">
      <h1 id="title-heading" class="title-logo"><span class="title-logo-word">Grey</span><span class="title-logo-word">Wolves</span></h1>
      <div class="title-rule" aria-hidden="true"></div>
    </header>

    <div class="title-footer">
      <button type="button" class="title-gate" data-title="gate">
        <span class="title-gate-text">Press any key</span>
      </button>

      <nav class="title-nav" aria-label="Main menu" data-title="nav">
        <ul class="title-nav-list">
          <li><button type="button" class="title-item title-item-primary" data-action="start">Begin patrol</button></li>
          <li><button type="button" class="title-item" data-action="options">Options</button></li>
          <li><button type="button" class="title-item" data-action="credits">Credits</button></li>
        </ul>
      </nav>
    </div>
  </div>

  <section class="title-panel" data-panel="options" aria-labelledby="title-options-heading" hidden>
    <h2 id="title-options-heading" class="title-panel-heading">Options</h2>
    <div class="setting-row">
      <label class="setting-label" for="title-volume">Master volume</label>
      <div class="audio-volume">
        <input id="title-volume" type="range" min="0" max="100" step="1">
        <span data-title="volume-value" aria-hidden="true"></span>
      </div>
      <div class="segmented"><button type="button" class="segmented-button" data-title="mute">Mute audio</button></div>
    </div>
    <div class="setting-row">
      <span class="setting-label" id="title-quality-label">Graphics</span>
      <div class="segmented" role="group" aria-labelledby="title-quality-label" data-title="quality"></div>
    </div>
    <div class="setting-row">
      <span class="setting-label" id="title-lighting-label">Lighting</span>
      <div class="segmented" role="group" aria-labelledby="title-lighting-label" data-title="lighting"></div>
    </div>
    <button type="button" class="button title-back" data-action="back">Back</button>
  </section>

  <section class="title-panel" data-panel="credits" aria-labelledby="title-credits-heading" hidden>
    <h2 id="title-credits-heading" class="title-panel-heading">Credits</h2>
    <dl class="title-credits">
      <dt>Main theme</dt>
      <dd>“Legionnaire” by Scott Buckley – released under CC-BY 4.0. www.scottbuckley.com.au</dd>
      <dt>Game, art &amp; patrol music</dt>
      <dd>GREY WOLVES project (original, procedural)</dd>
      <dt>Sound effects</dt>
      <dd>Wikimedia Commons contributors (public domain / CC BY), see the asset licence list</dd>
      <dt>Engine</dt>
      <dd>Babylon.js (Apache-2.0)</dd>
    </dl>
    <button type="button" class="button title-back" data-action="back">Back</button>
  </section>

  <div class="title-intro-fade" aria-hidden="true"></div>
  <div class="title-blackout" aria-hidden="true"></div>
  <div class="title-orders" data-title="orders" aria-live="polite">
    <p class="title-orders-alert">Alarm &mdash; Flood all tanks</p>
    <p class="title-orders-text">Proceed to patrol sector. Good hunting.</p>
  </div>
</section>`;

/**
 * Main menu overlay: periscope hunt gate with optical iris transition hiding the camera
 * switch to the Type VIIC U-boat reveal, restrained WWII naval typography and vertical
 * navigation over either the live 3D North Atlantic scene or its lightweight 2D fallback,
 * plus Options/Credits panels and an alarm-dive patrol hand-off.
 */
export class MainMenu implements Disposable {
  readonly element: HTMLElement;
  readonly #options: MainMenuOptions;
  readonly #host: Window;
  readonly #bag = new DisposableBag();
  readonly #items: HTMLButtonElement[];
  readonly #nav: HTMLElement;
  readonly #canvas: HTMLCanvasElement;
  readonly #panels: Record<'options' | 'credits', HTMLElement>;
  readonly #timers = new Set<number>();
  #phase: MainMenuPhase = 'gate';
  #cinematicState: MainMenuCinematicState = 'PERISCOPE_IDLE';
  #panel: 'options' | 'credits' | null = null;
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
    root.style.setProperty('--title-transition', `${TITLE_TIMING.transitionS}s`);
    root.style.setProperty('--title-reveal', `${TITLE_TIMING.revealS}s`);
    root.style.setProperty('--title-depart', `${TITLE_TIMING.departS}s`);
    root.style.setProperty('--title-lift', `${TITLE_TIMING.liftS}s`);
    const grain = grainTile(root.ownerDocument);
    if (grain.startsWith('data:image/')) root.style.setProperty('--title-grain', `url("${grain}")`);

    this.#items = [...root.querySelectorAll<HTMLButtonElement>('.title-item')];
    // Out of the accessibility tree and tab order until the reveal settles.
    this.#nav = requireElement(root, '[data-title="nav"]', HTMLElement);
    this.#nav.inert = true;
    this.#canvas = requireElement(root, '.title-backdrop', HTMLCanvasElement);
    this.#panels = {
      options: requireElement(root, '[data-panel="options"]', HTMLElement),
      credits: requireElement(root, '[data-panel="credits"]', HTMLElement),
    };
    this.#buildOptions(root);

    this.#bag.listen(root, 'click', this.#onClick);
    this.#bag.listen(root, 'pointerover', this.#onHover, { passive: true });
    this.#bag.listen(this.#host, 'keydown', this.#onKeyDown);
    this.#bag.listen(this.#host, 'pointerdown', this.#onPointerDown, { passive: true });
    this.#bag.listen(this.#host, 'gamepadconnected', this.#onGamepadConnected);

    container.append(root);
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

  get openPanel(): 'options' | 'credits' | null {
    return this.#panel;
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
    this.#after(TITLE_TIMING.liftS, () => this.dispose());
  }

  dispose(): void {
    this.#bag.dispose();
  }

  #engage(skipTransition = false): void {
    if (this.#phase !== 'gate') return;
    this.#stopGamepadWatch();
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

    // Close the circular periscope optical iris; swap cameras at 100% obscured peak darkness;
    // then bloom the iris wide open to reveal the Type VIIC U-boat and land the title.
    this.#setCinematicState('CINEMATIC_TRANSITION');
    this.#after(TITLE_TIMING.cameraSwitchS, () => this.#performCameraSwitch());
    this.#after(TITLE_TIMING.transitionS, () => this.#setCinematicState('SUBMARINE_REVEAL'));
    this.#after(TITLE_TIMING.revealS, () => this.#finishReveal());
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
    if (this.#phase === 'menu' && !this.#panel) this.#items[0]?.focus({ preventScroll: true });
  }

  #depart(): void {
    if (this.#phase !== 'menu' || !this.#ready) return;
    this.#closePanel();
    this.#options.playSound?.('lever');
    this.#options.onDepart();
    this.#setPhase('departing');
    this.#after(TITLE_TIMING.departS, () => this.#options.onStart());
  }

  #setPhase(phase: MainMenuPhase): void {
    this.#phase = phase;
    this.element.dataset['phase'] = phase;
  }

  #setCinematicState(state: MainMenuCinematicState): void {
    this.#cinematicState = state;
    this.element.dataset['cinematic'] = CINEMATIC_DATA_ATTR[state];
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

  #openPanel(panel: 'options' | 'credits'): void {
    this.#closePanel();
    this.#panel = panel;
    this.#panels[panel].hidden = false;
    this.element.dataset['panel'] = panel;
    this.#options.playSound?.('relay');
    this.#panels[panel].querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
  }

  #closePanel(): void {
    if (!this.#panel) return;
    const previous = this.#panel;
    this.#panels[previous].hidden = true;
    this.#panel = null;
    delete this.element.dataset['panel'];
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
    else if (action === 'options' || action === 'credits') this.#openPanel(action);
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
    if (item && item !== this.element.ownerDocument.activeElement) {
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

  #buildOptions(root: HTMLElement): void {
    const audio = this.#options.audio;
    const volume = requireElement(root, '#title-volume', HTMLInputElement);
    const readout = requireElement(root, '[data-title="volume-value"]', HTMLElement);
    const showVolume = (): void => {
      const percentage = `${volume.value}%`;
      setText(readout, percentage);
      volume.setAttribute('aria-valuetext', percentage);
    };
    volume.value = String(Math.round(audio.volume * 100));
    showVolume();
    this.#bag.listen(volume, 'input', () => {
      showVolume();
      audio.onVolumeChange(volume.valueAsNumber / 100);
    });
    const mute = requireElement(root, '[data-title="mute"]', HTMLButtonElement);
    let muted = audio.muted;
    mute.setAttribute('aria-pressed', String(muted));
    this.#bag.listen(mute, 'click', () => {
      muted = !muted;
      mute.setAttribute('aria-pressed', String(muted));
      audio.onMutedChange(muted);
    });

    this.#buildSegmented(
      requireElement(root, '[data-title="quality"]', HTMLElement),
      GRAPHICS_QUALITIES,
      QUALITY_LABELS,
      this.#options.quality,
      this.#options.onQualityChange,
    );
    this.#buildSegmented(
      requireElement(root, '[data-title="lighting"]', HTMLElement),
      LIGHTING_PRESETS,
      LIGHTING_LABELS,
      this.#options.lighting,
      this.#options.onLightingChange,
    );
  }

  #buildSegmented<T extends string>(
    container: HTMLElement,
    values: readonly T[],
    labels: Readonly<Record<T, string>>,
    initial: T,
    onSelect: (value: T) => void,
  ): void {
    const buttons = values.map((value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'segmented-button';
      button.dataset['value'] = value;
      button.textContent = labels[value];
      button.setAttribute('aria-pressed', String(value === initial));
      container.append(button);
      return button;
    });
    this.#bag.listen(container, 'click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('button') : null;
      const value = button?.dataset['value'] as T | undefined;
      if (!value || button?.getAttribute('aria-pressed') === 'true') return;
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      this.#options.playSound?.('rotary');
      onSelect(value);
    });
  }
}
