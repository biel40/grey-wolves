import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { GameAudio } from '../audio/gameAudio.ts';
import { UiSounds } from '../audio/uiSounds.ts';
import type { FrameScheduler } from '../core/gameLoop.ts';
import { ActionState } from '../core/input/actions.ts';
import { DEFAULT_KEY_BINDINGS, type KeyBindings } from '../core/input/keyBindings.ts';
import { KeyboardInput } from '../core/input/keyboardInput.ts';
import type { Disposable } from '../core/lifecycle.ts';
import {
  DEFAULT_GRAPHICS_QUALITY,
  DEFAULT_LIGHTING_PRESET,
  type GraphicsQuality,
  type LightingPreset,
} from '../core/visualSettings.ts';
import { TRAINING_SCENARIO, type Scenario } from '../gameplay/trainingScenario.ts';
import { TouchHelm } from '../ui/touchHelm.ts';
import { safeLocalStorage, UiPreferenceStore } from '../ui/uiPreferences.ts';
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
  readonly lighting?: LightingPreset;
  readonly onQualityChange?: (quality: GraphicsQuality) => void;
  readonly debugVisible?: boolean;
  readonly navalSandbox?: boolean;
  readonly webGLVersion?: number;
  readonly gpuDescription?: string;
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
  #session: GameSession | null = null;
  #quality: GraphicsQuality;
  #lighting: LightingPreset;
  #disposed = false;
  #sessionCount = 0;

  constructor(options: GameAppOptions) {
    this.#options = options;
    this.#quality = options.quality ?? DEFAULT_GRAPHICS_QUALITY;
    this.#lighting = options.lighting ?? DEFAULT_LIGHTING_PRESET;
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
    try {
      this.#session = this.#createSession();
    } catch (error) {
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

  /** Number of sessions created so far (diagnostics/tests). */
  get sessionCount(): number {
    return this.#sessionCount;
  }

  get quality(): GraphicsQuality {
    return this.#quality;
  }

  get lighting(): LightingPreset {
    return this.#lighting;
  }

  restart(): void {
    if (this.#disposed) return;
    this.#session?.dispose();
    this.#session = null;
    this.#keyboard.setFreeCameraCapture(false);
    this.actions.reset();
    this.#session = this.#createSession();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#session?.dispose();
    this.#session = null;
    this.#keyboard.setFreeCameraCapture(false);
    this.#touchHelm.dispose();
    this.#keyboard.dispose();
    this.#uiSounds.dispose();
    this.#audio.dispose();
    this.actions.reset();
  }

  #createSession(): GameSession {
    const o = this.#options;
    this.#sessionCount++;
    return new GameSession({
      engine: o.engine,
      uiRoot: o.uiRoot,
      input: this.actions,
      scenario: o.scenario ?? TRAINING_SCENARIO,
      audio: this.#audio,
      ...(o.scheduler ? { scheduler: o.scheduler } : {}),
      ...(o.bindings ? { bindings: o.bindings } : {}),
      ...(o.focusTarget ? { focusTarget: o.focusTarget } : {}),
      attachCameraControls: o.attachCameraControls ?? true,
      quality: this.#quality,
      lighting: this.#lighting,
      onQualityChange: (quality) => {
        this.#quality = quality;
        o.onQualityChange?.(quality);
      },
      onLightingChange: (lighting) => {
        this.#lighting = lighting;
      },
      onInputContextChange: (context) => this.#keyboard.setContext(context),
      trigger: (action) => this.actions.trigger(action),
      uiSounds: this.#uiSounds,
      uiPreferences: this.#uiPrefs,
      debugVisible: this.#session === null ? (o.debugVisible ?? false) : false,
      navalSandbox: o.navalSandbox ?? false,
      webGLVersion: o.webGLVersion ?? 0,
      gpuDescription: o.gpuDescription ?? 'unknown',
      onRestartRequested: () => this.restart(),
      onFatalError: (error) => o.onFatalError(error),
    });
  }
}
