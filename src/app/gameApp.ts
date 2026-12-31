import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { GameAudio } from '../audio/gameAudio.ts';
import { MenuMusic } from '../audio/menuMusic.ts';
import { PatrolMusic } from '../audio/patrolMusic.ts';
import { UiSounds } from '../audio/uiSounds.ts';
import type { FrameScheduler } from '../core/gameLoop.ts';
import { ActionState } from '../core/input/actions.ts';
import { DEFAULT_KEY_BINDINGS, type KeyBindings } from '../core/input/keyBindings.ts';
import { KeyboardInput } from '../core/input/keyboardInput.ts';
import type { Disposable } from '../core/lifecycle.ts';
import {
  clampRenderScale,
  DEFAULT_GRAPHICS_QUALITY,
  DEFAULT_LIGHTING_PRESET,
  DEFAULT_RENDER_SCALE,
  storeGraphicsPreferences,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import { School, phases, schoolScenario } from '../gameplay/navalSchool.ts';
import { createMissionScenario } from '../gameplay/missions.ts';
import { TRAINING_SCENARIO, type Scenario } from '../gameplay/trainingScenario.ts';
import { getLocale, setLocale, storeLocale, t } from '../i18n/index.ts';
import { MenuScene } from '../rendering/menuScene.ts';
import type { DebugMode } from '../ui/debugOverlay.ts';
import { MainMenu } from '../ui/mainMenu.ts';
import type { PlayerSettingsAdapter } from '../ui/settingsPanel.ts';
import { TouchHelm } from '../ui/touchHelm.ts';
import { safeLocalStorage, UiPreferenceStore } from '../ui/uiPreferences.ts';
import { helpReference } from './controls.ts';
import { GameSession } from './gameSession.ts';

export interface GameAppOptions {
  readonly engine: AbstractEngine;
  readonly uiRoot: HTMLElement;
  readonly focusTarget?: HTMLElement;
  readonly window?: Window;
  readonly scheduler?: FrameScheduler;
  readonly scenario?: Scenario;
  readonly bindings?: KeyBindings;
  readonly attachCameraControls?: boolean;
  readonly quality?: GraphicsQuality;
  readonly renderScale?: number;
  readonly lighting?: LightingPreset;
  readonly onQualityChange?: (quality: GraphicsQuality) => void;
  readonly onRenderScaleChange?: (renderScale: number) => void;
  readonly debugMode?: DebugMode;
  readonly navalSandbox?: boolean;
  /** Dev-only: show the depth/seabed/pressure test panel (`?depthtest`). */
  readonly depthTestPanel?: boolean;
  /** Dev-only: show the ocean & underwater optics validation panel (`?oceantest`). */
  readonly oceanTestPanel?: boolean;
  /** Dev-only: show the enemy G-class destroyer sandbox controls & overlay (`?destroyer`). */
  readonly destroyerSandbox?: boolean;
  /** Dev-only: show the encounter inspector and triggers (`?encounter`). */
  readonly encounterDebug?: boolean;
  /** Dev-only: show the Naval AI & target acquisition debug mode (`?aidebug`, off by default). */
  readonly navalAiDebug?: boolean;
  /** Dev-only: show the audiovisual naval impact test panel (`?impacttest`). */
  readonly impactTestPanel?: boolean;
  /** Dev-only: visualize camera collision volumes, desired vs resolved eye (`?camdebug`). */
  readonly cameraCollisionDebug?: boolean;
  /** Dev-only: show hull volumes, contacts and blows (`?colliders`). */
  readonly hullContactDebug?: boolean;
  /** Optional deterministic vessel hull-resistance seed override. */
  readonly vesselSeed?: number;
  readonly webGLVersion?: number;
  readonly gpuDescription?: string;
  /** Open on the cinematic title screen; patrols start from it and return to it. */
  readonly mainMenu?: boolean;
  /** Title screen without animation (prefers-reduced-motion). */
  readonly reducedMotion?: boolean;
  readonly onFatalError: (error: unknown) => void;
}

/**
 * App-lifetime composition: input devices and visual preferences persist across
 * scenario restarts; each restart disposes the previous GameSession completely
 * before creating a new one. The engine is owned by the caller (main.ts).
 */
export class GameApp implements Disposable {
  readonly actions = new ActionState();
  readonly #options: GameAppOptions;
  readonly #audio: GameAudio;
  readonly #keyboard: KeyboardInput;
  readonly #touchHelm: TouchHelm;
  readonly #uiPrefs = new UiPreferenceStore(safeLocalStorage());
  readonly #uiSounds: UiSounds;
  readonly #menuMusic: MenuMusic;
  readonly #patrolMusic: PatrolMusic;
  #session: GameSession | null = null;
  #menu: MainMenu | null = null;
  #menuScene: MenuScene | null = null;
  #scenario: Scenario;
  #school: School | undefined;
  #quality: GraphicsQuality;
  #renderScale: number;
  #lighting: LightingPreset;
  #disposed = false;
  #sessionCount = 0;

  constructor(options: GameAppOptions) {
    this.#options = options;
    this.#scenario = options.scenario ?? TRAINING_SCENARIO;
    this.#quality = options.quality ?? DEFAULT_GRAPHICS_QUALITY;
    this.#renderScale = clampRenderScale(options.renderScale ?? DEFAULT_RENDER_SCALE);
    this.#lighting = options.lighting ?? this.#scenario.initialLighting ?? DEFAULT_LIGHTING_PRESET;
    const host = options.window ?? window;
    this.#audio = new GameAudio(host);
    this.#uiSounds = new UiSounds({
      master: () => this.#audio.settings,
      ui: () => this.#uiPrefs.value.uiVolume,
    });
    this.#keyboard = new KeyboardInput(
      this.actions,
      host,
      options.bindings ?? DEFAULT_KEY_BINDINGS,
    );
    this.#touchHelm = new TouchHelm(options.uiRoot, this.actions);
    this.#menuMusic = new MenuMusic({ settings: () => this.#audio.settings });
    this.#patrolMusic = new PatrolMusic({ settings: () => this.#audio.settings });
    try {
      if (options.mainMenu) this.#showMainMenu(false);
      else this.#session = this.#createSession();
    } catch (error) {
      this.#menuScene?.dispose();
      this.#menuScene = null;
      this.#menuMusic.dispose();
      this.#patrolMusic.dispose();
      this.#touchHelm.dispose();
      this.#keyboard.dispose();
      this.#uiSounds.dispose();
      this.#audio.dispose();
      throw error;
    }
  }

  get session(): GameSession | null {
    return this.#session;
  }

  /** The title screen while it is shown (diagnostics/tests). */
  get mainMenu(): MainMenu | null {
    return this.#menu;
  }

  /** Dedicated 3D main-menu scene while active (null on low-end fallback or in gameplay). */
  get menuScene(): MenuScene | null {
    return this.#menuScene;
  }

  get sessionCount(): number {
    return this.#sessionCount;
  }

  get quality(): GraphicsQuality {
    return this.#quality;
  }

  get renderScale(): number {
    return this.#renderScale;
  }

  get lighting(): LightingPreset {
    return this.#lighting;
  }

  restart(openMenu = false): void {
    if (this.#disposed) return;
    this.#session?.dispose();
    this.#session = null;
    this.#keyboard.setFreeCameraCapture(false);
    this.actions.reset();
    this.#session = this.#createSession(openMenu);
  }

  /** Replaces the active scenario (used by the dev depth-testing panel) and restarts cleanly. */
  loadScenario(scenario: Scenario): void {
    if (this.#disposed) return;
    this.#scenario = scenario;
    this.restart(false);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#menu?.dispose();
    this.#menu = null;
    this.#disposeMenuScene();
    this.#menuMusic.dispose();
    this.#session?.dispose();
    this.#session = null;
    this.#patrolMusic.dispose();
    this.#keyboard.setFreeCameraCapture(false);
    this.#touchHelm.dispose();
    this.#keyboard.dispose();
    this.#uiSounds.dispose();
    this.#audio.dispose();
    this.actions.reset();
  }

  #shouldUse3DMenuScene(): boolean {
    return this.#quality !== 'low';
  }

  #createMenuScene(
    initialPhase: 'gate' | 'menu' = 'gate',
    initialCinematicState?:
      'PERISCOPE_IDLE' | 'CINEMATIC_TRANSITION' | 'SUBMARINE_REVEAL' | 'MAIN_MENU_IDLE',
  ): MenuScene | null {
    if (!this.#shouldUse3DMenuScene()) return null;
    const o = this.#options;
    try {
      return new MenuScene(o.engine, {
        quality: this.#quality,
        reducedMotion: o.reducedMotion ?? false,
        initialPhase,
        ...(initialCinematicState ? { initialCinematicState } : {}),
        ...(o.scheduler ? { scheduler: o.scheduler } : {}),
        ...(o.window ? { host: o.window } : {}),
      });
    } catch {
      return null;
    }
  }

  #disposeMenuScene(): void {
    this.#menuScene?.dispose();
    this.#menuScene = null;
  }

  #playerSettingsAdapter(): PlayerSettingsAdapter {
    const o = this.#options;
    const audio = this.#audio;
    return {
      read: () => ({
        locale: getLocale(),
        audio: audio.settings,
        graphics: { quality: this.#quality, renderScale: this.#renderScale },
        ui: this.#uiPrefs.value,
      }),
      onAudioPreview: (nextAudio, uiVolume) => {
        audio.setSettings(nextAudio, { persist: false });
        this.#uiPrefs.update({ uiVolume }, { persist: false });
        if (this.#menu) this.#menuMusic.refresh();
      },
      onApply: (next) => {
        if (next.locale !== getLocale()) {
          setLocale(next.locale);
          storeLocale(safeLocalStorage(), next.locale);
          const doc = o.uiRoot.ownerDocument;
          if (doc?.documentElement) doc.documentElement.lang = next.locale;
          this.#touchHelm.refreshLanguage();
        }

        audio.setSettings(next.audio, { persist: true });
        if (this.#menu) this.#menuMusic.refresh();

        this.#uiPrefs.update(next.ui, { persist: true });

        const prevQuality = this.#quality;
        const prevScale = this.#renderScale;
        this.#quality = next.graphics.quality;
        this.#renderScale = clampRenderScale(next.graphics.renderScale);
        storeGraphicsPreferences(safeLocalStorage(), {
          quality: this.#quality,
          renderScale: this.#renderScale,
        });
        if (this.#quality !== prevQuality) {
          o.onQualityChange?.(this.#quality);
          const menu = this.#menu;
          if (menu) {
            if (this.#quality === 'low') {
              this.#disposeMenuScene();
              menu.setBackdropMode(false);
            } else if (this.#menuScene) {
              this.#menuScene.setQuality(this.#quality);
            } else {
              this.#menuScene = this.#createMenuScene(
                menu.phase === 'gate' ? 'gate' : 'menu',
                menu.cinematicState,
              );
              menu.setBackdropMode(this.#menuScene !== null);
            }
          }
          if (this.#session && this.#session.quality !== this.#quality) {
            this.#session.setQuality(this.#quality);
          }
        }
        if (this.#renderScale !== prevScale) {
          o.onRenderScaleChange?.(this.#renderScale);
        }
      },
    };
  }

  #showMainMenu(skipGate: boolean, openMissions = false): void {
    this.#session?.dispose();
    this.#session = null;
    this.#menu?.dispose();
    this.#disposeMenuScene();
    this.#keyboard.setFreeCameraCapture(false);
    this.actions.reset();
    const o = this.#options;
    const audio = this.#audio;
    this.#menuScene = this.#createMenuScene(skipGate ? 'menu' : 'gate');
    const bindings = o.bindings ?? DEFAULT_KEY_BINDINGS;
    const trainingCourse = new School(safeLocalStorage());
    const menu = new MainMenu(o.uiRoot, {
      schoolPhase: () => t(trainingCourse.step?.title ?? phases[0]),
      ...(o.window ? { host: o.window } : {}),
      getControls: () => helpReference(bindings),
      skipGate,
      openMissions,
      reducedMotion: o.reducedMotion ?? false,
      use3DBackdrop: this.#menuScene !== null,
      quality: this.#quality,
      settings: this.#playerSettingsAdapter(),
      getThemeTime: () => this.#menuMusic.themeTimeS,
      onEngage: () => {
        if (!skipGate) {
          this.#menuScene?.setCinematicState('CINEMATIC_TRANSITION');
          this.#menuMusic.playPeriscopeTransition();
        }
        this.#menuMusic.start();
      },
      onCameraSwitch: () => {
        this.#menuScene?.setCinematicState('SUBMARINE_REVEAL');
        this.#menuMusic.enterSurfaceReveal();
      },
      onRevealComplete: () => {
        this.#menuScene?.setCinematicState('MAIN_MENU_IDLE');
      },
      onPanelChange: (panel) => this.#menuMusic.showCredits(panel === 'credits'),
      onDepart: () => {
        this.#menuScene?.setPhase('departing');
        this.#menuMusic.stop();
        this.#menuMusic.playAlarm();
      },
      onStart: (mission, training) => {
        if (this.#disposed || this.#menu !== menu) return;
        this.#school = training ? trainingCourse : undefined;
        if (this.#school && !this.#school.step) this.#school.start(0);
        this.#scenario = this.#school
          ? schoolScenario(this.#school.step!.phase)
          : mission
            ? createMissionScenario(mission)
            : (o.scenario ?? TRAINING_SCENARIO);
        // Release all menu-specific 3D rendering resources before constructing the patrol scene.
        this.#disposeMenuScene();
        // Keys pressed on the title screen must not reach the patrol.
        this.actions.reset();
        try {
          this.#session = this.#createSession();
        } catch (error) {
          o.onFatalError(error);
          return;
        }
        // The title screen gesture already unlocked playback (sticky activation).
        audio.unlock();
        menu.lift();
        o.focusTarget?.focus({ preventScroll: true });
      },
      playSound: (sound) => this.#uiSounds.play(sound),
    });
    this.#menu = menu;
    // Start the main theme and restrained ocean ambience as soon as the title screen loads
    // (if browser autoplay blocks playback without a gesture, onEngage retries cleanly).
    if (!skipGate) {
      this.#menuMusic.start();
      this.#menuMusic.startPeriscopeAmbience();
    }
  }

  #createSession(startInMenu = false): GameSession {
    const o = this.#options;
    this.#sessionCount++;
    // Vary hull resistance across sessions unless a fixed seed was supplied.
    const sessionVesselSeed =
      this.#scenario.vesselSeed ?? o.vesselSeed ?? 194100 + this.#sessionCount * 7919;
    return new GameSession({
      engine: o.engine,
      uiRoot: o.uiRoot,
      input: this.actions,
      scenario: this.#scenario,
      ...(this.#school ? { school: this.#school } : {}),
      audio: this.#audio,
      music: this.#patrolMusic,
      vesselSeed: sessionVesselSeed,
      packSeed: Math.floor(Math.random() * 0x7fffffff),
      startInMenu,
      ...(o.window ? { window: o.window } : {}),
      ...(o.scheduler ? { scheduler: o.scheduler } : {}),
      ...(o.bindings ? { bindings: o.bindings } : {}),
      ...(o.focusTarget ? { focusTarget: o.focusTarget } : {}),
      attachCameraControls: o.attachCameraControls ?? true,
      quality: this.#quality,
      lighting:
        this.#school || this.#scenario.mission ? this.#scenario.initialLighting! : this.#lighting,
      settings: this.#playerSettingsAdapter(),
      onQualityChange: (quality) => {
        if (this.#quality === quality) return;
        this.#quality = quality;
        storeGraphicsPreferences(safeLocalStorage(), {
          quality: this.#quality,
          renderScale: this.#renderScale,
        });
        o.onQualityChange?.(quality);
      },
      onLightingChange: (lighting) => {
        this.#lighting = lighting;
      },
      onInputContextChange: (context) => this.#keyboard.setContext(context),
      trigger: (action) => this.actions.trigger(action),
      uiSounds: this.#uiSounds,
      uiPreferences: this.#uiPrefs,
      debugMode: this.#session === null ? (o.debugMode ?? 'off') : 'off',
      navalSandbox: o.navalSandbox ?? false,
      depthTestPanel: o.depthTestPanel ?? false,
      oceanTestPanel: o.oceanTestPanel ?? false,
      destroyerSandbox: o.destroyerSandbox ?? false,
      encounterDebug: o.encounterDebug ?? false,
      navalAiDebug: o.navalAiDebug ?? false,
      impactTestPanel: o.impactTestPanel ?? false,
      cameraCollisionDebug: o.cameraCollisionDebug ?? false,
      hullContactDebug: o.hullContactDebug ?? false,
      onScenarioOverride: (scenario) => this.loadScenario(scenario),
      onTorpedoDepthLockChange: (locked, reason) =>
        this.#touchHelm.setTorpedoLocked(locked, reason),
      webGLVersion: o.webGLVersion ?? 0,
      gpuDescription: o.gpuDescription ?? 'unknown',
      onRestartRequested: () => this.restart(false),
      onMissionSelection: () => this.#showMainMenu(true, true),
      mainMenu: o.mainMenu ?? false,
      onReturnToMenuRequested: () => (o.mainMenu ? this.#showMainMenu(true) : this.restart(true)),
      onFatalError: (error) => o.onFatalError(error),
    });
  }
}
