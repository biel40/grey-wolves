import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import type { GameAudio } from '../audio/gameAudio.ts';
import { GameLoop, type FrameScheduler } from '../core/gameLoop.ts';
import { HELM_ACTIONS, type ActionSource } from '../core/input/actions.ts';
import { DEFAULT_KEY_BINDINGS, type KeyBindings } from '../core/input/keyBindings.ts';
import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type { GraphicsQuality, LightingPreset } from '../core/visualSettings.ts';
import type { Scenario } from '../gameplay/trainingScenario.ts';
import { GameRenderer } from '../rendering/gameRenderer.ts';
import type { NavalSoundSink } from '../rendering/naval/navalEffects.ts';
import {
  SHIP_CLASS_PROFILES,
  SHIP_PROFILE_IDS,
  SINKING_VARIANTS,
  isShipProfileId,
  isSinkingVariant,
} from '../rendering/naval/shipProfiles.ts';
import type { SinkingPhase } from '../rendering/naval/sinkingController.ts';
import {
  DEFAULT_FIXED_DT_S,
  DEFAULT_SUBMARINE_CONFIG,
  type SubmarineConfig,
} from '../simulation/config.ts';
import { Simulation } from '../simulation/simulation.ts';
import type { Command, SimulationSnapshot } from '../simulation/types.ts';
import { DebugOverlay } from '../ui/debugOverlay.ts';
import { HelmController } from '../ui/helmController.ts';
import { Hud } from '../ui/hud.ts';
import type { NavalSandboxControls, NavalSandboxPanel } from '../ui/navalSandboxPanel.ts';
import { PauseMenu, type PauseMenuChoice } from '../ui/pauseMenu.ts';
import { controlsReference, freeRoamKeyHints, keyHints } from './controls.ts';

