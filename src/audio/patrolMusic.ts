import type { Disposable } from '../core/lifecycle.ts';
import {
  MUSIC_MOODS,
  SOUNDTRACK,
  type MusicMood,
  type MusicMoodConfig,
  type SoundtrackTrack,
} from './audioConfig.ts';
import { menuChannelVolume, stepFade, type MenuAudioElement } from './menuMusic.ts';

/** The subset of HTMLAudioElement the patrol score needs (a fake in tests). */
export interface MusicElement extends MenuAudioElement {
  readonly ended: boolean;
}

interface MusicSettings {
  readonly volume: number;
  readonly muted: boolean;
  readonly musicVolume?: number;
}

export interface PatrolMusicOptions {
  readonly settings: () => MusicSettings;
  readonly createElement?: () => MusicElement;
  readonly requestFrame?: (callback: (timeMs: number) => void) => number;
  readonly cancelFrame?: (handle: number) => void;
}

/** Seconds between attempts to start a track the browser refused to play. */
const RETRY_PLAY_S = 1;

interface Deck {
  readonly element: MusicElement;
  readonly track: SoundtrackTrack;
  fade: number;
  target: number;
  durationS: number;
}

/**
 * Streams the patrol soundtrack on media elements and crossfades between moods. `setMood`
 * says what should play (from `MusicDirector`); each mood rotates through its own pool, so
 * coming back to a mood plays its next track. `setPlaying(false)` pauses in place (pause menu,
 * locked audio) and resumes where it was.
 */
export class PatrolMusic implements Disposable {
  readonly #options: PatrolMusicOptions;
  readonly #decks: Deck[] = [];
  readonly #cursor = new Map<MusicMood, number>();
  #mood: MusicMood | null = null;
  #current: Deck | null = null;
  #playing = false;
  #frame = 0;
  #lastMs = -1;
  #gain = Number.NaN;
  #retryS = RETRY_PLAY_S;
  #disposed = false;

  constructor(options: PatrolMusicOptions) {
    this.#options = options;
  }

  get mood(): MusicMood | null {
    return this.#mood;
  }

  /** Track now fading in or playing (diagnostics and tests). */
  get track(): SoundtrackTrack | null {
    return this.#current?.track ?? null;
  }

  setMood(mood: MusicMood | null): void {
    if (this.#disposed || mood === this.#mood) return;
    const fadeOutS = this.#mood ? MUSIC_MOODS[this.#mood].fadeOutS : 0;
    this.#mood = mood;
    // Looping moods that share a track hand it over without restarting it.
    const next: MusicMoodConfig | null = mood ? MUSIC_MOODS[mood] : null;
    const current = this.#current;
    if (current?.element.loop && next?.mode === 'loop' && next.tracks[0] === current.track) return;
    // While stopped nothing is audible, so nothing needs to fade out.
    if (!this.#playing) this.#releaseAll();
    for (const deck of this.#decks) this.#fade(deck, 0, fadeOutS);
    this.#current = null;
    if (mood) this.#startNext(mood);
    this.#schedule();
  }

  setPlaying(playing: boolean): void {
    if (this.#disposed || playing === this.#playing) return;
    this.#playing = playing;
    for (const deck of this.#decks) {
      if (playing) this.#play(deck);
      else deck.element.pause();
    }
    if (playing) this.#schedule();
    else this.#cancel();
  }

  /** Stops at once and forgets the mood (session over). */
  stop(): void {
    this.#mood = null;
    this.#current = null;
    this.#releaseAll();
    this.#cancel();
  }

  /** Advances fades and track changes by `dtS` seconds (driven by animation frames). */
  advance(dtS: number): void {
    // Volume changes made elsewhere (pause menu, options) are picked up here.
    const settings = this.#options.settings();
    const gain = settings.muted ? -1 : settings.volume * (settings.musicVolume ?? 1);
    const settingsChanged = gain !== this.#gain;
    this.#gain = gain;
    for (let i = this.#decks.length - 1; i >= 0; i--) {
      const deck = this.#decks[i];
      if (!deck) continue;
      const before = deck.fade;
      deck.fade = stepFade(deck.fade, deck.target, dtS, deck.durationS);
      if (settingsChanged || deck.fade !== before) this.#apply(deck);
      if (deck.fade === 0 && deck.target === 0) {
        this.#decks.splice(i, 1);
        this.#release(deck);
      }
    }
    const current = this.#current;
    if (current && this.#playing && current.element.paused && !current.element.ended) {
      // play() was refused (no user gesture yet) or is still pending: try again now and then.
      this.#retryS -= dtS;
      if (this.#retryS <= 0) {
        this.#retryS = RETRY_PLAY_S;
        this.#play(current);
      }
    }
    if (current && this.#mood && current.element.ended) {
      const config = MUSIC_MOODS[this.#mood];
      if (config.mode === 'sequence') {
        this.#decks.splice(this.#decks.indexOf(current), 1);
        this.#release(current);
        this.#current = null;
        this.#startNext(this.#mood);
      }
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.stop();
    this.#disposed = true;
  }

  #startNext(mood: MusicMood): void {
    const config = MUSIC_MOODS[mood];
    const index = this.#cursor.get(mood) ?? 0;
    this.#cursor.set(mood, (index + 1) % config.tracks.length);
    const track: SoundtrackTrack = config.tracks[index] ?? config.tracks[0];
    const element = this.#options.createElement?.() ?? (new Audio() as MusicElement);
    element.preload = 'auto';
    element.loop = config.mode === 'loop';
    element.volume = 0;
    element.src = `${import.meta.env.BASE_URL}assets/audio/${SOUNDTRACK[track].file}`;
    const deck: Deck = { element, track, fade: 0, target: 1, durationS: config.fadeInS };
    this.#decks.push(deck);
    this.#current = deck;
    if (this.#playing) this.#play(deck);
  }

  #fade(deck: Deck, target: number, durationS: number): void {
    deck.target = target;
    deck.durationS = durationS;
  }

  #play(deck: Deck): void {
    if (!deck.element.paused) return;
    void deck.element.play().catch(() => {
      // Refused or unavailable (offline, no gesture): the score is optional, play on silently.
    });
  }

  #apply(deck: Deck): void {
    deck.element.volume = menuChannelVolume(
      this.#options.settings(),
      SOUNDTRACK[deck.track].level,
      deck.fade,
      'music',
    );
  }

  #releaseAll(): void {
    for (const deck of this.#decks) this.#release(deck);
    this.#decks.length = 0;
  }

  #release(deck: Deck): void {
    deck.element.pause();
    deck.element.removeAttribute('src');
    deck.element.load();
  }

  #schedule(): void {
    if (this.#frame !== 0 || !this.#playing || this.#decks.length === 0) return;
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
    // Keep polling while something plays: a finished track hands over to the next one.
    if (this.#decks.length > 0) this.#schedule();
    else this.#lastMs = -1;
  };
}
