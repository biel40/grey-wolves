// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_MIX } from '../../src/audio/audioConfig.ts';
import { commandVoiceFiles } from '../../src/audio/commandVoice.ts';
import { engineMix, GameAudio, listenerCutoffHz } from '../../src/audio/gameAudio.ts';
import { isSubmergedPhase } from '../../src/simulation/diving.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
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
  readonly playbackRate = { value: 1, setTargetAtTime: vi.fn<(value: number) => void>() };
  connect = vi.fn<(target: FakeContext['gains'][number]) => void>();
  disconnect = vi.fn<() => void>();
  start = vi.fn<() => void>();
  stop = vi.fn<() => void>();
}

function makeFilter() {
  return {
    type: '',
    frequency: { value: 0, setTargetAtTime: vi.fn<(value: number) => void>() },
    connect: vi.fn<() => void>(),
    disconnect: vi.fn<() => void>(),
  };
}

class FakeContext {
  readonly destination = {};
  currentTime = 10;
  state = 'suspended';
  readonly voices: Voice[] = [];
  readonly gains: {
    gain: {
      value: number;
      setValueAtTime: ReturnType<typeof vi.fn<() => void>>;
      setTargetAtTime: ReturnType<typeof vi.fn<(value: number) => void>>;
    };
    connect: ReturnType<typeof vi.fn<(target: unknown) => void>>;
    disconnect: ReturnType<typeof vi.fn<() => void>>;
  }[] = [];
  readonly filters: ReturnType<typeof makeFilter>[] = [];
  get gain() {
    return this.gains[0]!.gain;
  }
  createGain() {
    const node = {
      gain: {
        value: 1,
        setValueAtTime: vi.fn<() => void>(),
        setTargetAtTime: vi.fn<(value: number) => void>(),
      },
      connect: vi.fn<(target: unknown) => void>(),
      disconnect: vi.fn<() => void>(),
    };
    this.gains.push(node);
    return node;
  }
  createBiquadFilter() {
    const filter = makeFilter();
    this.filters.push(filter);
    return filter;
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
  ballast = 0,
  timeS = 0,
  stressLevel: 'none' | 'warning' | 'dangerous' | 'critical' = 'none',
  /** Shaft revolutions; by default the shafts drive the boat at `speedMps`. */
  rpm = speedMps * RPM_PER_MPS,
): SimulationSnapshot {
  return {
    diveState,
    submarine: {
      depthM,
      speedMps,
      targetSpeedMps: speedMps,
      propulsion: { rpm, mode: isSubmergedPhase(diveState) ? 'electric' : 'diesel' },
      dive: { ballast },
      pressure: { stressLevel, structuralStress: 0.6 },
    },
    paused,
    timeS,
  } as SimulationSnapshot;
}

const RPM_PER_MPS = 26;

const settle = async (): Promise<void> => {
  for (let step = 0; step < 8; step++) await Promise.resolve();
};

describe('GameAudio', () => {
  let context: FakeContext;
  let createContext: ReturnType<typeof vi.fn<() => FakeContext>>;
  let audio: GameAudio;
  const voiceFor = (file: string): Voice | undefined =>
    context.voices.find((source) => source.buffer?.endsWith(`/${file}.mp3`));
  const targetGain = (source: Voice | undefined): number | undefined =>
    source?.connect.mock.calls[0]?.[0].gain.setTargetAtTime.mock.lastCall?.[0];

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

  it('waits for a gesture and follows dive cues using local assets, leaving music to the score', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    expect(createContext).not.toHaveBeenCalled();
    expect(requests).toEqual([]);

    window.dispatchEvent(new Event('pointerup'));
    await settle();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(requests).toContain('/assets/audio/sfx/submarine/surface.mp3');
    // The soundtrack streams through PatrolMusic; this graph never loads music.
    expect(requests.some((url) => url.includes('/music/'))).toBe(false);

    const requestsAfterPreload = requests.filter((url) => url.includes('/submarine/'));
    audio.update(snapshot('surfaced', surfacedDraughtM, 2));
    audio.update(snapshot('preparingDive', surfacedDraughtM, 2));
    audio.update(snapshot('diving', surfacedDraughtM + 2, 2, false, 0.04, 1));
    await settle();
    expect(requests.some((url) => url.includes('/music/'))).toBe(false);
    expect(requests.filter((url) => url.includes('/submarine/'))).toEqual(requestsAfterPreload);
    for (const file of [
      'alarm',
      'hatch',
      'valve',
      'diesel',
      'electric',
      'propeller',
      'ballast-flood',
    ]) {
      expect(voiceFor(file)?.start).toHaveBeenCalledTimes(1);
    }
    expect(voiceFor('hull-creak')).toBeUndefined();
  });

  it('keeps saved preferences, pauses promptly and releases voices on restart', async () => {
    audio.setVolume(0.34);
    audio.setMusicVolume(0.6);
    audio.setSfxVolume(0.8);
    audio.setAmbienceVolume(0.5);
    audio.setMuted(true);
    expect(window.localStorage.getItem(storageKey)).toBe(
      '{"volume":0.34,"musicVolume":0.6,"sfxVolume":0.8,"ambienceVolume":0.5,"muted":true}',
    );
    audio.dispose();
    audio = new GameAudio(window);
    expect(audio.settings).toEqual({
      volume: 0.34,
      musicVolume: 0.6,
      sfxVolume: 0.8,
      ambienceVolume: 0.5,
      muted: true,
    });
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    window.dispatchEvent(new Event('click'));
    await settle();
    expect(requests).toEqual([]);

    audio.setMuted(false);
    window.dispatchEvent(new Event('click'));
    await settle();
    expect(context.gain.value).toBe(0.34);
    // Dedicated sfx and ambience sub-buses follow channel volumes (music streams elsewhere).
    expect(context.gains[1]?.gain.value).toBe(0.8);
    expect(context.gains[2]?.gain.value).toBe(0.5);
    expect(context.voices).toHaveLength(1);

    // Non-persisted preview updates live gains without overwriting stored settings.
    const persistedBefore = window.localStorage.getItem(storageKey);
    audio.setSettings({ sfxVolume: 0.25 }, { persist: false });
    expect(context.gains[1]?.gain.value).toBe(0.25);
    expect(window.localStorage.getItem(storageKey)).toBe(persistedBefore);

    audio.pause();
    expect(context.suspend).toHaveBeenCalledTimes(1);
    audio.update(snapshot('surfaced', surfacedDraughtM, 0, true));
    audio.update(snapshot('surfaced'));
    expect(context.state).toBe('running');
    expect(context.voices).toHaveLength(1);

    const retired = [...context.voices];
    const subLoads = requests.filter((url) => url.includes('/submarine/'));
    audio.endSession();
    expect(retired.every((voice) => voice.stop.mock.calls.length === 1)).toBe(true);
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    await settle();
    expect(context.voices).toHaveLength(2);
    expect(requests.filter((url) => url.includes('/submarine/'))).toEqual(subLoads);
    expect(createContext).toHaveBeenCalledTimes(1);
    audio.dispose();
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('keeps German orders on one SFX channel and drops stale orders on restart', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.unlock();
    await settle();
    audio.playCommandVoice('port');
    const port = voiceFor('port')!;
    expect(port.connect.mock.calls[0]?.[0].connect).toHaveBeenCalledWith(context.gains[1]);
    audio.playCommandVoice('port');
    audio.playCommandVoice('starboard');
    expect(voiceFor('starboard')).toBeUndefined();
    port.dispatchEvent(new Event('ended'));
    expect(voiceFor('starboard')?.start).toHaveBeenCalledOnce();
    audio.playCommandVoice('alarmDive');
    expect(voiceFor('starboard')?.stop).toHaveBeenCalledOnce();
    expect(voiceFor('alarmDive')?.start).toHaveBeenCalledOnce();
    audio.endSession();
    expect(voiceFor('alarmDive')?.disconnect).toHaveBeenCalledOnce();
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.pause();
    audio.playCommandVoice('port');
    audio.update(snapshot('surfaced'));
    audio.setMuted(true);
    audio.playCommandVoice('port');
    audio.setMuted(false);
    await settle();
    expect(context.voices.filter((v) => v.buffer?.includes('/voices/'))).toHaveLength(3);
    expect(requests.filter((url) => url.includes('/voices/'))).toEqual(
      Object.values(commandVoiceFiles).map((file) => `/assets/audio/${file}`),
    );
  });

  it('retains the first gesture, suppresses held keys and cancels superseded turns', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.playCommandVoice('port');
    audio.unlock();
    await settle();
    const port = voiceFor('port')!;
    expect(port.start).toHaveBeenCalledOnce();
    audio.playCommandVoice('starboard');
    audio.playCommandVoice('port');
    port.dispatchEvent(new Event('ended'));
    expect(voiceFor('starboard')).toBeUndefined();
    for (let i = 0; i < 10; i++) {
      context.currentTime += 0.3;
      audio.playCommandVoice('port');
    }
    expect(context.voices.filter((v) => v.buffer?.endsWith('/port.mp3'))).toHaveLength(1);
    context.currentTime += 3;
    audio.playCommandVoice('port');
    expect(context.voices.filter((v) => v.buffer?.endsWith('/port.mp3'))).toHaveLength(2);
  });

  it('a failed alarm recording cannot block subsequent orders', async () => {
    const decode = context.decodeAudioData.bind(context);
    vi.spyOn(context, 'decodeAudioData').mockImplementation(async (buffer) => {
      if (buffers.get(buffer)?.endsWith('/alarmDive.mp3')) throw new Error('Bad clip');
      return decode(buffer);
    });
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.playCommandVoice('alarmDive');
    audio.unlock();
    await settle();
    audio.playCommandVoice('alarmDive');
    audio.playCommandVoice('port');
    expect(voiceFor('alarmDive')).toBeUndefined();
    expect(voiceFor('port')?.start).toHaveBeenCalledOnce();
  });

  it('crossfades the water beds continuously and distinguishes periscope from interior', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.unlock();
    await settle();
    const outside = context.filters[1]!;
    expect(outside.type).toBe('lowpass');
    expect(outside.frequency.value).toBe(AUDIO_MIX.airCutoffHz);
    const surface = voiceFor('surface');
    const airGain = targetGain(surface)!;

    audio.setListenerWater(0.35);
    const partialGain = targetGain(surface)!;
    expect(partialGain).toBeLessThan(airGain);
    expect(partialGain).toBeGreaterThan(0);
    expect(targetGain(voiceFor('submerged'))).toBeGreaterThan(0);
    audio.setListenerWater(1);
    expect(targetGain(surface)).toBe(0);
    expect(outside.frequency.setTargetAtTime).toHaveBeenLastCalledWith(
      AUDIO_MIX.underwaterCutoffHz,
      10,
      AUDIO_MIX.cutoffTimeS,
    );
    audio.setListenerWater(0.35);
    expect(targetGain(surface)).toBeCloseTo(partialGain);
    expect(surface?.stop).not.toHaveBeenCalled();

    audio.setListenerWater(0);
    audio.update(snapshot('submerged', 12, 2, false, 1, 1));
    audio.setListenerPerspective('interior');
    const interiorGain = targetGain(surface);
    audio.setListenerPerspective('interior', true);
    expect(targetGain(surface)).toBeGreaterThan(interiorGain!);
    expect(listenerCutoffHz(0.75)).toBeLessThan(listenerCutoffHz(0.25));
  });

