import { FlakSight } from '../ui/flakSight.ts';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { DEFAULT_AUDIO_SETTINGS, type AudioPerspective } from '../audio/audioConfig.ts';
import { commandVoice } from '../audio/commandVoice.ts';
import type { GameAudio, SpatialEmitterPose } from '../audio/gameAudio.ts';
import {
  createResolvedAudioListener,
  resolveCrewCoherentListener,
} from '../audio/listenerCoherence.ts';
import { MissionRun } from '../gameplay/missionRun.ts';
import {
  MissionWatch,
  noticeText,
  orders,
  packSignalText,
  showMissionReport,
} from '../ui/missionViews.ts';
import { MusicDirector } from '../audio/musicDirector.ts';
import type { PatrolMusic } from '../audio/patrolMusic.ts';
import type { UiSounds } from '../audio/uiSounds.ts';
import { GameLoop, type FrameScheduler } from '../core/gameLoop.ts';
import {
  HELM_ACTIONS,
  STATION_ACTIONS,
  type ActionSource,
  type InputAction,
} from '../core/input/actions.ts';
import type { InputContext } from '../core/input/inputContext.ts';
import { DEFAULT_KEY_BINDINGS, type KeyBindings } from '../core/input/keyBindings.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import {
  DEFAULT_RENDER_SCALE,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import type { Scenario } from '../gameplay/trainingScenario.ts';
import { getLocale, setLocale, t } from '../i18n/index.ts';
import { GameRenderer, type TorpedoTubeAudioEvent } from '../rendering/gameRenderer.ts';
import type { NavalSoundSink } from '../rendering/naval/navalEffects.ts';
import { NAVAL_FX_LAYERS, type NavalFxLayer } from '../rendering/naval/navalFxConfig.ts';
import {
  SHIP_CLASS_PROFILES,
  SHIP_PROFILE_IDS,
  SINKING_VARIANTS,
  isShipProfileId,
  isSinkingVariant,
} from '../rendering/naval/shipProfiles.ts';
import type { SinkingPhase } from '../rendering/naval/sinkingController.ts';
import type { CameraCollisionDebugViz } from '../rendering/debug/cameraCollisionDebugViz.ts';
import type { HullContactDebugViz } from '../rendering/debug/hullContactDebugViz.ts';
import { TARGET_SUBMARINE_ENTITY_ID } from '../simulation/targetingSystem.ts';
import type { PerceptionDebugVisualizer } from '../rendering/ships/perceptionDebugViz.ts';
import {
  DEFAULT_FIXED_DT_S,
  DEFAULT_SUBMARINE_CONFIG,
  TIME_COMPRESSION_RATES,
  type SubmarineConfig,
} from '../simulation/config.ts';
import { hullPointY } from '../simulation/hullSinkingDynamics.ts';
import { getLightingVisibilityProfile } from '../simulation/navalAiConfig.ts';
import { reserveImmersion } from '../simulation/diving.ts';
import { clamp } from '../simulation/math.ts';
import { tallySinkings } from '../simulation/ships.ts';
import { Simulation } from '../simulation/simulation.ts';
import { jointZ } from '../simulation/structuralDamage.ts';
import { isTorpedoDepthExceeded } from '../simulation/torpedoes.ts';
import type { Command, SimulationSnapshot } from '../simulation/types.ts';
import { getVesselClassConfig } from '../simulation/vesselClasses.ts';
import { visibilityForLightingPreset } from '../simulation/vesselPerception.ts';
import { DeckGunAimAssist } from '../ui/deckGunAimAssist.ts';
import { DebugOverlay, type DebugMode } from '../ui/debugOverlay.ts';
import type { DestroyerSandboxPanel } from '../ui/destroyerSandboxPanel.ts';
import type { EncounterDebugPanel } from '../ui/encounterDebugPanel.ts';
import type { ImpactTestPanel } from '../ui/impactTestPanel.ts';
import type { NavalAiDebugPanel } from '../ui/navalAiDebugPanel.ts';
import { formatHeading, formatTorpedoDepthLimitMessage } from '../ui/format.ts';
import { bearingDeg, distanceM, formatRange } from '../ui/chartStation.ts';
import { GameOverOverlay, type GameOverChoice, type GameOverStats } from '../ui/gameOverOverlay.ts';
import { HelmController } from '../ui/helmController.ts';
import { Hud, type HudHost, type HudMode, type HudView } from '../ui/hud.ts';
import type { NavalSandboxControls, NavalSandboxPanel } from '../ui/navalSandboxPanel.ts';
import type {
  OceanTestOpticalState,
  OceanTestPanel,
  OceanTestPanelControls,
} from '../ui/oceanTestPanel.ts';
import { PauseMenu, type PauseMenuChoice } from '../ui/pauseMenu.ts';
import type { PlayerSettingsAdapter } from '../ui/settingsPanel.ts';
import {
  inputContextFor,
  STATION_FOR_ACTION,
  STATIONS,
  stationAvailability,
  type StationId,
} from '../ui/stations.ts';
import { safeLocalStorage, UiPreferenceStore, type UiPreferences } from '../ui/uiPreferences.ts';
import { type School, schoolScenario } from '../gameplay/navalSchool.ts';
import { SchoolPanel } from '../ui/schoolPanel.ts';
import { freeRoamKeyHints, helpReference, keyHints } from './controls.ts';

const FLAK_SHOT = { type: 'fireFlak' } as const;

export interface GameSessionDeps {
  readonly engine: AbstractEngine;
  readonly uiRoot: HTMLElement;
  readonly input: ActionSource;
  readonly scenario: Scenario;
  readonly school?: School;
  readonly audio?: GameAudio;
  /** Patrol soundtrack; the session picks the mood every frame. */
  readonly music?: PatrolMusic;
  readonly scheduler?: FrameScheduler;
  readonly window?: Window;
  readonly config?: SubmarineConfig;
  readonly fixedDtS?: number;
  readonly bindings?: KeyBindings;
  readonly attachCameraControls?: boolean;
  readonly quality?: GraphicsQuality;
  readonly lighting?: LightingPreset;
  /** Shared player settings bridge (synchronized with the main menu). */
  readonly settings?: PlayerSettingsAdapter;
  readonly onQualityChange?: (quality: GraphicsQuality) => void;
  readonly onLightingChange?: (lighting: LightingPreset) => void;
  /** Keyboard layer for the active station (Free Roam, optics or command). */
  readonly onInputContextChange?: (context: InputContext) => void;
  /** Fires a semantic action as if its key was pressed (on-screen controls). */
  readonly trigger?: (action: InputAction) => void;
  readonly uiSounds?: UiSounds;
  readonly uiPreferences?: UiPreferenceStore;
  readonly debugMode?: DebugMode;
  /** Development builds only: show the naval VFX sandbox panel (`?navalfx`). */
  readonly navalSandbox?: boolean;
  readonly webGLVersion?: number;
  readonly gpuDescription?: string;
  /** Element to focus after menus close so the keyboard reaches the game again. */
  readonly focusTarget?: HTMLElement;
  /** Optional vessel hull-resistance seed override (defaults to scenario seed or deterministic default). */
  readonly vesselSeed?: number;
  /** Seed of the allied boats' decisions. A fresh one makes every patrol unfold differently. */
  readonly packSeed?: number;
  /** Start paused with the scenario menu open (used when returning to menu from Game Over). */
  readonly startInMenu?: boolean;
  /** Development builds only: show the depth/pressure testing scenario panel (`?depthtest`). */
  readonly depthTestPanel?: boolean;
  /** Development builds only: show the ocean & underwater optics validation panel (`?oceantest`). */
  readonly oceanTestPanel?: boolean;
  /** Development builds only: show the G-class destroyer sandbox controls & entity overlay (`?destroyer`). */
  readonly destroyerSandbox?: boolean;
  /** Development builds only: show the encounter inspector and triggers (`?encounter`). */
  readonly encounterDebug?: boolean;
  /** Development builds only: show the Naval AI debug panel & 3D rings (`?aidebug`, off by default). */
  readonly navalAiDebug?: boolean;
  /** Development builds only: show the audiovisual naval impact test panel (`?impacttest`). */
  readonly impactTestPanel?: boolean;
  /** Development builds only: visualize camera collision volumes & desired/resolved eye (`?camdebug`). */
  readonly cameraCollisionDebug?: boolean;
  /** Development builds only: show hull volumes, contacts and blows (`?colliders`). */
  readonly hullContactDebug?: boolean;
  /** Callback invoked when the dev depth-test panel applies a fresh scenario configuration. */
  readonly onScenarioOverride?: (scenario: Scenario) => void;
  /** Called only when torpedo controls cross the operational depth lock threshold (for TouchHelm). */
  readonly onTorpedoDepthLockChange?: (locked: boolean, reason: string) => void;
  readonly onRestartRequested: () => void;
  /** A title screen exists: the pause menu offers to return to it. */
  readonly mainMenu?: boolean;
  readonly onMissionSelection?: () => void;
  readonly onReturnToMenuRequested?: () => void;
  readonly onFatalError: (error: unknown) => void;
}