export interface GameSessionDeps {
  readonly engine: AbstractEngine;
  readonly uiRoot: HTMLElement;
  readonly input: ActionSource;
  readonly scenario: Scenario;
  readonly audio?: GameAudio;
  readonly scheduler?: FrameScheduler;
  readonly config?: SubmarineConfig;
  readonly fixedDtS?: number;
  readonly bindings?: KeyBindings;
  readonly attachCameraControls?: boolean;
  readonly quality?: GraphicsQuality;
  readonly lighting?: LightingPreset;
  readonly onQualityChange?: (quality: GraphicsQuality) => void;
  readonly onLightingChange?: (lighting: LightingPreset) => void;
  readonly onFreeRoamChange?: (active: boolean) => void;
  readonly debugVisible?: boolean;
  /** Development builds only: show the naval VFX sandbox panel (`?navalfx`). */
  readonly navalSandbox?: boolean;
  readonly webGLVersion?: number;
  readonly gpuDescription?: string;
  /** Element to focus after menus close so the keyboard reaches the game again. */
  readonly focusTarget?: HTMLElement;
  readonly onRestartRequested: () => void;
  readonly onFatalError: (error: unknown) => void;
}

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
  readonly #debug: DebugOverlay;
  readonly #pending: Command[] = [];
  readonly #commandBuffer: Command[] = [];
  #previous: SimulationSnapshot;
  #current: SimulationSnapshot;
  /** Menu was dismissed; ignore `paused` snapshots until the resume order lands. */
  #awaitingResume = false;
  #sandboxPanel: NavalSandboxPanel | null = null;
  #disposed = false;

  constructor(deps: GameSessionDeps) {
    this.#deps = deps;
    const config = deps.config ?? DEFAULT_SUBMARINE_CONFIG;
    const fixedDtS = deps.fixedDtS ?? DEFAULT_FIXED_DT_S;
    const bindings = deps.bindings ?? DEFAULT_KEY_BINDINGS;
    const audio = deps.audio;

    this.simulation = new Simulation(
      deps.scenario.initialSubmarine,
      config,
      deps.scenario.initialShips,
    );
    this.#previous = this.simulation.snapshot;
    this.#current = this.simulation.snapshot;
    this.#helm = new HelmController(config);

    try {
      this.#renderer = this.#bag.use(
        new GameRenderer(deps.engine, {
          fixedDtS,
          attachCameraControls: deps.attachCameraControls ?? true,
          ...(deps.quality ? { quality: deps.quality } : {}),
          ...(deps.lighting ? { lighting: deps.lighting } : {}),
        }),
      );
      this.#hud = this.#bag.use(
        new Hud(deps.uiRoot, {
          scenarioTitle: deps.scenario.title,
          maxDepthM: config.maxDepthM,
          totalTorpedoes: deps.scenario.initialSubmarine.torpedoesRemaining,
          totalSternTorpedoes: deps.scenario.initialSubmarine.sternTorpedoesRemaining,
          keyHints: keyHints(bindings),
          freeRoamHints: freeRoamKeyHints(bindings),
          onPauseRequested: () => this.setPaused(true),
          onPeriscopeToggle: () => this.togglePeriscope(),
          onTorpedoDoorToggle: () => this.toggleTorpedoDoor(),
        }),
      );
      this.#pauseMenu = this.#bag.use(
        new PauseMenu(deps.uiRoot, {
          scenarioTitle: deps.scenario.title,
          scenarioSummary: deps.scenario.summary,
          controls: controlsReference(bindings),
          quality: this.#renderer.quality,
          lighting: this.#renderer.lighting,
          ...(audio
            ? {
                audioSettings: {
                  ...audio.settings,
                  onVolumeChange: (volume: number) => audio.setVolume(volume),
                  onMutedChange: (muted: boolean) => audio.setMuted(muted),
                },
              }
            : {}),
          onQualityChange: (quality) => this.setQuality(quality),
          onLightingChange: (lighting) => this.setLighting(lighting),
          onClose: this.#onMenuClosed,
        }),
      );
      this.#debug = this.#bag.use(
        new DebugOverlay(
          deps.uiRoot,
          { webGLVersion: deps.webGLVersion ?? 0, gpu: deps.gpuDescription ?? 'unknown' },
          deps.debugVisible ?? false,
        ),
      );
      this.loop = new GameLoop(
        { tick: this.#tick, frame: this.#frame, error: this.#onLoopError },
        deps.scheduler,
        { fixedDtS },
      );
      this.#bag.add(() => this.loop.stop());
      this.#bag.listen(document, 'visibilitychange', this.#onVisibilityChange);
      if (audio) {
        this.#bag.add(() => audio.endSession());
        audio.beginSession(this.#current, config.dive.surfacedDraughtM);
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

    this.#hud.update(this.#current, this.#renderer.cameraMode, this.#renderer.freeRoamSpeedMps);
    this.loop.start();
  }

  /** Live naval explosions (diagnostics and tests). */
  get navalExplosions(): number {
    return this.#renderer.navalExplosions;
  }

  /** Sinking presentation phase of a ship (null if unknown). */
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
    this.#deps.onLightingChange?.(lighting);
  }

  /** Queues a pause/resume order for the next simulation tick. */
  setPaused(paused: boolean): void {
    if (this.#disposed) return;
    if (paused) this.#deps.audio?.pause();
    this.#pending.push({ type: 'pause', paused });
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
    this.#deps.onFreeRoamChange?.(false);
    this.#bag.dispose();
  }

  readonly #tick = (dtS: number): void => {
    const helmCommands = this.#helm.update(this.#deps.input, this.#current, dtS, {
      suppressHelm: this.#renderer.isFreeRoam,
    });
    let commands: readonly Command[] = helmCommands;
    if (this.#pending.length > 0) {
      const buffer = this.#commandBuffer;
      buffer.length = 0;
      buffer.push(...this.#pending, ...helmCommands);
      this.#pending.length = 0;
      commands = buffer;
    }
    this.#previous = this.#current;
    this.#current = this.simulation.step(dtS, commands);
    this.#deps.audio?.update(this.#current);
    if (!this.#current.paused) this.#awaitingResume = false;
  };

  readonly #frame = (alpha: number, frameDtS: number): void => {
    if (this.#disposed) return;
    const input = this.#deps.input;
    if (!this.#current.paused && input.consumePresses('toggleFreeRoam') > 0) {
      this.#renderer.toggleFreeRoam();
      this.#helm.reset();
      for (const action of HELM_ACTIONS) input.consumePresses(action);
      this.#deps.onFreeRoamChange?.(this.#renderer.isFreeRoam);
    } else if (this.#current.paused) {
      input.consumePresses('toggleFreeRoam');
    }

    if (input.consumePresses('cycleCamera') > 0) this.#renderer.cycleCamera();
    if (input.consumePresses('toggleDebug') > 0) this.#debug.toggle();
    if (input.consumePresses('togglePause') > 0) this.setPaused(!this.#current.paused);

    if (this.#current.paused && !this.#awaitingResume && !this.#pauseMenu.isOpen) {
      this.#pauseMenu.open();
    }

    this.#renderer.render(this.#previous, this.#current, alpha, frameDtS, input);
    const audio = this.#deps.audio;
    audio?.setListenerWater(this.#renderer.cameraWaterBlend);
    if (audio) {
      const pose = this.#renderer.listenerPose;
      audio.setListenerPose(pose.x, pose.y, pose.z, pose.forwardX, pose.forwardY, pose.forwardZ);
    }
    this.#renderer.drainNavalSounds(this.#onNavalSound);
    if (audio) {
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
    this.#sandboxPanel?.update(frameDtS);
    this.#hud.update(this.#current, this.#renderer.cameraMode, this.#renderer.freeRoamSpeedMps);
    this.#debug.update(frameDtS, () => this.#renderer.getStats(), this.loop.droppedSteps);
  };

  readonly #onNavalSound: NavalSoundSink = (kind, x, y, z, intensity) => {
    this.#deps.audio?.playNaval(kind, x, y, z, intensity);
  };

  #mountNavalSandbox(Panel: typeof NavalSandboxPanel): void {
    if (this.#disposed) return;
    const sandbox = this.#renderer.navalSandbox;
    const controls: NavalSandboxControls = {
      profiles: SHIP_PROFILE_IDS.map((id) => ({ id, label: SHIP_CLASS_PROFILES[id].label })),
      variants: SINKING_VARIANTS,
      quality: () => this.quality,
      setQuality: (quality) => this.setQuality(quality),
      setProfile: (id, variant) => {
        if (!isShipProfileId(id)) return;
        sandbox.setProfile(id, variant && isSinkingVariant(variant) ? variant : undefined);
      },
      setDamage: (damage) => sandbox.setDamage(damage === 'gameplay' ? null : damage),
      setTimeScale: (scale) => sandbox.setTimeScale(scale),
      explode: () => sandbox.explode(),
      replay: () => sandbox.replay(),
      reset: () => sandbox.reset(),
      inspect: (view) => {
        if (!sandbox.inspect(view)) return;
        this.#helm.reset();
        this.#deps.onFreeRoamChange?.(true);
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

  readonly #onMenuClosed = (choice: PauseMenuChoice): void => {
    if (this.#disposed) return;
    this.#deps.focusTarget?.focus({ preventScroll: true });
    if (choice === 'restart') {
      this.#deps.onRestartRequested();
      return;
    }
    this.#awaitingResume = true;
    this.setPaused(false);
  };

  readonly #onVisibilityChange = (): void => {
    if (document.hidden) {
      // Brief: pause when the tab is hidden and avoid time jumps on return.
      this.setPaused(true);
    }
    this.loop.resetClock();
  };

  readonly #onLoopError = (error: unknown): void => {
    this.#deps.onFatalError(error);
  };
}