  it('follows signed ballast movement, including a reversed dive and delayed blow', async () => {
    audio.beginSession(snapshot('surfaced', surfacedDraughtM, 2), DEFAULT_SUBMARINE_CONFIG);
    audio.unlock();
    await settle();
    audio.update(snapshot('preparingDive', surfacedDraughtM, 2, false, 0, 1));
    expect(voiceFor('ballast-flood')).toBeUndefined();
    audio.update(snapshot('diving', 8, 2, false, 0.4, 11));
    const flood = voiceFor('ballast-flood');
    expect(targetGain(flood)).toBeGreaterThan(0);
    audio.update(snapshot('surfacing', 8, 2, false, 0.35, 13));
    const blow = voiceFor('ballast-blow');
    expect(targetGain(flood)).toBe(0);
    expect(targetGain(blow)).toBeGreaterThan(0);
    audio.update(snapshot('diving', 8, 2, false, 0.39, 14));
    expect(targetGain(blow)).toBe(0);
    expect(targetGain(flood)).toBeGreaterThan(0);
    expect(
      context.voices.filter((source) => source.buffer?.endsWith('/ballast-flood.mp3')),
    ).toHaveLength(1);
    expect(context.voices.filter((source) => source.buffer?.endsWith('/alarm.mp3'))).toHaveLength(
      1,
    );

    audio.update(snapshot('submerged', 30, 2, false, 1, 35));
    audio.update(snapshot('surfacing', 25, 2, false, 1, 36));
    expect(targetGain(blow)).toBe(0);
    audio.update(snapshot('surfacing', 12, 2, false, 0.95, 38));
    expect(targetGain(blow)).toBeGreaterThan(0);
    audio.update(snapshot('surfaced', surfacedDraughtM, 2, false, 0, 80));
    expect(targetGain(blow)).toBe(0);
    expect(targetGain(voiceFor('diesel'))).toBeGreaterThan(0);
    expect(targetGain(voiceFor('electric'))).toBe(0);
    context.currentTime += 2;
    audio.update(snapshot('surfaced', surfacedDraughtM, 2, false, 0, 81));
    expect(blow?.stop).toHaveBeenCalledTimes(1);
  });

