import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import {
  AUDIO_CUES,
  AUDIO_MIX,
  AUDIO_STORAGE_KEY,
  DEFAULT_AUDIO_SETTINGS,
  NAVAL_AUDIO,
  NAVAL_IMPACT_AUDIO_CUES,
  NAVAL_IMPACT_PERSPECTIVE_MIX,
  PRESSURE_AUDIO_CONFIG,
  TORPEDO_AUDIO_CONFIG,
  TORPEDO_AUDIO_CUES,
  TORPEDO_PERSPECTIVE_MIX,
  navalAbsorptionHz,
  navalArrivalDelayS,
  navalDistanceGain,
  type AudioCue,
  type AudioPerspective,
  type NavalImpactAudioCue,
  type NavalSound,
  type TorpedoAudioCue,
} from './audioConfig.ts';
import type { StructuralStressLevel } from '../simulation/pressure.ts';
import { NAVAL_SYNTH_RATE, synthesizeNaval, type NavalSynthSound } from './navalSynth.ts';

export interface SpatialEmitterPose {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly intensity: number;
  readonly speedMps?: number;
  readonly torpedoType?: 'G7a' | 'G7e';
}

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
  readonly filter?: BiquadFilterNode;
  readonly naval?: boolean;
}

interface TrackedPropulsion {
  readonly voice: Voice;
  readonly baseRate: number;
  level: number;
  rate: number;
  x: number;
  y: number;
  z: number;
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
  readonly #torpedoLoads = new Map<TorpedoAudioCue, ClipLoad>();
  readonly #torpedoBuffers = new Map<TorpedoAudioCue, AudioBuffer>();
  readonly #impactLoads = new Map<NavalImpactAudioCue, ClipLoad>();
  readonly #impactBuffers = new Map<NavalImpactAudioCue, AudioBuffer>();
  readonly #navalLastCue = new Map<NavalSound, { t: number; x: number; z: number }>();
  readonly #tubeMoveVoices = new Map<number, Voice>();
  readonly #submarineTubeVoices = new Map<number, Set<Voice>>();
  readonly #tubeLastCueTime = new Map<string, number>();
  readonly #propulsionEmitters = new Map<number, TrackedPropulsion>();
  readonly #seenPropulsionIds = new Set<number>();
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
  #limiter: DynamicsCompressorNode | null = null;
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
  #perspective: AudioPerspective = 'aboveWater';
  #appliedBlend = -1;
  #lastStressLevel: StructuralStressLevel = 'none';
  #stressNextCueTimeS = 0;
  #implosionPlayed = false;
  #lastSeabedImpactTimeS = -10;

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
    this.#perspective = this.#submerged ? 'underwater' : 'aboveWater';
    this.#lastStressLevel = snapshot.submarine.pressure?.stressLevel ?? 'none';
    this.#stressNextCueTimeS = snapshot.timeS + 1.2;
    this.#implosionPlayed = Boolean(snapshot.submarine.pressure?.imploded);
    this.#lastSeabedImpactTimeS = -10;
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

      const pressure = snapshot.submarine.pressure;
      const imploded = Boolean(pressure?.imploded);

