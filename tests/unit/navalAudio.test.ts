// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NAVAL_AUDIO,
  NAVAL_DESTRUCTION_AUDIO_CLIPS,
  NAVAL_DESTRUCTION_PERSPECTIVE_MIX,
  NAVAL_EXTRA_AUDIO_CUES,
  NAVAL_GUNFIRE_AUDIO_CUES,
  NAVAL_GUNFIRE_PERSPECTIVE_MIX,
  NAVAL_IMPACT_AUDIO_CUES,
  NAVAL_IMPACT_PERSPECTIVE_MIX,
  TORPEDO_AUDIO_CUES,
  TORPEDO_FEEDBACK_AUDIO,
  TORPEDO_PERSPECTIVE_MIX,
  UI_AUDIO_CUES,
} from '../../src/audio/audioConfig.ts';
import { GameAudio } from '../../src/audio/gameAudio.ts';
import { UiSounds } from '../../src/audio/uiSounds.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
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

class Mp3Request extends EventTarget {
  responseType = '';
  status = 404;
  response: ArrayBuffer | null = null;
  #url = '';
  open(_method: string, url: string): void {
    this.#url = url;
  }
  send(): void {
    if (this.#url.endsWith('.mp3')) {
      this.status = 200;
      this.response = new ArrayBuffer(8);
    }
    this.dispatchEvent(new Event('load'));
  }
  abort(): void {}
}

