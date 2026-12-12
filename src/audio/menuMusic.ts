import type { Disposable } from '../core/lifecycle.ts';
import { AUDIO_CUES, MENU_AUDIO, MENU_CREDITS_THEME, MENU_THEME } from './audioConfig.ts';

interface MenuMusicSettings {
  readonly volume: number;
  readonly muted: boolean;
  readonly musicVolume?: number;
  readonly sfxVolume?: number;
  readonly ambienceVolume?: number;
}

/** The subset of HTMLAudioElement the menu theme needs (a fake in tests). */
export interface MenuAudioElement {
  src: string;
  loop: boolean;
  preload: string;
  volume: number;
  currentTime: number;
  readonly paused: boolean;
  play(): Promise<void>;
  pause(): void;
  removeAttribute(name: string): void;
  load(): void;
}

export interface MenuMusicOptions {
  readonly settings: () => MenuMusicSettings;
  readonly createElement?: () => MenuAudioElement;
  readonly requestFrame?: (callback: (timeMs: number) => void) => number;
  readonly cancelFrame?: (handle: number) => void;
}

/** Moves `current` towards `target` at a rate that covers 0→1 in `durationS`. */
export function stepFade(current: number, target: number, dtS: number, durationS: number): number {
  if (durationS <= 0 || dtS <= 0) return durationS <= 0 ? target : current;
  const step = dtS / durationS;
  return current < target ? Math.min(target, current + step) : Math.max(target, current - step);
}

type MenuChannelKind = 'music' | 'ambience' | 'sfx';

function channelGain(settings: MenuMusicSettings, kind: MenuChannelKind): number {
  if (kind === 'music') return settings.musicVolume ?? 1;
  if (kind === 'ambience') return settings.ambienceVolume ?? 1;
  return settings.sfxVolume ?? 1;
}

/** Element volume for a channel: master × channel × level × fade, silent when muted. */
export function menuChannelVolume(
  settings: MenuMusicSettings,
  level: number,
  fade: number,
  kind: MenuChannelKind = 'music',
): number {
  if (settings.muted) return 0;
  return Math.min(1, Math.max(0, settings.volume * channelGain(settings, kind) * level * fade));
}

/** Element volume for the theme: master × music × theme level × fade, silent when muted. */
export function menuMusicVolume(settings: MenuMusicSettings, fade: number): number {
  return menuChannelVolume(settings, MENU_THEME.level, fade, 'music');
}

interface LoopingChannel {
  element: MenuAudioElement | null;
  readonly kind: MenuChannelKind;
  readonly file: string;
  readonly level: number;
  fade: number;
  target: number;
  durationS: number;
  attempt: number;
}

/**
 * Title-screen music and ocean ambience on streaming media elements, independent of the
 * session audio graph. Supports restrained periscope ocean ambience during the initial hunt,
 * a subtle recorded mechanical transition sound, "Legionnaire" swelling cleanly for the
 * Type VIIC reveal without unnecessary restarts, and North Atlantic surface ambience.
 */
export class MenuMusic implements Disposable {
  readonly #options: MenuMusicOptions;
  readonly #theme: LoopingChannel;
  readonly #periscope: LoopingChannel;
  readonly #surface: LoopingChannel;
  readonly #credits: LoopingChannel;
  #alarm: MenuAudioElement | null = null;
  #transitionSfx: MenuAudioElement | null = null;
  #frame = 0;
  #lastMs = -1;
  #disposed = false;