/** Seconds of external cinematic view after implosion before the fade to black starts. */
export const GAME_OVER_CINEMATIC_S = 2.6;
/** Duration of the fade to black before presenting the SUBMARINE LOST modal. */
export const GAME_OVER_FADE_S = 1.4;

/**
 * One playthrough of a scenario: simulation + renderer + HUD + menus + loop.
 * Everything it creates is released by dispose(); restarting the scenario means
 * disposing this session and creating a new one (AC-05).
 */
export class GameSession implements Disposable {
  readonly simulation: Simulation;
  readonly loop: GameLoop;
  readonly #bag = new DisposableBag();
  readonly #deps: GameSessionDeps;
  readonly #renderer: GameRenderer;
  readonly #helm: HelmController;
  readonly #hud: Hud;
  readonly #pauseMenu: PauseMenu;
  readonly #gameOver: GameOverOverlay;
  readonly #debug: DebugOverlay;
  readonly #pending: Command[] = [];
  readonly #commandBuffer: Command[] = [];
  readonly #propulsionBuffer: SpatialEmitterPose[] = [];
  readonly #musicDirector = new MusicDirector();
  readonly #resolvedListener = createResolvedAudioListener();
  #previous: SimulationSnapshot;
  #current: SimulationSnapshot;
  readonly #school?: SchoolPanel;
  #sandboxPanel: NavalSandboxPanel | null = null;
  #oceanTestPanel: OceanTestPanel | null = null;
  #destroyerPanel: DestroyerSandboxPanel | null = null;
  #encounterPanel: EncounterDebugPanel | null = null;
  #navalAiDebugPanel: NavalAiDebugPanel | null = null;
  #impactTestPanel: ImpactTestPanel | null = null;
  #perceptionViz: PerceptionDebugVisualizer | null = null;
  #cameraCollisionViz: CameraCollisionDebugViz | null = null;
  #hullContactViz: HullContactDebugViz | null = null;
  #disposed = false;
  #implosionActive = false;
  #implosionElapsedS = 0;
  #gameOverShown = false;
  readonly #mission?: MissionRun;
  readonly #watch?: MissionWatch;
  #lightSecond = -1;
  #lastTorpedoDepthLocked: boolean | null = null;
  #lastSimStepMs = 0;
  #lastRenderMs = 0;
  #lastFps = 60;
  readonly #prefs: UiPreferenceStore;
  readonly #gunAssist: DeckGunAimAssist;
  readonly #flakSight = new FlakSight();
  #flakTouch = false;
  #flakKey = false;
  readonly #gunImpactNdc = { x: 0, y: 0 };
  #gunAssistActive = false;
  readonly #view: HudView = {
    cameraMode: 'orbit',
    freeRoamSpeedMps: 0,
    station: 'command',
    opticBearingDeg: 0,
    opticPitchDeg: 0,
    magnification: 1,
    binoculars: false,
    quality: 'medium',
    stripInsetPx: 0,
    timeScale: 1,
  };
  #station: StationId = 'command';
  #hudMode: HudMode = 'full';
  #timeIndex = 0;
  /** The next pause should open the menu (Esc, tab hidden) rather than a tactical pause. */
  #openMenuOnPause = false;

  constructor(deps: GameSessionDeps) {
    this.#deps = deps;
    const config = deps.config ?? DEFAULT_SUBMARINE_CONFIG;
    const fixedDtS = deps.fixedDtS ?? DEFAULT_FIXED_DT_S;
    const bindings = deps.bindings ?? DEFAULT_KEY_BINDINGS;
    const audio = deps.audio;

    const bathymetry = deps.scenario.bathymetry ?? config.bathymetry;
    const vesselSeed = deps.scenario.vesselSeed ?? deps.vesselSeed ?? 96;
    const lightingProfile = deps.lighting ? getLightingVisibilityProfile(deps.lighting) : undefined;
    const perception = deps.scenario.perception
      ? {
          ...(deps.lighting
            ? {
                lightingPreset: deps.lighting,
                visibilityFactor: visibilityForLightingPreset(deps.lighting),
                fogDensityAir: lightingProfile?.fogDensityAir,
              }
            : {}),
          ...deps.scenario.perception,
        }
      : undefined;
    this.simulation = new Simulation(
      deps.scenario.initialSubmarine,
      config,
      deps.scenario.initialShips,
      {
        bathymetry,
        vesselSeed,
        ...(deps.scenario.aviation ? { aviation: deps.scenario.aviation } : {}),
        ...(deps.scenario.wolfpack ? { wolfpack: deps.scenario.wolfpack } : {}),
        ...(deps.packSeed === undefined ? {} : { packSeed: deps.packSeed }),
        ...(deps.scenario.aviation && !deps.scenario.mission && deps.lighting
          ? {
              initialAirLighting: {
                lightingPreset: deps.lighting,
                visibilityFactor: visibilityForLightingPreset(deps.lighting),
              },
            }
          : {}),
        ...(perception ? { perception } : {}),
        ...(deps.scenario.initialGroups ? { groups: deps.scenario.initialGroups } : {}),
        ...(deps.scenario.groupConfig ? { groupConfig: deps.scenario.groupConfig } : {}),
        ...(deps.scenario.wreckRetentionS !== undefined
          ? { wreckRetentionS: deps.scenario.wreckRetentionS }
          : {}),
        ...(deps.scenario.encounters ? { encounters: deps.scenario.encounters } : {}),
      },
    );
    this.#previous = this.simulation.snapshot;
    this.#current = this.simulation.snapshot;
    this.#helm = new HelmController(config);
    this.#prefs = deps.uiPreferences ?? new UiPreferenceStore(safeLocalStorage());

    try {
      this.#renderer = this.#bag.use(
        new GameRenderer(deps.engine, {
          fixedDtS,
          attachCameraControls: deps.attachCameraControls ?? true,
          bathymetry,
          ...(deps.quality ? { quality: deps.quality } : {}),
          ...(deps.lighting ? { lighting: deps.lighting } : {}),
          ...(deps.scenario.mission?.environment === 'atlanticNight' &&
          deps.scenario.mission.fogDensityAir !== undefined
            ? { atlanticFogDensity: deps.scenario.mission.fogDensityAir }
            : {}),
        }),
      );
      const applyCameraPrefs = (prefs: UiPreferences): void => {
        this.#renderer.setCameraMotionScale(prefs.reducedCameraMotion ? 0.25 : 1);
        this.#renderer.setDeckGunSensitivity(prefs.gunSensitivity);
      };
      applyCameraPrefs(this.#prefs.value);
      this.#bag.add(this.#prefs.subscribe(applyCameraPrefs));
      this.#gunAssist = new DeckGunAimAssist(
        config.deckGun,
        config.dive.surfacedDraughtM,
        deps.scenario.mission?.sightingRangeM,
      );
      this.#view.deckGunAim = this.#gunAssist.view;
      this.#hud = this.#bag.use(
        new Hud(deps.uiRoot, {
          scenarioTitle: deps.scenario.title,
          scenarioSummary: deps.scenario.summary,
          ...(deps.scenario.mission
            ? {
                missionOrders: orders(deps.scenario.mission).join(' '),
                startTimeS: deps.scenario.mission.startTimeS,
                ...(deps.scenario.mission.environment === 'atlanticNight'
                  ? { identificationRangeM: deps.scenario.mission.sightingRangeM }
                  : {}),
              }
            : {}),
          config,
          totalTorpedoes:
            deps.scenario.initialSubmarine.torpedoSystem?.initialTotal ??
            deps.scenario.initialSubmarine.torpedoesRemaining,
          totalSternTorpedoes: deps.scenario.initialSubmarine.sternTorpedoesRemaining,
          bindings,
          controls: helpReference(bindings),
          helmHints: keyHints(bindings),
          freeRoamHints: freeRoamKeyHints(bindings),
          prefs: this.#prefs,
          host: this.#hudHost,
        }),
      );
      const mission = deps.scenario.mission;
      if (mission) {
        this.#mission = new MissionRun(mission, (kind, detail) => {
          if (detail?.report) {
            this.#hud.addContactReport(detail.report);
            this.#pending.push({
              type: 'reportConvoyContact',
              contactId: detail.report.groupId ?? detail.report.name,
              name: detail.report.name,
              positionM: detail.report.positionM,
              courseDeg: detail.report.courseDeg,
              speedMps: detail.report.speedMps,
              timeS: detail.report.timeS,
            });
          }
          const { source, text } = noticeText(kind, detail, this.#current.submarine.positionM);
          this.#hud.report(t(source), text, this.#current.timeS, 'event');
        });
        this.#watch = new MissionWatch();
        this.#hud.log.element.querySelector('.comms-toggle')!.after(this.#watch.element);
        this.#watch.update(this.#mission, this.#current.submarine.positionM.x);
      }
      const settingsAdapter: PlayerSettingsAdapter = deps.settings ?? {
        read: () => ({
          locale: getLocale(),
          audio: audio ? audio.settings : { ...DEFAULT_AUDIO_SETTINGS },
          graphics: { quality: this.#renderer.quality, renderScale: DEFAULT_RENDER_SCALE },
          ui: this.#prefs.value,
        }),
        onAudioPreview: (nextAudio, uiVolume) => {
          audio?.setSettings(nextAudio, { persist: false });
          this.#prefs.update({ uiVolume }, { persist: false });
        },
        onApply: (next) => {
          if (next.locale !== getLocale()) setLocale(next.locale);
          audio?.setSettings(next.audio, { persist: true });
          this.#prefs.update(next.ui, { persist: true });
          if (next.graphics.quality !== this.#renderer.quality) {
            this.setQuality(next.graphics.quality);
          }
        },
      };
      this.#pauseMenu = this.#bag.use(
        new PauseMenu(deps.uiRoot, {
          ...(deps.window ? { host: deps.window } : {}),
          scenarioTitle: deps.scenario.title,
          getControls: () => helpReference(bindings),
          settings: settingsAdapter,
          ...(!mission && !deps.school
            ? {
                scenarioConfig: {
                  readLighting: () => this.#renderer.lighting,
                  onLightingChange: (lighting) => this.setLighting(lighting),
                },
              }
            : {}),
          allowMainMenu: Boolean(deps.mainMenu && deps.onReturnToMenuRequested),
          onClose: this.#onMenuClosed,
          ...(deps.uiSounds ? { playSound: (sound) => deps.uiSounds?.play(sound) } : {}),
        }),
      );
      if (deps.school) {
        deps.school.prepareBoat();
        this.#school = this.#bag.use(
          new SchoolPanel(
            deps.uiRoot,
            deps.school,
            bindings,
            this.#current,
            (phase) => {
              queueMicrotask(() => {
                if (!this.#disposed) deps.onScenarioOverride?.(schoolScenario(phase));
              });
            },
            () => deps.focusTarget?.focus({ preventScroll: true }),
          ),
        );
      }
      this.#gameOver = this.#bag.use(
        new GameOverOverlay(deps.uiRoot, {
          scenarioTitle: deps.scenario.title,
          onChoice: this.#onGameOverChoice,
        }),
      );
      this.#debug = this.#bag.use(
        new DebugOverlay(
          deps.uiRoot,
          { webGLVersion: deps.webGLVersion ?? 0, gpu: deps.gpuDescription ?? 'unknown' },
          deps.debugMode ?? 'off',
        ),
      );
      this.#renderer.setNavigationVectors(this.#debug.mode === 'vectors');
      this.loop = new GameLoop(
        { tick: this.#tick, frame: this.#frame, error: this.#onLoopError },
        deps.scheduler,
        { fixedDtS },
      );
      this.#bag.add(() => this.loop.stop());
      this.#bag.listen(document, 'visibilitychange', this.#onVisibilityChange);
      if (audio) {
        this.#bag.add(() => audio.endSession());
        audio.beginSession(this.#current, config);
      }
      const music = deps.music;
      if (music) {
        this.#musicDirector.reset(this.#current);
        this.#bag.add(() => music.stop());
      }
    } catch (error) {
      this.#bag.dispose();
      throw error;
    }

    // The sandbox UI and its import are compiled out of production builds.
    if (import.meta.env.DEV && deps.navalSandbox) {
      void import('../ui/navalSandboxPanel.ts').then(({ NavalSandboxPanel }) =>
        this.#mountNavalSandbox(NavalSandboxPanel),
      );
    }
    if (import.meta.env.DEV && deps.oceanTestPanel) {
      void import('../ui/oceanTestPanel.ts').then(({ OceanTestPanel }) =>
        this.#mountOceanTestPanel(OceanTestPanel),
      );
    }
    if (import.meta.env.DEV && deps.depthTestPanel && deps.onScenarioOverride) {
      const onApply = deps.onScenarioOverride;
      void import('../ui/depthTestPanel.ts').then(({ DepthTestPanel }) => {
        if (this.#disposed) return;
        this.#bag.use(
          new DepthTestPanel(
            this.#deps.uiRoot,
            {
              initialBathymetry: bathymetry,
              initialDepthM: this.#current.submarine.depthM,
              initialHullIntegrity: this.#current.submarine.pressure?.hullIntegrity ?? 1,
              onApply,
            },
            () => this.#deps.focusTarget?.focus({ preventScroll: true }),
          ),
        );
      });
    }
    if (import.meta.env.DEV && deps.encounterDebug) {
      void import('../ui/encounterDebugPanel.ts').then(({ EncounterDebugPanel }) => {
        if (this.#disposed) return;
        const panel = this.#bag.use(
          new EncounterDebugPanel(
            this.#deps.uiRoot,
            {
              issue: (command) => this.issue(command),
              restart: () => this.#deps.onRestartRequested(),
              toggleFreeRoam: () =>
                this.selectStation(this.#station === 'external' ? 'command' : 'external'),
            },
            () => this.#deps.focusTarget?.focus({ preventScroll: true }),
          ),
        );
        this.#encounterPanel = panel;
        panel.update(this.#current, 1);
      });
    }
    if (import.meta.env.DEV && deps.destroyerSandbox) {
      void Promise.all([
        import('../ui/destroyerSandboxPanel.ts'),
        import('../rendering/ships/perceptionDebugViz.ts'),
      ]).then(([{ DestroyerSandboxPanel }, { PerceptionDebugVisualizer }]) => {
        if (this.#disposed) return;
        const viz = this.#bag.use(new PerceptionDebugVisualizer(this.#renderer.scene, true));
        this.#perceptionViz = viz;
        viz.update(this.#current.ships, this.#current.submarine, this.#current.artillery);
        const panel = this.#bag.use(
          new DestroyerSandboxPanel(
            this.#deps.uiRoot,
            {
              issue: (command) => this.issue(command),
              getShipPhase: (shipId) => this.#renderer.shipPhase(shipId),
              toggleFreeRoam: () =>
                this.selectStation(this.#station === 'external' ? 'command' : 'external'),
              inspectSection: (shipId, localZ, underwater) => {
                const ship = this.#current.ships.find((s) => s.id === shipId);
                if (!ship) return;
                const layout = getVesselClassConfig(ship.shipClass).structure;
                const motion = ship.hullMotion;
                const body =
                  layout && motion?.fore && localZ >= jointZ(layout, motion.brokenJoint)
                    ? motion.fore
                    : motion?.aft;
                if (
                  !this.#renderer.navalSandbox.inspect(underwater ? 'underClose' : 'closeup', {
                    shipId,
                    forwardM: localZ + (body?.zShift ?? 0),
                    heightM: body ? hullPointY(body, 0, 0, localZ) : 0,
                  })
                )
                  return;
                this.#helm.reset();
                this.#station = 'external';
                this.#deps.onInputContextChange?.('freeRoam');
              },
              resetScenario: () => this.#deps.onRestartRequested(),
              ...(this.#deps.onScenarioOverride
                ? { loadScenario: this.#deps.onScenarioOverride }
                : {}),
              setPerceptionVizVisible: (visible) => this.#perceptionViz?.setVisible(visible),
              isPerceptionVizVisible: () => this.#perceptionViz?.visible ?? false,
              setFunnelMarkersVisible: (visible) => this.#renderer.setShipDebugMarkers(visible),
            },
            this.#current.ships.find((s) => s.role !== 'merchant') ?? this.#current.ships[0],
            this.#current.perception,
            () => this.#deps.focusTarget?.focus({ preventScroll: true }),
          ),
        );
        this.#destroyerPanel = panel;
        panel.update(this.#current, 1);
      });
    }

    if (import.meta.env.DEV && deps.navalAiDebug) {
      void Promise.all([
        import('../ui/navalAiDebugPanel.ts'),
        import('../rendering/ships/perceptionDebugViz.ts'),
      ]).then(([{ NavalAiDebugPanel }, { PerceptionDebugVisualizer }]) => {
        if (this.#disposed) return;
        if (!this.#perceptionViz) {
          const viz = this.#bag.use(new PerceptionDebugVisualizer(this.#renderer.scene, true));
          this.#perceptionViz = viz;
          viz.update(this.#current.ships);
        }
        const panel = this.#bag.use(
          new NavalAiDebugPanel(
            this.#deps.uiRoot,
            {
              issue: (command) => this.issue(command),
              toggleFreeRoam: () =>
                this.selectStation(this.#station === 'external' ? 'command' : 'external'),
              setVizVisible: (visible) => this.#perceptionViz?.setVisible(visible),
              isVizVisible: () => this.#perceptionViz?.visible ?? false,
              getPerfStats: () => ({
                activeParticles: this.#renderer.activeNavalParticles,
                simUpdateMs: this.#lastSimStepMs,
                renderFrameMs: this.#lastRenderMs,
                fps: this.#lastFps,
              }),
            },
            () => this.#deps.focusTarget?.focus({ preventScroll: true }),
          ),
        );
        this.#navalAiDebugPanel = panel;
        panel.update(this.#current, 1);
      });
    }

    if (import.meta.env.DEV && deps.impactTestPanel) {
      void import('../ui/impactTestPanel.ts').then(({ ImpactTestPanel }) => {
        if (this.#disposed) return;
        const panel = this.#bag.use(
          new ImpactTestPanel(
            this.#deps.uiRoot,
            {
              trigger: (kind) => this.#renderer.triggerImpactTest(kind),
              clear: () => this.#renderer.clearImpactTests(),
              inspect: (view) => {
                if (this.#renderer.inspectImpactView(view)) {
                  this.#helm.reset();
                  this.#station = 'external';
                  this.#deps.onInputContextChange?.('freeRoam');
                } else if (view === 'orbit') {
                  this.#station = 'command';
                  this.#deps.onInputContextChange?.('command');
                }
              },
              quality: () => this.quality,
              setQuality: (quality) => this.setQuality(quality),
              perspective: () => this.#listeningPerspective(),
              diagnostics: () => this.#renderer.impactDiagnostics,
              audioStatus: () => this.#deps.audio?.impactAudioStatus() ?? [],
              issue: (command) => this.issue(command),
              snapshot: () => this.#current,
              selectStation: (station) => this.selectStation(station),
              cycleExternalCamera: () => this.#renderer.cycleCamera(),
              cameraMode: () => this.#renderer.cameraMode,
            },
            () => this.#deps.focusTarget?.focus({ preventScroll: true }),
          ),
        );
        this.#impactTestPanel = panel;
      });
    }

    if (import.meta.env.DEV && deps.cameraCollisionDebug) {
      void import('../rendering/debug/cameraCollisionDebugViz.ts').then(
        ({ CameraCollisionDebugViz }) => {
          if (this.#disposed) return;
          const viz = this.#bag.use(new CameraCollisionDebugViz(this.#renderer.scene, true));
          this.#cameraCollisionViz = viz;
          this.#renderer.setCameraCollisionDebugHook((solver) => viz.update(solver));
          viz.update(this.#renderer.cameraCollision);
        },
      );
    }

    if (import.meta.env.DEV && deps.hullContactDebug) {
      void import('../rendering/debug/hullContactDebugViz.ts').then(({ HullContactDebugViz }) => {
        if (this.#disposed) return;
        this.#hullContactViz = this.#bag.use(new HullContactDebugViz(this.#renderer.scene));
      });
    }

    this.#hud.setTimeScaleLimits(false, TIME_COMPRESSION_RATES.length > 1);
    this.#syncTorpedoDepthLock();
    this.#updateHud();
    if (deps.startInMenu) {
      this.setPaused(true, true);
    }
    this.loop.start();
  }

  get isGameOver(): boolean {
    return this.#gameOverShown;
  }

  get navalExplosions(): number {
    return this.#renderer.navalExplosions;
  }

  shipPhase(id: string): SinkingPhase | null {
    return this.#renderer.shipPhase(id);
  }

  get snapshot(): SimulationSnapshot {
    return this.#current;
  }

  get cameraMode(): string {
    return this.#renderer.cameraMode;
  }

  get scene(): GameRenderer['scene'] {
    return this.#renderer.scene;
  }

  get quality(): GraphicsQuality {
    return this.#renderer.quality;
  }

  get lighting(): LightingPreset {
    return this.#renderer.lighting;
  }

  setQuality(quality: GraphicsQuality): void {
    if (this.#disposed) return;
    this.#renderer.setQuality(quality);
    this.#deps.onQualityChange?.(quality);
  }

  setLighting(lighting: LightingPreset): void {
    if (this.#disposed) return;
    this.#renderer.setLighting(lighting);
    const profile = getLightingVisibilityProfile(lighting);
    this.#pending.push({
      type: 'setPerceptionConfig',
      lightingPreset: lighting,
      visibilityFactor: visibilityForLightingPreset(lighting),
      fogDensityAir: profile.fogDensityAir,
    });
    this.#deps.onLightingChange?.(lighting);
  }

  /**
   * Queues a pause/resume order for the next simulation tick. `withMenu` opens the pause menu
   * once the pause lands (Esc, hidden tab); a tactical pause (Backspace) keeps the HUD live.
   */
  setPaused(paused: boolean, withMenu = paused): void {
    if (this.#disposed) return;
    if (paused) this.#flakTouch = this.#flakKey = false;
    if (paused) this.#deps.audio?.pause();
    this.#openMenuOnPause = paused && withMenu;
    this.#pending.push({ type: 'pause', paused });
  }

  get station(): StationId {
    return this.#station;
  }

  get timeScale(): number {
    return this.loop.timeScale;
  }

  /** Queues a simulation command from an on-screen control (ignored while paused). */
  issue(command: Command): void {
    if (this.#disposed || this.#current.paused) return;
    this.#pending.push(command);
  }

  /**
   * Switches station: camera, keyboard context and HUD panel follow. Unavailable stations
   * (bridge while submerged) are refused with a crew report.
   */
  selectStation(id: StationId): void {
    if (this.#disposed) return;
    const availability = stationAvailability(id, this.#current);
    if (!availability.available) {
      this.#hud.report(t('source.controlRoom'), `${availability.reason}.`, this.#current.timeS);
      return;
    }
    const camera = STATIONS[id].camera;
    const wasFreeRoam = this.#renderer.isFreeRoam;
    const lastStation = this.#station;
    if (lastStation !== id) {
      if (lastStation === 'deckGun')
        this.#pending.push({ type: 'setDeckGunManned', manned: false });
      if (lastStation === 'flak') {
        this.#flakTouch = this.#flakKey = false;
        this.#pending.push({ type: 'setFlakManned', manned: false });
      }
    }
    if (
      camera === 'freeRoam' ||
      camera === 'bridge' ||
      camera === 'periscope' ||
      camera === 'deckGun'
    ) {
      this.#renderer.setCameraMode(camera);
    } else if (this.#renderer.cameraMode !== 'orbit' && this.#renderer.cameraMode !== 'chase') {
      this.#renderer.returnToFollowCamera();
    }
    if ((id === 'deckGun' || id === 'flak') && lastStation !== id) {
      const gun = this.#current.submarine[id];
      this.#renderer.seedDeckGunCameraAim(
        gun?.azimuthDeg ?? 0,
        gun?.elevationDeg ?? 2,
        id === 'flak',
      );
      this.#pending.push({
        type: id === 'flak' ? 'setFlakManned' : 'setDeckGunManned',
        manned: true,
      });
    }
    if (wasFreeRoam !== this.#renderer.isFreeRoam) {
      this.#helm.reset();
      for (const action of HELM_ACTIONS) this.#deps.input.consumePresses(action);
    }
    this.#station = id;
    this.#deps.onInputContextChange?.(inputContextFor(id));
  }

  /** Steps time compression through `TIME_COMPRESSION_RATES`. */
  stepTimeScale(direction: 1 | -1): void {
    this.#setTimeIndex(this.#timeIndex + direction);
  }

  /** Queues a manual periscope raise/lower toggle for the next simulation tick. */
  togglePeriscope(): void {
    if (this.#disposed || this.#current.paused) return;
    let currentRaised = this.#current.submarine.periscopeRaised;
    for (let i = this.#pending.length - 1; i >= 0; i--) {
      const cmd = this.#pending[i];
      if (cmd?.type === 'setPeriscope') {
        currentRaised = cmd.raised;
        break;
      }
    }
    this.#pending.push({ type: 'setPeriscope', raised: !currentRaised });
  }

  /** Queues a torpedo shutter open/close toggle for the next simulation tick. */
  toggleTorpedoDoor(): void {
    if (this.#disposed || this.#current.paused) return;
    this.#pending.push({ type: 'toggleTorpedoDoor' });
  }

  /** Queues a bow test torpedo launch order for the next simulation tick. */
  launchTorpedo(): void {
    if (this.#disposed || this.#current.paused) return;
    this.#pending.push({ type: 'launchTorpedo' });
  }

  /** Queues a stern (Tube V) test torpedo launch order for the next simulation tick. */
  launchSternTorpedo(): void {
    if (this.#disposed || this.#current.paused) return;
    this.#pending.push({ type: 'launchSternTorpedo' });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#deps.onInputContextChange?.('command');
    this.#bag.dispose();
  }

  readonly #tick = (dtS: number): void => {
    if (this.#mission?.result && this.#mission.result.outcome !== 'lost') return;
    const imploded = Boolean(this.#current.submarine.pressure?.imploded);
    const helmCommands = this.#helm.update(this.#deps.input, this.#current, dtS, {
      suppressHelm: this.#renderer.isFreeRoam || imploded,
    });
    let commands: readonly Command[] = imploded ? [] : helmCommands;
    if (
      !imploded &&
      this.#station === 'flak' &&
      !this.#hud.helpOpen &&
      !this.#current.paused &&
      (this.#flakTouch ||
        (this.#flakKey && this.#deps.input.isHeld('fireDeckGun')) ||
        this.#renderer.deckGunCamera?.triggerHeld)
    )
      this.#pending.push(FLAK_SHOT);
    if (this.#pending.length > 0) {
      const buffer = this.#commandBuffer;
      buffer.length = 0;
      buffer.push(...this.#pending, ...(imploded ? [] : helmCommands));
      this.#pending.length = 0;
      commands = buffer;
    }
    this.#previous = this.#current;
    const simT0 = this.#navalAiDebugPanel ? performance.now() : 0;
    this.#current = this.simulation.step(dtS, commands);
    this.#school?.update(this.#current, this.#station);
    const sky = this.#current.aviation;
    if (sky && !this.#current.paused) {
      for (const notice of sky.notices) {
        if (
          notice === 'hit' ||
          notice === 'down' ||
          notice === 'friendlyHit' ||
          notice === 'dive'
        ) {
          this.#flakSight.notice = notice;
          this.#flakSight.untilS = this.#current.timeS + 2;
        }
        let text = t(`air.${notice}`);
        if (notice === 'recon' && sky.report) {
          const here = this.#current.submarine.positionM;
          const { positionM, name } = sky.report;
          text +=
            ' ' +
            t('air.fix', {
              name,
              bearing: formatHeading(Math.round(bearingDeg(here, positionM)) % 360),
              range: formatRange(distanceM(here, positionM)),
            });
        }
        this.#hud.report(
          t(notice === 'recon' ? 'mission.radio' : 'source.bridge'),
          text,
          this.#current.timeS,
          notice === 'dive' || notice === 'enemy' ? 'alert' : 'event',
        );
      }
      if (sky.report && sky.report !== this.#previous.aviation?.report)
        this.#hud.addContactReport(sky.report);
    }
    for (const message of this.#current.wolfpack?.received ?? []) {
      const signal = packSignalText(message);
      if (!signal) continue;
      const { source, text, urgent } = signal;
      this.#hud.report(source, text, this.#current.timeS, urgent ? 'event' : 'report');
    }
    if (simT0 > 0) this.#lastSimStepMs = performance.now() - simT0;
    if (this.#mission) {
      this.#mission.update(this.#current, this.#pending);
      this.#updateMissionLighting(this.#mission);
    }
    if (
      !this.#current.paused &&
      (this.#previous.submarine.torpedoDoorState === 'OPEN' ||
        this.#previous.submarine.torpedoDoorState === 'OPENING') &&
      this.#current.submarine.torpedoDoorState === 'CLOSING' &&
      isTorpedoDepthExceeded(this.#current.submarine.depthM, this.simulation.config)
    ) {
      this.#deps.uiSounds?.play('relay');
    }
    this.#syncTorpedoDepthLock();
    this.#deps.audio?.update(this.#current);
    if (commands.length && this.#deps.audio) {
      const cue = commandVoice(commands, this.#previous, this.#current, this.simulation.config);
      if (cue) this.#deps.audio.playCommandVoice(cue);
    }
  };

  readonly #frame = (alpha: number, frameDtS: number): void => {
    if (this.#disposed) return;
    const input = this.#deps.input;
    if (this.#mission) {
      const run = this.#mission;
      if (run.result && run.result.outcome !== 'lost') {
        this.#showDebrief(run);
        return;
      }
      this.#watch?.update(run, this.#current.submarine.positionM.x);
    }
    this.#updateImplosionSequence(frameDtS);
    if (this.#mission && this.#gameOverShown) return;
    this.#updateMusic(frameDtS);
    if (!this.#implosionActive) {
      this.#handleInput(input);
      this.#syncStation();
    }

    if (
      !this.#implosionActive &&
      this.#current.paused &&
      this.#openMenuOnPause &&
      !this.#pauseMenu.isOpen
    ) {
      this.#openMenuOnPause = false;
      this.#pauseMenu.open();
    }
    if (this.#school) {
      const camera = this.#renderer.orbitCamera;
      this.#school.view(
        this.#renderer.cameraMode,
        camera.alpha,
        camera.beta,
        this.#renderer.orbitRadius,
        this.#pauseMenu.isOpen,
        this.#renderer.binoculars,
      );
    }

    this.#hullContactViz?.update(
      this.simulation.collisions,
      this.#current,
      this.simulation.config.dive.surfacedDraughtM,
      this.#renderer.listenerPose.x,
      this.#renderer.listenerPose.z,
    );
    const renderT0 = this.#navalAiDebugPanel ? performance.now() : 0;
    this.#renderer.render(
      this.#previous,
      this.#current,
      alpha,
      frameDtS,
      input,
      this.loop.timeScale,
    );
    if (renderT0 > 0) {
      this.#lastRenderMs = performance.now() - renderT0;
      if (frameDtS > 0.0005) this.#lastFps = 1 / frameDtS;
    }
    if (
      !this.#implosionActive &&
      !this.#current.paused &&
      (this.#station === 'deckGun' || this.#station === 'flak')
    ) {
      const aim = this.#renderer.consumeDeckGunAim();
      if (aim) {
        this.#pending.push({
          type: this.#station === 'flak' ? 'setFlakAim' : 'setDeckGunAim',
          azimuthDeg: aim.azimuthDeg,
          elevationDeg: aim.elevationDeg,
        });
      }
      if (this.#renderer.consumeDeckGunFire() && !this.#hud.helpOpen) {
        this.#pending.push(this.#station === 'flak' ? FLAK_SHOT : { type: 'fireDeckGun' });
      }
    }
    const audio = this.#deps.audio;
    if (audio) {
      const sub = this.#current.submarine;
      const diveCfg = this.simulation.config.dive;
      const resolved = resolveCrewCoherentListener(
        {
          station: this.#station,
          isFreeRoam: this.#renderer.isFreeRoam,
          cameraPose: this.#renderer.listenerPose,
          cameraWaterBlend: this.#renderer.cameraWaterBlend,
          submarine: {
            x: sub.positionM.x,
            z: sub.positionM.z,
            depthM: sub.depthM,
            headingDeg: sub.headingDeg,
            surfacedDraughtM: diveCfg.surfacedDraughtM,
            immersion: clamp(reserveImmersion(sub.depthM, diveCfg), 0, 1),
          },
        },
        this.#resolvedListener,
      );
      audio.setListenerWater(resolved.waterBlend);
      audio.setListenerPerspective(resolved.perspective, resolved.periscope);
      audio.setListenerPose(
        resolved.x,
        resolved.y,
        resolved.z,
        resolved.forwardX,
        resolved.forwardY,
        resolved.forwardZ,
      );
    }
    this.#renderer.drainNavalSounds(this.#onNavalSound);
    this.#renderer.drainTorpedoAudioEvents(this.#onTorpedoAudioEvent);
    if (audio) {
      this.#renderer.forEachMovingTorpedoTube((tube, x, y, z) => {
        audio.updateTorpedoTubePosition(tube, x, y, z);
      });
      this.#propulsionBuffer.length = 0;
      this.#renderer.forEachTorpedoPropulsion((em) => {
        this.#propulsionBuffer.push(em);
      });
      audio.syncTorpedoPropulsion(this.#propulsionBuffer);
      if (this.#current.aviation) audio.syncAircraft(this.#current.aviation.flights);

      const a = this.#renderer.navalAmbience;
      audio.setNavalAmbience(
        a.fire,
        a.fireX,
        a.fireY,
        a.fireZ,
        a.bubbles,
        a.bubblesX,
        a.bubblesY,
        a.bubblesZ,
      );
    }
    this.#perceptionViz?.update(
      this.#current.ships,
      this.#current.submarine,
      this.#current.artillery,
      this.#current.depthCharges,
      this.#current.depthChargeEvents,
    );
    this.#sandboxPanel?.update(frameDtS);
    this.#oceanTestPanel?.update(frameDtS);
    this.#destroyerPanel?.update(this.#current, frameDtS);
    this.#encounterPanel?.update(this.#current, frameDtS);
    this.#navalAiDebugPanel?.update(this.#current, frameDtS);
    this.#impactTestPanel?.update(frameDtS);
    this.#updateHud(frameDtS);
    this.#debug.update(
      frameDtS,
      () => this.#renderer.getStats(),
      this.loop.droppedSteps,
      this.#current,
      this.#cameraCollisionViz?.visible ? this.#renderer.cameraCollisionDiagnostics : undefined,
    );
  };

  readonly #hudHost: HudHost = {
    trigger: (action) => this.#deps.trigger?.(action),
    issue: (command) => this.issue(command),
    selectStation: (id) => this.selectStation(id),
    closeStation: () => this.selectStation('command'),
    requestMenu: () => {
      if (this.#current.paused) this.#pauseMenu.open();
      else this.setPaused(true, true);
    },
    toggleTacticalPause: () => this.setPaused(!this.#current.paused, false),
    stepTimeScale: (direction) => this.stepTimeScale(direction),
    setOpticBearing: (deg) => this.#renderer.setOpticBearing(deg),
    setFlakTrigger: (held) => {
      this.#flakTouch = held && !this.#current.paused && this.#station === 'flak';
      if (this.#flakTouch) this.#pending.push(FLAK_SHOT);
    },
    cycleGunZoom: () => this.#renderer.cycleDeckGunZoom(),
    toggleDeckGunOptics: () => this.#renderer.toggleDeckGunOptics(),
    stepDeckGunOpticalZoom: () => this.#renderer.stepDeckGunOpticalZoom(),
    focusGame: () => this.#deps.focusTarget?.focus({ preventScroll: true }),
    playUi: (kind) => this.#deps.uiSounds?.play(kind),
    onStripInsetChange: (insetPx) => this.#renderer.setPeriscopeBottomInset(insetPx),
  };

  #handleInput(input: ActionSource): void {
    const paused = this.#current.paused;
    if (input.consumePresses('toggleFreeRoam') > 0 && !paused) {
      this.selectStation(this.#station === 'external' ? 'command' : 'external');
    }
    for (const action of STATION_ACTIONS) {
      if (input.consumePresses(action) === 0) continue;
      if (action === 'stationComms') {
        this.#hud.toggleCommsHistory();
        continue;
      }
      const target = STATION_FOR_ACTION[action];
      if (!target) continue;
      const requestedLogTab =
        action === 'stationOrders' ? 'orders' : action === 'stationLog' ? 'journal' : null;
      const alreadyOpen =
        target !== 'command' &&
        !this.#hud.helpOpen &&
        this.#station === target &&
        (requestedLogTab === null || this.#hud.logTab === requestedLogTab);
      if (alreadyOpen) {
        this.selectStation('command');
        continue;
      }
      if (this.#hud.helpOpen) this.#hud.toggleHelp();
      if (requestedLogTab !== null) this.#hud.openLogTab(requestedLogTab);
      this.selectStation(target);
    }
    if (input.consumePresses('binoculars') > 0) {
      if (this.#station !== 'bridge') {
        this.selectStation('bridge');
        if ((this.#station as StationId) === 'bridge') this.#renderer.setBinoculars(true);
      } else {
        this.#renderer.setBinoculars(!this.#renderer.binoculars);
      }
    }
    if (input.consumePresses('opticZoom') > 0) {
      if (this.#station === 'deckGun' || this.#station === 'flak') {
        this.#renderer.cycleDeckGunZoom();
      } else if (this.#station === 'bridge' || this.#station === 'periscope') {
        this.#renderer.cycleOpticZoom();
      }
    }
    if (input.consumePresses('fireDeckGun') > 0 && !paused && !this.#hud.helpOpen) {
      if (this.#station === 'deckGun') this.#pending.push({ type: 'fireDeckGun' });
      if (this.#station === 'flak') {
        this.#flakKey = true;
        this.#pending.push(FLAK_SHOT);
      }
    }
    if (input.consumePresses('help') > 0) this.#hud.toggleHelp();
    if (input.consumePresses('toggleHud') > 0) {
      this.#hudMode = this.#hudMode === 'hidden' ? 'full' : 'hidden';
    }
    if (input.consumePresses('toggleIllumination') > 0) {
      const night = this.#prefs.value.illumination === 'night';
      this.#prefs.update({ illumination: night ? 'standard' : 'night' });
    }
    if (input.consumePresses('cycleCamera') > 0) this.#renderer.cycleCamera();
    if (input.consumePresses('toggleDebug') > 0) {
      this.#renderer.setNavigationVectors(this.#debug.toggle() === 'vectors');
    }
    if (input.consumePresses('tacticalPause') > 0) this.setPaused(!paused, false);
    if (input.consumePresses('timeFaster') > 0) this.stepTimeScale(1);
    if (input.consumePresses('timeSlower') > 0) this.stepTimeScale(-1);
    if (input.consumePresses('togglePause') > 0) {
      // Esc: close what is open first (help, panel, optic, free camera), then the menu.
      if (this.#pauseMenu.isOpen) return;
      if (this.#hud.helpOpen) this.#hud.toggleHelp();
      else if (this.#station !== 'command') this.selectStation('command');
      else if (paused) this.#pauseMenu.open();
      else this.setPaused(true, true);
    }
  }

  /** Follows the simulation: leaves the bridge when diving, cancels compression on alarms. */
  #syncStation(): void {
    const current = this.#current;
    if (this.#station === 'bridge' && !stationAvailability('bridge', current).available) {
      this.selectStation('command');
      this.#hud.report(t('source.bridge'), t('report.bridgeCleared'), current.timeS);
    }
    if (this.#station === 'flak' && !stationAvailability('flak', current).available) {
      this.selectStation('command');
      this.#hud.report(
        t('station.flak.label'),
        t(current.submarine.flak?.state === 'DESTROYED' ? 'flak.destroyed' : 'flak.cleared'),
        current.timeS,
        'alert',
      );
    }
    if (this.#station === 'deckGun' && !stationAvailability('deckGun', current).available) {
      this.selectStation('command');
      const destroyed = current.submarine.deckGun?.state === 'DESTROYED';
      this.#hud.report(
        t('source.deckGun'),
        t(destroyed ? 'report.deckGunDestroyed' : 'report.deckGunCleared'),
        current.timeS,
        destroyed ? 'alert' : 'report',
      );
    }
    if (this.#station === 'periscope' && !stationAvailability('periscope', current).available) {
      this.selectStation('command');
      this.#hud.report(
        t('source.controlRoom'),
        t('report.periscopeDisabled'),
        current.timeS,
        'alert',
      );
    }
    const hit = current.impacts.some(
      (impact) =>
        impact.timeS === current.timeS &&
        (impact.ownerId ?? TARGET_SUBMARINE_ENTITY_ID) === TARGET_SUBMARINE_ENTITY_ID,
    );
    // Hull contacts stay exact at any rate; the captain needs real time to react to one.
    const colliding =
      Boolean(current.collisionWarning) ||
      (current.collisionContacts ?? []).some(
        (c) => c.aId === TARGET_SUBMARINE_ENTITY_ID || c.bId === TARGET_SUBMARINE_ENTITY_ID,
      );
    if (this.#timeIndex > 0 && (current.submarine.dive.emergency || hit || colliding)) {
      this.#setTimeIndex(0);
      this.#hud.report(t('source.controlRoom'), t('report.timeCancelled'), current.timeS, 'alert');
    }
  }

  #setTimeIndex(index: number): void {
    const next = Math.min(TIME_COMPRESSION_RATES.length - 1, Math.max(0, index));
    if (next === this.#timeIndex) return;
    this.#timeIndex = next;
    this.loop.setTimeScale(TIME_COMPRESSION_RATES[next] ?? 1);
    this.#hud.setTimeScaleLimits(next > 0, next < TIME_COMPRESSION_RATES.length - 1);
  }

  #updateHud(frameDtS = 0): void {
    const view = this.#view;
    const renderer = this.#renderer;
    view.cameraMode = renderer.cameraMode;
    view.freeRoamSpeedMps = renderer.freeRoamSpeedMps;
    view.station = this.#station;
    view.opticBearingDeg = renderer.opticBearingDeg;
    view.opticPitchDeg = renderer.opticPitchDeg;
    view.magnification = renderer.opticMagnification;
    view.binoculars = renderer.binoculars;
    view.deckGunOptical = renderer.deckGunOpticalView;
    view.deckGunMagnification = renderer.deckGunMagnification;
    view.deckGunFovRad = renderer.deckGunFovRad;
    view.deckGunBoreNdcX = renderer.deckGunBoreNdcX;
    view.deckGunBoreNdcY = renderer.deckGunBoreNdcY;
    view.deckGunPointerLocked = renderer.deckGunPointerLocked;
    view.deckGunReticleLit = renderer.lighting === 'night';
    this.#updateGunAssist(frameDtS);
    view.quality = renderer.quality;
    view.stripInsetPx = this.#hud.stripInsetPx;
    view.timeScale = this.loop.timeScale;
    view.submarineProjection = renderer.submarineProjection;
    view.frameDtS = frameDtS;
    view.cinematic = this.#implosionActive;
    view.impactShock = renderer.impactShockLevel;
    view.periscopeOpticalShock = renderer.periscopeOpticalShock;
    view.cameraPose = renderer.listenerPose;
    const stressLevel = this.#current.submarine.pressure?.stressLevel;
    const elecStatus = this.#current.submarine.damage?.subsystems?.electricalSystems.status;
    const emergencyLight =
      this.#current.submarine.dive.emergency ||
      stressLevel === 'dangerous' ||
      stressLevel === 'critical' ||
      elecStatus === 'critical' ||
      elecStatus === 'inoperative';
    const illumination = emergencyLight ? 'emergency' : this.#prefs.value.illumination;
    this.#hud.update(this.#current, view, this.#hudMode, illumination);
    this.#school?.afterHud(this.#station);
  }

  /** Refreshes the deck gun sight readings (after the frame is drawn, so they match it). */
  #updateGunAssist(frameDtS: number): void {
    const assist = this.#gunAssist;
    const gun = this.#renderer.deckGunCamera;
    if (gun && this.#station === 'flak') {
      this.#flakSight.update(
        this.#current,
        gun,
        this.simulation.config.flak,
        this.#prefs.value.navalAimAssist,
      );
      this.#view.flakSight = this.#flakSight;
    }
    if (!gun || this.#station === 'flak') {
      if (this.#gunAssistActive) assist.reset();
      this.#gunAssistActive = false;
      return;
    }
    this.#gunAssistActive = true;
    assist.update(
      this.#current,
      this.#prefs.value.navalAimAssist,
      gun.eye,
      gun.lineOfSight,
      this.#current.paused ? 0 : frameDtS,
    );
    const v = assist.view;
    if (!v.impactValid) return;
    gun.projectToNdc(v.impactM.x, v.impactM.y, v.impactM.z, this.#gunImpactNdc);
    v.impactNdcX = this.#gunImpactNdc.x;
    v.impactNdcY = this.#gunImpactNdc.y;
  }

  /** Synchronizes touch torpedo control locks strictly on state transitions (zero per-frame calls). */
  #syncTorpedoDepthLock(): void {
    const locked = isTorpedoDepthExceeded(this.#current.submarine.depthM, this.simulation.config);
    if (locked === this.#lastTorpedoDepthLocked) return;
    this.#lastTorpedoDepthLocked = locked;
    this.#deps.onTorpedoDepthLockChange?.(
      locked,
      formatTorpedoDepthLimitMessage(this.simulation.config.maxTorpedoOperationalDepth),
    );
  }

  /**
   * Picks the soundtrack mood in real time. Pausing freezes the score, except the loss
   * elegy, which keeps playing under the Game Over dossier (the patrol is paused there).
   */
  #updateMusic(frameDtS: number): void {
    const music = this.#deps.music;
    if (!music) return;
    const paused = this.#current.paused;
    if (!paused) {
      const mood = this.#musicDirector.update(this.#current, frameDtS);
      music.setMood(
        this.#mission?.withdrawing &&
          (mood === 'surfaceCalm' ||
            mood === 'submergedCalm' ||
            mood === 'tension' ||
            mood === 'chase')
          ? 'withdrawal'
          : mood,
      );
    }
    music.setPlaying(!paused || music.mood === 'lost');
  }

  /** Drives the 5-step catastrophic submarine loss -> cinematic -> fade -> Game Over sequence. */
  #updateImplosionSequence(frameDtS: number): void {
    const pressure = this.#current.submarine.pressure;
    if (!pressure?.imploded) return;

    if (!this.#implosionActive) {
      this.#implosionActive = true;
      this.#implosionElapsedS = 0;
      this.#setTimeIndex(0);
      this.#helm.reset();
      if (this.#pauseMenu.isOpen) this.#pauseMenu.close();
      this.#station = 'command';
      this.#hudMode = 'hidden';
      this.#deps.onInputContextChange?.('command');
      this.#renderer.frameImplosionCinematic();
    }

    if (this.#gameOverShown) return;
    this.#implosionElapsedS += Math.max(0, frameDtS);

    if (this.#implosionElapsedS > GAME_OVER_CINEMATIC_S) {
      const fadeProgress = (this.#implosionElapsedS - GAME_OVER_CINEMATIC_S) / GAME_OVER_FADE_S;
      this.#gameOver.setFade(fadeProgress);
      if (fadeProgress >= 1) {
        if (this.#mission?.result) {
          this.#showDebrief(this.#mission);
          return;
        }
        this.#gameOverShown = true;
        this.#pending.push({ type: 'pause', paused: true });
        this.#gameOver.show(this.#collectGameOverStats());
      }
    }
  }

  #updateMissionLighting(run: MissionRun): void {
    const second = Math.floor(this.#current.timeS);
    if (second === this.#lightSecond) return;
    this.#lightSecond = second;
    const keys = run.definition.lighting;
    let i = 0;
    while (i + 1 < keys.length && keys[i + 1]!.atS <= second) i++;
    const a = keys[i]!,
      b = keys[i + 1];
    if ((!b || b.preset === a.preset) && this.#renderer.lighting === a.preset) return;
    const to = b?.preset ?? a.preset;
    const fraction = b ? (second - a.atS) / (b.atS - a.atS) : 0;
    this.#renderer.setLightingBlend(a.preset, to, fraction);
    const fog =
      (a.preset === 'night' ? run.definition.fogDensityAir : undefined) ??
      getLightingVisibilityProfile(a.preset).fogDensityAir;
    const visibility = visibilityForLightingPreset(a.preset);
    this.#pending.push({
      type: 'setPerceptionConfig',
      lightingPreset: a.preset,
      visibilityFactor: visibility + (visibilityForLightingPreset(to) - visibility) * fraction,
      fogDensityAir: fog + (getLightingVisibilityProfile(to).fogDensityAir - fog) * fraction,
    });
  }

  #showDebrief(run: MissionRun): void {
    if (this.#gameOverShown || !run.result) return;
    this.#gameOverShown = true;
    this.loop.stop();
    this.#deps.audio?.pause();
    if (run.result.outcome === 'success') this.#deps.music?.setMood('victory');
    else if (run.result.outcome === 'impossible') this.#deps.music?.setPlaying(false);
    this.#bag.use(
      showMissionReport(
        this.#deps.uiRoot,
        run.definition,
        run.result,
        this.#deps.onRestartRequested,
        this.#deps.onMissionSelection ??
          this.#deps.onReturnToMenuRequested ??
          this.#deps.onRestartRequested,
      ),
    );
  }

  #collectGameOverStats(): GameOverStats {
    const snap = this.#current;
    const implosion = snap.submarine.pressure?.implosion;
    const totals = tallySinkings(snap.ships, snap.wrecks);
    return {
      cause: implosion?.cause ?? 'pressureHullFailure',
      maxDepthReachedM: snap.patrol?.maxDepthReachedM ?? snap.submarine.depthM,
      collapseDepthM: implosion?.depthM ?? snap.submarine.depthM,
      patrolDurationS: implosion?.timeS ?? snap.timeS,
      distanceTravelledM: snap.patrol?.distanceTravelledM ?? 0,
      shipsSunk: totals.sunk,
      tonnageSunkGrt: totals.tonnageGrt,
    };
  }

  readonly #onGameOverChoice = (choice: GameOverChoice): void => {
    if (this.#disposed) return;
    if (choice === 'menu' && this.#deps.onReturnToMenuRequested) {
      this.#deps.onReturnToMenuRequested();
      return;
    }
    this.#deps.onRestartRequested();
  };

  #listeningPerspective(): AudioPerspective {
    const sub = this.#current.submarine;
    const diveCfg = this.simulation.config.dive;
    return resolveCrewCoherentListener(
      {
        station: this.#station,
        isFreeRoam: this.#renderer.isFreeRoam,
        cameraPose: this.#renderer.listenerPose,
        cameraWaterBlend: this.#renderer.cameraWaterBlend,
        submarine: {
          x: sub.positionM.x,
          z: sub.positionM.z,
          depthM: sub.depthM,
          headingDeg: sub.headingDeg,
          surfacedDraughtM: diveCfg.surfacedDraughtM,
          immersion: clamp(reserveImmersion(sub.depthM, diveCfg), 0, 1),
        },
      },
      this.#resolvedListener,
    ).perspective;
  }

  readonly #onTorpedoAudioEvent = (ev: TorpedoTubeAudioEvent): void => {
    const audio = this.#deps.audio;
    if (!audio) return;
    switch (ev.kind) {
      case 'unlock':
        audio.playTorpedoTubeCue('torpedoUnlock', ev.tube, ev.x, ev.y, ev.z, ev.concurrentMoving);
        break;
      case 'doorOpeningStart':
        audio.playTorpedoTubeCue(
          'torpedoDoorOpening',
          ev.tube,
          ev.x,
          ev.y,
          ev.z,
          ev.concurrentMoving,
        );
        break;
      case 'doorOpeningStop':
      case 'doorClosingStop':
        audio.stopTorpedoTubeMove(ev.tube);
        break;
      case 'openComplete':
        audio.playTorpedoTubeCue(
          'torpedoOpenComplete',
          ev.tube,
          ev.x,
          ev.y,
          ev.z,
          ev.concurrentMoving,
        );
        break;
      case 'launchImpact':
        // Layered torpedo launch audio:
        // 1. Submarine-bound heavy mechanical pneumatic impulse at t = 0.
        audio.playTorpedoTubeCue('torpedoLaunchImpact', ev.tube, ev.x, ev.y, ev.z, 1);
        // 2. Water-column muffled underwater launch transient at t = +20 ms as nose punches sea.
        audio.playTorpedoTubeCue('torpedoLaunchTransient', ev.tube, ev.x, ev.y, ev.z, 1, 1, 0.02);
        // 3. Submarine-bound metallic pressure-hull resonance (audible only in interior perspective).
        audio.playTorpedoTubeCue('torpedoInteriorResonance', ev.tube, ev.x, ev.y, ev.z, 1);
        break;
      case 'underwaterTurbulence':
        audio.playTorpedoTubeCue('torpedoTurbulence', ev.tube, ev.x, ev.y, ev.z, 1);
        break;
      case 'doorClosingStart':
        audio.playTorpedoTubeCue(
          'torpedoDoorClosing',
          ev.tube,
          ev.x,
          ev.y,
          ev.z,
          ev.concurrentMoving,
        );
        break;
      case 'closeComplete':
        audio.playTorpedoTubeCue(
          'torpedoCloseComplete',
          ev.tube,
          ev.x,
          ev.y,
          ev.z,
          ev.concurrentMoving,
        );
        // Subtle hull-conducted steel resonance on watertight seat slam in interior perspective.
        audio.playTorpedoTubeCue(
          'torpedoInteriorResonance',
          ev.tube,
          ev.x,
          ev.y,
          ev.z,
          ev.concurrentMoving,
          0.42,
        );
        break;
    }
  };

  readonly #onNavalSound: NavalSoundSink = (kind, x, y, z, intensity, shipClass, caliberMm) => {
    this.#deps.audio?.playNaval(kind, x, y, z, intensity, shipClass, caliberMm);
  };

  #mountNavalSandbox(Panel: typeof NavalSandboxPanel): void {
    if (this.#disposed) return;
    const sandbox = this.#renderer.navalSandbox;
    const controls: NavalSandboxControls = {
      profiles: SHIP_PROFILE_IDS.map((id) => ({ id, label: SHIP_CLASS_PROFILES[id].label })),
      variants: SINKING_VARIANTS,
      layers: NAVAL_FX_LAYERS,
      quality: () => this.quality,
      setQuality: (quality) => this.setQuality(quality),
      lighting: () => this.lighting,
      setLighting: (preset) => this.setLighting(preset),
      setProfile: (id, variant) => {
        if (!isShipProfileId(id)) return;
        sandbox.setProfile(id, variant && isSinkingVariant(variant) ? variant : undefined);
      },
      setDamage: (damage) => sandbox.setDamage(damage === 'gameplay' ? null : damage),
      setTimeScale: (scale) => sandbox.setTimeScale(scale),
      explode: () => sandbox.explode(),
      explodeHigh: () => sandbox.explodeHigh(),
      explodeUnderKeel: () => sandbox.explodeUnderKeel(),
      replay: () => sandbox.replay(),
      salvo: () => sandbox.salvo(),
      isLayerEnabled: (layer) =>
        (NAVAL_FX_LAYERS as readonly string[]).includes(layer)
          ? sandbox.isLayerEnabled(layer as NavalFxLayer)
          : true,
      setLayerEnabled: (layer, enabled) => {
        if ((NAVAL_FX_LAYERS as readonly string[]).includes(layer)) {
          sandbox.setLayerEnabled(layer as NavalFxLayer, enabled);
        }
      },
      reset: () => sandbox.reset(),
      inspect: (view) => {
        if (!sandbox.inspect(view)) return;
        this.#helm.reset();
        this.#station = 'external';
        this.#deps.onInputContextChange?.('freeRoam');
      },
      status: () =>
        `${sandbox.phase ?? '—'} · ${sandbox.variant ?? ''} · ${Math.round(sandbox.progress * 100)}%`,
    };
    this.#sandboxPanel = this.#bag.use(
      new Panel(this.#deps.uiRoot, controls, () =>
        this.#deps.focusTarget?.focus({ preventScroll: true }),
      ),
    );
  }

  #mountOceanTestPanel(Panel: typeof OceanTestPanel): void {
    if (this.#disposed) return;
    const sandbox = this.#renderer.navalSandbox;
    const eye = new Vector3();
    const target = new Vector3();
    let opticalOverrides: Partial<OceanTestOpticalState> = {};

    const controls: OceanTestPanelControls = {
      quality: () => this.quality,
      setQuality: (quality) => this.setQuality(quality),
      lighting: () => this.lighting,
      setLighting: (preset) => this.setLighting(preset),
      opticalState: () => {
        const cfg = this.#renderer.oceanOpticalConfig;
        return {
          waterTurbidity: opticalOverrides.waterTurbidity ?? cfg.waterTurbidity,
          sunRayIntensity: opticalOverrides.sunRayIntensity ?? cfg.sunRayIntensity,
          causticsIntensity: opticalOverrides.causticsIntensity ?? cfg.causticsIntensity,
          surfaceRefractionStrength:
            opticalOverrides.surfaceRefractionStrength ?? cfg.surfaceRefractionStrength,
          particleDensity: opticalOverrides.particleDensity ?? cfg.particleDensity,
        };
      },
      setOpticalState: (next) => {
        opticalOverrides = { ...opticalOverrides, ...next };
        this.#renderer.setOceanOpticalOverrides(opticalOverrides);
      },
      triggerSinking: () => sandbox.setDamage('heavilyDamaged'),
      hitShip: () => sandbox.explode(),
      resetShip: () => sandbox.reset(),
      setSinkingTimeScale: (scale) => sandbox.setTimeScale(scale),
      inspectView: (view) => {
        if (!sandbox.inspect(view)) return;
        this.#helm.reset();
        this.#station = 'external';
        this.#deps.onInputContextChange?.('freeRoam');
      },
      inspectDepth: (depthM) => {
        // Reload validation scenario with Type VIIC at requested depth and position Free Roam nearby.
        if (this.#deps.onScenarioOverride) {
          void import('../gameplay/oceanValidationScenario.ts').then(
            ({ createOceanValidationScenario }) => {
              this.#deps.onScenarioOverride?.(
                createOceanValidationScenario({ startingDepthM: depthM }),
              );
            },
          );
          return;
        }
        const sub = this.#current.submarine;
        eye.set(sub.positionM.x - 24, -depthM + 2, sub.positionM.z - 18);
        target.set(sub.positionM.x, -depthM + 1.5, sub.positionM.z);
        if (this.#renderer.inspectFrom(eye, target)) {
          this.#helm.reset();
          this.#station = 'external';
          this.#deps.onInputContextChange?.('freeRoam');
        }
      },
      telemetry: () => {
        const stats = this.#renderer.getStats();
        const camD = this.#renderer.cameraDepthM;
        const subD = this.#current.submarine.depthM;
        const shipP = sandbox.phase ?? '—';
        return [
          `Cam depth: ${camD.toFixed(1)} m | Sub: ${subD.toFixed(0)} m`,
          `Ship: ${shipP} (${Math.round(sandbox.progress * 100)}%)`,
          `FPS: ${stats.fps.toFixed(0)} | Meshes: ${stats.activeMeshes}`,
          `Quality: ${this.quality} | Light: ${this.lighting}`,
        ].join('\n');
      },
    };
    this.#oceanTestPanel = this.#bag.use(
      new Panel(this.#deps.uiRoot, controls, () =>
        this.#deps.focusTarget?.focus({ preventScroll: true }),
      ),
    );
  }

  readonly #onMenuClosed = (choice: PauseMenuChoice): void => {
    if (this.#disposed) return;
    this.#deps.focusTarget?.focus({ preventScroll: true });
    if (choice === 'restart') {
      this.#deps.onRestartRequested();
      return;
    }
    if (choice === 'menu' && this.#deps.onReturnToMenuRequested) {
      this.#deps.onReturnToMenuRequested();
      return;
    }
    this.setPaused(false);
  };

  readonly #onVisibilityChange = (): void => {
    if (document.hidden && !this.#implosionActive) {
      // Brief: pause when the tab is hidden and avoid time jumps on return.
      this.setPaused(true, true);
    }
    this.loop.resetClock();
  };

  readonly #onLoopError = (error: unknown): void => {
    this.#deps.onFatalError(error);
  };
}
