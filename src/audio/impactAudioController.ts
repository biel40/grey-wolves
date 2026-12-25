import {
  IMPACT_AUDIO_CATEGORIES,
  IMPACT_AUDIO_REGISTRY,
  IMPACT_PERFORMANCE_CONFIG,
  IMPACT_PROFILES,
  isSupportedAudioAsset,
  pickNonRepeatingIndex,
  type ImpactAudioCategory,
  type ImpactAudioCategoryConfig,
  type ImpactPerspectiveKey,
  type ImpactProfileId,
} from '../core/navalImpactRegistry.ts';
import { clamp } from '../simulation/math.ts';
import {
  NAVAL_AUDIO,
  navalAbsorptionHz,
  navalArrivalDelayS,
  navalDistanceGain,
} from './audioConfig.ts';

export interface ImpactAudioListener {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ImpactAudioCategoryStatus {
  readonly id: ImpactAudioCategory;
  readonly targetDirectory: string;
  readonly registeredVariants: number;
  readonly loadedVariants: number;
  readonly activeVoices: number;
}

export interface ImpactPlayOptions {
  readonly variantIndex?: number;
  readonly delayS?: number;
  readonly gainScale?: number;
  readonly pitchScale?: number;
  readonly cutoffHz?: number;
  readonly underwaterSource?: boolean;
}

interface ActiveImpactVoice {
  readonly category: ImpactAudioCategory;
  readonly source: AudioBufferSourceNode;
  readonly nodes: readonly AudioNode[];
  readonly onEnded: () => void;
}

interface PendingLoad {
  readonly request: XMLHttpRequest;
}

/**
 * Multi-layer 3D spatial impact audio controller.
 *
 * Drives the 7 independent naval impact categories from `IMPACT_AUDIO_REGISTRY` without
 * synthesizing new procedural audio:
 * - Multi-variant non-repeating selection per category (WAV, OGG, MP3)
 * - 3D Web Audio PannerNode with inverse-distance attenuation & speed-of-sound arrival delay
 * - Perspective shaping (`aboveWater`, `underwater`, `interior`) + underwater low-pass filtering
 * - Per-category and global concurrency caps + anti-stacking headroom scaling to avoid clipping
 * - Graceful silent no-op when a category has no registered files or an optional file is missing
 */
export class ImpactAudioController {
  readonly #registry: Readonly<Record<ImpactAudioCategory, ImpactAudioCategoryConfig>>;
  readonly #buffers = new Map<string, AudioBuffer>();
  readonly #loads = new Map<string, PendingLoad>();
  readonly #failed = new Set<string>();
  readonly #voices = new Set<ActiveImpactVoice>();
  readonly #activeByCategory = new Map<ImpactAudioCategory, number>();
  readonly #lastVariantByCategory = new Map<ImpactAudioCategory, number>();
  readonly #lastTriggerByCategory = new Map<
    ImpactAudioCategory,
    { readonly t: number; readonly x: number; readonly z: number }
  >();
  #context: AudioContext | null = null;
  #randSeed = 1337;

  constructor(
    registry: Readonly<
      Record<ImpactAudioCategory, ImpactAudioCategoryConfig>
    > = IMPACT_AUDIO_REGISTRY,
  ) {
    this.#registry = registry;
    for (const category of IMPACT_AUDIO_CATEGORIES) {
      this.#activeByCategory.set(category, 0);
      this.#lastVariantByCategory.set(category, -1);
    }
  }

  /** Total active spatial impact voices across all categories. */
  get activeVoices(): number {
    return this.#voices.size;
  }

