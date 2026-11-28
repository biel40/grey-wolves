import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import {
  AUDIO_CUES,
  AUDIO_MIX,
  AUDIO_STORAGE_KEY,
  DEFAULT_AUDIO_SETTINGS,
  NAVAL_AUDIO,
  navalAbsorptionHz,
  navalArrivalDelayS,
  navalDistanceGain,
  type AudioCue,
  type NavalSound,
} from './audioConfig.ts';
import { NAVAL_SYNTH_RATE, synthesizeNaval, type NavalSynthSound } from './navalSynth.ts';

interface AudioSettings {
  readonly volume: number;
  readonly muted: boolean;
}

type TrackSlot = 'music' | 'water' | 'engine';
type EffectCue = 'alarm' | 'creak';

interface Voice {
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  readonly onEnded: () => void;
  /** Extra nodes of a spatial voice (absorption filter, panner), disconnected on release. */
  readonly nodes?: readonly AudioNode[];
  readonly panner?: PannerNode;
  readonly naval?: boolean;
}

/** A looping spatial ambience (fire, escaping air) whose level follows the scene. */
interface Ambience {
  voice: Voice | null;
  level: number;
  x: number;
  y: number;
  z: number;
}

interface Track {
  readonly cue: AudioCue;
  requested: boolean;
  voice: Voice | null;
}

interface ClipLoad {
  readonly request: XMLHttpRequest;
  readonly buffer: Promise<AudioBuffer | null>;
}

function readSettings(host: Window): AudioSettings {
  try {
    const saved = JSON.parse(
      host.localStorage.getItem(AUDIO_STORAGE_KEY) ?? 'null',
    ) as Partial<AudioSettings> | null;
    return {
      volume:
        typeof saved?.volume === 'number' && Number.isFinite(saved.volume)
          ? Math.min(1, Math.max(0, saved.volume))
          : DEFAULT_AUDIO_SETTINGS.volume,
      muted: typeof saved?.muted === 'boolean' ? saved.muted : DEFAULT_AUDIO_SETTINGS.muted,
    };
  } catch {
    return DEFAULT_AUDIO_SETTINGS;
  }
}

/** Log-space cutoff between air and underwater for a camera water blend in [0, 1]. */
export function listenerCutoffHz(blend: number): number {
  const water = Math.min(1, Math.max(0, blend));
  return AUDIO_MIX.airCutoffHz * (AUDIO_MIX.underwaterCutoffHz / AUDIO_MIX.airCutoffHz) ** water;
}

/** A single unlock and output gain for the app, with sources scoped to the current session. */
export class GameAudio implements Disposable {
  readonly #host: Window;
  readonly #bag = new DisposableBag();
  readonly #loads = new Map<AudioCue, ClipLoad>();
  readonly #voices = new Set<Voice>();
  readonly #pendingEffects = new Set<EffectCue>();
  readonly #tracks: Record<TrackSlot, Track | null> = { music: null, water: null, engine: null };
  readonly #navalBuffers = new Map<NavalSynthSound, AudioBuffer>();
  readonly #listener = { x: 0, y: 0, z: 0 };
  readonly #fire: Ambience = { voice: null, level: 0, x: 0, y: 0, z: 0 };
  readonly #bubbles: Ambience = { voice: null, level: 0, x: 0, y: 0, z: 0 };
  #navalVoices = 0;
  #variation = 1;
  #settings: AudioSettings;
  #context: AudioContext | null = null;
  #master: GainNode | null = null;
  /** Low-pass for sounds heard from outside the hull; swept by the camera's water blend. */
  #outside: BiquadFilterNode | null = null;
  #unlocked = false;
  #session = 0;
  #active = false;
  #paused = false;
  #submergedAtKeelDepthM = 0;
  #submerged = false;
  #diving = false;
  #patrolling = false;
  #listenerBlend = 0;
  #listenerUnderwater = false;
  #appliedBlend = -1;