  it('follows shaft speed and pressure bands without stacking recorded creaks', async () => {
    audio.beginSession(snapshot('submerged', 45, 1, false, 1), DEFAULT_SUBMARINE_CONFIG);
    audio.unlock();
    await settle();
    const propeller = voiceFor('propeller');
    const slowRate = propeller?.playbackRate.value;
    audio.update(snapshot('submerged', 70, 3, false, 1, 2));
    expect(propeller?.playbackRate.setTargetAtTime.mock.lastCall?.[0]).toBeGreaterThan(slowRate!);
    expect(voiceFor('hull-creak')).toBeUndefined();
    audio.update(snapshot('submerged', 135, 3, false, 1, 3, 'warning'));
    audio.update(snapshot('submerged', 135, 3, false, 1, 4, 'warning'));
    const creak = voiceFor('hull-creak');
    expect(creak?.start).toHaveBeenCalledTimes(1);
    audio.update(snapshot('submerged', 200, 3, false, 1, 12, 'critical'));
    expect(voiceFor('hull-deform')).toBeUndefined();
    creak?.dispatchEvent(new Event('ended'));
    audio.update(snapshot('submerged', 200, 3, false, 1, 13, 'critical'));
    expect(voiceFor('hull-deform')?.start).toHaveBeenCalledTimes(1);
    audio.update(snapshot('submerged', 70, 3, false, 1, 14));
    expect(voiceFor('hull-deform')?.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps the engines silent at all stop, even while coasting, on the surface and submerged', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.unlock();
    await settle();
    // Stopped engines: no engine or shaft loop is ever started.
    audio.update(snapshot('surfaced', surfacedDraughtM, 0, false, 0, 1));
    // Coasting with the shafts at rest is still silent.
    audio.update(snapshot('surfaced', surfacedDraughtM, 3, false, 0, 2, 'none', 0));
    audio.update(snapshot('submerged', 40, 2, false, 1, 3, 'none', 0));
    for (const file of ['diesel', 'electric', 'propeller', 'motor-start']) {
      expect(voiceFor(file)).toBeUndefined();
    }
    expect(voiceFor('surface')?.start).toHaveBeenCalledTimes(1);
  });

  it('starts, follows and stops the diesel with the shafts without restarting the loop', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.unlock();
    await settle();
    audio.update(snapshot('surfaced', surfacedDraughtM, 0, false, 0, 1, 'none', 20));
    const diesel = voiceFor('diesel');
    const pulses = voiceFor('diesel-pulses');
    expect(targetGain(pulses)).toBeGreaterThan(0);
    const starting = targetGain(diesel) ?? 0;
    expect(starting).toBeGreaterThan(0);
    audio.update(snapshot('surfaced', surfacedDraughtM, 2, false, 0, 2, 'none', 300));
    const running = targetGain(diesel)!;
    expect(running).toBeGreaterThan(starting);
    expect(diesel?.playbackRate.setTargetAtTime.mock.lastCall?.[0]).toBeGreaterThan(
      diesel!.playbackRate.value,
    );
    // All stop: the shafts spin down and the engine fades out with them.
    audio.update(snapshot('surfaced', surfacedDraughtM, 5, false, 0, 3, 'none', 10));
    expect(targetGain(diesel)).toBeLessThan(running);
    audio.update(snapshot('surfaced', surfacedDraughtM, 5, false, 0, 4, 'none', 0));
    expect(targetGain(diesel)).toBe(0);
    expect(targetGain(pulses)).toBe(0);
    expect(pulses?.start).toHaveBeenCalledTimes(1);
    expect(context.voices.filter((v) => v.buffer?.endsWith('/diesel.mp3'))).toHaveLength(1);
  });

