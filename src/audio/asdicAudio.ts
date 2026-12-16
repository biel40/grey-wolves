import type { AsdicPingEvent } from '../simulation/navalDetection.ts';
import {
  ASDIC_AUDIO_CONFIG,
  ASDIC_AUDIO_SLOTS,
  type AsdicAudioSlot,
  type AudioPerspective,
} from './audioConfig.ts';

export interface AsdicAudioSlotStatus {
  readonly slot: AsdicAudioSlot;
  readonly configuredPath: string | null;
  readonly loadedExternal: boolean;
  readonly usingMetallicFallback: boolean;
}

export interface AsdicListenerState {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly perspective: AudioPerspective;
}

interface ActiveAsdicVoice {
  readonly source: AudioBufferSourceNode;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  readonly panner: PannerNode;
  readonly stop: () => void;
}

const FALLBACK_SAMPLE_RATE = 24_000;
const FALLBACK_DURATION_S = 1.65;
const TRANSDUCER_DEPTH_Y = -3.6;

/**
 * Dedicated spatial audio controller for WWII destroyer active ASDIC sonar emissions.
 *
 * Completely separated onto its own Web Audio sub-bus so heavy depth-charge or gunfire
 * voices never starve or clip ASDIC pings. Prioritizes real licensed recordings configured
 * in `ASDIC_AUDIO_SLOTS`; while slots remain `null` (pending recordings in `docs/ASSETS.md`),
 * pre-bakes a physically modeled metallic quartz-transducer ping with moderate Atlantic
 * reverberation and an optional pressure-hull return shimmer once per `AudioContext`.
 */
export class AsdicAudioController {
  readonly #context: AudioContext;
  readonly #bus: GainNode;
  readonly #externalBuffers = new Map<AsdicAudioSlot, AudioBuffer>();
  readonly #voices = new Set<ActiveAsdicVoice>();
  #fallbackPingBuffer: AudioBuffer | null = null;
  #fallbackReturnBuffer: AudioBuffer | null = null;
  #lastPingId = 0;
  #primed = false;
  #disposed = false;

  constructor(context: AudioContext, destination: AudioNode) {
    this.#context = context;
    const bus = context.createGain();
    bus.gain.value = ASDIC_AUDIO_CONFIG.busLevel;
    bus.connect(destination);
    this.#bus = bus;
  }

  get activeVoices(): number {
    return this.#voices.size;
  }