  constructor(host: Window) {
    this.#host = host;
    this.#settings = readSettings(host);
    this.#bag.listen(host, 'keydown', this.#onGesture, { capture: true });
    this.#bag.listen(host, 'pointerup', this.#onGesture, { capture: true, passive: true });
    this.#bag.listen(host, 'click', this.#onGesture, { capture: true, passive: true });
  }

  get settings(): AudioSettings {
    return this.#settings;
  }

  setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    this.#setSettings(Math.min(1, Math.max(0, volume)), this.#settings.muted);
  }

  setMuted(muted: boolean): void {
    this.#setSettings(this.#settings.volume, muted);
  }

  beginSession(snapshot: SimulationSnapshot, surfacedDraughtM: number): void {
    this.#active = true;
    this.#paused = snapshot.paused;
    this.#diving = false;
    this.#submergedAtKeelDepthM = surfacedDraughtM + AUDIO_MIX.submergedBelowTrimM;
    this.#submerged = snapshot.submarine.depthM >= this.#submergedAtKeelDepthM;
    this.#patrolling = false;
    // Until the renderer reports the camera, assume it follows the boat.
    this.#listenerUnderwater = this.#submerged;
    this.#listenerBlend = this.#submerged ? 1 : 0;
    this.update(snapshot);
    this.#applyListenerFilter();
    this.#syncTransport();
  }

  update(snapshot: SimulationSnapshot): void {
    if (!this.#active) return;
    const wasPaused = this.#paused;
    this.#paused = snapshot.paused;
    if (!snapshot.paused) {
      const phase = snapshot.diveState;
      const diving = phase === 'preparingDive' || phase === 'diving' || phase === 'crashDiving';
      const submerged = snapshot.submarine.depthM >= this.#submergedAtKeelDepthM;

      if (diving && !this.#diving) this.#playEffect('alarm');
      if (!diving && this.#diving) this.#pendingEffects.delete('alarm');
      if (submerged && !this.#submerged) this.#playEffect('creak');
      if (!submerged && this.#submerged) this.#pendingEffects.delete('creak');
      this.#diving = diving;
      this.#submerged = submerged;
      if (diving) this.#patrolling = true;

      this.#select('music', diving ? 'descent' : this.#patrolling ? 'patrol' : 'opening');
      this.#select('water', this.#listenerUnderwater ? 'submerged' : 'surface');
      const dieselRunning =
        !isSubmergedPhase(phase) && snapshot.submarine.speedMps > AUDIO_MIX.dieselMinSpeedMps;
      this.#select('engine', dieselRunning ? 'diesel' : null);
    }
    if (wasPaused !== this.#paused) this.#syncTransport();
  }

  /**
   * Camera water blend from the renderer (0 = eye in air, 1 = eye under water), every frame.
   * The sea bed follows the camera, not the boat; outside sounds are low-passed smoothly.
   */
  setListenerWater(blend: number): void {
    if (!Number.isFinite(blend)) return;
    const water = Math.min(1, Math.max(0, blend));
    this.#listenerBlend = water;
    const underwater = this.#listenerUnderwater
      ? water > AUDIO_MIX.listenerExitWaterBlend
      : water >= AUDIO_MIX.listenerEnterWaterBlend;
    if (underwater !== this.#listenerUnderwater) {
      this.#listenerUnderwater = underwater;
      if (this.#active) this.#select('water', underwater ? 'submerged' : 'surface');
    }
    this.#applyListenerFilter();
  }

  /** Active camera position and view direction (world space), every frame. */
  setListenerPose(x: number, y: number, z: number, fx: number, fy: number, fz: number): void {
    this.#listener.x = x;
    this.#listener.y = y;
    this.#listener.z = z;
    const listener = this.#context?.listener;
    if (!listener) return;
    if (listener.positionX) {
      listener.positionX.value = x;
      listener.positionY.value = y;
      listener.positionZ.value = z;
      listener.forwardX.value = fx;
      listener.forwardY.value = fy;
      listener.forwardZ.value = fz;
      listener.upX.value = 0;
      listener.upY.value = 1;
      listener.upZ.value = 0;
    } else {
      listener.setPosition(x, y, z);
      listener.setOrientation(fx, fy, fz, 0, 1, 0);
    }
  }

  /**
   * Spatial one-shot at a world position: distance attenuation, air absorption, arrival delay
   * at the speed of sound and the camera's underwater muffling. Ignored while silent.
   */
  playNaval(kind: NavalSound, x: number, y: number, z: number, intensity: number): void {
    const context = this.#context;
    if (!this.#playing || !context || this.#navalVoices >= NAVAL_AUDIO.maxVoices) return;
    const cue = NAVAL_AUDIO.cues[kind];
    const distance = Math.hypot(x - this.#listener.x, y - this.#listener.y, z - this.#listener.z);
    const boost =
      kind === 'explosion'
        ? 1 + NAVAL_AUDIO.underwaterExplosionBoost * this.#listenerBlend
        : kind === 'torpedoLaunch' || kind === 'torpedoDoorOpen' || kind === 'torpedoDoorClose'
          ? 1 + NAVAL_AUDIO.underwaterTorpedoBoost * this.#listenerBlend
          : 1;
    const level = cue.level * Math.min(2, Math.max(0.2, intensity)) * boost;
    if (navalDistanceGain(distance, cue.refDistanceM) * level < 0.003) return;
    const delayS = navalArrivalDelayS(distance, this.#listenerBlend);
    const variation = this.#nextVariation();
    if (kind === 'creak') {
      const [lo, hi] = NAVAL_AUDIO.creakPlaybackRate;
      const rate = lo + (hi - lo) * variation;
      const session = this.#session;
      void this.#loadClip(context, 'creak').then((buffer) => {
        if (buffer && this.#playing && this.#session === session) {
          this.#playSpatial(context, buffer, x, y, z, level, cue.refDistanceM, delayS, rate);
        }
      });
      return;
    }
    const buffer = this.#navalBuffer(context, kind);
    const rate =
      kind === 'torpedoDoorOpen' || kind === 'torpedoDoorClose'
        ? 0.96 + 0.08 * variation
        : 0.88 + 0.24 * variation;
    if (buffer) this.#playSpatial(context, buffer, x, y, z, level, cue.refDistanceM, delayS, rate);
  }

  /** Persistent fire and escaping-air ambience levels in [0, 1] at world positions. */
  setNavalAmbience(
    fire: number,
    fireX: number,
    fireY: number,
    fireZ: number,
    bubbles: number,
    bubblesX: number,
    bubblesY: number,
    bubblesZ: number,
  ): void {
    const air = NAVAL_AUDIO.bubbleInAirShare;
    const heard = air + (1 - air) * this.#listenerBlend;
    this.#updateAmbience(
      this.#fire,
      'fireLoop',
      fire * NAVAL_AUDIO.fireLevel,
      fireX,
      fireY,
      fireZ,
      NAVAL_AUDIO.fireRefDistanceM,
      true,
    );
    this.#updateAmbience(
      this.#bubbles,
      'bubbleLoop',
      bubbles * NAVAL_AUDIO.bubbleLevel * heard,
      bubblesX,
      bubblesY,
      bubblesZ,
      NAVAL_AUDIO.bubbleRefDistanceM,
      false,
    );
  }

  pause(): void {
    if (this.#paused) return;
    this.#paused = true;
    this.#syncTransport();
  }

  endSession(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#session++;
    this.#tracks.music = null;
    this.#tracks.water = null;
    this.#tracks.engine = null;
    this.#pendingEffects.clear();
    for (const voice of this.#voices) {
      voice.source.stop();
      this.#releaseVoice(voice);
    }
    this.#fire.voice = null;
    this.#bubbles.voice = null;
    this.#fire.level = 0;
    this.#bubbles.level = 0;
    for (const cue of this.#loads.keys()) this.#forgetClip(cue);
    this.#syncTransport();
  }

  dispose(): void {
    if (this.#bag.disposed) return;
    this.#bag.dispose();
    this.endSession();
    this.#outside?.disconnect();
    this.#master?.disconnect();
    void this.#context?.close().catch(() => {});
    this.#master = null;
    this.#outside = null;
    this.#context = null;
  }

  get #enabled(): boolean {
    return !this.#settings.muted && this.#settings.volume > 0;
  }

  get #playing(): boolean {
    return this.#unlocked && this.#active && !this.#paused && this.#enabled;
  }

  readonly #onGesture = (): void => {
    if (!this.#active || !this.#enabled) return;
    if (this.#unlocked) {
      if (this.#playing && this.#context?.state !== 'running') this.#syncTransport();
      return;
    }
    if (typeof AudioContext === 'undefined') return;
    try {
      if (!this.#context) {
        const context = new AudioContext();
        this.#context = context;
        this.#master = context.createGain();
        this.#master.gain.value = this.#settings.volume;
        this.#master.connect(context.destination);
        this.#outside = context.createBiquadFilter();
        this.#outside.type = 'lowpass';
        this.#outside.frequency.value = listenerCutoffHz(this.#listenerBlend);
        this.#outside.connect(this.#master);
        this.#appliedBlend = this.#listenerBlend;
      }
      const context = this.#context;
      void context
        .resume()
        .then(() => {
          if (this.#context !== context || this.#unlocked) return;
          this.#unlocked = true;
          this.#syncTransport();
        })
        .catch(() => {});
    } catch {
      // Audio is optional when an output device or browser audio support is unavailable.
    }
  };

  #setSettings(volume: number, muted: boolean): void {
    if (this.#settings.volume === volume && this.#settings.muted === muted) return;
    const wasEnabled = this.#enabled;
    this.#settings = { volume, muted };
    if (!this.#enabled) this.#pendingEffects.clear();
    if (this.#master) this.#master.gain.value = muted ? 0 : volume;
    try {
      this.#host.localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(this.#settings));
    } catch {
      // The current settings still apply when storage is blocked.
    }
    if (wasEnabled !== this.#enabled) this.#syncTransport();
  }

  #applyListenerFilter(): void {
    const filter = this.#outside;
    const context = this.#context;
    const blend = this.#listenerBlend;
    if (!filter || !context) return;
    const settled = blend === 0 || blend === 1;
    if (
      Math.abs(blend - this.#appliedBlend) < AUDIO_MIX.blendEpsilon &&
      !(settled && blend !== this.#appliedBlend)
    )
      return;
    this.#appliedBlend = blend;
    filter.frequency.setTargetAtTime(
      listenerCutoffHz(blend),
      context.currentTime,
      AUDIO_MIX.cutoffTimeS,
    );
  }

  #syncTransport(): void {
    if (!this.#context || !this.#unlocked) return;
    if (!this.#playing) {
      void this.#context.suspend().catch(() => {});
      return;
    }
    void this.#context.resume().catch(() => {});
    this.#startTrack('music');
    this.#startTrack('water');
    this.#startTrack('engine');
    for (const cue of this.#pendingEffects) this.#playEffect(cue);
    this.#pendingEffects.clear();
  }

  #select(slot: TrackSlot, cue: AudioCue | null): void {
    const previous = this.#tracks[slot];
    if (previous?.cue === cue || (!previous && !cue)) return;
    if (previous) {
      if (previous.voice && this.#context) {
        const now = this.#context.currentTime;
        previous.voice.gain.gain.setTargetAtTime(0, now, AUDIO_MIX.fadeS / 5);
        previous.voice.source.stop(now + AUDIO_MIX.fadeS);
      }
      this.#forgetClip(previous.cue);
    }
    this.#tracks[slot] = cue ? { cue, requested: false, voice: null } : null;
    this.#startTrack(slot);
  }

  #startTrack(slot: TrackSlot): void {
    const track = this.#tracks[slot];
    const context = this.#context;
    if (!this.#playing || !context || !track || track.requested) return;
    track.requested = true;
    void this.#loadClip(context, track.cue).then((buffer) => {
      if (this.#tracks[slot] !== track) return;
      if (!buffer) {
        if (track.cue === 'opening') this.#finishOpening();
        return;
      }
      track.voice = this.#playVoice(context, track.cue, buffer, () => {
        if (this.#tracks[slot] === track && track.cue === 'opening') {
          track.voice = null;
          this.#finishOpening();
        }
      });
    });
  }

  #finishOpening(): void {
    this.#patrolling = true;
    this.#select('music', 'patrol');
  }

  #playEffect(cue: EffectCue): void {
    if (!this.#unlocked && this.#enabled) this.#pendingEffects.add(cue);
    const context = this.#context;
    if (!this.#playing || !context) return;
    const session = this.#session;
    void this.#loadClip(context, cue).then((buffer) => {
      if (this.#playing && this.#session === session && buffer)
        this.#playVoice(context, cue, buffer);
    });
  }

  #playVoice(
    context: AudioContext,
    cue: AudioCue,
    buffer: AudioBuffer,
    onEnded?: () => void,
  ): Voice | null {
    const master = this.#master;
    if (!master) return null;
    const sound = AUDIO_CUES[cue];
    const source = context.createBufferSource();
    const gain = context.createGain();
    const voice: Voice = {
      source,
      gain,
      onEnded: () => {
        this.#releaseVoice(voice);
        onEnded?.();
      },
    };
    source.buffer = buffer;
    source.loop = sound.loop;
    gain.gain.setValueAtTime(0, context.currentTime);
    gain.gain.setTargetAtTime(sound.level, context.currentTime, AUDIO_MIX.fadeS / 5);
    source.connect(gain);
    gain.connect(sound.muffled && this.#outside ? this.#outside : master);
    source.addEventListener('ended', voice.onEnded, { once: true });
    this.#voices.add(voice);
    source.start();
    return voice;
  }

  #releaseVoice(voice: Voice): void {
    voice.source.removeEventListener('ended', voice.onEnded);
    voice.source.disconnect();
    voice.gain.disconnect();
    if (voice.nodes) for (const node of voice.nodes) node.disconnect();
    if (voice.naval && this.#voices.has(voice)) this.#navalVoices--;
    this.#voices.delete(voice);
  }

  /** Synthesized naval buffer, rendered once per audio context. */
  #navalBuffer(context: AudioContext, sound: NavalSynthSound): AudioBuffer | null {
    const cached = this.#navalBuffers.get(sound);
    if (cached) return cached;
    try {
      const data = synthesizeNaval(sound);
      const buffer = context.createBuffer(1, data.length, NAVAL_SYNTH_RATE);
      buffer.getChannelData(0).set(data);
      this.#navalBuffers.set(sound, buffer);
      return buffer;
    } catch {
      return null;
    }
  }

  /** Deterministic jitter in [0, 1) so repeated cues never sound cloned. */
  #nextVariation(): number {
    this.#variation = (this.#variation * 16807) % 2147483647;
    return (this.#variation % 1000) / 1000;
  }

  #playSpatial(
    context: AudioContext,
    buffer: AudioBuffer,
    x: number,
    y: number,
    z: number,
    level: number,
    refDistanceM: number,
    delayS: number,
    rate: number,
    loop = false,
    muffled = true,
  ): Voice | null {
    const master = this.#master;
    if (!master) return null;
    const source = context.createBufferSource();
    const gain = context.createGain();
    const absorb = context.createBiquadFilter();
    const nodes: AudioNode[] = [absorb];
    source.buffer = buffer;
    source.loop = loop;
    if (source.playbackRate) source.playbackRate.value = rate;
    gain.gain.value = level;
    absorb.type = 'lowpass';
    const distance = Math.hypot(x - this.#listener.x, y - this.#listener.y, z - this.#listener.z);
    absorb.frequency.value = navalAbsorptionHz(distance);
    source.connect(gain);
    gain.connect(absorb);
    let panner: PannerNode | undefined;
    let tail: AudioNode = absorb;
    if (typeof context.createPanner === 'function') {
      panner = context.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = refDistanceM;
      panner.rolloffFactor = NAVAL_AUDIO.rolloff;
      panner.maxDistance = NAVAL_AUDIO.maxDistanceM;
      setPannerPosition(panner, x, y, z);
      absorb.connect(panner);
      nodes.push(panner);
      tail = panner;
    }
    tail.connect(muffled && this.#outside ? this.#outside : master);
    const voice: Voice = {
      source,
      gain,
      nodes,
      ...(panner ? { panner } : {}),
      naval: true,
      onEnded: () => this.#releaseVoice(voice),
    };
    source.addEventListener('ended', voice.onEnded, { once: true });
    this.#voices.add(voice);
    this.#navalVoices++;
    source.start(context.currentTime + delayS);
    return voice;
  }

  #updateAmbience(
    amb: Ambience,
    sound: NavalSynthSound,
    level: number,
    x: number,
    y: number,
    z: number,
    refDistanceM: number,
    muffled: boolean,
  ): void {
    const context = this.#context;
    if (!context || !this.#playing) return;
    const target = level > 0.01 ? level : 0;
    if (!amb.voice) {
      if (target === 0) return;
      const buffer = this.#navalBuffer(context, sound);
      if (!buffer) return;
      amb.voice = this.#playSpatial(context, buffer, x, y, z, 0, refDistanceM, 0, 1, true, muffled);
      amb.level = 0;
      amb.x = x;
      amb.y = y;
      amb.z = z;
    }
    const voice = amb.voice;
    if (!voice) return;
    if (Math.abs(x - amb.x) + Math.abs(y - amb.y) + Math.abs(z - amb.z) > 2) {
      amb.x = x;
      amb.y = y;
      amb.z = z;
      if (voice.panner) setPannerPosition(voice.panner, x, y, z);
    }
    if (Math.abs(target - amb.level) > 0.02 || (target === 0 && amb.level !== 0)) {
      amb.level = target;
      voice.gain.gain.setTargetAtTime(target, context.currentTime, NAVAL_AUDIO.ambienceTimeS);
    }
    if (target === 0) {
      voice.source.stop(context.currentTime + NAVAL_AUDIO.ambienceTimeS * 5);
      amb.voice = null;
    }
  }

  #loadClip(context: AudioContext, cue: AudioCue): Promise<AudioBuffer | null> {
    const existing = this.#loads.get(cue);
    if (existing) return existing.buffer;
    const request = new XMLHttpRequest();
    const buffer = new Promise<AudioBuffer | null>((resolve) => {
      // A full response lets Workbox serve the bundled MP3 without a media range request.
      request.open('GET', `${import.meta.env.BASE_URL}assets/audio/${AUDIO_CUES[cue].file}`);
      request.responseType = 'arraybuffer';
      request.timeout = 15_000;
      request.addEventListener(
        'load',
        () => {
          if (request.status !== 200 || !(request.response instanceof ArrayBuffer)) {
            resolve(null);
            return;
          }
          void context.decodeAudioData(request.response).then(resolve, () => resolve(null));
        },
        { once: true },
      );
      for (const event of ['error', 'abort', 'timeout']) {
        request.addEventListener(event, () => resolve(null), { once: true });
      }
      request.send();
    }).catch(() => null);
    this.#loads.set(cue, { request, buffer });
    return buffer;
  }

  #forgetClip(cue: AudioCue): void {
    const clip = this.#loads.get(cue);
    this.#loads.delete(cue);
    clip?.request.abort();
  }
}

function setPannerPosition(panner: PannerNode, x: number, y: number, z: number): void {
  if (panner.positionX) {
    panner.positionX.value = x;
    panner.positionY.value = y;
    panner.positionZ.value = z;
  } else {
    panner.setPosition(x, y, z);
  }
}