  it('plays the electric motor start only when the submerged shafts begin to turn', async () => {
    audio.beginSession(snapshot('submerged', 40, 0, false, 1), DEFAULT_SUBMARINE_CONFIG);
    audio.unlock();
    await settle();
    audio.update(snapshot('submerged', 40, 0, false, 1, 1, 'none', 0));
    expect(voiceFor('motor-start')).toBeUndefined();
    audio.update(snapshot('submerged', 40, 0, false, 1, 2, 'none', 30));
    await settle();
    expect(voiceFor('motor-start')?.start).toHaveBeenCalledTimes(1);
    expect(targetGain(voiceFor('electric'))).toBeGreaterThan(0);
    expect(voiceFor('diesel')).toBeUndefined();
    expect(voiceFor('diesel-pulses')).toBeUndefined();
    expect(targetGain(voiceFor('electric-armature'))).toBeGreaterThan(0);
  });

  it('discards the alarm and hatch when the dive is canceled before audio unlock', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.update(snapshot('preparingDive', surfacedDraughtM, 0, false, 0, 1));
    audio.update(snapshot('surfaced', surfacedDraughtM, 0, false, 0, 2));
    audio.unlock();
    await settle();
    expect(voiceFor('alarm')).toBeUndefined();
    expect(voiceFor('hatch')).toBeUndefined();
  });

  it('plays the dive alarm if the first held touch starts a dive before release', async () => {
    audio.beginSession(snapshot('surfaced'), DEFAULT_SUBMARINE_CONFIG);
    audio.update(snapshot('preparingDive'));
    expect(requests).toEqual([]);

    window.dispatchEvent(new Event('pointerup'));
    await settle();
    expect(context.voices.filter((voice) => voice.buffer?.endsWith('/alarm.mp3'))).toHaveLength(1);
  });

  it('upgrades legacy {volume, muted} storage by defaulting separate audio channels to 1', () => {
    audio.dispose();
    window.localStorage.setItem(storageKey, '{"volume":0.42,"muted":false}');
    audio = new GameAudio(window);
    expect(audio.settings).toEqual({
      volume: 0.42,
      musicVolume: 1,
      sfxVolume: 1,
      ambienceVolume: 1,
      muted: false,
    });
  });
});

