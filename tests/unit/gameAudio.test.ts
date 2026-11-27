// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_MIX } from '../../src/audio/audioConfig.ts';
import { GameAudio, listenerCutoffHz } from '../../src/audio/gameAudio.ts';
import type { DiveState, SimulationSnapshot } from '../../src/simulation/types.ts';

const storageKey = 'grey-wolves.audio.v1';
const surfacedDraughtM = 4.74;
const requests: string[] = [];
const buffers = new WeakMap<ArrayBuffer, string>();

class LocalRequest extends EventTarget {
  responseType = '';
  status = 200;
  response = new ArrayBuffer(1);

  open(_method: string, url: string): void {
    requests.push(url);
    buffers.set(this.response, url);
  }

  send(): void {
    this.dispatchEvent(new Event('load'));
  }

  abort(): void {
    this.dispatchEvent(new Event('abort'));
  }
}

class Voice extends EventTarget {
  buffer: string | null = null;
  loop = false;
  connect = vi.fn<() => void>();
  disconnect = vi.fn<() => void>();
  start = vi.fn<() => void>();
  stop = vi.fn<() => void>();
}

class FakeContext {
  readonly destination = {};
  readonly currentTime = 10;
  state = 'suspended';
  readonly voices: Voice[] = [];
  readonly gain = {
    value: 1,
    setValueAtTime: vi.fn<() => void>(),
    setTargetAtTime: vi.fn<() => void>(),
  };
  readonly gains: { connect: ReturnType<typeof vi.fn<(target: unknown) => void>> }[] = [];
  readonly filter = {
    type: '',
    frequency: { value: 0, setTargetAtTime: vi.fn<(value: number) => void>() },
    connect: vi.fn<() => void>(),
    disconnect: vi.fn<() => void>(),
  };
  createGain() {
    const node = {
      gain: this.gain,
      connect: vi.fn<(target: unknown) => void>(),
      disconnect: vi.fn<() => void>(),
    };
    this.gains.push(node);
    return node;
  }
  createBiquadFilter() {
    return this.filter;
  }
  createBufferSource(): Voice {
    const voice = new Voice();
    this.voices.push(voice);
    return voice;
  }
  async decodeAudioData(buffer: ArrayBuffer): Promise<string | undefined> {
    return buffers.get(buffer);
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

function snapshot(
  diveState: DiveState,
  depthM = surfacedDraughtM,
  speedMps = 0,
  paused = false,
): SimulationSnapshot {
  return { diveState, submarine: { depthM, speedMps }, paused } as SimulationSnapshot;
}

const settle = async (): Promise<void> => {
  for (let step = 0; step < 8; step++) await Promise.resolve();
};

describe('GameAudio', () => {
  let context: FakeContext;
  let createContext: ReturnType<typeof vi.fn<() => FakeContext>>;
  let audio: GameAudio;

  beforeEach(() => {
    window.localStorage.clear();
    requests.length = 0;
    context = new FakeContext();
    createContext = vi.fn<() => FakeContext>(function () {
      return context;
    });
    vi.stubGlobal('AudioContext', createContext);
    vi.stubGlobal('XMLHttpRequest', LocalRequest);
    audio = new GameAudio(window);
  });

  afterEach(() => {
    audio.dispose();
    vi.unstubAllGlobals();
  });

  it('waits for a gesture and follows opening, patrol and dive cues using local assets', async () => {
    audio.beginSession(snapshot('surfaced'), surfacedDraughtM);
    expect(createContext).not.toHaveBeenCalled();
    expect(requests).toEqual([]);

    window.dispatchEvent(new Event('pointerup'));
    await settle();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(requests).toEqual(
      expect.arrayContaining([
        '/assets/audio/music/the-long-watch.mp3',
        '/assets/audio/sfx/atlantic-surface.mp3',
      ]),
    );
    const opening = context.voices.find((voice) => voice.buffer?.endsWith('the-long-watch.mp3'));
    expect(opening?.start).toHaveBeenCalledTimes(1);
    expect(opening?.loop).toBe(false);
    opening?.dispatchEvent(new Event('ended'));
    await settle();
    expect(
      context.voices.find((voice) => voice.buffer?.endsWith('beneath-the-atlantic.mp3'))?.loop,
    ).toBe(true);

    audio.update(snapshot('surfaced', surfacedDraughtM, 2));
    audio.update(snapshot('preparingDive', surfacedDraughtM, 2));
    audio.update(snapshot('diving', surfacedDraughtM + 2, 2));
    audio.setListenerWater(1);
    audio.update(snapshot('diving', surfacedDraughtM + 3, 2));
    await settle();
    expect(requests).toEqual(
      expect.arrayContaining([
        '/assets/audio/music/iron-descent.mp3',
        '/assets/audio/sfx/diesel-idle.mp3',
        '/assets/audio/sfx/dive-alarm.mp3',
        '/assets/audio/sfx/submerged-hull.mp3',
        '/assets/audio/sfx/hull-creak.mp3',
      ]),
    );
    expect(context.voices.filter((voice) => voice.buffer?.endsWith('dive-alarm.mp3'))).toHaveLength(
      1,
    );
    expect(
      context.voices.find((voice) => voice.buffer?.endsWith('diesel-idle.mp3')),
    ).toBeUndefined();
  });

  it('keeps saved preferences, pauses promptly and releases voices on restart', async () => {
    audio.setVolume(0.34);
    audio.setMuted(true);
    expect(window.localStorage.getItem(storageKey)).toBe('{"volume":0.34,"muted":true}');
    audio.dispose();
    audio = new GameAudio(window);
    expect(audio.settings).toEqual({ volume: 0.34, muted: true });
    audio.beginSession(snapshot('surfaced'), surfacedDraughtM);
    window.dispatchEvent(new Event('click'));
    await settle();
    expect(requests).toEqual([]);

    audio.setMuted(false);
    window.dispatchEvent(new Event('click'));
    await settle();
    expect(context.gain.value).toBe(0.34);
    expect(context.voices).toHaveLength(2);

    audio.pause();
    expect(context.suspend).toHaveBeenCalledTimes(1);
    audio.update(snapshot('surfaced', surfacedDraughtM, 0, true));
    audio.update(snapshot('surfaced'));
    expect(context.state).toBe('running');
    expect(context.voices).toHaveLength(2);

    const retired = [...context.voices];
    audio.endSession();
    expect(retired.every((voice) => voice.stop.mock.calls.length === 1)).toBe(true);
    audio.beginSession(snapshot('surfaced'), surfacedDraughtM);
    await settle();
    expect(context.voices).toHaveLength(4);
    expect(createContext).toHaveBeenCalledTimes(1);
    audio.dispose();
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('follows the camera across the waterline with hysteresis and a smooth low-pass', async () => {
    audio.beginSession(snapshot('surfaced', surfacedDraughtM, 2), surfacedDraughtM);
    audio.setListenerWater(0);
    window.dispatchEvent(new Event('pointerup'));
    await settle();
    expect(context.filter.type).toBe('lowpass');
    expect(context.filter.frequency.value).toBe(AUDIO_MIX.airCutoffHz);
    const bed = (): string | null | undefined =>
      context.voices
        .filter((voice) => /atlantic-surface|submerged-hull/.test(voice.buffer ?? ''))
        .at(-1)?.buffer;
    expect(bed()).toContain('atlantic-surface.mp3');
    const muffledGain = context.gains.find((node) =>
      node.connect.mock.calls.some(([target]) => target === context.filter),
    );
    expect(muffledGain).toBeDefined();

    // Bobbing around the band's middle never flips the bed.
    for (const blend of [0.3, 0.55, 0.45, 0.58]) audio.setListenerWater(blend);
    await settle();
    expect(bed()).toContain('atlantic-surface.mp3');
    audio.setListenerWater(0.7);
    await settle();
    expect(bed()).toContain('submerged-hull.mp3');
    for (const blend of [0.5, 0.42]) audio.setListenerWater(blend);
    await settle();
    expect(bed()).toContain('submerged-hull.mp3');
    audio.setListenerWater(0.3);
    await settle();
    expect(bed()).toContain('atlantic-surface.mp3');

    // Cutoff falls monotonically and is only retargeted on meaningful changes.
    const targets = context.filter.frequency.setTargetAtTime.mock.calls.map(([hz]) => hz);
    expect(targets[0]).toBeCloseTo(listenerCutoffHz(0.3));
    context.filter.frequency.setTargetAtTime.mockClear();
    audio.setListenerWater(0.3);
    audio.setListenerWater(0.305);
    expect(context.filter.frequency.setTargetAtTime).not.toHaveBeenCalled();
    audio.setListenerWater(1);
    expect(context.filter.frequency.setTargetAtTime).toHaveBeenLastCalledWith(
      AUDIO_MIX.underwaterCutoffHz,
      10,
      AUDIO_MIX.cutoffTimeS,
    );
    let previous = Infinity;
    for (let blend = 0; blend <= 1; blend += 0.05) {
      const hz = listenerCutoffHz(blend);
      expect(hz).toBeLessThan(previous);
      previous = hz;
    }
    expect(listenerCutoffHz(Number.NaN)).toBeNaN();
  });

  it('plays the dive alarm if the first held touch starts a dive before release', async () => {
    audio.beginSession(snapshot('surfaced'), surfacedDraughtM);
    audio.update(snapshot('preparingDive'));
    expect(requests).toEqual([]);

    window.dispatchEvent(new Event('pointerup'));
    await settle();
    expect(context.voices.filter((voice) => voice.buffer?.endsWith('dive-alarm.mp3'))).toHaveLength(
      1,
    );
    expect(context.voices.some((voice) => voice.buffer?.endsWith('iron-descent.mp3'))).toBe(true);
  });
});
