import {
  ARTILLERY_AUDIO_BANKS,
  ARTILLERY_AUDIO_LAYER_IDS,
  ARTILLERY_SYSTEM_LIMITS,
  artilleryAirAbsorptionHz,
  artilleryDistanceGain,
  artilleryLayerDistanceMix,
  artilleryPropagationDelayS,
  computeArtilleryPerception,
  computeArtillerySalvoGain,
  pickNonRepeatingArtilleryVariant,
  resolveArtilleryClassProfile,
  type ArtilleryAudioBankConfig,
  type ArtilleryAudioBankId,
  type ArtilleryAudioLayerId,
  type ArtilleryLayerSlotConfig,
  type ArtilleryPerceptionState,
} from '../core/navalArtilleryProfiles.ts';
import { isSupportedAudioAsset } from '../core/navalImpactRegistry.ts';
import { clamp } from '../simulation/math.ts';
import type { ShipClass } from '../simulation/types.ts';
import { AUDIO_MIX, type AudioPerspective } from './audioConfig.ts';

export interface ArtilleryAudioListener {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ArtilleryPlayOptions {
  readonly bankId?: ArtilleryAudioBankId;
  readonly shipClass?: ShipClass | 'uboatDeckGun';
  readonly caliberMm?: number;
  readonly intensity?: number;
}

export interface ArtilleryAudioLayerStatus {
  readonly layer: ArtilleryAudioLayerId;
  readonly targetDirectory: string;
  readonly dedicatedRegistered: number;
  readonly dedicatedLoaded: number;
  readonly provisionalRegistered: number;
  readonly provisionalLoaded: number;
  readonly usingProvisional: boolean;
}

interface ActiveLayerVoice {
  readonly source: AudioBufferSourceNode;
  readonly nodes: readonly AudioNode[];
  readonly onEnded: () => void;
  ended: boolean;
}

interface ActiveShotGroup {
  readonly id: number;
  readonly priority: number;
  readonly startedAt: number;
  readonly voices: ActiveLayerVoice[];
}

interface PendingLoad {
  readonly request: XMLHttpRequest;
}

/**
 * Dedicated multi-layer 3D spatial audio controller for naval artillery.
 *
 * Combines up to five sample-backed layers per shot (`crack`, `mainBlast`, `lowEnd`,
 * `mechanical`, `distantTail`) with zero runtime synthesis:
 * - Prefers dedicated real recordings in `sfx/artillery/<layer>/` whenever present, falling
 *   back automatically to verified local real recordings (`provisionalVariants`) until replaced.
 * - 3D Web Audio `PannerNode` (inverse-distance attenuation) + progressive distance low-pass
 *   filtering + configurable speed-of-sound propagation delay.
 * - Dedicated sub-bus with real-time underwater/periscope/interior low-pass + low-shelf shaping
 *   and gentle salvo anti-clipping compression (no indoor/room reverb).
 * - Non-repeating variant selection, organic pitch & gain variation, per-muzzle deduplication,
 *   distance-prioritized voice eviction under multi-destroyer salvos, and clean pause/resume.
 */
export class ArtilleryAudioController {
  readonly #banks: Readonly<Record<ArtilleryAudioBankId, ArtilleryAudioBankConfig>>;
  readonly #buffers = new Map<string, AudioBuffer>();
  readonly #loads = new Map<string, PendingLoad>();
  readonly #failed = new Set<string>();
  readonly #shots = new Set<ActiveShotGroup>();
  readonly #lastVariantByKey = new Map<string, number>();
  readonly #recentTriggers: Array<{ t: number; x: number; y: number; z: number }> = [];
  #context: AudioContext | null = null;
  #busInput: GainNode | null = null;
  #submersionShelf: BiquadFilterNode | null = null;
  #submersionFilter: BiquadFilterNode | null = null;
  #busGain: GainNode | null = null;
  #salvoLimiter: DynamicsCompressorNode | null = null;
  #connectedDest: AudioNode | null = null;
  #perception: ArtilleryPerceptionState = computeArtilleryPerception('aboveWater', false, 0);
  #appliedCutoffHz = -1;
  #appliedBusGain = -1;
  #appliedShelfDb = -1;
  #totalVoices = 0;
  #nextShotId = 1;
  #randSeed = 4219;