describe('engineMix', () => {
  const cfg = DEFAULT_SUBMARINE_CONFIG;

  it('tracks three firings per revolution in either direction above idle', () => {
    for (const rpm of [150, -210, 300, 470]) {
      const mix = engineMix(rpm, 'diesel', 3, 0, cfg);
      expect(mix.pulseRate * 15).toBeCloseTo((Math.abs(rpm) * 3) / 60);
      expect(mix.armature).toBe(0);
    }
  });

  it('changes load before pitch, unloading on stop and shaft reversal', () => {
    for (const mode of ['diesel', 'electric'] as const) {
      const at = (target: number) => engineMix(150, mode, 3, 1, cfg, undefined, target);
      const detail = mode === 'diesel' ? 'pulses' : 'armature';
      expect(at(250)[detail]).toBeGreaterThan(at(150)[detail]);
      expect(at(150)[detail]).toBeGreaterThan(at(0)[detail]);
      expect(at(-250)[detail]).toBe(at(0)[detail]);
      expect(at(250).pulseRate).toBe(at(0).pulseRate);
      expect(at(250).armatureRate).toBe(at(0).armatureRate);
      expect(at(250)).toEqual(engineMix(-150, mode, 3, 1, cfg, undefined, -250));
    }
  });

  it('is silent with the shafts at rest whatever the speed', () => {
    for (const mode of ['diesel', 'electric'] as const) {
      const mix = engineMix(0, mode, 5, 1, cfg);
      expect(mix.diesel + mix.electric + mix.propeller + mix.pulses + mix.armature).toBe(0);
    }
  });

  it('grows in level and pitch with revolutions, on the right drive only', () => {
    const slow = engineMix(60, 'diesel', 3, 0, cfg);
    const fast = engineMix(470, 'diesel', 9, 0, cfg);
    expect(fast.diesel).toBeGreaterThan(slow.diesel);
    expect(fast.dieselRate).toBeGreaterThan(slow.dieselRate);
    expect(fast.electric).toBe(0);
    expect(engineMix(200, 'electric', 3, 1, cfg).diesel).toBe(0);
    expect(engineMix(200, 'electric', 3, 1, cfg).electric).toBeGreaterThan(0);
  });

  it('needs water around the screws for shaft wash and adds flow noise with speed', () => {
    expect(engineMix(200, 'diesel', 5, 0, cfg).propeller).toBe(0);
    expect(engineMix(200, 'electric', 3, 1, cfg).propeller).toBeGreaterThan(0);
    expect(engineMix(0, 'diesel', 0, 0, cfg).flow).toBe(1);
    expect(engineMix(0, 'diesel', 8, 0, cfg).flow).toBeGreaterThan(1);
  });
});
