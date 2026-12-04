import type { Disposable } from '../core/lifecycle.ts';
import { UI_AUDIO_CUES } from './audioConfig.ts';

export type UiSound = 'click' | 'relay' | 'rotary' | 'lever';

interface Level {
  /** Master volume and mute from the game audio settings. */
  readonly master: () => { readonly volume: number; readonly muted: boolean };
  /** UI sound volume in [0, 1]. */
  readonly ui: () => number;
}

interface PendingLoad {
  readonly request: XMLHttpRequest;
  readonly promise: Promise<AudioBuffer | null>;
}

/** Minimum spacing between two identical sounds (held keys repeat orders quickly). */
const MIN_GAP_S = 0.045;

/**
 * Mechanical interface sounds backed by recorded `.mp3` clips configured in `UI_AUDIO_CUES`
 * (zero runtime synthesis). Any cue set to `null` or missing on disk stays gracefully silent.
 * The `AudioContext` is created lazily on the first configured sound after a user gesture.
 */
export class UiSounds implements Disposable {
  readonly #level: Level;
  #context: AudioContext | null = null;
  readonly #buffers = new Map<UiSound, AudioBuffer>();
  readonly #loads = new Map<UiSound, PendingLoad>();
  readonly #last = new Map<UiSound, number>();
  #disposed = false;

  constructor(level: Level) {
    this.#level = level;
  }

  play(kind: UiSound): void {
    if (this.#disposed) return;
    const file = UI_AUDIO_CUES[kind];
    if (!file) return;
    const master = this.#level.master();
    const gainValue = master.muted ? 0 : master.volume * this.#level.ui();
    if (gainValue <= 0.001 || typeof AudioContext === 'undefined') return;
    try {
      this.#context ??= new AudioContext();
      const ctx = this.#context;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      if (now - (this.#last.get(kind) ?? -1) < MIN_GAP_S) return;
      this.#last.set(kind, now);

      const cached = this.#buffers.get(kind);
      if (cached) {
        this.#playBuffer(ctx, cached, gainValue);
        return;
      }
      void this.#loadClip(ctx, kind, file).then((buffer) => {
        if (!buffer || this.#disposed || this.#context !== ctx) return;
        const currentMaster = this.#level.master();
        const currentGain = currentMaster.muted ? 0 : currentMaster.volume * this.#level.ui();
        if (currentGain <= 0.001) return;
        this.#playBuffer(ctx, buffer, currentGain);
      });
    } catch {
      // UI sounds are optional.
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const pending of this.#loads.values()) pending.request.abort();
    this.#loads.clear();
    this.#buffers.clear();
    void this.#context?.close().catch(() => {});
    this.#context = null;
  }

  #playBuffer(ctx: AudioContext, buffer: AudioBuffer, gainValue: number): void {
    const source = ctx.createBufferSource();
    const out = ctx.createGain();
    source.buffer = buffer;
    out.gain.value = gainValue;
    source.connect(out);
    out.connect(ctx.destination);
    source.addEventListener(
      'ended',
      () => {
        source.disconnect();
        out.disconnect();
      },
      { once: true },
    );
    source.start();
  }

  #loadClip(ctx: AudioContext, kind: UiSound, file: string): Promise<AudioBuffer | null> {
    const existing = this.#loads.get(kind);
    if (existing) return existing.promise;
    const request = new XMLHttpRequest();
    const promise = new Promise<AudioBuffer | null>((resolve) => {
      request.open('GET', `${import.meta.env.BASE_URL}assets/audio/${file}`);
      request.responseType = 'arraybuffer';
      request.timeout = 10_000;
      request.addEventListener(
        'load',
        () => {
          this.#loads.delete(kind);
          if (request.status !== 200 || !(request.response instanceof ArrayBuffer)) {
            resolve(null);
            return;
          }
          void ctx.decodeAudioData(request.response).then(
            (decoded) => {
              if (!this.#disposed && this.#context === ctx) this.#buffers.set(kind, decoded);
              resolve(decoded);
            },
            () => resolve(null),
          );
        },
        { once: true },
      );
      for (const event of ['error', 'abort', 'timeout']) {
        request.addEventListener(
          event,
          () => {
            this.#loads.delete(kind);
            resolve(null);
          },
          { once: true },
        );
      }
      request.send();
    }).catch(() => null);
    this.#loads.set(kind, { request, promise });
    return promise;
  }
}