      if (imploded) {
        if (!this.#implosionPlayed) {
          this.#implosionPlayed = true;
          this.#pendingEffects.delete('alarm');
          const sub = snapshot.submarine;
          this.playNaval('hullImplosion', sub.positionM.x, -sub.depthM + 2.4, sub.positionM.z, 1.4);
        }
        this.#select('music', null);
        this.#select('water', 'submerged');
        this.#select('engine', null);
      } else {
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

        if (pressure) {
          this.#updatePressureStressAudio(
            snapshot,
            pressure.stressLevel,
            pressure.structuralStress,
          );
        }
      }

      const seabed = snapshot.submarine.seabedContact;
      if (
        seabed &&
        seabed.impactIntensity > 0.12 &&
        snapshot.timeS - this.#lastSeabedImpactTimeS >= PRESSURE_AUDIO_CONFIG.seabedImpactCooldownS
      ) {
        this.#lastSeabedImpactTimeS = snapshot.timeS;
        this.playNaval(
          'seabedImpact',
          seabed.contactPointM.x,
          -seabed.contactDepthM,
          seabed.contactPointM.z,
          0.45 + seabed.impactIntensity * 0.95,
        );
      }
    }
    if (wasPaused !== this.#paused) this.#syncTransport();
  }

  #updatePressureStressAudio(
    snapshot: SimulationSnapshot,
    level: StructuralStressLevel,
    stress: number,
  ): void {
    const t = snapshot.timeS;
    const escalated =
      (level === 'warning' && this.#lastStressLevel === 'none') ||
      (level === 'dangerous' &&
        (this.#lastStressLevel === 'none' || this.#lastStressLevel === 'warning')) ||
      (level === 'critical' && this.#lastStressLevel !== 'critical');
    this.#lastStressLevel = level;
    if (level === 'none' || level === 'imploded') return;

    if (escalated) {
      // Cue quickly on entering a higher stress band without overlapping existing voices.
      this.#stressNextCueTimeS = Math.min(this.#stressNextCueTimeS, t + 0.35);
    }
    if (t < this.#stressNextCueTimeS) return;

    const sub = snapshot.submarine;
    const x = sub.positionM.x;
    const y = -sub.depthM + 2.4;
    const z = sub.positionM.z;
    const v = this.#nextVariation();

    if (level === 'warning') {
      const [lo, hi] = PRESSURE_AUDIO_CONFIG.warningIntervalS;
      this.#stressNextCueTimeS = t + lo + (hi - lo) * v;
      this.playNaval('creak', x, y, z, 0.55 + stress * 0.4);
    } else if (level === 'dangerous') {
      const [lo, hi] = PRESSURE_AUDIO_CONFIG.dangerousIntervalS;
      this.#stressNextCueTimeS = t + lo + (hi - lo) * v;
      const cue: NavalSound = v > 0.45 ? 'hullStressDeform' : 'creak';
      this.playNaval(cue, x, y, z, 0.8 + stress * 0.45);
    } else {
      const [lo, hi] = PRESSURE_AUDIO_CONFIG.criticalIntervalS;
      this.#stressNextCueTimeS = t + lo + (hi - lo) * v;
      const cue: NavalSound = v > 0.25 ? 'hullStressDeform' : 'creak';
      this.playNaval(cue, x, y, z, 1.15 + stress * 0.5);
    }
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

  /** Active listening perspective: aboveWater, underwater, or interior (hull-conducted). */
  get listenerPerspective(): AudioPerspective {
    return this.#perspective;
  }

  /** Updates listening perspective and reshapes any active continuous torpedo emitters. */
  setListenerPerspective(perspective: AudioPerspective): void {
    if (this.#perspective === perspective) return;
    this.#perspective = perspective;
    const context = this.#context;
    if (!context) return;
    const now = context.currentTime;
    const mechShape = TORPEDO_PERSPECTIVE_MIX[perspective].mechanical;
    for (const voice of this.#tubeMoveVoices.values()) {
      if (voice.filter) {
        voice.filter.frequency.setTargetAtTime(mechShape.cutoffHz, now, AUDIO_MIX.cutoffTimeS);
      }
    }
    const propShape = TORPEDO_PERSPECTIVE_MIX[perspective].propulsion;
    for (const em of this.#propulsionEmitters.values()) {
      if (em.voice.filter) {
        const dist = Math.hypot(
          em.x - this.#listener.x,
          em.y - this.#listener.y,
          em.z - this.#listener.z,
        );
        em.voice.filter.frequency.setTargetAtTime(
          Math.min(propShape.cutoffHz, navalAbsorptionHz(dist)),
          now,
          AUDIO_MIX.cutoffTimeS,
        );
      }
    }
  }

  /**
   * Plays a spatialized torpedo tube audio cue attached to a specific tube's world muzzle,
   * shaped by the active listening perspective (underwater / aboveWater / interior).
   * Distinguishes submarine-bound cues (tracked with the moving boat) from water-column cues,
   * deduplicates rapid repeated triggers and prevents overlapping movement loops per tube.
   */
  playTorpedoTubeCue(
    cue: TorpedoAudioCue,
    tube: number,
    x: number,
    y: number,
    z: number,
    concurrentCount = 1,
    gainScale = 1,
    extraDelayS = 0,
  ): void {
    const context = this.#context;
    if (!this.#playing || !context) return;

    const spec = TORPEDO_AUDIO_CUES[cue];
    const shape = TORPEDO_PERSPECTIVE_MIX[this.#perspective][spec.category];
    if (shape.gain <= 0 || gainScale <= 0) return;

    const now = context.currentTime;
    const dedupeKey = `${tube}:${cue}`;
    const lastAt = this.#tubeLastCueTime.get(dedupeKey);
    if (lastAt !== undefined && now - lastAt < TORPEDO_AUDIO_CONFIG.dedupeWindowS) return;
    this.#tubeLastCueTime.set(dedupeKey, now);

    const distance = Math.hypot(x - this.#listener.x, y - this.#listener.y, z - this.#listener.z);
    const groupScale = concurrentCount > 1 ? 1 / Math.sqrt(concurrentCount) : 1;
    const level = spec.level * shape.gain * groupScale * gainScale;
    if (navalDistanceGain(distance, spec.refDistanceM) * level < 0.003) return;

    const isMove = cue === 'torpedoDoorOpening' || cue === 'torpedoDoorClosing';
    if (isMove) this.stopTorpedoTubeMove(tube);

    const buffer = this.#torpedoBuffers.get(cue) ?? this.#navalBuffer(context, spec.fallback);
    if (!buffer) return;

    // Hull-conducted interior listening hears submarine-bound mechanisms & resonance immediately.
    const propagationDelayS =
      this.#perspective === 'interior' && spec.binding === 'submarine'
        ? 0
        : navalArrivalDelayS(distance, this.#perspective === 'underwater' ? 1 : 0);
    const delayS = propagationDelayS + Math.max(0, extraDelayS);
    const tubePitch = 1 + (tube - 3) * 0.022 + (this.#nextVariation() - 0.5) * 0.03;
    const cutoffHz = Math.min(shape.cutoffHz, navalAbsorptionHz(distance));

    const isSubmarineBound = spec.binding === 'submarine';
    const voice = this.#playSpatial(
      context,
      buffer,
      x,
      y,
      z,
      level,
      spec.refDistanceM,
      delayS,
      tubePitch,
      spec.loop,
      false,
      cutoffHz,
      () => {
        if (isMove && this.#tubeMoveVoices.get(tube) === voice) this.#tubeMoveVoices.delete(tube);
        if (isSubmarineBound && voice) {
          const set = this.#submarineTubeVoices.get(tube);
          set?.delete(voice);
          if (set && set.size === 0) this.#submarineTubeVoices.delete(tube);
        }
      },
    );
    if (isMove && voice) {
      this.#tubeMoveVoices.set(tube, voice);
    }
    if (isSubmarineBound && voice) {
      let set = this.#submarineTubeVoices.get(tube);
      if (!set) {
        set = new Set();
        this.#submarineTubeVoices.set(tube, set);
      }
      set.add(voice);
    }
  }

  /** Updates the world position of all active submarine-bound voices attached to `tube`. */
  updateTorpedoTubePosition(tube: number, x: number, y: number, z: number): void {
    const moveVoice = this.#tubeMoveVoices.get(tube);
    if (moveVoice?.panner) setPannerPosition(moveVoice.panner, x, y, z);
    const bound = this.#submarineTubeVoices.get(tube);
    if (bound) {
      for (const voice of bound) {
        if (voice !== moveVoice && voice.panner) setPannerPosition(voice.panner, x, y, z);
      }
    }
  }

  /** Smoothly stops and releases any active door-movement voice on `tube`. */
  stopTorpedoTubeMove(tube: number): void {
    const voice = this.#tubeMoveVoices.get(tube);
    if (!voice) return;
    this.#tubeMoveVoices.delete(tube);
    this.#fadeStopVoice(voice, TORPEDO_AUDIO_CONFIG.emitterStopFadeS);
  }

  /**
   * Synchronizes continuous spatial propulsion emitters with all active running torpedoes.
   * Starts once per torpedo, tracks world tail position, and disposes cleanly on expiry/impact.
   */
  syncTorpedoPropulsion(emitters: readonly SpatialEmitterPose[]): void {
    const context = this.#context;
    if (!context || !this.#playing) {
      if (this.#propulsionEmitters.size > 0) this.#stopAllPropulsion();
      return;
    }

    const seen = this.#seenPropulsionIds;
    seen.clear();
    const spec = TORPEDO_AUDIO_CUES.torpedoPropulsion;
    const shape = TORPEDO_PERSPECTIVE_MIX[this.#perspective].propulsion;
    const now = context.currentTime;

    for (let i = 0; i < emitters.length; i++) {
      const em = emitters[i];
      if (!em || em.intensity <= 0.04) continue;
      const dist = Math.hypot(
        em.x - this.#listener.x,
        em.y - this.#listener.y,
        em.z - this.#listener.z,
      );
      if (dist > TORPEDO_AUDIO_CONFIG.propulsionMaxDistanceM) continue;
      seen.add(em.id);

      const isElectric = em.torpedoType === 'G7e';
      const typeGain = isElectric ? 0.72 : 1.0;
      const typeCutoff = isElectric ? 0.78 : 1.0;
      const speedFrac = Math.min(1.15, Math.max(0.35, (em.speedMps ?? 18) / 18));
      const targetLevel =
        spec.level * shape.gain * typeGain * Math.min(1, Math.max(0, em.intensity));
      const cutoffHz = Math.min(shape.cutoffHz * typeCutoff, navalAbsorptionHz(dist));
      let tracked = this.#propulsionEmitters.get(em.id);
      if (!tracked) {
        if (this.#propulsionEmitters.size >= TORPEDO_AUDIO_CONFIG.maxPropulsionEmitters) continue;
        const buffer =
          this.#torpedoBuffers.get('torpedoPropulsion') ??
          this.#navalBuffer(context, spec.fallback);
        if (!buffer) continue;
        const baseRate = (isElectric ? 0.86 : 0.96) + 0.08 * this.#nextVariation();
        const initialRate = baseRate * (0.86 + 0.16 * speedFrac);
        const voice = this.#playSpatial(
          context,
          buffer,
          em.x,
          em.y,
          em.z,
          0.001,
          spec.refDistanceM,
          0,
          initialRate,
          true,
          false,
          cutoffHz,
          () => {
            if (this.#propulsionEmitters.get(em.id)?.voice === voice) {
              this.#propulsionEmitters.delete(em.id);
            }
          },
        );
        if (!voice) continue;
        tracked = { voice, baseRate, level: 0, rate: initialRate, x: em.x, y: em.y, z: em.z };
        this.#propulsionEmitters.set(em.id, tracked);
      }

      if (
        Math.abs(em.x - tracked.x) + Math.abs(em.y - tracked.y) + Math.abs(em.z - tracked.z) >
        0.35
      ) {
        tracked.x = em.x;
        tracked.y = em.y;
        tracked.z = em.z;
        if (tracked.voice.panner) setPannerPosition(tracked.voice.panner, em.x, em.y, em.z);
        if (tracked.voice.filter) {
          tracked.voice.filter.frequency.setTargetAtTime(cutoffHz, now, AUDIO_MIX.cutoffTimeS);
        }
      }
      const targetRate = tracked.baseRate * (0.86 + 0.16 * speedFrac);
      if (Math.abs(targetRate - tracked.rate) > 0.015 && tracked.voice.source.playbackRate) {
        tracked.rate = targetRate;
        tracked.voice.source.playbackRate.setTargetAtTime(targetRate, now, 0.15);
      }
      if (Math.abs(targetLevel - tracked.level) > 0.02) {
        tracked.level = targetLevel;
        tracked.voice.gain.gain.setTargetAtTime(targetLevel, now, 0.12);
      }
    }

    // Stop and dispose emitters whose torpedoes have impacted or expired.
    for (const [id, tracked] of this.#propulsionEmitters) {
      if (!seen.has(id)) {
        this.#propulsionEmitters.delete(id);
        this.#fadeStopVoice(tracked.voice, TORPEDO_AUDIO_CONFIG.emitterStopFadeS);
      }
    }
  }

  /**
   * Spatial one-shot at a world position: distance attenuation, air absorption, arrival delay
   * at the speed of sound, perspective shaping and anti-stacking headroom protection.
   */
  playNaval(kind: NavalSound, x: number, y: number, z: number, intensity: number): void {
    const context = this.#context;
    if (!this.#playing || !context || this.#navalVoices >= NAVAL_AUDIO.maxVoices) return;

    const now = context.currentTime;
    const isHeavyImpact = isImpactAudioCue(kind) && kind !== 'splash';
    if (isHeavyImpact) {
      const prev = this.#navalLastCue.get(kind);
      if (
        prev &&
        now - prev.t < NAVAL_AUDIO.dedupeWindowS &&
        Math.hypot(x - prev.x, z - prev.z) < 8
      ) {
        return;
      }
      this.#navalLastCue.set(kind, { t: now, x, z });
    }

    const cue = NAVAL_AUDIO.cues[kind];
    const distance = Math.hypot(x - this.#listener.x, y - this.#listener.y, z - this.#listener.z);
    const impactShape = isImpactAudioCue(kind)
      ? NAVAL_IMPACT_PERSPECTIVE_MIX[this.#perspective][kind]
      : null;
    const boost = impactShape
      ? impactShape.gain
      : kind === 'torpedoLaunch' || kind === 'torpedoDoorOpen' || kind === 'torpedoDoorClose'
        ? 1 + NAVAL_AUDIO.underwaterTorpedoBoost * this.#listenerBlend
        : 1;
    // Gentle multi-explosion headroom scaling: full punch for a single impact, tapered on salvos.
    const stackScale = 1 / Math.sqrt(1 + Math.max(0, this.#navalVoices - 4) * 0.14);
    const level = cue.level * Math.min(1.8, Math.max(0.2, intensity)) * boost * stackScale;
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
    const recorded = isImpactAudioCue(kind) ? this.#impactBuffers.get(kind) : undefined;
    const buffer = recorded ?? this.#navalBuffer(context, kind);
    const rate =
      kind === 'torpedoDoorOpen' || kind === 'torpedoDoorClose'
        ? 0.96 + 0.08 * variation
        : kind === 'explosionRumble'
          ? 0.92 + 0.16 * variation
          : 0.88 + 0.24 * variation;
    const cutoffHz = impactShape
      ? Math.min(impactShape.cutoffHz, navalAbsorptionHz(distance))
      : undefined;
    if (buffer) {
      this.#playSpatial(
        context,
        buffer,
        x,
        y,
        z,
        level,
        cue.refDistanceM,
        delayS,
        rate,
        false,
        true,
        cutoffHz,
      );
    }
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

  /**
   * Unlocks output without a fresh gesture, for when the page already had one (sticky
   * activation), e.g. a patrol started from the title screen. Browsers may still refuse.
   */
  unlock(): void {
    this.#onGesture();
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
    this.#lastStressLevel = 'none';
    this.#stressNextCueTimeS = 0;
    this.#implosionPlayed = false;
    this.#lastSeabedImpactTimeS = -10;
    this.#tracks.music = null;
    this.#tracks.water = null;
    this.#tracks.engine = null;
    this.#pendingEffects.clear();
    this.#tubeMoveVoices.clear();
    this.#submarineTubeVoices.clear();
    this.#tubeLastCueTime.clear();
    this.#navalLastCue.clear();
    this.#propulsionEmitters.clear();
    for (const voice of this.#voices) {
      voice.source.stop();
      this.#releaseVoice(voice);
    }
    this.#fire.voice = null;
    this.#bubbles.voice = null;
    this.#fire.level = 0;
    this.#bubbles.level = 0;
    for (const cue of this.#loads.keys()) this.#forgetClip(cue);
    for (const clip of this.#torpedoLoads.values()) clip.request.abort();
    this.#torpedoLoads.clear();
    for (const clip of this.#impactLoads.values()) clip.request.abort();
    this.#impactLoads.clear();
    this.#syncTransport();
  }

  dispose(): void {
    if (this.#bag.disposed) return;
    this.#bag.dispose();
    this.endSession();
    this.#outside?.disconnect();
    this.#master?.disconnect();
    this.#limiter?.disconnect();
    void this.#context?.close().catch(() => {});
    this.#master = null;
    this.#limiter = null;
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
        // Peak safety limiter protects against digital clipping without squashing explosion punch.
        if (typeof context.createDynamicsCompressor === 'function') {
          const limiter = context.createDynamicsCompressor();
          limiter.threshold.value = -2;
          limiter.knee.value = 6;
          limiter.ratio.value = 12;
          limiter.attack.value = 0.002;
          limiter.release.value = 0.14;
          this.#master.connect(limiter);
          limiter.connect(context.destination);
          this.#limiter = limiter;
        } else {
          this.#master.connect(context.destination);
        }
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
    this.#preloadTorpedoAudio(this.#context);
    this.#preloadImpactAudio(this.#context);
    this.#startTrack('music');
    this.#startTrack('water');
    this.#startTrack('engine');
    for (const cue of this.#pendingEffects) this.#playEffect(cue);
    this.#pendingEffects.clear();
  }

  /** Preloads and decodes all 8 recorded torpedo clips once per AudioContext to prevent first-launch hitches. */
  #preloadTorpedoAudio(context: AudioContext): void {
    const cues = Object.keys(TORPEDO_AUDIO_CUES) as TorpedoAudioCue[];
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i]!;
      if (this.#torpedoBuffers.has(cue) || this.#torpedoLoads.has(cue)) continue;
      const request = new XMLHttpRequest();
      const buffer = new Promise<AudioBuffer | null>((resolve) => {
        request.open(
          'GET',
          `${import.meta.env.BASE_URL}assets/audio/${TORPEDO_AUDIO_CUES[cue].file}`,
        );
        request.responseType = 'arraybuffer';
        request.timeout = 15_000;
        request.addEventListener(
          'load',
          () => {
            if (request.status !== 200 || !(request.response instanceof ArrayBuffer)) {
              resolve(null);
              return;
            }
            void context.decodeAudioData(request.response).then(
              (decoded) => {
                if (this.#context === context) this.#torpedoBuffers.set(cue, decoded);
                resolve(decoded);
              },
              () => resolve(null),
            );
          },
          { once: true },
        );
        for (const event of ['error', 'abort', 'timeout']) {
          request.addEventListener(event, () => resolve(null), { once: true });
        }
        request.send();
      }).catch(() => null);
      this.#torpedoLoads.set(cue, { request, buffer });
    }
  }

  /** Preloads and decodes all 6 recorded torpedo impact clips once per AudioContext. */
  #preloadImpactAudio(context: AudioContext): void {
    const cues = Object.keys(NAVAL_IMPACT_AUDIO_CUES) as NavalImpactAudioCue[];
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i]!;
      if (this.#impactBuffers.has(cue) || this.#impactLoads.has(cue)) continue;
      const request = new XMLHttpRequest();
      const buffer = new Promise<AudioBuffer | null>((resolve) => {
        request.open(
          'GET',
          `${import.meta.env.BASE_URL}assets/audio/${NAVAL_IMPACT_AUDIO_CUES[cue]}`,
        );
        request.responseType = 'arraybuffer';
        request.timeout = 15_000;
        request.addEventListener(
          'load',
          () => {
            if (request.status !== 200 || !(request.response instanceof ArrayBuffer)) {
              resolve(null);
              return;
            }
            void context.decodeAudioData(request.response).then(
              (decoded) => {
                if (this.#context === context) this.#impactBuffers.set(cue, decoded);
                resolve(decoded);
              },
              () => resolve(null),
            );
          },
          { once: true },
        );
        for (const event of ['error', 'abort', 'timeout']) {
          request.addEventListener(event, () => resolve(null), { once: true });
        }
        request.send();
      }).catch(() => null);
      this.#impactLoads.set(cue, { request, buffer });
    }
  }

  #fadeStopVoice(voice: Voice, fadeS: number): void {
    const context = this.#context;
    if (!context || !this.#voices.has(voice)) return;
    const now = context.currentTime;
    try {
      voice.gain.gain.setTargetAtTime(0, now, Math.max(0.01, fadeS / 4));
      voice.source.stop(now + fadeS);
    } catch {
      this.#releaseVoice(voice);
    }
  }

  #stopAllPropulsion(): void {
    for (const [id, tracked] of this.#propulsionEmitters) {
      this.#propulsionEmitters.delete(id);
      this.#fadeStopVoice(tracked.voice, TORPEDO_AUDIO_CONFIG.emitterStopFadeS);
    }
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
    cutoffOverrideHz?: number,
    onDone?: () => void,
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
    absorb.frequency.value = cutoffOverrideHz ?? navalAbsorptionHz(distance);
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
      filter: absorb,
      ...(panner ? { panner } : {}),
      naval: true,
      onEnded: () => {
        this.#releaseVoice(voice);
        onDone?.();
      },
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

function isImpactAudioCue(kind: NavalSound): kind is NavalImpactAudioCue {
  return kind in NAVAL_IMPACT_AUDIO_CUES;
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
