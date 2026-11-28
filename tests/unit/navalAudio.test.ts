// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NAVAL_AUDIO } from '../../src/audio/audioConfig.ts';
import { GameAudio } from '../../src/audio/gameAudio.ts';
import {
  NAVAL_SYNTH_RATE,
  NAVAL_SYNTH_SECONDS,
  synthesizeNaval,
} from '../../src/audio/navalSynth.ts';
import type { SimulationSnapshot } from '../../src/simulation/types.ts';

class FakeNode {
  readonly targets: unknown[] = [];
  connect = vi.fn<(target: unknown) => void>((target) => {
    this.targets.push(target);
  });
  disconnect = vi.fn<() => void>();
}

class FakeParam {
  value = 0;
  setValueAtTime = vi.fn<() => void>();
  setTargetAtTime = vi.fn<(value: number) => void>((value) => {
    this.value = value;
  });
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  readonly playbackRate = new FakeParam();
  readonly listeners = new EventTarget();
  start = vi.fn<(when?: number) => void>();
  stop = vi.fn<(when?: number) => void>();
  addEventListener(type: string, listener: () => void): void {
    this.listeners.addEventListener(type, listener);
  }
  removeEventListener(type: string, listener: () => void): void {
    this.listeners.removeEventListener(type, listener);
  }
}

class FakePanner extends FakeNode {
  panningModel = '';
  distanceModel = '';
  refDistance = 1;
  rolloffFactor = 1;
  maxDistance = 0;
  readonly positionX = new FakeParam();
  readonly positionY = new FakeParam();
  readonly positionZ = new FakeParam();
}

class FakeFilter extends FakeNode {
  type = '';
  readonly frequency = new FakeParam();
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam();
}

class FakeContext {
  readonly destination = {};
  readonly currentTime = 5;
  state = 'suspended';
  readonly sources: FakeSource[] = [];
  readonly panners: FakePanner[] = [];
  readonly filters: FakeFilter[] = [];
  readonly gains: FakeGain[] = [];
  readonly listener = {
    positionX: new FakeParam(),
    positionY: new FakeParam(),
    positionZ: new FakeParam(),
    forwardX: new FakeParam(),
    forwardY: new FakeParam(),
    forwardZ: new FakeParam(),
    upX: new FakeParam(),
    upY: new FakeParam(),
    upZ: new FakeParam(),
  };
  createGain(): FakeGain {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  }
  createBiquadFilter(): FakeFilter {
    const filter = new FakeFilter();
    this.filters.push(filter);
    return filter;
  }
  createPanner(): FakePanner {
    const panner = new FakePanner();
    this.panners.push(panner);
    return panner;
  }
  createBufferSource(): FakeSource {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length);
    return { length, sampleRate, getChannelData: () => data };
  }
  async decodeAudioData(): Promise<unknown> {
    return { decoded: true };
  }
  async resume(): Promise<void> {
    this.state = 'running';
  }
  suspend = vi.fn<() => Promise<void>>(async () => {
    this.state = 'suspended';
  });
  close = vi.fn<() => Promise<void>>(async () => {
    this.state = 'closed';
  });
}

class SilentRequest extends EventTarget {
  responseType = '';
  status = 404;
  response = null;
  open(): void {}
  send(): void {
    this.dispatchEvent(new Event('load'));
  }
  abort(): void {}
}

const surfaced = {
  diveState: 'surfaced',
  submarine: { depthM: 4.74, speedMps: 0 },
  paused: false,
} as SimulationSnapshot;

const settle = async (): Promise<void> => {
  for (let step = 0; step < 8; step++) await Promise.resolve();
};

