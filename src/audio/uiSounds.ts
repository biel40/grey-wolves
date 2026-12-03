import type { Disposable } from '../core/lifecycle.ts';

export type UiSound = 'click' | 'relay' | 'rotary' | 'lever';

interface Level {
  /** Master volume and mute from the game audio settings. */
  readonly master: () => { readonly volume: number; readonly muted: boolean };
  /** UI sound volume in [0, 1]. */
  readonly ui: () => number;
}

/** Minimum spacing between two identical sounds (held keys repeat orders quickly). */
const MIN_GAP_S = 0.045;

/**
 * Mechanical interface sounds, synthesized at runtime (original, no recorded assets): short
 * filtered noise transients shaped like switch clicks, relays, rotary detents and a lever.
 * The context is created lazily on the first sound, which always follows a user gesture.
 */
export class UiSounds implements Disposable {
  readonly #level: Level;
  #context: AudioContext | null = null;
  #noise: AudioBuffer | null = null;
  readonly #last = new Map<UiSound, number>();

  constructor(level: Level) {
    this.#level = level;
  }

  play(kind: UiSound): void {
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
      const out = ctx.createGain();
      out.gain.value = gainValue;
      out.connect(ctx.destination);
      switch (kind) {
        case 'click':
          this.#tick(ctx, out, now, 3200, 0.018, 0.5);
          this.#tick(ctx, out, now + 0.028, 1900, 0.014, 0.25);
          break;
        case 'relay':
          this.#tick(ctx, out, now, 1400, 0.02, 0.55);
          this.#tick(ctx, out, now + 0.06, 2400, 0.015, 0.4);
          this.#thump(ctx, out, now, 140, 0.05, 0.25);
          break;
        case 'rotary':
          this.#tick(ctx, out, now, 4200, 0.01, 0.3);
          break;
        case 'lever':
          this.#thump(ctx, out, now, 92, 0.09, 0.42);
          this.#tick(ctx, out, now + 0.032, 980, 0.028, 0.36);
          // Subtle metallic Maschinentelegraf detent chime
          this.#chime(ctx, out, now + 0.036, 1240, 0.16, 0.14);
          this.#chime(ctx, out, now + 0.038, 2510, 0.09, 0.06);
          break;
      }
      setTimeout(() => out.disconnect(), 400);
    } catch {
      // UI sounds are optional.
    }
  }

  dispose(): void {
    void this.#context?.close().catch(() => {});
    this.#context = null;
  }

  #noiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.#noise) return this.#noise;
    const length = Math.floor(ctx.sampleRate * 0.1);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 1234567;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      data[i] = (seed / 0x7fffffff) * 2 - 1;
    }
    this.#noise = buffer;
    return buffer;
  }

  #tick(
    ctx: AudioContext,
    out: AudioNode,
    at: number,
    freq: number,
    length: number,
    level: number,
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = this.#noiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 2.5;
    const env = ctx.createGain();
    env.gain.setValueAtTime(level, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    src.connect(filter).connect(env).connect(out);
    src.start(at);
    src.stop(at + length + 0.01);
  }

  #thump(
    ctx: AudioContext,
    out: AudioNode,
    at: number,
    freq: number,
    length: number,
    level: number,
  ): void {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq * 1.6, at);
    osc.frequency.exponentialRampToValueAtTime(freq, at + length);
    const env = ctx.createGain();
    env.gain.setValueAtTime(level, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.01);
  }

  #chime(
    ctx: AudioContext,
    out: AudioNode,
    at: number,
    freq: number,
    length: number,
    level: number,
  ): void {
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, at);
    const env = ctx.createGain();
    env.gain.setValueAtTime(level, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.01);
  }
}