  /** Preloads every unique supported audio variant declared in the registry for `context`. */
  preload(context: AudioContext): void {
    if (this.#context !== context) {
      this.#abortLoads();
      this.#buffers.clear();
      this.#failed.clear();
      this.#context = context;
    }
    for (const category of IMPACT_AUDIO_CATEGORIES) {
      const cfg = this.#registry[category];
      for (let i = 0; i < cfg.variants.length; i++) {
        const path = cfg.variants[i];
        if (!path || !isSupportedAudioAsset(path)) continue;
        if (this.#buffers.has(path) || this.#loads.has(path) || this.#failed.has(path)) continue;
        this.#loadFile(context, path);
      }
    }
  }

  /**
   * Registers an already-decoded buffer for a relative path (allows sharing clips with GameAudio
   * or deterministic injection in unit tests without duplicate network/decode work).
   */
  registerBuffer(relativePath: string, buffer: AudioBuffer): void {
    this.#buffers.set(relativePath, buffer);
    this.#failed.delete(relativePath);
  }

  /** Plays all audio layers configured on `profileId` at world coordinates `(x, y, z)`. */
  playProfile(
    context: AudioContext,
    targetAir: AudioNode,
    targetDirect: AudioNode,
    profileId: ImpactProfileId,
    x: number,
    y: number,
    z: number,
    intensity: number,
    perspective: ImpactPerspectiveKey,
    listener: ImpactAudioListener,
    waterBlend: number,
  ): number {
    const profile = IMPACT_PROFILES[profileId];
    if (!profile) return 0;
    const underwaterSource = profile.environment === 'underwater';
    let played = 0;
    for (let i = 0; i < profile.audioLayers.length; i++) {
      const layer = profile.audioLayers[i];
      if (!layer) continue;
      const ok = this.playCategory(
        context,
        targetAir,
        targetDirect,
        layer.category,
        x,
        y,
        z,
        intensity,
        perspective,
        listener,
        waterBlend,
        {
          ...(layer.variantIndex !== undefined ? { variantIndex: layer.variantIndex } : {}),
          delayS: layer.delayS,
          gainScale: layer.gain,
          pitchScale: layer.pitchScale,
          ...(layer.cutoffHz !== undefined ? { cutoffHz: layer.cutoffHz } : {}),
          underwaterSource,
        },
      );
      if (ok) played++;
    }
    return played;
  }

  /** Plays a single layer from `category`, returning true when a voice was scheduled. */
  playCategory(
    context: AudioContext,
    targetAir: AudioNode,
    targetDirect: AudioNode,
    category: ImpactAudioCategory,
    x: number,
    y: number,
    z: number,
    intensity: number,
    perspective: ImpactPerspectiveKey,
    listener: ImpactAudioListener,
    waterBlend: number,
    options: ImpactPlayOptions = {},
  ): boolean {
    if (this.#voices.size >= IMPACT_PERFORMANCE_CONFIG.maxImpactAudioVoices) return false;
    const cfg = this.#registry[category];
    if (!cfg || cfg.variants.length === 0) return false;

    const catVoices = this.#activeByCategory.get(category) ?? 0;
    if (catVoices >= cfg.maxConcurrent) return false;

    const now = context.currentTime;
    const last = this.#lastTriggerByCategory.get(category);
    if (
      options.variantIndex === undefined &&
      last &&
      now - last.t < cfg.dedupeWindowS &&
      Math.hypot(x - last.x, z - last.z) < 6
    ) {
      return false;
    }

    const buffer = this.#pickLoadedBuffer(category, cfg, options.variantIndex);
    if (!buffer) return false;

    const distance = Math.hypot(x - listener.x, y - listener.y, z - listener.z);
    const shape = cfg.perspective[perspective];
    const [volLo, volHi] = cfg.volumeVariation;
    const volJitter = volLo + (volHi - volLo) * this.#nextRand();
    // Anti-stacking headroom scaling prevents clipping during rapid destroyer salvos.
    const headroom = 1 / Math.sqrt(1 + Math.max(0, this.#voices.size - 3) * 0.18);
    const clampedIntensity = clamp(intensity, 0.2, 1.85);
    const level =
      cfg.volume * clampedIntensity * (options.gainScale ?? 1) * shape.gain * volJitter * headroom;

    if (navalDistanceGain(distance, cfg.refDistanceM) * level < 0.003) return false;

    // Hull-conducted vibrations & close underwater shockwaves transmit rapidly through steel plating.
    const conductDirect =
      perspective === 'interior' &&
      ((Boolean(cfg.hullConducted) && distance < 105) ||
        (Boolean(options.underwaterSource) && distance < 95));
    const effectiveWaterBlend = options.underwaterSource ? Math.max(0.85, waterBlend) : waterBlend;
    const arrivalS = conductDirect ? 0 : navalArrivalDelayS(distance, effectiveWaterBlend);
    const startDelayS = arrivalS + Math.max(0, options.delayS ?? 0);

    const [pitchLo, pitchHi] = cfg.pitchRange;
    const rate = clamp(
      (pitchLo + (pitchHi - pitchLo) * this.#nextRand()) * (options.pitchScale ?? 1),
      0.45,
      2.2,
    );

    const airCut = navalAbsorptionHz(distance);
    const perspectiveCut = Math.min(cfg.baseCutoffHz, shape.cutoffHz);
    const requestedCut =
      options.cutoffHz !== undefined ? Math.min(options.cutoffHz, perspectiveCut) : perspectiveCut;
    const underwaterCut = options.underwaterSource
      ? Math.min(requestedCut, perspective === 'aboveWater' ? 1100 : 620)
      : requestedCut;
    const finalCutoffHz = clamp(Math.min(airCut, underwaterCut), 180, NAVAL_AUDIO.maxCutoffHz);

    const source = context.createBufferSource();
    const gain = context.createGain();
    const filter = context.createBiquadFilter();
    source.buffer = buffer;
    source.loop = false;
    if (source.playbackRate) source.playbackRate.value = rate;
    gain.gain.value = Math.min(2.4, level);
    filter.type = 'lowpass';
    filter.frequency.value = finalCutoffHz;

    const nodes: AudioNode[] = [gain, filter];
    source.connect(gain);
    gain.connect(filter);

    let tail: AudioNode = filter;
    // Gentle sub-bass emphasis for deep underwater blasts & hull resonance without distortion.
    if (
      (options.underwaterSource ||
        category === 'structural-resonance' ||
        category === 'interior-hull-reverb') &&
      typeof context.createBiquadFilter === 'function'
    ) {
      const lowShelf = context.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value =
        options.underwaterSource && perspective === 'interior'
          ? 130
          : options.underwaterSource
            ? 145
            : 190;
      if (lowShelf.gain) {
        lowShelf.gain.value =
          options.underwaterSource && perspective === 'interior'
            ? 5.5
            : options.underwaterSource
              ? 4.5
              : 3.0;
      }
      tail.connect(lowShelf);
      nodes.push(lowShelf);
      tail = lowShelf;
    }

    if (typeof context.createPanner === 'function') {
      const panner = context.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = cfg.refDistanceM;
      panner.rolloffFactor = NAVAL_AUDIO.rolloff;
      panner.maxDistance = NAVAL_AUDIO.maxDistanceM;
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

    // Hull-conducted / underwater-shaped voices bypass the exterior air filter to preserve weight.
    const dest = conductDirect || options.underwaterSource ? targetDirect : targetAir;
    tail.connect(dest);

    const voice: ActiveImpactVoice = {
      category,
      source,
      nodes,
      onEnded: () => this.#releaseVoice(voice),
    };
    source.addEventListener('ended', voice.onEnded, { once: true });
    this.#voices.add(voice);
    this.#activeByCategory.set(category, catVoices + 1);
    this.#lastTriggerByCategory.set(category, { t: now, x, z });
    source.start(now + startDelayS);
    return true;
  }

  /** Diagnostic snapshot of every audio category (registered vs decoded variants). */
  getStatus(): readonly ImpactAudioCategoryStatus[] {
    return IMPACT_AUDIO_CATEGORIES.map((id) => {
      const cfg = this.#registry[id];
      let loaded = 0;
      for (let i = 0; i < cfg.variants.length; i++) {
        const path = cfg.variants[i];
        if (path && this.#buffers.has(path)) loaded++;
      }
      return {
        id,
        targetDirectory: cfg.targetDirectory,
        registeredVariants: cfg.variants.length,
        loadedVariants: loaded,
        activeVoices: this.#activeByCategory.get(id) ?? 0,
      };
    });
  }

  /** Stops all active voices and clears per-session dedupe history. */
  stopAll(): void {
    for (const voice of this.#voices) {
      try {
        voice.source.stop();
      } catch {
        // Already stopped.
      }
      this.#releaseVoice(voice);
    }
    this.#lastTriggerByCategory.clear();
  }

  dispose(): void {
    this.stopAll();
    this.#abortLoads();
    this.#buffers.clear();
    this.#failed.clear();
    this.#context = null;
  }

  #pickLoadedBuffer(
    category: ImpactAudioCategory,
    cfg: ImpactAudioCategoryConfig,
    explicitIndex: number | undefined,
  ): AudioBuffer | null {
    if (explicitIndex !== undefined) {
      const path = cfg.variants[explicitIndex];
      const exact = path ? this.#buffers.get(path) : undefined;
      if (exact) {
        this.#lastVariantByCategory.set(category, explicitIndex);
        return exact;
      }
    }

    // Collect indices of variants currently loaded so missing optional files never fail playback.
    const available: number[] = [];
    for (let i = 0; i < cfg.variants.length; i++) {
      const path = cfg.variants[i];
      if (path && this.#buffers.has(path)) available.push(i);
    }
    if (available.length === 0) return null;

    const lastIdx = this.#lastVariantByCategory.get(category) ?? -1;
    const lastPos = available.indexOf(lastIdx);
    const chosenPos = pickNonRepeatingIndex(available.length, lastPos, this.#nextRand());
    const variantIdx = available[chosenPos] ?? available[0]!;
    this.#lastVariantByCategory.set(category, variantIdx);
    const path = cfg.variants[variantIdx];
    return path ? (this.#buffers.get(path) ?? null) : null;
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

  #releaseVoice(voice: ActiveImpactVoice): void {
    if (!this.#voices.has(voice)) return;
    this.#voices.delete(voice);
    voice.source.removeEventListener('ended', voice.onEnded);
    voice.source.disconnect();
    for (let i = 0; i < voice.nodes.length; i++) voice.nodes[i]?.disconnect();
    const prev = this.#activeByCategory.get(voice.category) ?? 1;
    this.#activeByCategory.set(voice.category, Math.max(0, prev - 1));
  }

  #nextRand(): number {
    this.#randSeed = (this.#randSeed * 16807) % 2147483647;
    return (this.#randSeed % 1000) / 1000;
  }
}