const surfaced = {
  diveState: 'surfaced',
  submarine: { depthM: 4.74, speedMps: 0, targetSpeedMps: 0, dive: { ballast: 0 } },
  paused: false,
  timeS: 0,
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
    vi.stubGlobal('XMLHttpRequest', Mp3Request);
    audio = new GameAudio(window);
    audio.beginSession(surfaced, DEFAULT_SUBMARINE_CONFIG);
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

  it('reuses a spatial aircraft loop and releases it on departure', () => {
    const aircraft = {
      id: 1,
      x: 250,
      z: 100,
      altitudeM: 150,
      enginesOut: 0,
      model: 'hudson' as const,
      speedMps: 80,
    };
    const n = context.sources.length;
    audio.syncAircraft([aircraft]);
    audio.syncAircraft([{ ...aircraft, x: 50 }]);
    expect(context.sources.length).toBe(n + 1);
    expect(context.sources.at(-1)?.loop).toBe(true);
    expect(context.panners.at(-1)?.positionX.value).toBe(50);
    audio.syncAircraft([]);
    expect(context.sources.at(-1)?.stop).toHaveBeenCalled();
  });
  it('mutes a stopped engine, attenuates a flyover and closes active sources on restart', () => {
    const flight = {
      id: 1,
      model: 'sunderland' as const,
      x: 100,
      z: 0,
      altitudeM: 80,
      enginesOut: 0,
      speedMps: 64,
    };
    audio.syncAircraft([flight]);
    const source = context.sources.at(-1)!;
    const level = context.gains.at(-1)!.gain;
    const near = level.value;
    audio.syncAircraft([{ ...flight, x: 3900 }]);
    expect(level.value).toBeLessThan(near);
    audio.syncAircraft([{ ...flight, enginesOut: 4 }]);
    expect(source.stop).toHaveBeenCalled();
    audio.syncAircraft([flight]);
    const active = context.sources.at(-1)!;
    expect(active).not.toBe(source);
    audio.endSession();
    expect(active.stop).toHaveBeenCalled();
    expect(active.disconnect).toHaveBeenCalled();
  });
  it('skips cues too far away to hear', () => {
    audio.playNaval('splash', 50_000, 0, 0, 0.2);
    expect(context.panners).toHaveLength(0);
  });

  it('voices hull contacts with slowed steel recordings, duller under water', () => {
    const before = context.sources.length;
    audio.playNaval('collisionImpact', 40, 0.5, 0, 1);
    expect(context.sources.length).toBeGreaterThan(before);
    for (const source of context.sources.slice(before)) {
      expect(source.playbackRate.value).toBeLessThan(0.8);
    }
  });

  it('keeps unconfigured ambience & UI slots silent with zero runtime synthesis', () => {
    expect(NAVAL_EXTRA_AUDIO_CUES).toEqual({
      radial: 'sfx/aviation/radial.mp3',
      twin: 'sfx/aviation/twin.mp3',
      plunge: null,
      steam: null,
      fireLoop: null,
      bubbleLoop: null,
      hullCollision: null,
      hullScrape: null,
    });
    expect(UI_AUDIO_CUES).toEqual({
      click: null,
      relay: null,
      rotary: null,
      lever: null,
    });
    const before = context.sources.length;
    audio.setNavalAmbience(1, 100, 6, 0, 1, 0, -4, 0);
    audio.playNaval('plunge', 100, 0, 0, 1);
    audio.playNaval('steam', 100, 0, 0, 1);
    expect(context.sources.length).toBe(before);

    const ui = new UiSounds({
      master: () => ({ volume: 1, muted: false }),
      ui: () => 1,
    });
    expect(() => {
      ui.play('click');
      ui.play('relay');
      ui.play('rotary');
      ui.play('lever');
    }).not.toThrow();
    ui.dispose();
  });

  it('spatializes recorded torpedo door open/close and pneumatic launch cues', () => {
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

  it('differentiates underwater, above-water and interior perspectives and manages per-tube & propulsion emitters', () => {
    audio.setListenerPose(0, -1.5, 22, 0, 0, 1);

    // Underwater perspective: crisp broad cutoff and full hydroacoustic gain.
    audio.setListenerPerspective('underwater');
    audio.playTorpedoTubeCue('torpedoUnlock', 1, 0.34, -1.35, 29.42, 1);
    const uwFilter = context.filters.at(-1)!;
    const uwGain = context.gains.at(-1)!;
    expect(uwFilter.frequency.value).toBeLessThanOrEqual(
      TORPEDO_PERSPECTIVE_MIX.underwater.mechanical.cutoffHz,
    );

    // Deduplication prevents duplicate trigger on the same tube within the dedupe window.
    const countBeforeDupe = context.sources.length;
    audio.playTorpedoTubeCue('torpedoUnlock', 1, 0.34, -1.35, 29.42, 1);
    expect(context.sources.length).toBe(countBeforeDupe);

    // Above-water perspective attenuates and muffles submerged tube mechanisms.
    audio.setListenerPerspective('aboveWater');
    audio.playTorpedoTubeCue('torpedoUnlock', 2, -0.34, -1.35, 29.42, 1);
    const airFilter = context.filters.at(-1)!;
    const airGain = context.gains.at(-1)!;
    expect(airGain.gain.value).toBeLessThan(uwGain.gain.value);
    expect(airFilter.frequency.value).toBeLessThan(uwFilter.frequency.value);

    // Interior perspective gives immediate hull-conducted mechanical onset (zero delay) and damped water.
    audio.setListenerPerspective('interior');
    audio.playTorpedoTubeCue('torpedoOpenComplete', 3, 0.255, -2.7, 28.81, 1);
    const interiorSource = context.sources.at(-1)!;
    const interiorFilter = context.filters.at(-1)!;
    expect(interiorSource.start).toHaveBeenCalledWith(context.currentTime);
    expect(interiorFilter.frequency.value).toBeLessThanOrEqual(
      TORPEDO_PERSPECTIVE_MIX.interior.mechanical.cutoffHz,
    );

    // Tube movement emitter tracks world position and stops cleanly without overlap.
    audio.playTorpedoTubeCue('torpedoDoorOpening', 1, 0.34, -1.35, 29.42, 1);
    const moveSource = context.sources.at(-1)!;
    const movePanner = context.panners.at(-1)!;
    audio.updateTorpedoTubePosition(1, 5.5, -1.35, 31.2);
    expect(movePanner.positionX.value).toBeCloseTo(5.5, 4);
    expect(movePanner.positionZ.value).toBeCloseTo(31.2, 4);
    audio.stopTorpedoTubeMove(1);
    expect(moveSource.stop).toHaveBeenCalledTimes(1);

    // Continuous propulsion emitter attaches once per running torpedo, tracks motion, and disposes on removal.
    audio.setListenerPerspective('underwater');
    audio.syncTorpedoPropulsion([{ id: 42, x: 0.34, y: -2.0, z: 36, intensity: 0.8 }]);
    const propSource = context.sources.at(-1)!;
    const propPanner = context.panners.at(-1)!;
    expect(propSource.loop).toBe(true);
    const countWithProp = context.sources.length;
    audio.syncTorpedoPropulsion([{ id: 42, x: 0.34, y: -2.0, z: 54, intensity: 1.0 }]);
    expect(context.sources.length).toBe(countWithProp); // never duplicated
    expect(propPanner.positionZ.value).toBeCloseTo(54, 4);

    // Torpedo impacts / expires -> propulsion emitter stops promptly.
    audio.syncTorpedoPropulsion([]);
    expect(propSource.stop).toHaveBeenCalledTimes(1);
  });

  it('defines all ten separate recorded torpedo audio clips with explicit spatial bindings', () => {
    const keys = Object.keys(TORPEDO_AUDIO_CUES);
    expect(keys).toEqual([
      'torpedoUnlock',
      'torpedoDoorOpening',
      'torpedoOpenComplete',
      'torpedoLaunchImpact',
      'torpedoLaunchTransient',
      'torpedoTurbulence',
      'torpedoInteriorResonance',
      'torpedoPropulsion',
      'torpedoDoorClosing',
      'torpedoCloseComplete',
    ]);
    for (const cue of Object.values(TORPEDO_AUDIO_CUES)) {
      expect(cue.file).toMatch(/^sfx\/torpedo\/[\w-]+\.mp3$/);
      expect(['submarine', 'water', 'torpedo']).toContain(cue.binding);
    }
    expect(TORPEDO_AUDIO_CUES.torpedoLaunchImpact.binding).toBe('submarine');
    expect(TORPEDO_AUDIO_CUES.torpedoInteriorResonance.binding).toBe('submarine');
    expect(TORPEDO_AUDIO_CUES.torpedoLaunchTransient.binding).toBe('water');
    expect(TORPEDO_AUDIO_CUES.torpedoTurbulence.binding).toBe('water');
    expect(TORPEDO_AUDIO_CUES.torpedoPropulsion.binding).toBe('torpedo');
  });

  it('layers muffled underwater transient and interior-only metallic resonance and tracks submarine-bound launch cues', () => {
    audio.setListenerPose(0, -1.5, 22, 0, 0, 1);

    // Exterior underwater perspective plays muffled underwater transient, never interior metallic resonance.
    audio.setListenerPerspective('underwater');
    const beforeExteriorRes = context.sources.length;
    audio.playTorpedoTubeCue('torpedoInteriorResonance', 1, 0.31, -1.35, 29.55, 1);
    expect(context.sources.length).toBe(beforeExteriorRes);

    audio.playTorpedoTubeCue('torpedoLaunchTransient', 1, 0.31, -1.35, 29.55, 1, 1, 0.02);
    expect(context.sources.length).toBe(beforeExteriorRes + 1);
    const transientPanner = context.panners.at(-1)!;
    const transientFilter = context.filters.at(-1)!;
    expect(transientFilter.frequency.value).toBeLessThanOrEqual(
      TORPEDO_PERSPECTIVE_MIX.underwater.waterTransient.cutoffHz,
    );

    // Submarine-bound launch impact tracks the moving boat tube, while water-column transient stays put.
    audio.playTorpedoTubeCue('torpedoLaunchImpact', 1, 0.31, -1.35, 29.55, 1);
    const impactPanner = context.panners.at(-1)!;
    audio.updateTorpedoTubePosition(1, 0.31, -1.35, 35.0);
    expect(impactPanner.positionZ.value).toBeCloseTo(35.0, 4);
    expect(transientPanner.positionZ.value).toBeCloseTo(29.55, 4);

    // Interior perspective plays metallic hull resonance immediately (zero delay).
    audio.setListenerPerspective('interior');
    const beforeInteriorRes = context.sources.length;
    audio.playTorpedoTubeCue('torpedoInteriorResonance', 2, -0.31, -1.35, 29.55, 1);
    expect(context.sources.length).toBe(beforeInteriorRes + 1);
    expect(context.sources.at(-1)!.start).toHaveBeenCalledWith(context.currentTime);

    // Torpedo-bound propulsion differentiates G7a steam vs quieter/lower-pitched G7e electric.
    audio.setListenerPerspective('underwater');
    audio.syncTorpedoPropulsion([
      { id: 101, x: 0.31, y: -2, z: 40, intensity: 1, speedMps: 18, torpedoType: 'G7a' },
      { id: 102, x: 0, y: -2, z: -40, intensity: 1, speedMps: 18, torpedoType: 'G7e' },
    ]);
    const g7aGain = context.gains.at(-2)!.gain.value;
    const g7eGain = context.gains.at(-1)!.gain.value;
    expect(g7aGain).toBeGreaterThan(g7eGain);
  });

  it('defines six recorded impact clips, shapes underwater vs above-water perspectives, and prevents clipping/duplicate stacking', () => {
    const keys = Object.keys(NAVAL_IMPACT_AUDIO_CUES);
    expect(keys).toEqual([
      'explosion',
      'explosionRumble',
      'explosionMetal',
      'waterDisplacement',
      'waterFall',
      'splash',
    ]);
    for (const file of Object.values(NAVAL_IMPACT_AUDIO_CUES)) {
      expect(file).toMatch(/^sfx\/impact\/[\w-]+\.mp3$/);
    }

    audio.setListenerPose(0, 2, 0, 1, 0, 0);
    audio.setListenerPerspective('aboveWater');
    audio.playNaval('explosionRumble', 120, 0, 0, 1);
    const airRumbleGain = context.gains.at(-1)!.gain.value;
    const airRumbleCut = context.filters.at(-1)!.frequency.value;

    // Duplicate same-spot rumble within dedupeWindowS is suppressed.
    const countBeforeDupe = context.sources.length;
    audio.playNaval('explosionRumble', 121, 0, 0, 1);
    expect(context.sources.length).toBe(countBeforeDupe);

    // Distinct salvo hits (> 8 m away) play and taper gain once concurrent voices stack past 4.
    audio.playNaval('explosionRumble', 155, 0, 0, 1);
    expect(context.sources.length).toBe(countBeforeDupe + 1);
    audio.playNaval('explosionMetal', 155, 2, 0, 1);
    audio.playNaval('explosion', 180, 0, 0, 1);
    audio.playNaval('explosionRumble', 180, 0, 0, 1);
    audio.playNaval('waterDisplacement', 155, 0, 0, 1);
    const firstDispGain = context.gains.at(-1)!.gain.value;
    audio.playNaval('waterDisplacement', 210, 0, 0, 1);
    const stackedDispGain = context.gains.at(-1)!.gain.value;
    expect(stackedDispGain).toBeLessThan(firstDispGain);

    // Underwater perspective deepens rumble cutoff and boosts hydroacoustic pressure.
    audio.setListenerPerspective('underwater');
    audio.playNaval('explosionRumble', 200, -2, 0, 1);
    const uwRumbleCut = context.filters.at(-1)!.frequency.value;
    expect(uwRumbleCut).toBeLessThanOrEqual(
      NAVAL_IMPACT_PERSPECTIVE_MIX.underwater.explosionRumble.cutoffHz,
    );
    expect(uwRumbleCut).toBeLessThan(airRumbleCut);
    expect(airRumbleGain).toBeGreaterThan(0);
  });

  it('layers recorded blast body, metallic debris clatter and catastrophic hullBreak across perspectives', () => {
    expect(NAVAL_DESTRUCTION_AUDIO_CLIPS.explosionBody).toBe('sfx/impact/impact-explosion.mp3');
    expect(NAVAL_DESTRUCTION_AUDIO_CLIPS.metalDebris).toBe('sfx/impact/metal-plate-hit.mp3');

    audio.setListenerPose(0, 4, 0, 0, 0, 1);
    audio.setListenerPerspective('aboveWater');
    audio.setListenerWater(0);

    // Surface torpedo explosion layers recorded blast body + crisp impact transient (2 voices).
    const beforeExp = context.sources.length;
    audio.playNaval('explosion', 0, 2, 120, 1);
    expect(context.sources.length - beforeExp).toBe(2);

    // Underwater torpedo explosion adds hydroacoustic turbulence layer (3 voices).
    audio.setListenerPerspective('underwater');
    audio.setListenerWater(1);
    const beforeUwExp = context.sources.length;
    audio.playNaval('explosion', 0, -4, 150, 1);
    expect(context.sources.length - beforeUwExp).toBe(3);

    // Metallic debris ejection plays recorded metal-plate-hit spatially.
    audio.setListenerPerspective('aboveWater');
    audio.setListenerWater(0);
    const beforeDebris = context.sources.length;
    audio.playNaval('debrisHit', 0, 3, 95, 1);
    expect(context.sources.length - beforeDebris).toBe(1);
    expect(context.filters.at(-1)!.frequency.value).toBeLessThanOrEqual(
      NAVAL_DESTRUCTION_PERSPECTIVE_MIX.aboveWater.debrisHit.cutoffHz,
    );

    // Catastrophic hullBreak layers collapse, deform, metal shear and water inrush (4 voices).
    const beforeBreak = context.sources.length;
    audio.playNaval('hullBreak', 0, 2, 140, 1.4);
    expect(context.sources.length - beforeBreak).toBe(4);
    const airBreakCut = context.filters.at(-1)!.frequency.value;

    audio.setListenerPerspective('underwater');
    audio.setListenerWater(1);
    audio.playNaval('hullBreak', 0, -2, 140, 1.4);
    const uwBreakCut = context.filters.at(-1)!.frequency.value;
    expect(uwBreakCut).toBeLessThanOrEqual(
      NAVAL_DESTRUCTION_PERSPECTIVE_MIX.underwater.hullBreak.cutoffHz,
    );
    expect(uwBreakCut).toBeLessThan(airBreakCut);
  });
});

describe('GameAudio naval gunfire clip', () => {
  /** Serves only URLs matching `pattern` (200 + bytes); everything else 404s. */
  function servingRequest(pattern: RegExp) {
    return class extends EventTarget {
      responseType = '';
      status = 404;
      response: ArrayBuffer | null = null;
      #url = '';
      open(_method: string, url: string): void {
        this.#url = url;
      }
      send(): void {
        if (pattern.test(this.#url)) {
          this.status = 200;
          this.response = new ArrayBuffer(8);
        }
        this.dispatchEvent(new Event('load'));
      }
      abort(): void {}
    };
  }

  async function start(pattern: RegExp): Promise<{ audio: GameAudio; context: FakeContext }> {
    window.localStorage.clear();
    const context = new FakeContext();
    vi.stubGlobal(
      'AudioContext',
      vi.fn<() => FakeContext>(function () {
        return context;
      }),
    );
    vi.stubGlobal('XMLHttpRequest', servingRequest(pattern));
    const audio = new GameAudio(window);
    audio.beginSession(surfaced, DEFAULT_SUBMARINE_CONFIG);
    window.dispatchEvent(new Event('pointerup'));
    await settle();
    return { audio, context };
  }

  afterEach(() => vi.unstubAllGlobals());

  it('registers the recorded gun report under sfx/gunfire', () => {
    expect(NAVAL_GUNFIRE_AUDIO_CUES.gunReport).toMatch(/^sfx\/gunfire\/[\w-]+\.mp3$/);
  });

  it('plays the 5-layer naval artillery blast when clips are loaded', async () => {
    const { audio, context } = await start(/\.mp3$/);
    audio.setListenerPose(0, 2, 0, 1, 0, 0);
    const before = context.sources.length;
    // Close range (180 m): crack, mainBlast, lowEnd, mechanical, distantTail all fire.
    audio.playNaval('gunFire', 180, 6, 0, 1);
    expect(context.sources.length - before).toBe(5);
    // Long range (1200 m): mechanical layer is distance-culled, leaving 4 layers.
    const beforeFar = context.sources.length;
    audio.playNaval('gunFire', 1200, 6, 0, 1);
    expect(context.sources.length - beforeFar).toBe(4);
    audio.dispose();
  });

  it('degrades gracefully when only impact clips load and muffles interior/submerged perception', async () => {
    const { audio, context } = await start(/sfx\/impact\//);
    audio.setListenerPose(0, 2, 0, 1, 0, 0);
    const before = context.sources.length;
    // Without torpedo/gunfire clips, crack/mainBlast/lowEnd/distantTail still play from impact clips.
    audio.playNaval('gunFire', 300, 6, 0, 1);
    expect(context.sources.length - before).toBe(4);
    // Heard from inside the hull the dedicated artillery bus filter drops into interior muffle.
    audio.setListenerPerspective('interior');
    audio.setListenerWater(0.8);
    audio.playNaval('gunFire', 600, 6, 0, 1);
    const lowestCutoff = Math.min(...context.filters.map((f) => f.frequency.value));
    expect(lowestCutoff).toBeLessThanOrEqual(NAVAL_GUNFIRE_PERSPECTIVE_MIX.interior.cutoffHz);
    audio.dispose();
  });

  it('plays differentiated recorded torpedo reload and launch-block feedback with anti-spam cooldowns', async () => {
    const { audio, context } = await start(/\.mp3$/);

    // Every feedback cue references existing recorded submarine/torpedo banks (zero synthesis).
    expect(Object.keys(TORPEDO_FEEDBACK_AUDIO)).toEqual(
      expect.arrayContaining([
        'reloadStart',
        'reloadComplete',
        'noTubeReady',
        'ammoDepleted',
        'depthBlocked',
      ]),
    );

    const beforeStart = context.sources.length;
    expect(audio.playTorpedoFeedback('reloadStart')).toBe(true);
    expect(context.sources.length - beforeStart).toBe(1);
    // Immediate repeat within cooldown is suppressed.
    expect(audio.playTorpedoFeedback('reloadStart')).toBe(false);

    // Reload complete and depthBlocked trigger distinct layer counts (depthBlocked layers creak + unlock).
    const beforeDepth = context.sources.length;
    expect(audio.playTorpedoFeedback('depthBlocked')).toBe(true);
    expect(context.sources.length - beforeDepth).toBe(2);

    // Snapshot torpedoEvents drive reloadComplete & ammoDepleted automatically without duplicates.
    const beforeEvents = context.sources.length;
    const withEvents: SimulationSnapshot = {
      ...surfaced,
      tick: 2,
      timeS: 1,
      torpedoEvents: [
        { id: 10, timeS: 1, kind: 'reloadCompleted', tubeId: 1, location: 'bow' },
        { id: 11, timeS: 1, kind: 'ammoDepleted', location: 'bow' },
      ],
    };
    audio.update(withEvents);
    expect(context.sources.length - beforeEvents).toBe(2);
    // Re-observing the same event IDs never replays audio.
    const afterEvents = context.sources.length;
    audio.update(withEvents);
    expect(context.sources.length).toBe(afterEvents);
    audio.dispose();
  });

  it('suspends naval artillery playback on pause and resumes cleanly without dropping subsequent shots', async () => {
    const { audio, context } = await start(/\.mp3$/);
    audio.setListenerPose(0, 2, 0, 1, 0, 0);

    // Pause blocks new gunfire voices and suspends AudioContext.
    audio.pause();
    expect(context.suspend).toHaveBeenCalled();
    const whilePausedBefore = context.sources.length;
    audio.playNaval('gunFire', 240, 6, 0, 1, 'tribalClassDestroyer', 120);
    expect(context.sources.length).toBe(whilePausedBefore);

    // Resume via unpaused snapshot restores playback cleanly for subsequent shots.
    audio.update({ ...surfaced, paused: false, timeS: 2 });
    const afterResumeBefore = context.sources.length;
    audio.playNaval('gunFire', 240, 6, 0, 1, 'tribalClassDestroyer', 120);
    expect(context.sources.length - afterResumeBefore).toBe(5);
    audio.dispose();
  });
});