  constructor(options: MenuMusicOptions) {
    this.#options = options;
    this.#theme = {
      element: null,
      kind: 'music',
      file: MENU_THEME.file,
      level: MENU_THEME.level,
      fade: 0,
      target: 0,
      durationS: MENU_THEME.fadeInS,
      attempt: 0,
    };
    this.#periscope = {
      element: null,
      kind: 'ambience',
      file: MENU_AUDIO.periscopeAmbience.file,
      level: MENU_AUDIO.periscopeAmbience.level,
      fade: 0,
      target: 0,
      durationS: MENU_AUDIO.periscopeAmbience.fadeInS,
      attempt: 0,
    };
    this.#surface = {
      element: null,
      kind: 'ambience',
      file: MENU_AUDIO.surfaceAmbience.file,
      level: MENU_AUDIO.surfaceAmbience.level,
      fade: 0,
      target: 0,
      durationS: MENU_AUDIO.surfaceAmbience.fadeInS,
      attempt: 0,
    };
    this.#credits = {
      element: null,
      kind: 'music',
      file: MENU_CREDITS_THEME.file,
      level: MENU_CREDITS_THEME.level,
      fade: 0,
      target: 0,
      durationS: MENU_CREDITS_THEME.fadeInS,
      attempt: 0,
    };
  }

  get playing(): boolean {
    return this.#theme.element !== null && !this.#theme.element.paused && this.#theme.target > 0;
  }

  /** Sample the media clock even during fade-in. Silent menus use the shorter unscored cut. */
  get themeTimeS(): number | null {
    const theme = this.#theme.element;
    if (!theme || !this.playing || menuMusicVolume(this.#options.settings(), 1) === 0) return null;
    return theme.currentTime;
  }

  /** Current theme fade (0 silent, 1 full); diagnostics and tests. */
  get fade(): number {
    return this.#theme.fade;
  }

  /** Current periscope ambience fade (0 silent, 1 full); diagnostics and tests. */
  get periscopeAmbienceFade(): number {
    return this.#periscope.fade;
  }

  /** Current surface navigation ambience fade (0 silent, 1 full); diagnostics and tests. */
  get surfaceAmbienceFade(): number {
    return this.#surface.fade;
  }

  /** Starts or swells the main menu theme ("Legionnaire") without restarting if active. */
  start(): void {
    if (this.#disposed) return;
    this.#startChannel(this.#theme, MENU_THEME.fadeInS, true);
  }

  /** Starts restrained submerged/periscope ocean ambience if autoplay permits. */
  startPeriscopeAmbience(): void {
    if (this.#disposed) return;
    this.#fadeChannel(this.#surface, 0, MENU_AUDIO.surfaceAmbience.fadeOutS);
    this.#startChannel(this.#periscope, MENU_AUDIO.periscopeAmbience.fadeInS, false);
  }

  /** Subtle recorded mechanical periscope latch cue during the iris transition. */
  playPeriscopeTransition(): void {
    const settings = this.#options.settings();
    if (this.#disposed || settings.muted) return;
    this.#transitionSfx?.pause();
    const sfx = this.#create(MENU_AUDIO.periscopeTransition.file);
    sfx.loop = false;
    sfx.volume = menuChannelVolume(settings, MENU_AUDIO.periscopeTransition.level, 1, 'sfx');
    this.#transitionSfx = sfx;
    void sfx.play().catch(() => {});
  }

  /** Crossfades from periscope ambience into North Atlantic surface ambience on submarine reveal. */
  enterSurfaceReveal(): void {
    if (this.#disposed) return;
    this.#fadeChannel(this.#periscope, 0, MENU_AUDIO.periscopeAmbience.fadeOutS);
    this.#startChannel(this.#surface, MENU_AUDIO.surfaceAmbience.fadeInS, false);
    this.start();
  }

  /** Crossfades the main theme with the credits music while the Credits panel is open. */
  showCredits(open: boolean): void {
    if (this.#disposed) return;
    if (open) {
      if (this.#theme.element) this.#fadeChannel(this.#theme, 0, MENU_CREDITS_THEME.fadeOutS);
      this.#startChannel(this.#credits, MENU_CREDITS_THEME.fadeInS, true);
      return;
    }
    if (!this.#credits.element || this.#credits.target === 0) return;
    this.#fadeChannel(this.#credits, 0, MENU_CREDITS_THEME.fadeOutS);
    this.#startChannel(this.#theme, MENU_THEME.fadeInS, false);
  }

  stop(fadeS: number = MENU_THEME.fadeOutS): void {
    if (this.#disposed) return;
    if (this.#theme.element) this.#fadeChannel(this.#theme, 0, fadeS);
    if (this.#credits.element) this.#fadeChannel(this.#credits, 0, fadeS);
    if (this.#periscope.element) {
      this.#fadeChannel(this.#periscope, 0, Math.min(fadeS, MENU_AUDIO.periscopeAmbience.fadeOutS));
    }
    if (this.#surface.element) {
      this.#fadeChannel(this.#surface, 0, Math.min(fadeS, MENU_AUDIO.surfaceAmbience.fadeOutS));
    }
  }

  /** One-shot dive klaxon as the boat leaves the title screen (`AUDIO_CUES.alarm`). */
  playAlarm(): void {
    const settings = this.#options.settings();
    if (this.#disposed || settings.muted) return;
    this.#alarm?.pause();
    const alarm = this.#create(AUDIO_CUES.alarm.file);
    alarm.loop = false;
    alarm.volume = menuChannelVolume(settings, AUDIO_CUES.alarm.level, 1, 'sfx');
    this.#alarm = alarm;
    void alarm.play().catch(() => {});
  }

  /** Re-applies master volume / mute after the player changes them. */
  refresh(): void {
    this.#applyAll();
  }

  /** Advances active fades by `dtS` seconds (driven by animation frames). */
  advance(dtS: number): void {
    for (const ch of [this.#theme, this.#periscope, this.#surface, this.#credits]) {
      if (!ch.element && ch.fade === 0 && ch.target === 0) continue;
      ch.fade = stepFade(ch.fade, ch.target, dtS, ch.durationS);
      this.#applyChannel(ch);
      if (ch.fade === 0 && ch.target === 0 && ch.element && !ch.element.paused) {
        ch.element.pause();
      }
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancel();
    for (const element of [
      this.#theme.element,
      this.#periscope.element,
      this.#surface.element,
      this.#credits.element,
      this.#alarm,
      this.#transitionSfx,
    ]) {
      if (!element) continue;
      element.pause();
      element.removeAttribute('src');
      element.load();
    }
    this.#theme.element = null;
    this.#periscope.element = null;
    this.#surface.element = null;
    this.#credits.element = null;
    this.#alarm = null;
    this.#transitionSfx = null;
  }

  #create(file: string): MenuAudioElement {
    const element = this.#options.createElement?.() ?? new Audio();
    element.preload = 'auto';
    element.src = `${import.meta.env.BASE_URL}assets/audio/${file}`;
    return element;
  }

  #ensureChannel(ch: LoopingChannel): MenuAudioElement {
    if (ch.element) return ch.element;
    const element = this.#create(ch.file);
    element.loop = true;
    element.volume = 0;
    ch.element = element;
    return element;
  }

  #startChannel(ch: LoopingChannel, fadeInS: number, restartFromTopWhenStopped: boolean): void {
    const element = this.#ensureChannel(ch);
    if (restartFromTopWhenStopped && element.paused && ch.fade === 0) {
      element.currentTime = 0;
    }
    this.#fadeChannel(ch, 1, fadeInS);
    if (!element.paused) return;
    const attempt = ++ch.attempt;
    void element.play().catch(() => {
      // Autoplay refused (no gesture yet): rewind the fade so the retry fades in from silence.
      if (attempt !== ch.attempt || ch.element !== element || !element.paused) return;
      ch.fade = 0;
      ch.target = 0;
      this.#applyChannel(ch);
    });
  }

  #fadeChannel(ch: LoopingChannel, target: number, durationS: number): void {
    ch.target = target;
    ch.durationS = durationS;
    if (durationS <= 0) {
      this.advance(0);
      return;
    }
    this.#schedule();
  }

  #applyChannel(ch: LoopingChannel): void {
    if (ch.element) {
      ch.element.volume = menuChannelVolume(this.#options.settings(), ch.level, ch.fade, ch.kind);
    }
  }

  #applyAll(): void {
    this.#applyChannel(this.#theme);
    this.#applyChannel(this.#periscope);
    this.#applyChannel(this.#surface);
    this.#applyChannel(this.#credits);
  }

  #anyFading(): boolean {
    return (
      this.#theme.fade !== this.#theme.target ||
      this.#periscope.fade !== this.#periscope.target ||
      this.#surface.fade !== this.#surface.target ||
      this.#credits.fade !== this.#credits.target
    );
  }

  #schedule(): void {
    if (this.#frame !== 0) return;
    const request = this.#options.requestFrame ?? ((cb) => window.requestAnimationFrame(cb));
    this.#frame = request(this.#onFrame);
  }

  #cancel(): void {
    if (this.#frame === 0) return;
    const cancel = this.#options.cancelFrame ?? ((handle) => window.cancelAnimationFrame(handle));
    cancel(this.#frame);
    this.#frame = 0;
    this.#lastMs = -1;
  }

  readonly #onFrame = (timeMs: number): void => {
    this.#frame = 0;
    if (this.#disposed) return;
    // Clamp long gaps (hidden tab) so a fade never jumps straight to its end.
    const dtS = this.#lastMs < 0 ? 0 : Math.min(0.1, (timeMs - this.#lastMs) / 1000);
    this.#lastMs = timeMs;
    this.advance(dtS);
    if (this.#anyFading()) this.#schedule();
    else this.#lastMs = -1;
  };
}