describe('GameAudio naval cues', () => {
  let context: FakeContext;
  let audio: GameAudio;

  beforeEach(async () => {
    window.localStorage.clear();
    context = new FakeContext();
    vi.stubGlobal(
      'AudioContext',
      vi.fn<() => FakeContext>(function () {
        return context;
      }),
    );
    vi.stubGlobal('XMLHttpRequest', SilentRequest);
    audio = new GameAudio(window);
    audio.beginSession(surfaced, 4.74);
    window.dispatchEvent(new Event('pointerup'));
    await settle();
  });

  afterEach(() => {
    audio.dispose();
    vi.unstubAllGlobals();
  });

  it('plays a positioned explosion: panner, air absorption, underwater filter and sound delay', () => {
    audio.setListenerPose(0, 2, 0, 1, 0, 0);
    expect(context.listener.positionY.value).toBe(2);
    expect(context.listener.forwardX.value).toBe(1);
    const outside = context.filters[0]!;
    audio.playNaval('explosion', 343, 2, 0, 1);
    const source = context.sources.at(-1)!;
    const panner = context.panners.at(-1)!;
    const absorb = context.filters.at(-1)!;
    expect(panner.refDistance).toBe(NAVAL_AUDIO.cues.explosion.refDistanceM);
    expect(panner.distanceModel).toBe('inverse');
    expect(panner.positionX.value).toBe(343);
    expect(absorb.frequency.value).toBeLessThan(NAVAL_AUDIO.maxCutoffHz);
    // Heard through the camera's underwater low-pass, one second later at 343 m.
    expect(panner.targets).toContain(outside);
    expect(source.start).toHaveBeenCalledWith(expect.closeTo(context.currentTime + 1, 3));
    expect(source.playbackRate.value).toBeGreaterThan(0.85);
  });

  it('bounds concurrent cues and releases every node when the session ends', () => {
    for (let i = 0; i < NAVAL_AUDIO.maxVoices + 6; i++) audio.playNaval('splash', 10, 0, 0, 1);
    expect(context.panners).toHaveLength(NAVAL_AUDIO.maxVoices);
    // A finished cue frees its slot.
    context.sources.at(-1)!.listeners.dispatchEvent(new Event('ended'));
    audio.playNaval('splash', 10, 0, 0, 1);
    expect(context.panners).toHaveLength(NAVAL_AUDIO.maxVoices + 1);
    audio.endSession();
    for (const panner of context.panners) expect(panner.disconnect).toHaveBeenCalled();
    for (const source of context.sources) expect(source.disconnect).toHaveBeenCalled();
  });

  it('skips cues too far away to hear', () => {
    audio.playNaval('splash', 50_000, 0, 0, 0.2);
    expect(context.panners).toHaveLength(0);
  });

  it('fades fire and bubble ambience in and out without restarting it every frame', () => {
    audio.setNavalAmbience(1, 100, 6, 0, 0, 0, 0, 0);
    audio.setNavalAmbience(1, 100.5, 6, 0, 0, 0, 0, 0);
    const loops = context.sources.filter((source) => source.loop);
    expect(loops).toHaveLength(1);
    const gain = context.gains.at(-1)!;
    expect(gain.gain.setTargetAtTime).toHaveBeenCalledTimes(1);
    audio.setNavalAmbience(0, 100, 6, 0, 0, 0, 0, 0);
    expect(loops[0]!.stop).toHaveBeenCalled();
    // Bubbles are mostly heard with the camera under water.
    audio.setNavalAmbience(0, 0, 0, 0, 1, 0, -4, 0);
    const inAir = context.gains.at(-1)!.gain.value;
    audio.setListenerWater(1);
    audio.setNavalAmbience(0, 0, 0, 0, 1, 0, -4, 0);
    expect(context.gains.at(-1)!.gain.value).toBeGreaterThan(inAir);
  });

  it('synthesizes and spatializes torpedo door open/close and pneumatic launch cues', () => {
    for (const kind of ['torpedoDoorOpen', 'torpedoDoorClose', 'torpedoLaunch'] as const) {
      const pcm = synthesizeNaval(kind, 1, NAVAL_SYNTH_RATE);
      expect(pcm.length).toBe(Math.round(NAVAL_SYNTH_SECONDS[kind] * NAVAL_SYNTH_RATE));
      let peak = 0;
      for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i] ?? 0));
      expect(peak).toBeGreaterThan(0.5);
      expect(peak).toBeLessThanOrEqual(1);
    }

    audio.setListenerPose(0, -2, 25, 0, 0, 1);
    audio.setListenerWater(1);
    audio.playNaval('torpedoDoorOpen', 0, -2, 30.2, 1);
    const openSource = context.sources.at(-1)!;
    const openPanner = context.panners.at(-1)!;
    expect(openPanner.refDistance).toBe(NAVAL_AUDIO.cues.torpedoDoorOpen.refDistanceM);
    expect(openSource.playbackRate.value).toBeGreaterThanOrEqual(0.95);
    expect(openSource.playbackRate.value).toBeLessThanOrEqual(1.05);

    audio.playNaval('torpedoLaunch', 0.42, -1.35, 30.15, 1);
    const launchPanner = context.panners.at(-1)!;
    expect(launchPanner.refDistance).toBe(NAVAL_AUDIO.cues.torpedoLaunch.refDistanceM);
    expect(launchPanner.positionZ.value).toBeCloseTo(30.15, 4);
  });
});