  /** Registers a decoded external licensed recording for an ASDIC slot (Priority #1). */
  registerBuffer(slot: AsdicAudioSlot, buffer: AudioBuffer): void {
    if (this.#disposed) return;
    this.#externalBuffers.set(slot, buffer);
  }

  /** Reports whether each ASDIC slot is using a loaded external recording or metallic fallback. */
  getStatus(): readonly AsdicAudioSlotStatus[] {
    const slots: readonly AsdicAudioSlot[] = ['pingPrimary', 'pingReturn', 'pingReverbTail'];
    return slots.map((slot) => {
      const path = ASDIC_AUDIO_SLOTS[slot];
      const loaded = this.#externalBuffers.has(slot);
      return {
        slot,
        configuredPath: path,
        loadedExternal: loaded,
        usingMetallicFallback: !loaded,
      };
    });
  }

  /** Resets ping tracking at session start so pre-existing pings do not replay in a burst. */
  reset(): void {
    this.stopAll();
    this.#lastPingId = 0;
    this.#primed = false;
  }

  /** Processes newly emitted `AsdicPingEvent`s from the simulation snapshot. */
  syncPings(
    pings: readonly AsdicPingEvent[] | undefined,
    listener: AsdicListenerState,
    paused: boolean,
  ): void {
    if (this.#disposed || paused) return;
    if (!pings || pings.length === 0) {
      if (!this.#primed) this.#primed = true;
      return;
    }
    if (!this.#primed) {
      this.#primed = true;
      const last = pings[pings.length - 1];
      if (last) this.#lastPingId = last.id;
      return;
    }
    for (let i = 0; i < pings.length; i++) {
      const ping = pings[i];
      if (!ping || ping.id <= this.#lastPingId) continue;
      this.#lastPingId = ping.id;
      this.playPing(ping, listener);
    }
  }

  /** Plays one spatialized ASDIC active sonar ping anchored at the transmitting destroyer. */
  playPing(ping: AsdicPingEvent, listener: AsdicListenerState): boolean {
    if (this.#disposed || this.#context.state === 'closed') return false;
    const cfg = ASDIC_AUDIO_CONFIG;
    if (this.#voices.size >= cfg.maxVoices) return false;

    const dx = ping.positionM.x - listener.x;
    const dy = TRANSDUCER_DEPTH_Y - listener.y;
    const dz = ping.positionM.z - listener.z;
    const distM = Math.hypot(dx, dy, dz);
    if (distM > cfg.maxDistanceM) return false;

    const persp = cfg.perspective[listener.perspective];
    if (persp.gain <= 0.005) return false;

    const buffer = this.#resolveBuffer(ping.hitTarget);
    if (!buffer) return false;

    // Deterministic organic variation per ping ID (never mechanical or repetitive).
    const h1 = hashUnit(ping.id, 17);
    const h2 = hashUnit(ping.id, 43);
    const pitch = cfg.pitchRange[0] + h1 * (cfg.pitchRange[1] - cfg.pitchRange[0]);
    const volVar = cfg.volumeVariation[0] + h2 * (cfg.volumeVariation[1] - cfg.volumeVariation[0]);

    // Underwater high-frequency absorption with distance + perspective low-pass shaping.
    const distAbsorb = Math.exp(-distM / cfg.underwaterAbsorptionM);
    const cutoffHz = Math.max(420, persp.cutoffHz * (0.48 + 0.52 * distAbsorb));

    // Echo hit boosts eerie hull-ring presence slightly when the beam strikes the player's boat.
    const echoBoost = ping.hitTarget ? 1 + ping.echoStrength * 0.28 : 1;
    const finalGain = Math.min(1.5, ping.pingIntensity * persp.gain * volVar * echoBoost);

    // Underwater acoustic propagation delay (dist / 1480 m/s), clamped reasonably.
    const delayS = Math.min(2.2, distM / cfg.waterSoundSpeedMps);
    const startAt = this.#context.currentTime + delayS;

    const source = this.#context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pitch;

    const filter = this.#context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoffHz;

    const gain = this.#context.createGain();
    gain.gain.value = finalGain;

    const panner = this.#context.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = cfg.refDistanceM;
    panner.rolloffFactor = cfg.rolloff;
    panner.maxDistance = cfg.maxDistanceM;
    panner.positionX.value = ping.positionM.x;
    panner.positionY.value = TRANSDUCER_DEPTH_Y;
    panner.positionZ.value = ping.positionM.z;

    source.connect(filter);
    filter.connect(gain);
    gain.connect(panner);
    panner.connect(this.#bus);

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      source.removeEventListener('ended', cleanup);
      this.#voices.delete(voice);
      try {
        source.disconnect();
        filter.disconnect();
        gain.disconnect();
        panner.disconnect();
      } catch {
        // Node may already be disconnected on context teardown.
      }
    };

    const voice: ActiveAsdicVoice = {
      source,
      filter,
      gain,
      panner,
      stop: () => {
        try {
          source.stop();
        } catch {
          // Already stopped.
        }
        cleanup();
      },
    };
    this.#voices.add(voice);
    source.addEventListener('ended', cleanup);
    source.start(startAt);
    return true;
  }

  stopAll(): void {
    for (const v of this.#voices) v.stop();
    this.#voices.clear();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.stopAll();
    this.#externalBuffers.clear();
    this.#fallbackPingBuffer = null;
    this.#fallbackReturnBuffer = null;
    try {
      this.#bus.disconnect();
    } catch {
      // Ignore disconnect errors on shutdown.
    }
  }

  #resolveBuffer(hitTarget: boolean): AudioBuffer | null {
    if (hitTarget) {
      const extRet = this.#externalBuffers.get('pingReturn');
      if (extRet) return extRet;
    }
    const extPrimary = this.#externalBuffers.get('pingPrimary');
    if (extPrimary) return extPrimary;

    if (hitTarget) {
      this.#fallbackReturnBuffer ??= bakeMetallicAsdicBuffer(this.#context, true);
      return this.#fallbackReturnBuffer;
    }
    this.#fallbackPingBuffer ??= bakeMetallicAsdicBuffer(this.#context, false);
    return this.#fallbackPingBuffer;
  }
}

/**
 * Pre-bakes a physically inspired WWII quartz-transducer ASDIC metallic pulse with
 * Atlantic water-column dispersion and moderate multi-tap ocean reverberation.
 * Avoids modern electronic sine beeps by layering subtle inharmonic steel-hull partials
 * and decaying underwater acoustic reflections.
 */
function bakeMetallicAsdicBuffer(context: AudioContext, withHullEcho: boolean): AudioBuffer {
  const sr = FALLBACK_SAMPLE_RATE;
  const len = Math.floor(sr * FALLBACK_DURATION_S);
  const buffer = context.createBuffer(1, len, sr);
  const data = buffer.getChannelData(0);

  // Multi-tap moderate underwater reverberation taps: [delayS, gain, pitchDrift]
  const taps: ReadonlyArray<readonly [number, number, number]> = [
    [0, 1.0, 1.0],
    [0.17, 0.34, 0.996],
    [0.37, 0.21, 0.991],
    [0.64, 0.13, 0.987],
    [0.98, 0.075, 0.982],
  ];

  // Fundamental WWII ASDIC metallic quartz tone (~1315 Hz) + inharmonic steel casing partials.
  const f0 = 1315;
  const twoPi = Math.PI * 2;

  for (let i = 0; i < len; i++) {
    const t = i / sr;
    let sample = 0;

    for (let k = 0; k < taps.length; k++) {
      const tap = taps[k]!;
      const lt = t - tap[0];
      if (lt < 0 || lt > 0.58) continue;
      // Crisp quartz-transducer onset (~6 ms) with exponential metallic ring decay.
      const env = Math.min(1, lt / 0.0065) * Math.exp(-lt * (k === 0 ? 7.8 : 6.2));
      // Very subtle downward water-dispersion chirp (-14 Hz over pulse).
      const freq = (f0 - 14 * Math.min(1, lt * 3.2)) * tap[2];
      const phase = twoPi * freq * lt;
      const body =
        Math.sin(phase) * 0.72 +
        Math.sin(phase * 2.018 + 0.4) * 0.18 +
        Math.sin(phase * 3.11 + 1.1) * 0.065 +
        Math.sin(phase * 0.502) * 0.035;
      sample += body * env * tap[1];
    }

    // When the active beam bounces off the player's steel pressure hull, add a recognizable
    // higher-pitched metallic "ring-back" harmonic slightly after the main wave front.
    if (withHullEcho && t >= 0.045 && t < 0.72) {
      const et = t - 0.045;
      const eEnv = Math.min(1, et / 0.012) * Math.exp(-et * 7.2);
      const hullRing =
        Math.sin(twoPi * 1585 * et) * 0.24 + Math.sin(twoPi * 2640 * et + 0.7) * 0.11;
      sample += hullRing * eEnv;
    }

    // Soft-clip headroom safety.
    data[i] = Math.tanh(sample * 0.72);
  }
  return buffer;
}

function hashUnit(seed: number, salt: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 0xffffffff;
}