  constructor(
    banks: Readonly<Record<ArtilleryAudioBankId, ArtilleryAudioBankConfig>> = ARTILLERY_AUDIO_BANKS,
  ) {
    this.#banks = banks;
  }

  get activeVoices(): number {
    return this.#totalVoices;
  }

  get activeShots(): number {
    return this.#shots.size;
  }

  /** Current resolved acoustic perception state (surface, periscope, interior, submerged). */
  get perception(): ArtilleryPerceptionState {
    return this.#perception;
  }

  /**
   * Ensures the dedicated artillery sub-bus is built and routed into `destination` for `context`.
   * Safe to call repeatedly; rebuilds automatically if `AudioContext` changes.
   */
  attach(context: AudioContext, destination: AudioNode): void {
    if (this.#context === context && this.#connectedDest === destination && this.#busInput) return;
    this.#teardownBus();
    if (this.#context !== null && this.#context !== context) {
      this.#abortLoads();
      this.#buffers.clear();
      this.#failed.clear();
    }
    this.#context = context;

    const input = context.createGain();
    input.gain.value = 1;

    const shelf = context.createBiquadFilter();
    shelf.type = 'lowshelf';
    shelf.frequency.value = 140;
    if (shelf.gain) shelf.gain.value = this.#perception.underwaterLowShelfDb;

    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = this.#perception.busCutoffHz;

    const outGain = context.createGain();
    outGain.gain.value = this.#perception.busGain;

    input.connect(shelf);
    shelf.connect(filter);
    filter.connect(outGain);

    // Gentle salvo bus compressor keeps single shots punchy while preventing broadside clipping.
    if (typeof context.createDynamicsCompressor === 'function') {
      const comp = context.createDynamicsCompressor();
      comp.threshold.value = -5.5;
      comp.knee.value = 8;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.16;
      outGain.connect(comp);
      comp.connect(destination);
      this.#salvoLimiter = comp;
    } else {
      outGain.connect(destination);
      this.#salvoLimiter = null;
    }

    this.#busInput = input;
    this.#submersionShelf = shelf;
    this.#submersionFilter = filter;
    this.#busGain = outGain;
    this.#connectedDest = destination;
    this.#appliedCutoffHz = this.#perception.busCutoffHz;
    this.#appliedBusGain = this.#perception.busGain;
    this.#appliedShelfDb = this.#perception.underwaterLowShelfDb;
  }

  /** Preloads every unique dedicated and provisional clip declared across all artillery banks. */
  preload(context: AudioContext, skipPaths?: ReadonlySet<string>): void {
    if (this.#context !== null && this.#context !== context) {
      this.#abortLoads();
      this.#buffers.clear();
      this.#failed.clear();
    }
    this.#context = context;
    const banks = Object.values(this.#banks);
    for (let b = 0; b < banks.length; b++) {
      const bank = banks[b]!;
      for (let l = 0; l < bank.layers.length; l++) {
        const layer = bank.layers[l]!;
        this.#preloadList(context, layer.dedicatedVariants, skipPaths);
        this.#preloadList(context, layer.provisionalVariants, skipPaths);
      }
    }
  }

  /** Shares an already-decoded buffer (e.g. from GameAudio) so clips never double-load. */
  registerBuffer(relativePath: string, buffer: AudioBuffer): void {
    this.#buffers.set(relativePath, buffer);
    this.#failed.delete(relativePath);
  }

  /** Smoothly updates real-time surface/periscope/interior/submerged acoustic shaping. */
  updatePerception(perspective: AudioPerspective, periscope: boolean, waterBlend: number): void {
    const next = computeArtilleryPerception(perspective, periscope, waterBlend);
    this.#perception = next;
    const context = this.#context;
    if (!context || !this.#submersionFilter || !this.#busGain || !this.#submersionShelf) return;
    const now = context.currentTime;
    const tau = AUDIO_MIX.cutoffTimeS;

    if (
      Math.abs(next.busCutoffHz - this.#appliedCutoffHz) >
      Math.max(8, this.#appliedCutoffHz * 0.015)
    ) {
      this.#appliedCutoffHz = next.busCutoffHz;
      this.#submersionFilter.frequency.setTargetAtTime(next.busCutoffHz, now, tau);
    }
    if (Math.abs(next.busGain - this.#appliedBusGain) > 0.01) {
      this.#appliedBusGain = next.busGain;
      this.#busGain.gain.setTargetAtTime(next.busGain, now, tau);
    }
    if (
      this.#submersionShelf.gain &&
      Math.abs(next.underwaterLowShelfDb - this.#appliedShelfDb) > 0.1
    ) {
      this.#appliedShelfDb = next.underwaterLowShelfDb;
      this.#submersionShelf.gain.setTargetAtTime(next.underwaterLowShelfDb, now, tau);
    }
  }

  /**
   * Plays a multi-layer spatial artillery firing event at world `(x, y, z)`.
   * Returns the number of layer voices scheduled (0 when culled, deduped or unloaded).
   */
  playShot(
    context: AudioContext,
    destination: AudioNode,
    x: number,
    y: number,
    z: number,
    listener: ArtilleryAudioListener,
    options: ArtilleryPlayOptions = {},
  ): number {
    this.attach(context, destination);
    const bus = this.#busInput;
    if (!bus) return 0;

    const bankId =
      options.bankId ??
      resolveArtilleryClassProfile(options.shipClass, options.caliberMm).audioBank;
    const bank = this.#banks[bankId] ?? this.#banks['destroyer-4.7in'];
    const atten = bank.attenuation;
    const now = context.currentTime;

    // 1. Deduplicate near-simultaneous duplicate triggers from the exact same muzzle.
    const limits = ARTILLERY_SYSTEM_LIMITS;
    for (let i = this.#recentTriggers.length - 1; i >= 0; i--) {
      const rec = this.#recentTriggers[i]!;
      if (now - rec.t > limits.dedupeWindowS * 4) {
        this.#recentTriggers.splice(i, 1);
      } else if (
        now - rec.t < limits.dedupeWindowS &&
        Math.hypot(x - rec.x, y - rec.y, z - rec.z) < limits.dedupeRadiusM
      ) {
        return 0;
      }
    }

    const distance = Math.hypot(x - listener.x, y - listener.y, z - listener.z);
    if (distance > atten.maxDistanceM) return 0;

    const automatic = options.caliberMm === 20;
    const intensity = clamp(options.intensity ?? 1, 0.25, 1.6);
    const baseDistGain = artilleryDistanceGain(distance, atten.refDistanceM, atten);
    const priority = baseDistGain * bank.masterGain * intensity;
    if (priority < 0.004) return 0;

    // 3. Collect playable layers for this shot (respecting per-layer distance culling & loaded clips).
    const perception = this.#perception;
    const submersion = perception.submersionBlend;
    const airCutHz = artilleryAirAbsorptionHz(distance, atten);
    const arrivalS = artilleryPropagationDelayS(distance, submersion, atten);

    interface PreparedLayer {
      readonly slot: ArtilleryLayerSlotConfig;
      readonly buffer: AudioBuffer;
      readonly gain: number;
      readonly rate: number;
      readonly cutoffHz: number;
      readonly refDistanceM: number;
      readonly delayS: number;
    }

    const prepared: PreparedLayer[] = [];
    for (let i = 0; i < bank.layers.length; i++) {
      const slot = bank.layers[i]!;
      if (distance > slot.maxDistanceM) continue;
      if (automatic && (slot.id === 'lowEnd' || slot.id === 'distantTail')) continue;
      const distWeight = artilleryLayerDistanceMix(distance, slot.distanceCurve);
      if (distWeight <= 0.01) continue;

      const regimeGain = this.#layerRegimeGain(slot, perception);
      if (regimeGain <= 0.01) continue;

      const buffer = this.#pickLayerBuffer(bank.id, slot);
      if (!buffer) continue;

      const [volLo, volHi] = slot.volumeVariation;
      const volJitter = volLo + (volHi - volLo) * this.#nextRand();
      const [pitchLo, pitchHi] = slot.pitchRange;
      const pitch = pitchLo + (pitchHi - pitchLo) * this.#nextRand();
      const rate = clamp(automatic ? pitch * 1.65 : pitch, 0.45, 2.0);
      const refDist = slot.refDistanceM ?? atten.refDistanceM;
      const layerGain =
        bank.masterGain * slot.gain * distWeight * regimeGain * intensity * volJitter;
      if (artilleryDistanceGain(distance, refDist, atten) * layerGain < 0.003) continue;

      prepared.push({
        slot,
        buffer,
        gain: layerGain,
        rate,
        cutoffHz: clamp(Math.min(slot.cutoffHz, airCutHz), atten.minCutoffHz, atten.maxCutoffHz),
        refDistanceM: refDist,
        delayS: arrivalS + slot.delayS,
      });
    }

    if (prepared.length === 0) return 0;

    // 4. Priority-based voice budget enforcement (closest / loudest shots win under heavy salvos).
    while (
      this.#shots.size >= limits.maxConcurrentShots ||
      this.#totalVoices + prepared.length > limits.maxTotalVoices
    ) {
      const victim = this.#findLowestPriorityShot(priority);
      if (!victim) return 0;
      this.#evictShot(victim, context);
    }

    const salvoScale = computeArtillerySalvoGain(this.#shots.size);
    const group: ActiveShotGroup = {
      id: this.#nextShotId++,
      priority,
      startedAt: now,
      voices: [],
    };
    this.#shots.add(group);

    for (let i = 0; i < prepared.length; i++) {
      const item = prepared[i]!;
      const slot = item.slot;
      const source = context.createBufferSource();
      const gainNode = context.createGain();
      const lpf = context.createBiquadFilter();
      source.buffer = item.buffer;
      source.loop = false;
      if (source.playbackRate) source.playbackRate.value = item.rate;
      gainNode.gain.value = Math.min(2.2, item.gain * salvoScale);
      lpf.type = 'lowpass';
      lpf.frequency.value = item.cutoffHz;

      const nodes: AudioNode[] = [gainNode, lpf];
      source.connect(gainNode);
      let tail: AudioNode = gainNode;

      if (slot.highpassHz && slot.highpassHz > 20) {
        const hpf = context.createBiquadFilter();
        hpf.type = 'highpass';
        hpf.frequency.value = slot.highpassHz;
        tail.connect(hpf);
        nodes.push(hpf);
        tail = hpf;
      }

      tail.connect(lpf);
      tail = lpf;

      if (slot.lowShelfHz && slot.lowShelfGainDb) {
        const shelf = context.createBiquadFilter();
        shelf.type = 'lowshelf';
        shelf.frequency.value = slot.lowShelfHz;
        if (shelf.gain) shelf.gain.value = slot.lowShelfGainDb;
        tail.connect(shelf);
        nodes.push(shelf);
        tail = shelf;
      }

      if (typeof context.createPanner === 'function') {
        const panner = context.createPanner();
        panner.panningModel = 'equalpower';
        panner.distanceModel = 'inverse';
        panner.refDistance = item.refDistanceM;
        panner.rolloffFactor = atten.rolloff;
        panner.maxDistance = atten.maxDistanceM;
        if (panner.positionX) {
          panner.positionX.value = x;
          panner.positionY.value = y;
          panner.positionZ.value = z;
        } else {
          panner.setPosition(x, y, z);
        }
        tail.connect(panner);
        nodes.push(panner);
        tail = panner;
      }

      tail.connect(bus);

      const voice: ActiveLayerVoice = {
        source,
        nodes,
        ended: false,
        onEnded: () => this.#releaseVoice(group, voice),
      };
      source.addEventListener('ended', voice.onEnded, { once: true });
      group.voices.push(voice);
      this.#totalVoices++;
      const startS = now + item.delayS;
      source.start(startS);
      if (automatic) {
        // Each round is cut short: overlapping heavy-gun decays blur a burst into a drone.
        const endS = startS + limits.automaticShotS;
        gainNode.gain.setValueAtTime(gainNode.gain.value, startS + 0.05);
        gainNode.gain.linearRampToValueAtTime(0, endS);
        source.stop(endS);
      }
    }

    this.#recentTriggers.push({ t: now, x, y, z });
    return group.voices.length;
  }

  /**
   * Diagnostic status per acoustic layer (shows which layers still use provisional recordings
   * and which have dedicated replacement masters loaded).
   */
  getStatus(
    bankId: ArtilleryAudioBankId = 'destroyer-4.7in',
  ): readonly ArtilleryAudioLayerStatus[] {
    const bank = this.#banks[bankId] ?? this.#banks['destroyer-4.7in'];
    return ARTILLERY_AUDIO_LAYER_IDS.map((layerId) => {
      const slot = bank.layers.find((l) => l.id === layerId);
      if (!slot) {
        return {
          layer: layerId,
          targetDirectory: `sfx/artillery/${layerId}/`,
          dedicatedRegistered: 0,
          dedicatedLoaded: 0,
          provisionalRegistered: 0,
          provisionalLoaded: 0,
          usingProvisional: false,
        };
      }
      let dedLoaded = 0;
      for (const path of slot.dedicatedVariants) if (this.#buffers.has(path)) dedLoaded++;
      let provLoaded = 0;
      for (const path of slot.provisionalVariants) if (this.#buffers.has(path)) provLoaded++;
      return {
        layer: layerId,
        targetDirectory: slot.targetDirectory,
        dedicatedRegistered: slot.dedicatedVariants.length,
        dedicatedLoaded: dedLoaded,
        provisionalRegistered: slot.provisionalVariants.length,
        provisionalLoaded: provLoaded,
        usingProvisional: dedLoaded === 0 && provLoaded > 0,
      };
    });
  }

  /** Stops all active artillery voices immediately and clears dedupe history (session end). */
  stopAll(): void {
    for (const group of this.#shots) {
      for (const voice of group.voices) {
        if (voice.ended) continue;
        try {
          voice.source.stop();
        } catch {
          // Already stopped.
        }
        this.#releaseVoice(group, voice);
      }
    }
    this.#shots.clear();
    this.#totalVoices = 0;
    this.#recentTriggers.length = 0;
  }

  dispose(): void {
    this.stopAll();
    this.#abortLoads();
    this.#teardownBus();
    this.#buffers.clear();
    this.#failed.clear();
    this.#context = null;
  }

  #layerRegimeGain(slot: ArtilleryLayerSlotConfig, perception: ArtilleryPerceptionState): number {
    const w = perception.submersionBlend;
    if (perception.regime === 'periscope') {
      return slot.periscopeGain * (1 - w) + slot.underwaterGain * w;
    }
    if (perception.regime === 'interior') {
      return slot.interiorGain * (1 - w) + slot.underwaterGain * w;
    }
    // Smooth interpolation between full surface exposure and deep underwater dominance.
    return 1 * (1 - w) + slot.underwaterGain * w;
  }

  #pickLayerBuffer(
    bankId: ArtilleryAudioBankId,
    slot: ArtilleryLayerSlotConfig,
  ): AudioBuffer | null {
    const dedicated = this.#collectLoaded(slot.dedicatedVariants);
    const pool = dedicated.length > 0 ? dedicated : this.#collectLoaded(slot.provisionalVariants);
    if (pool.length === 0) return null;

    const key = `${bankId}:${slot.id}:${dedicated.length > 0 ? 'd' : 'p'}`;
    const lastIdx = this.#lastVariantByKey.get(key) ?? -1;
    const chosen = pickNonRepeatingArtilleryVariant(pool.length, lastIdx, this.#nextRand());
    this.#lastVariantByKey.set(key, chosen);
    const path = pool[chosen];
    return path ? (this.#buffers.get(path) ?? null) : null;
  }

  #collectLoaded(paths: readonly string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      if (p && this.#buffers.has(p)) out.push(p);
    }
    return out;
  }

  #findLowestPriorityShot(incomingPriority: number): ActiveShotGroup | null {
    let victim: ActiveShotGroup | null = null;
    for (const group of this.#shots) {
      if (
        !victim ||
        group.priority < victim.priority ||
        (group.priority === victim.priority && group.startedAt < victim.startedAt)
      ) {
        victim = group;
      }
    }
    if (!victim || victim.priority > incomingPriority) return null;
    return victim;
  }

  #evictShot(group: ActiveShotGroup, context: AudioContext): void {
    this.#shots.delete(group);
    const now = context.currentTime;
    for (const voice of group.voices) {
      if (voice.ended) continue;
      try {
        // Brief fade-out prevents clicks when evicting a distant low-priority voice.
        const firstGain = voice.nodes[0] as GainNode | undefined;
        firstGain?.gain?.setTargetAtTime(0, now, 0.008);
        voice.source.stop(now + 0.025);
      } catch {
        // Already stopped.
      }
      this.#releaseVoice(group, voice);
    }
  }

  #releaseVoice(group: ActiveShotGroup, voice: ActiveLayerVoice): void {
    if (voice.ended) return;
    voice.ended = true;
    voice.source.removeEventListener('ended', voice.onEnded);
    voice.source.disconnect();
    for (let i = 0; i < voice.nodes.length; i++) voice.nodes[i]?.disconnect();
    this.#totalVoices = Math.max(0, this.#totalVoices - 1);
    if (group.voices.every((v) => v.ended)) {
      this.#shots.delete(group);
    }
  }

  #preloadList(
    context: AudioContext,
    paths: readonly string[],
    skipPaths?: ReadonlySet<string>,
  ): void {
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      if (!path || !isSupportedAudioAsset(path)) continue;
      if (skipPaths?.has(path)) continue;
      if (this.#buffers.has(path) || this.#loads.has(path) || this.#failed.has(path)) continue;
      this.#loadFile(context, path);
    }
  }

  #loadFile(context: AudioContext, relativePath: string): void {
    if (typeof XMLHttpRequest === 'undefined') return;
    const request = new XMLHttpRequest();
    const done = (): void => {
      this.#loads.delete(relativePath);
    };
    request.open('GET', `${import.meta.env.BASE_URL}assets/audio/${relativePath}`);
    request.responseType = 'arraybuffer';
    request.timeout = 15_000;
    request.addEventListener(
      'load',
      () => {
        done();
        if (request.status !== 200 || !(request.response instanceof ArrayBuffer)) {
          this.#failed.add(relativePath);
          return;
        }
        void context.decodeAudioData(request.response).then(
          (decoded) => {
            if (this.#context === context) this.#buffers.set(relativePath, decoded);
          },
          () => {
            this.#failed.add(relativePath);
          },
        );
      },
      { once: true },
    );
    for (const event of ['error', 'abort', 'timeout']) {
      request.addEventListener(
        event,
        () => {
          done();
          this.#failed.add(relativePath);
        },
        { once: true },
      );
    }
    this.#loads.set(relativePath, { request });
    try {
      request.send();
    } catch {
      done();
      this.#failed.add(relativePath);
    }
  }

  #abortLoads(): void {
    for (const load of this.#loads.values()) load.request.abort();
    this.#loads.clear();
  }

  #teardownBus(): void {
    this.#busInput?.disconnect();
    this.#submersionShelf?.disconnect();
    this.#submersionFilter?.disconnect();
    this.#busGain?.disconnect();
    this.#salvoLimiter?.disconnect();
    this.#busInput = null;
    this.#submersionShelf = null;
    this.#submersionFilter = null;
    this.#busGain = null;
    this.#salvoLimiter = null;
    this.#connectedDest = null;
    this.#appliedCutoffHz = -1;
    this.#appliedBusGain = -1;
    this.#appliedShelfDb = -1;
  }

  #nextRand(): number {
    this.#randSeed = (this.#randSeed * 16807) % 2147483647;
    return (this.#randSeed % 1000) / 1000;
  }
}
