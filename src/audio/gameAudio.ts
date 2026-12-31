import { DisposableBag, type Disposable } from '../core/lifecycle.ts';
import type { ImpactAudioCategory, ImpactProfileId } from '../core/navalImpactRegistry.ts';
import type { ArtilleryAudioBankId } from '../core/navalArtilleryProfiles.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { AIRFRAMES } from '../simulation/aviationConfig.ts';
import type { Flight } from '../simulation/aviationTypes.ts';
import { reserveImmersion } from '../simulation/diving.ts';
import { clamp } from '../simulation/math.ts';
import { maxRpm, type PropulsionMode } from '../simulation/propulsion.ts';
import type { DiveState, ShipClass, SimulationSnapshot } from '../simulation/types.ts';
import { ARTILLERY_AUDIO_LAYERS, isArtillerySoundKind } from './artilleryAudio.ts';
import {
  ArtilleryAudioController,
  type ArtilleryAudioLayerStatus,
} from './artilleryAudioController.ts';
import {
  AUDIO_CUES,
  AIRCRAFT_AUDIO,
  AUDIO_MIX,
  AUDIO_STORAGE_KEY,
  COMMAND_VOICE_MIX,
  DEFAULT_AUDIO_SETTINGS,
  NAVAL_AUDIO,
  NAVAL_DESTRUCTION_AUDIO_CLIPS,
  NAVAL_DESTRUCTION_PERSPECTIVE_MIX,
  NAVAL_EXTRA_AUDIO_CUES,
  COLLISION_AUDIO_LAYERS,
  COLLISION_UNDERWATER_CUTOFF_HZ,
  NAVAL_GUNFIRE_AUDIO_CUES,
  NAVAL_GUNFIRE_PERSPECTIVE_MIX,
  NAVAL_IMPACT_AUDIO_CUES,
  NAVAL_IMPACT_PERSPECTIVE_MIX,
  PRESSURE_AUDIO_CONFIG,
  SUBMARINE_AUDIO,
  SUBMARINE_LOOPS,
  SUBMARINE_TRANSIENTS,
  TORPEDO_AUDIO_CONFIG,
  TORPEDO_AUDIO_CUES,
  TORPEDO_FEEDBACK_AUDIO,
  TORPEDO_PERSPECTIVE_MIX,
  navalAbsorptionHz,
  navalArrivalDelayS,
  navalDistanceGain,
  type AudioCue,
  type AudioPerspective,
  type AudioSettings,
  type NavalDestructionAudioClip,
  type NavalExtraAudioCue,
  type NavalGunfireAudioClip,
  type NavalImpactAudioCue,
  type NavalSound,
  type SubmarineLoop,
  type SubmarineTransient,
  type TorpedoAudioCue,
  type TorpedoFeedbackCue,
} from './audioConfig.ts';
import type { StructuralStressLevel } from '../simulation/pressure.ts';
import { AsdicAudioController, type AsdicAudioSlotStatus } from './asdicAudio.ts';
import { ImpactAudioController, type ImpactAudioCategoryStatus } from './impactAudioController.ts';
import { commandVoiceFiles, type CommandVoice } from './commandVoice.ts';

export interface SpatialEmitterPose {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly intensity: number;
  readonly speedMps?: number;
  readonly torpedoType?: 'G7a' | 'G7e';
}

export type { AudioSettings };

type AudioBus = 'sfx' | 'ambience';
const SUBMARINE_CUES = [
  ...SUBMARINE_LOOPS,
  ...SUBMARINE_TRANSIENTS,
  'creak',
  'deform',
  'collapse',
] as const;
type SubmarineCue = (typeof SUBMARINE_CUES)[number];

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

interface LoopPlayback {
  readonly voice: Voice;
  level: number;
  rate: number;
  retireTime: number;
}

interface ClipLoad {
  readonly request: XMLHttpRequest;
  readonly buffer: Promise<AudioBuffer | null>;
}

function clampUnit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : fallback;
}

function busForCue(cue: AudioCue): AudioBus {
  if (cue === 'surface' || cue === 'submerged') return 'ambience';
  return 'sfx';
}

function readSettings(host: Window): AudioSettings {
  try {
    const saved = JSON.parse(
      host.localStorage.getItem(AUDIO_STORAGE_KEY) ?? 'null',
    ) as Partial<AudioSettings> | null;
    return {
      volume: clampUnit(saved?.volume, DEFAULT_AUDIO_SETTINGS.volume),
      musicVolume: clampUnit(saved?.musicVolume, DEFAULT_AUDIO_SETTINGS.musicVolume),
      sfxVolume: clampUnit(saved?.sfxVolume, DEFAULT_AUDIO_SETTINGS.sfxVolume),
      ambienceVolume: clampUnit(saved?.ambienceVolume, DEFAULT_AUDIO_SETTINGS.ambienceVolume),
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
  readonly #loads = new Map<string, ClipLoad>();
  readonly #commandBuffers = new Map<CommandVoice, AudioBuffer>();
  #commandSpeaker: Voice | null = null;
  #pendingCommand: CommandVoice | null = null;
  #lastCommand: CommandVoice | null = null;
  #lastCommandTime = 0;
  readonly #torpedoLoads = new Map<TorpedoAudioCue, ClipLoad>();
  readonly #torpedoBuffers = new Map<TorpedoAudioCue, AudioBuffer>();
  readonly #impactLoads = new Map<RecordedNavalClip, ClipLoad>();
  readonly #impactBuffers = new Map<RecordedNavalClip, AudioBuffer>();
  readonly #extraLoads = new Map<NavalExtraAudioCue, ClipLoad>();
  readonly #extraBuffers = new Map<NavalExtraAudioCue, AudioBuffer>();
  readonly #engines = new Map<number, Voice>();
  readonly #navalLastCue = new Map<NavalSound, { t: number; x: number; z: number }>();
  readonly #tubeMoveVoices = new Map<number, Voice>();
  readonly #submarineTubeVoices = new Map<number, Set<Voice>>();
  readonly #tubeLastCueTime = new Map<string, number>();
  readonly #torpedoFeedbackLastTime = new Map<TorpedoFeedbackCue, number>();
  readonly #propulsionEmitters = new Map<number, TrackedPropulsion>();
  readonly #seenPropulsionIds = new Set<number>();
  readonly #voices = new Set<Voice>();
  readonly #pendingEffects = new Set<SubmarineTransient>();
  readonly #submarineEffects = new Map<SubmarineTransient, Voice>();
  readonly #submarineBuffers = new Map<SubmarineCue, AudioBuffer>();
  readonly #submarineLoops = new Map<SubmarineLoop, LoopPlayback>();
  #submarinePreloaded = false;
  readonly #impactAudio = new ImpactAudioController();
  readonly #artilleryAudio = new ArtilleryAudioController();
  #asdicAudio: AsdicAudioController | null = null;
  readonly #listener = { x: 0, y: 0, z: 0 };
  readonly #fire: Ambience = { voice: null, level: 0, x: 0, y: 0, z: 0 };
  readonly #bubbles: Ambience = { voice: null, level: 0, x: 0, y: 0, z: 0 };
  #navalVoices = 0;
  #variation = 1;
  #settings: AudioSettings;
  #context: AudioContext | null = null;
  #master: GainNode | null = null;
  #sfxBus: GainNode | null = null;
  #ambienceBus: GainNode | null = null;
  #limiter: DynamicsCompressorNode | null = null;
  /** Low-pass filters for outside-hull sounds per channel; swept by camera water blend. */
  #outsideSfx: BiquadFilterNode | null = null;
  #outsideAmbience: BiquadFilterNode | null = null;
  #hullFilter: BiquadFilterNode | null = null;
  #hullCutoffHz = 0;
  #unlocked = false;
  #active = false;
  #paused = false;
  #navigation: SubmarineConfig | null = null;
  #phase: DiveState = 'surfaced';
  #immersion = 0;
  /** Signed shaft revolutions and order distinguish acceleration from reversal; engines are silent at rest. */
  #shaftRpm = 0;
  #targetRpm = 0;
  #driveMode: PropulsionMode = 'diesel';
  #speedMps = 0;
  readonly #engineMix = createEngineMix();
  #electricRunning = false;
  #ballast = 0;
  #ballastTimeS = 0;
  #flood = 0;
  #blow = 0;
  #listenerBlend = 0;
  #perspective: AudioPerspective = 'aboveWater';
  #periscope = false;
  #appliedBlend = -1;
  #lastStressLevel: StructuralStressLevel = 'none';
  #stressNextCueTimeS = 0;
  #stressVoice: Voice | null = null;
  #implosionPlayed = false;
  #lastSeabedImpactTimeS = -10;
  #lastDepthChargeAudioEventId = 0;
  #primedDepthChargeAudio = false;
  #lastTorpedoAudioEventId = 0;
  #primedTorpedoAudio = false;
  #lastLeakRatePerS = 0;
  #lastElectricalHealth = 1;
  #lastCriticalAlarmTimeS = -20;
  #lastDamageHullIntegrity = 1;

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
    this.setSettings({ volume });
  }

  setMusicVolume(musicVolume: number): void {
    if (!Number.isFinite(musicVolume)) return;
    this.setSettings({ musicVolume });
  }

  setSfxVolume(sfxVolume: number): void {
    if (!Number.isFinite(sfxVolume)) return;
    this.setSettings({ sfxVolume });
  }

  setAmbienceVolume(ambienceVolume: number): void {
    if (!Number.isFinite(ambienceVolume)) return;
    this.setSettings({ ambienceVolume });
  }

  setMuted(muted: boolean): void {
    this.setSettings({ muted });
  }

  /**
   * Updates one or more audio settings. Set `persist: false` for live slider previews that
   * should revert unless explicitly applied.
   */
  setSettings(patch: Partial<AudioSettings>, options?: { readonly persist?: boolean }): void {
    const prev = this.#settings;
    const next: AudioSettings = {
      volume: patch.volume !== undefined ? clampUnit(patch.volume, prev.volume) : prev.volume,
      musicVolume:
        patch.musicVolume !== undefined
          ? clampUnit(patch.musicVolume, prev.musicVolume)
          : prev.musicVolume,
      sfxVolume:
        patch.sfxVolume !== undefined ? clampUnit(patch.sfxVolume, prev.sfxVolume) : prev.sfxVolume,
      ambienceVolume:
        patch.ambienceVolume !== undefined
          ? clampUnit(patch.ambienceVolume, prev.ambienceVolume)
          : prev.ambienceVolume,
      muted: patch.muted !== undefined ? patch.muted : prev.muted,
    };
    this.#applySettings(next, options?.persist ?? true);
  }

  beginSession(snapshot: SimulationSnapshot, navigation: SubmarineConfig): void {
    this.#active = true;
    this.#paused = snapshot.paused;
    this.#navigation = navigation;
    const sub = snapshot.submarine;
    this.#phase = snapshot.diveState;
    this.#ballast = sub.dive.ballast;
    this.#ballastTimeS = snapshot.timeS;
    this.#flood = 0;
    this.#blow = 0;
    this.#immersion = clamp(reserveImmersion(sub.depthM, navigation.dive), 0, 1);
    this.#electricRunning =
      sub.propulsion?.mode === 'electric' &&
      Math.abs(sub.propulsion.rpm) >= SUBMARINE_AUDIO.runningRpm;
    this.#listenerBlend = this.#immersion;
    this.#perspective = this.#immersion >= 0.5 ? 'underwater' : 'aboveWater';
    this.#periscope = false;
    this.#artilleryAudio.updatePerception(this.#perspective, this.#periscope, this.#listenerBlend);
    this.#lastStressLevel = 'none';
    this.#stressNextCueTimeS = snapshot.timeS;
    this.#implosionPlayed = Boolean(sub.pressure?.imploded);
    this.#lastSeabedImpactTimeS = -10;
    this.#lastDepthChargeAudioEventId = 0;
    this.#primedDepthChargeAudio = false;
    this.#asdicAudio?.reset();
    this.#lastTorpedoAudioEventId = 0;
    this.#primedTorpedoAudio = false;
    this.#torpedoFeedbackLastTime.clear();
    this.#lastLeakRatePerS = sub.damage?.leakRatePerS ?? 0;
    this.#lastElectricalHealth = sub.damage?.subsystems?.electricalSystems.health ?? 1;
    this.#lastCriticalAlarmTimeS = -20;
    this.#lastDamageHullIntegrity = sub.pressure?.hullIntegrity ?? 1;
    this.update(snapshot);
    this.#applyListenerFilter();
    this.#syncTransport();
  }

  update(snapshot: SimulationSnapshot): void {
    const navigation = this.#navigation;
    if (!this.#active || !navigation) return;
    const wasPaused = this.#paused;
    this.#paused = snapshot.paused;
    if (!snapshot.paused) {
      this.#updateSubmarine(snapshot, navigation);
      const sub = snapshot.submarine;
      const pressure = sub.pressure;
      if (pressure?.imploded) {
        if (!this.#implosionPlayed) {
          this.#clearCommands();
          this.#implosionPlayed = true;
          // Shellfire and ramming losses already sounded their final hit; only a collapse implodes.
          const cause = pressure.implosion?.cause;
          if (cause !== 'gunfire' && cause !== 'collision') {
            this.playNaval(
              'hullImplosion',
              sub.positionM.x,
              -sub.depthM + 2.4,
              sub.positionM.z,
              1.4,
            );
          }
        }
      }

      this.#updatePressureStressAudio(
        snapshot.timeS,
        pressure?.stressLevel ?? 'none',
        pressure?.structuralStress ?? 0,
      );
      this.#updateCombatDamageAudio(snapshot);
      this.#updateTorpedoFeedbackAudio(snapshot);
      this.#syncSubmarineMix();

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

  #updateSubmarine(snapshot: SimulationSnapshot, navigation: SubmarineConfig): void {
    const sub = snapshot.submarine;
    const phase = snapshot.diveState;
    const imploded = Boolean(sub.pressure?.imploded);
    const previousPhase = this.#phase;
    this.#phase = phase;
    this.#immersion = clamp(reserveImmersion(sub.depthM, navigation.dive), 0, 1);
    // Engines and shafts sound only while the shafts actually turn: silent at all stop, fading
    // in as they spin up (start) and out as they spin down (stop), never from speed alone.
    this.#shaftRpm = imploded ? 0 : (sub.propulsion?.rpm ?? 0);
    this.#targetRpm = sub.propulsion?.targetRpm ?? this.#shaftRpm;
    this.#driveMode = sub.propulsion?.mode ?? 'diesel';
    this.#speedMps = imploded ? 0 : Math.abs(sub.speedMps);

    // Normal and crash dives leave the surface once. Depth changes with filled tanks and
    // reversals from surfacing use the vent cue only if water actually enters the tanks.
    if (!imploded && previousPhase === 'surfaced' && phase !== 'surfaced') {
      this.#queueSubmarineEffect('alarm');
      this.#queueSubmarineEffect('hatch');
    } else if (
      (imploded && !this.#implosionPlayed) ||
      (phase !== previousPhase && (phase === 'surfacing' || phase === 'surfaced'))
    ) {
      this.#cancelSubmarineEffect('alarm');
      this.#cancelSubmarineEffect('hatch');
    }

    const electric =
      this.#driveMode === 'electric' && Math.abs(this.#shaftRpm) >= SUBMARINE_AUDIO.runningRpm;
    if (electric && !this.#electricRunning) this.#queueSubmarineEffect('motorStart');
    if (!electric && this.#electricRunning) this.#cancelSubmarineEffect('motorStart');
    this.#electricRunning = electric;

    const dt = snapshot.timeS - this.#ballastTimeS;
    if (dt <= 0 && !imploded) return;
    const ballast = sub.dive.ballast;
    const flow = dt > 0 && !imploded ? (ballast - this.#ballast) / dt : 0;
    this.#ballast = ballast;
    this.#ballastTimeS = snapshot.timeS;
    const flooding = flow > SUBMARINE_AUDIO.minBallastFlowPerS;
    if (flooding && this.#flood === 0) this.#queueSubmarineEffect('valve');
    if (!flooding && this.#flood > 0) this.#cancelSubmarineEffect('valve');
    this.#flood = flooding
      ? Math.sqrt(clamp(flow / navigation.dive.crashFloodRatePerS, 0, 1)) * (1 - 0.5 * ballast)
      : 0;
    this.#blow =
      phase === 'surfacing' && flow < -SUBMARINE_AUDIO.minBallastFlowPerS
        ? clamp(-flow / navigation.dive.blowRatePerS, 0, 1) * (0.5 + 0.5 * ballast)
        : 0;
  }

  #updateCombatDamageAudio(snapshot: SimulationSnapshot): void {
    const sub = snapshot.submarine;
    const subX = sub.positionM?.x ?? 0;
    const subY = -(sub.depthM ?? 0) + 2.0;
    const subZ = sub.positionM?.z ?? 0;

    const dcEvents = snapshot.depthChargeEvents;
    if (dcEvents && dcEvents.length > 0) {
      if (!this.#primedDepthChargeAudio) {
        this.#primedDepthChargeAudio = true;
        const last = dcEvents[dcEvents.length - 1];
        if (last) this.#lastDepthChargeAudioEventId = last.id;
      } else {
        for (let i = 0; i < dcEvents.length; i++) {
          const ev = dcEvents[i];
          if (!ev || ev.id <= this.#lastDepthChargeAudioEventId) continue;
          this.#lastDepthChargeAudioEventId = ev.id;
          if (ev.kind === 'drop') {
            this.playImpactCategory(
              'depth-charge-drop',
              ev.positionM.x,
              Math.max(0.5, -ev.depthM),
              ev.positionM.z,
              ev.launchMode === 'sternRail' ? 0.85 : 1.05,
            );
          } else if (ev.kind === 'waterEntry') {
            this.playImpactCategory(
              'depth-charge-splash',
              ev.positionM.x,
              0,
              ev.positionM.z,
              ev.launchMode === 'sternRail' ? 0.8 : 1.0,
            );
          } else if (ev.kind === 'detonation') {
            const phys = ev.physicalImpulse ?? 0;
            const shock = ev.shockFactor ?? 0;
            if (phys > 0.22 || shock > 0.2) {
              this.playImpactCategory(
                'hull-creak',
                subX,
                subY,
                subZ,
                clamp(0.65 + Math.max(phys, shock) * 0.65, 0.5, 1.35),
              );
            }
            if (phys > 0.5 || shock > 0.42) {
              this.playImpactCategory(
                'metal-impact',
                subX,
                subY,
                subZ,
                clamp(0.55 + Math.max(phys, shock) * 0.55, 0.45, 1.2),
              );
            }
          }
        }
      }
    } else if (!this.#primedDepthChargeAudio) {
      this.#primedDepthChargeAudio = true;
    }

    this.#asdicAudio?.syncPings(
      snapshot.asdicPings,
      {
        x: this.#listener.x,
        y: this.#listener.y,
        z: this.#listener.z,
        perspective: this.#perspective,
      },
      snapshot.paused,
    );

    // 2. Submarine leak, electrical fault, hull creak and critical damage alarm cues.
    const dmg = sub.damage;
    const hullIntegrity = sub.pressure?.hullIntegrity ?? 1;
    if (dmg && !sub.pressure?.imploded) {
      if (dmg.leakRatePerS > this.#lastLeakRatePerS + 0.001) {
        this.playImpactCategory('water-ingress', subX, subY, subZ, 0.95);
      }
      this.#lastLeakRatePerS = dmg.leakRatePerS;

      const elecHealth = dmg.subsystems?.electricalSystems.health ?? 1;
      if (elecHealth < this.#lastElectricalHealth - 0.05) {
        this.playImpactCategory('electrical-fault', subX, subY, subZ, 0.9);
      }
      this.#lastElectricalHealth = elecHealth;

      if (hullIntegrity < this.#lastDamageHullIntegrity - 0.04) {
        this.playImpactCategory('hull-creak', subX, subY, subZ, 0.85);
      }
      if (
        hullIntegrity <= 0.38 &&
        hullIntegrity < this.#lastDamageHullIntegrity &&
        snapshot.timeS - this.#lastCriticalAlarmTimeS >= 10
      ) {
        this.#lastCriticalAlarmTimeS = snapshot.timeS;
        this.playImpactCategory('damage-alarm', subX, subY, subZ, 0.95);
      }
    }
    this.#lastDamageHullIntegrity = hullIntegrity;
  }

  #updatePressureStressAudio(timeS: number, level: StructuralStressLevel, stress: number): void {
    const config = PRESSURE_AUDIO_CONFIG;
    const previous = this.#lastStressLevel;
    this.#lastStressLevel = level;
    if (level === 'none' || level === 'imploded') {
      if (previous !== level && this.#stressVoice) {
        this.#fadeStopVoice(this.#stressVoice, SUBMARINE_AUDIO.cueReleaseS);
      }
      this.#stressNextCueTimeS = timeS + config.escalationDelayS;
      return;
    }

    const escalated =
      previous === 'none' ||
      (level === 'dangerous' && previous === 'warning') ||
      (level === 'critical' && previous !== 'critical');
    if (escalated) {
      this.#stressNextCueTimeS = Math.min(
        this.#stressNextCueTimeS,
        timeS + config.escalationDelayS,
      );
    }
    const context = this.#context;
    if (!this.#playing || !context || this.#stressVoice || timeS < this.#stressNextCueTimeS) return;
    const variation = this.#nextVariation();
    const cue =
      level === 'critical' || (level === 'dangerous' && variation > 0.45) ? 'deform' : 'creak';
    const buffer = this.#submarineBuffers.get(cue);
    if (!buffer) return;
    const [lo, hi] =
      level === 'critical'
        ? config.criticalIntervalS
        : level === 'dangerous'
          ? config.dangerousIntervalS
          : config.warningIntervalS;
    const baseGain =
      level === 'critical'
        ? config.criticalGain
        : level === 'dangerous'
          ? config.dangerousGain
          : config.warningGain;
    this.#stressNextCueTimeS = timeS + lo + (hi - lo) * variation;
    this.#stressVoice = this.#playVoice(
      context,
      cue,
      buffer,
      AUDIO_CUES[cue].level * (baseGain + stress * config.stressGain),
      this.#cueRate(),
      () => {
        this.#stressVoice = null;
      },
    );
  }

  /** Camera water blend from the renderer (0 = eye in air, 1 = eye under water), every frame. */
  setListenerWater(blend: number): void {
    if (!Number.isFinite(blend)) return;
    const water = clamp(blend, 0, 1);
    if (water === this.#listenerBlend) return;
    this.#listenerBlend = water;
    this.#applyListenerFilter();
    this.#syncSubmarineMix();
    this.#artilleryAudio.updatePerception(this.#perspective, this.#periscope, this.#listenerBlend);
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
  setListenerPerspective(perspective: AudioPerspective, periscope = false): void {
    const changed = this.#perspective !== perspective;
    if (!changed && this.#periscope === periscope) return;
    this.#periscope = periscope;
    this.#perspective = perspective;
    this.#syncSubmarineMix();
    this.#artilleryAudio.updatePerception(this.#perspective, this.#periscope, this.#listenerBlend);
    if (!changed) return;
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

    const buffer = this.#torpedoBuffers.get(cue);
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

  /**
   * Plays a differentiated hull-conducted mechanical/hydrostatic feedback cue for torpedo
   * reload and launch-block events, reusing existing recorded audio buffers (no synthesis).
   * Returns true if at least one voice started.
   */
  playTorpedoFeedback(kind: TorpedoFeedbackCue): boolean {
    const context = this.#context;
    const target = this.#hullFilter ?? this.#sfxBus;
    if (!this.#playing || !context || !target) return false;
    const spec = TORPEDO_FEEDBACK_AUDIO[kind];
    const now = context.currentTime;
    const lastAt = this.#torpedoFeedbackLastTime.get(kind);
    if (lastAt !== undefined && now - lastAt < spec.cooldownS) return false;

    let started = false;
    for (let i = 0; i < spec.layers.length; i++) {
      const layer = spec.layers[i]!;
      const buffer =
        layer.bank === 'submarine'
          ? this.#submarineBuffers.get(layer.cue as SubmarineCue)
          : this.#torpedoBuffers.get(layer.cue as TorpedoAudioCue);
      if (!buffer) continue;
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      if (source.playbackRate) {
        source.playbackRate.value = layer.playbackRate * (1 + (this.#nextVariation() - 0.5) * 0.03);
      }
      gain.gain.value = layer.level;
      source.connect(gain);
      gain.connect(target);
      const voice: Voice = {
        source,
        gain,
        naval: false,
        onEnded: () => this.#releaseVoice(voice),
      };
      source.addEventListener('ended', voice.onEnded, { once: true });
      this.#voices.add(voice);
      source.start(now + (layer.delayS ?? 0));
      started = true;
    }
    if (started) this.#torpedoFeedbackLastTime.set(kind, now);
    return started;
  }

  #updateTorpedoFeedbackAudio(snapshot: SimulationSnapshot): void {
    const events = snapshot.torpedoEvents;
    if (!this.#primedTorpedoAudio) {
      this.#primedTorpedoAudio = true;
      if (events && events.length > 0) {
        const last = events[events.length - 1];
        if (last) this.#lastTorpedoAudioEventId = last.id;
      }
      return;
    }
    if (!events || events.length === 0) return;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || ev.id <= this.#lastTorpedoAudioEventId) continue;
      this.#lastTorpedoAudioEventId = ev.id;
      switch (ev.kind) {
        case 'reloadStarted':
          this.playTorpedoFeedback('reloadStart');
          break;
        case 'reloadCompleted':
          this.playTorpedoFeedback('reloadComplete');
          break;
        case 'noTubeReady':
          this.playTorpedoFeedback('noTubeReady');
          break;
        case 'ammoDepleted':
          this.playTorpedoFeedback('ammoDepleted');
          break;
        case 'depthBlocked':
          this.playTorpedoFeedback('depthBlocked');
          break;
        case 'doorsNotOpen':
          this.playTorpedoFeedback('doorsNotOpen');
          break;
        case 'tubesDisabled':
          this.playTorpedoFeedback('tubesDisabled');
          break;
        case 'launched':
          // Spatial launch sequence is handled by TorpedoTubeController -> playTorpedoTubeCue.
          break;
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
        const buffer = this.#torpedoBuffers.get('torpedoPropulsion');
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
   * Plays a single spatial audio category from `IMPACT_AUDIO_REGISTRY` at world `(x, y, z)`.
   * Silently no-ops when a prepared Phase 2 slot has no registered/loaded assets yet.
   */
  playImpactCategory(
    category: ImpactAudioCategory,
    x: number,
    y: number,
    z: number,
    intensity = 1,
  ): boolean {
    const context = this.#context;
    if (!this.#playing || !context) return false;
    const targetAir = this.#outsideSfx ?? this.#sfxBus ?? this.#master;
    const targetDirect = this.#sfxBus ?? this.#master;
    if (!targetAir || !targetDirect) return false;
    return this.#impactAudio.playCategory(
      context,
      targetAir,
      targetDirect,
      category,
      x,
      y,
      z,
      intensity,
      this.#perspective,
      this.#listener,
      this.#listenerBlend,
    );
  }

  /**
   * Plays a composite multi-layer impact profile from `IMPACT_PROFILES` at world `(x, y, z)`.
   * Returns the number of spatial layers scheduled (0 when silent / awaiting Phase 2 assets).
   */
  playImpactProfile(
    profileId: ImpactProfileId,
    x: number,
    y: number,
    z: number,
    intensity = 1,
  ): number {
    const context = this.#context;
    if (!this.#playing || !context) return 0;
    const targetAir = this.#outsideSfx ?? this.#sfxBus ?? this.#master;
    const targetDirect = this.#sfxBus ?? this.#master;
    if (!targetAir || !targetDirect) return 0;
    return this.#impactAudio.playProfile(
      context,
      targetAir,
      targetDirect,
      profileId,
      x,
      y,
      z,
      intensity,
      this.#perspective,
      this.#listener,
      this.#listenerBlend,
    );
  }

  /** Diagnostic overview of every impact audio category (registered vs loaded variants). */
  impactAudioStatus(): readonly ImpactAudioCategoryStatus[] {
    return this.#impactAudio.getStatus();
  }

  /** Diagnostic overview of multi-layer naval artillery audio slots (dedicated vs provisional). */
  artilleryAudioStatus(bankId?: ArtilleryAudioBankId): readonly ArtilleryAudioLayerStatus[] {
    return this.#artilleryAudio.getStatus(bankId);
  }

  /**
   * Plays a multi-layer 3D spatial naval gunfire detonation through `ArtilleryAudioController`
   * (crack, main blast, low-end, mechanical recoil, open-sea tail).
   */
  playArtilleryShot(
    x: number,
    y: number,
    z: number,
    intensity = 1,
    shipClass?: ShipClass | 'uboatDeckGun',
    caliberMm?: number,
    bankId?: ArtilleryAudioBankId,
  ): number {
    const context = this.#context;
    const dest = this.#sfxBus ?? this.#master;
    if (!this.#playing || !context || !dest) return 0;
    if (context.state === 'suspended') {
      void context.resume().catch(() => {});
    }
    this.#artilleryAudio.updatePerception(this.#perspective, this.#periscope, this.#listenerBlend);
    return this.#artilleryAudio.playShot(context, dest, x, y, z, this.#listener, {
      ...(bankId !== undefined ? { bankId } : {}),
      ...(shipClass !== undefined ? { shipClass } : {}),
      ...(caliberMm !== undefined ? { caliberMm } : {}),
      intensity,
    });
  }

  /** Diagnostic overview of ASDIC sonar recording slots vs metallic fallback status. */
  asdicAudioStatus(): readonly AsdicAudioSlotStatus[] {
    return this.#asdicAudio ? this.#asdicAudio.getStatus() : [];
  }

  /**
   * Spatial one-shot at a world position: distance attenuation, air absorption, arrival delay
   * at the speed of sound, perspective shaping and anti-stacking headroom protection.
   */
  playNaval(
    kind: NavalSound,
    x: number,
    y: number,
    z: number,
    intensity: number,
    shipClass?: ShipClass,
    caliberMm?: number,
  ): void {
    const context = this.#context;
    if (!this.#playing || !context) return;

    if (isImpactProfileSound(kind)) {
      this.playImpactProfile(IMPACT_SOUND_PROFILES[kind], x, y, z, intensity);
      return;
    }

    if (kind === 'gunFire' || kind === 'deckGunFire') {
      this.playArtilleryShot(
        x,
        y,
        z,
        intensity,
        kind === 'deckGunFire' ? 'uboatDeckGun' : (shipClass ?? 'gClassDestroyer'),
        caliberMm,
      );
      return;
    }

    if (this.#navalVoices >= NAVAL_AUDIO.maxVoices) return;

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
      const buffer = this.#submarineBuffers.get('creak');
      if (buffer)
        this.#playSpatial(context, buffer, x, y, z, level, cue.refDistanceM, delayS, rate);
      return;
    }
    if (kind === 'debrisHit') {
      const shape = NAVAL_DESTRUCTION_PERSPECTIVE_MIX[this.#perspective].debrisHit;
      const buffer = this.#impactBuffers.get('metalDebris');
      if (buffer) {
        this.#playSpatial(
          context,
          buffer,
          x,
          y,
          z,
          level * shape.gain,
          cue.refDistanceM,
          delayS,
          0.84 + 0.34 * variation,
          false,
          true,
          Math.min(shape.cutoffHz, navalAbsorptionHz(distance)),
        );
      }
      return;
    }
    if (kind === 'collisionImpact' || kind === 'collisionScrape' || kind === 'collisionGroan') {
      const shape = NAVAL_DESTRUCTION_PERSPECTIVE_MIX[this.#perspective].hullBreak;
      const ceilingHz = Math.min(
        shape.cutoffHz,
        navalAbsorptionHz(distance),
        y < 0 ? COLLISION_UNDERWATER_CUTOFF_HZ : Infinity,
      );
      const { recorded, layers } = COLLISION_AUDIO_LAYERS[kind];
      const own = recorded ? this.#extraBuffers.get(recorded) : undefined;
      const gain = level * shape.gain;
      const ref = cue.refDistanceM;
      if (own) {
        const rate = 0.92 + 0.16 * variation;
        this.#playSpatial(context, own, x, y, z, gain, ref, delayS, rate, false, true, ceilingHz);
        return;
      }
      for (const layer of layers) {
        const buffer =
          layer.bank === 'submarine'
            ? this.#submarineBuffers.get(layer.clip as SubmarineCue)
            : this.#impactBuffers.get(layer.clip as NavalImpactAudioCue);
        if (!buffer) continue;
        const [lo, hi] = layer.rate;
        this.#playSpatial(
          context,
          buffer,
          x,
          y,
          z,
          gain * layer.gain,
          ref,
          delayS + layer.delayS,
          lo + (hi - lo) * this.#nextVariation(),
          false,
          true,
          Math.min(layer.cutoffHz, ceilingHz),
        );
      }
      return;
    }
    if (kind === 'hullBreak') {
      // Multi-layered catastrophic structural fracture: deep keel collapse, tearing hull deform,
      // metallic shear and sea inrush using existing licensed recordings (zero synthesis).
      const shape = NAVAL_DESTRUCTION_PERSPECTIVE_MIX[this.#perspective].hullBreak;
      const ceilingHz = Math.min(shape.cutoffHz, navalAbsorptionHz(distance));
      const collapse = this.#submarineBuffers.get('collapse');
      const deform = this.#submarineBuffers.get('deform');
      const metal = this.#impactBuffers.get('explosionMetal');
      const surge = this.#impactBuffers.get('waterDisplacement');
      if (collapse) {
        this.#playSpatial(
          context,
          collapse,
          x,
          y,
          z,
          level * shape.gain,
          cue.refDistanceM,
          delayS,
          0.58 + 0.14 * variation,
          false,
          true,
          ceilingHz,
        );
      }
      if (deform) {
        this.#playSpatial(
          context,
          deform,
          x,
          y,
          z,
          level * 0.85 * shape.gain,
          cue.refDistanceM,
          delayS + 0.08,
          0.66 + 0.16 * this.#nextVariation(),
          false,
          true,
          ceilingHz,
        );
      }
      if (metal) {
        this.#playSpatial(
          context,
          metal,
          x,
          y,
          z,
          level * 0.7 * shape.gain,
          cue.refDistanceM * 0.85,
          delayS + 0.03,
          0.7 + 0.18 * this.#nextVariation(),
          false,
          true,
          ceilingHz,
        );
      }
      if (surge) {
        this.#playSpatial(
          context,
          surge,
          x,
          0,
          z,
          level * 0.78 * shape.gain,
          cue.refDistanceM,
          delayS + 0.16,
          0.82 + 0.14 * this.#nextVariation(),
          false,
          true,
          Math.min(2800, ceilingHz),
        );
      }
      return;
    }
    if (isArtillerySoundKind(kind)) {
      const shape = NAVAL_GUNFIRE_PERSPECTIVE_MIX[this.#perspective];
      const ceilingHz = Math.min(shape.cutoffHz, navalAbsorptionHz(distance));
      const layers = ARTILLERY_AUDIO_LAYERS[kind];
      const lookup = (layer: (typeof layers)[number]): AudioBuffer | undefined =>
        layer.bank === 'torpedo'
          ? this.#torpedoBuffers.get(layer.clip as TorpedoAudioCue)
          : this.#impactBuffers.get(layer.clip as NavalImpactAudioCue | NavalGunfireAudioClip);
      const primaryLoaded = layers.some((l) => !l.fallback && lookup(l) !== undefined);
      for (const layer of layers) {
        if (Boolean(layer.fallback) === primaryLoaded) continue;
        const buffer = lookup(layer);
        if (!buffer) continue;
        const [lo, hi] = layer.rate;
        this.#playSpatial(
          context,
          buffer,
          x,
          y,
          z,
          level * layer.gain * shape.gain,
          layer.refDistanceM ?? cue.refDistanceM,
          delayS,
          lo + (hi - lo) * this.#nextVariation(),
          false,
          true,
          Math.min(layer.cutoffHz, ceilingHz),
        );
      }
      return;
    }
    if (kind === 'hullImplosion' || kind === 'seabedImpact') {
      const buffer =
        kind === 'hullImplosion'
          ? this.#submarineBuffers.get('collapse')
          : this.#impactBuffers.get('explosionMetal');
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
          this.#cueRate(),
          false,
          true,
          Math.min(SUBMARINE_AUDIO.perspective.underwater.wetHz, navalAbsorptionHz(distance)),
        );
      }
      return;
    }
    let buffer: AudioBuffer | undefined;
    if (isImpactAudioCue(kind)) {
      buffer = this.#impactBuffers.get(kind);
    } else if (kind === 'torpedoDoorOpen') {
      buffer = this.#torpedoBuffers.get('torpedoDoorOpening');
    } else if (kind === 'torpedoDoorClose') {
      buffer = this.#torpedoBuffers.get('torpedoDoorClosing');
    } else if (kind === 'torpedoLaunch') {
      buffer = this.#torpedoBuffers.get('torpedoLaunchImpact');
    } else if (kind === 'plunge' || kind === 'steam') {
      buffer = this.#extraBuffers.get(kind);
    }
    const rate =
      kind === 'torpedoDoorOpen' || kind === 'torpedoDoorClose'
        ? 0.96 + 0.08 * variation
        : kind === 'explosionRumble'
          ? 0.92 + 0.16 * variation
          : 0.88 + 0.24 * variation;
    const cutoffHz = impactShape
      ? Math.min(impactShape.cutoffHz, navalAbsorptionHz(distance))
      : undefined;
    if (kind === 'explosion') {
      // Layer the heavy recorded blast body (CC0) and underwater hydroacoustic pressure surge
      // underneath the crisp impact transient (played last so primary voice metadata stays latest).
      const body = this.#impactBuffers.get('explosionBody');
      if (body && this.#navalVoices < NAVAL_AUDIO.maxVoices - 1) {
        this.#playSpatial(
          context,
          body,
          x,
          y,
          z,
          level * 0.78,
          cue.refDistanceM,
          delayS,
          0.86 + 0.14 * this.#nextVariation(),
          false,
          true,
          cutoffHz,
        );
      }
      if (
        (this.#perspective === 'underwater' || this.#listenerBlend > 0.35) &&
        this.#navalVoices < NAVAL_AUDIO.maxVoices - 1
      ) {
        const uwTurb = this.#torpedoBuffers.get('torpedoTurbulence');
        if (uwTurb) {
          this.#playSpatial(
            context,
            uwTurb,
            x,
            Math.min(-1, y),
            z,
            level * 0.52,
            cue.refDistanceM,
            delayS,
            0.76 + 0.14 * this.#nextVariation(),
            false,
            true,
            Math.min(980, navalAbsorptionHz(distance)),
          );
        }
      }
    }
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

  playCommandVoice(cue: CommandVoice): void {
    const file = commandVoiceFiles[cue];
    if (!file || !this.#active || !this.#enabled || this.#paused || !this.#settings.sfxVolume)
      return;
    if (this.#submarinePreloaded && !this.#commandBuffers.has(cue) && !this.#loads.has(file))
      return;
    if (this.#pendingCommand === 'alarmDive') return;
    const now = this.#context?.currentTime ?? 0;
    if (
      cue === this.#lastCommand &&
      (this.#commandSpeaker || now - this.#lastCommandTime < COMMAND_VOICE_MIX.repeatDelayS)
    ) {
      this.#lastCommandTime = now;
      this.#pendingCommand = null;
      return;
    }
    this.#pendingCommand = cue;
    this.#speakPendingCommand();
  }

  #speakPendingCommand(): void {
    const context = this.#context;
    const cue = this.#pendingCommand;
    if (!cue || !context || !this.#playing) return;
    const buffer = this.#commandBuffers.get(cue);
    if (!buffer) return;
    if (this.#commandSpeaker) {
      if (this.#lastCommand === 'alarmDive') return;
      if (cue !== 'alarmDive' && cue !== 'bowLaunch' && cue !== 'sternLaunch') return;
      this.#fadeStopVoice(this.#commandSpeaker, COMMAND_VOICE_MIX.interruptFadeS);
    }
    this.#pendingCommand = null;
    this.#lastCommand = cue;
    this.#lastCommandTime = context.currentTime;
    const voice = this.#playVoice(context, 'speech', buffer, COMMAND_VOICE_MIX.level, 1, () => {
      if (this.#commandSpeaker !== voice) return;
      this.#commandSpeaker = null;
      this.#speakPendingCommand();
    });
    this.#commandSpeaker = voice;
  }

  #clearCommands(): void {
    this.#pendingCommand = this.#lastCommand = null;
    if (this.#commandSpeaker) {
      this.#commandSpeaker.source.stop();
      this.#releaseVoice(this.#commandSpeaker);
      this.#commandSpeaker = null;
    }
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
    this.#clearCommands();
    this.#paused = true;
    this.#syncTransport();
  }

  syncAircraft(
    planes: readonly Pick<
      Flight,
      'id' | 'model' | 'x' | 'z' | 'altitudeM' | 'speedMps' | 'enginesOut'
    >[],
  ): void {
    const ctx = this.#context;
    if (!ctx || !this.#playing || (!planes.length && !this.#engines.size)) return;
    const cfg = AIRCRAFT_AUDIO,
      listener = this.#listener;
    for (let i = 0; i < planes.length; i++) {
      const p = planes[i]!,
        spec = AIRFRAMES[p.model];
      const distance = Math.hypot(p.x - listener.x, p.altitudeM - listener.y, p.z - listener.z);
      const level =
        cfg.level * (1 - p.enginesOut / spec.engines) * Math.max(0, 1 - distance / cfg.rangeM);
      let voice = this.#engines.get(p.id);
      if (level <= 0) {
        if (voice) {
          this.#fadeStopVoice(voice, cfg.fadeS);
          this.#engines.delete(p.id);
        }
        continue;
      }
      const rate = ((spec.engines === 2 ? 1.09 : 0.93) * p.speedMps) / spec.speed;
      if (!voice) {
        const buffer = this.#extraBuffers.get(spec.engines === 2 ? 'twin' : 'radial');
        if (!buffer) continue;
        const started = this.#playSpatial(
          ctx,
          buffer,
          p.x,
          p.altitudeM,
          p.z,
          0,
          cfg.refM,
          0,
          rate,
          true,
          true,
        );
        if (!started) continue;
        voice = started;
        this.#engines.set(p.id, voice);
      }
      if (voice.panner) setPannerPosition(voice.panner, p.x, p.altitudeM, p.z);
      voice.filter?.frequency.setTargetAtTime(
        navalAbsorptionHz(distance),
        ctx.currentTime,
        AUDIO_MIX.cutoffTimeS,
      );
      voice.source.playbackRate.setTargetAtTime(rate, ctx.currentTime, cfg.fadeS);
      voice.gain.gain.setTargetAtTime(level, ctx.currentTime, cfg.fadeS);
    }
    for (const [id, voice] of this.#engines) {
      let i = 0;
      while (i < planes.length && planes[i]!.id !== id) i++;
      if (i === planes.length) {
        this.#engines.delete(id);
        this.#fadeStopVoice(voice, cfg.fadeS);
      }
    }
  }

  endSession(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#lastStressLevel = 'none';
    this.#stressNextCueTimeS = 0;
    this.#implosionPlayed = false;
    this.#lastSeabedImpactTimeS = -10;
    this.#navigation = null;
    this.#clearCommands();
    this.#pendingEffects.clear();
    this.#submarineEffects.clear();
    this.#submarineLoops.clear();
    this.#stressVoice = null;
    this.#tubeMoveVoices.clear();
    this.#submarineTubeVoices.clear();
    this.#tubeLastCueTime.clear();
    this.#navalLastCue.clear();
    this.#propulsionEmitters.clear();
    this.#engines.clear();
    this.#impactAudio.stopAll();
    this.#artilleryAudio.stopAll();
    this.#asdicAudio?.stopAll();
    for (const voice of this.#voices) {
      voice.source.stop();
      this.#releaseVoice(voice);
    }
    this.#fire.voice = null;
    this.#bubbles.voice = null;
    this.#fire.level = 0;
    this.#bubbles.level = 0;
    for (const clip of this.#torpedoLoads.values()) clip.request.abort();
    this.#torpedoLoads.clear();
    for (const clip of this.#impactLoads.values()) clip.request.abort();
    this.#impactLoads.clear();
    for (const clip of this.#extraLoads.values()) clip.request.abort();
    this.#extraLoads.clear();
    this.#syncTransport();
  }

  dispose(): void {
    if (this.#bag.disposed) return;
    this.#bag.dispose();
    this.endSession();
    this.#impactAudio.dispose();
    this.#artilleryAudio.dispose();
    this.#asdicAudio?.dispose();
    this.#asdicAudio = null;
    this.#outsideSfx?.disconnect();
    this.#outsideAmbience?.disconnect();
    this.#hullFilter?.disconnect();
    this.#sfxBus?.disconnect();
    this.#ambienceBus?.disconnect();
    this.#master?.disconnect();
    this.#limiter?.disconnect();
    void this.#context?.close().catch(() => {});
    this.#master = null;
    this.#sfxBus = null;
    this.#ambienceBus = null;
    this.#limiter = null;
    this.#outsideSfx = null;
    this.#outsideAmbience = null;
    this.#hullFilter = null;
    this.#context = null;
    for (const cue of this.#loads.keys()) this.#forgetClip(cue);
    this.#submarineBuffers.clear();
    this.#commandBuffers.clear();
    this.#extraBuffers.clear();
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
        this.#master.gain.value = this.#settings.muted ? 0 : this.#settings.volume;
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
        this.#sfxBus = context.createGain();
        this.#sfxBus.gain.value = this.#settings.sfxVolume;
        this.#sfxBus.connect(this.#master);

        this.#ambienceBus = context.createGain();
        this.#ambienceBus.gain.value = this.#settings.ambienceVolume;
        this.#ambienceBus.connect(this.#master);

        const cutoff = listenerCutoffHz(this.#listenerBlend);
        this.#outsideSfx = context.createBiquadFilter();
        this.#outsideSfx.type = 'lowpass';
        this.#outsideSfx.frequency.value = cutoff;
        this.#outsideSfx.connect(this.#sfxBus);

        this.#outsideAmbience = context.createBiquadFilter();
        this.#outsideAmbience.type = 'lowpass';
        this.#outsideAmbience.frequency.value = cutoff;
        this.#outsideAmbience.connect(this.#ambienceBus);

        this.#hullFilter = context.createBiquadFilter();
        this.#hullFilter.type = 'lowpass';
        this.#hullFilter.connect(this.#sfxBus);
        this.#hullCutoffHz = this.#hullFilter.frequency.value;
        this.#appliedBlend = this.#listenerBlend;
        this.#asdicAudio = new AsdicAudioController(context, this.#sfxBus);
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

  #applySettings(next: AudioSettings, persist: boolean): void {
    const prev = this.#settings;
    const changed =
      prev.volume !== next.volume ||
      prev.musicVolume !== next.musicVolume ||
      prev.sfxVolume !== next.sfxVolume ||
      prev.ambienceVolume !== next.ambienceVolume ||
      prev.muted !== next.muted;
    const wasEnabled = this.#enabled;
    if (changed) {
      this.#settings = next;
      if (!this.#enabled) this.#pendingEffects.clear();
      if (!this.#enabled || !next.sfxVolume) this.#clearCommands();
      if (this.#master) this.#master.gain.value = next.muted ? 0 : next.volume;
      if (this.#sfxBus) this.#sfxBus.gain.value = next.sfxVolume;
      if (this.#ambienceBus) this.#ambienceBus.gain.value = next.ambienceVolume;
    }
    if (persist) {
      try {
        this.#host.localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(this.#settings));
      } catch {
        // The current settings still apply when storage is blocked.
      }
    }
    if (changed && wasEnabled !== this.#enabled) this.#syncTransport();
  }

  #applyListenerFilter(): void {
    const sfxFilter = this.#outsideSfx;
    const ambFilter = this.#outsideAmbience;
    const context = this.#context;
    const blend = this.#listenerBlend;
    if ((!sfxFilter && !ambFilter) || !context) return;
    const settled = blend === 0 || blend === 1;
    if (
      Math.abs(blend - this.#appliedBlend) < AUDIO_MIX.blendEpsilon &&
      !(settled && blend !== this.#appliedBlend)
    )
      return;
    this.#appliedBlend = blend;
    const cutoff = listenerCutoffHz(blend);
    sfxFilter?.frequency.setTargetAtTime(cutoff, context.currentTime, AUDIO_MIX.cutoffTimeS);
    ambFilter?.frequency.setTargetAtTime(cutoff, context.currentTime, AUDIO_MIX.cutoffTimeS);
  }

  #targetNode(bus: AudioBus, muffled: boolean): AudioNode | null {
    if (bus === 'ambience') {
      return muffled && this.#outsideAmbience
        ? this.#outsideAmbience
        : (this.#ambienceBus ?? this.#master);
    }
    return muffled && this.#outsideSfx ? this.#outsideSfx : (this.#sfxBus ?? this.#master);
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
    this.#preloadExtraNavalAudio(this.#context);
    this.#preloadSubmarineAudio(this.#context);
    this.#impactAudio.preload(this.#context);
    this.#artilleryAudio.preload(this.#context, SHARED_AUDIO_PATHS);
    if (this.#sfxBus) this.#artilleryAudio.attach(this.#context, this.#sfxBus);
    this.#artilleryAudio.updatePerception(this.#perspective, this.#periscope, this.#listenerBlend);
    this.#asdicAudio?.preloadSlots(import.meta.env.BASE_URL);
    this.#syncSubmarineMix();
    this.#flushSubmarineEffects();
  }

  #preloadSubmarineAudio(context: AudioContext): void {
    if (this.#submarinePreloaded) return;
    this.#submarinePreloaded = true;
    for (const cue of Object.keys(commandVoiceFiles) as CommandVoice[]) {
      const file = commandVoiceFiles[cue];
      if (!file) continue;
      void this.#loadClip(context, file).then((buffer) => {
        this.#loads.delete(file);
        if (this.#context !== context) return;
        if (!buffer) {
          if (this.#pendingCommand === cue) this.#pendingCommand = null;
          return;
        }
        this.#commandBuffers.set(cue, buffer);
        if (this.#pendingCommand === cue) this.#speakPendingCommand();
      });
    }
    for (const cue of SUBMARINE_CUES) {
      const file = AUDIO_CUES[cue].file;
      void this.#loadClip(context, file).then((buffer) => {
        this.#loads.delete(file);
        if (this.#context !== context) return;
        if (buffer) {
          this.#submarineBuffers.set(cue, buffer);
          this.#impactAudio.registerBuffer(AUDIO_CUES[cue].file, buffer);
        } else this.#pendingEffects.delete(cue as SubmarineTransient);
        this.#syncSubmarineMix();
        this.#flushSubmarineEffects();
      });
    }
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
                if (this.#context === context) {
                  this.#torpedoBuffers.set(cue, decoded);
                  this.#impactAudio.registerBuffer(TORPEDO_AUDIO_CUES[cue].file, decoded);
                  this.#artilleryAudio.registerBuffer(TORPEDO_AUDIO_CUES[cue].file, decoded);
                }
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

  /** Preloads and decodes the recorded impact, destruction and gunfire clips once per AudioContext. */
  #preloadImpactAudio(context: AudioContext): void {
    const files: Readonly<Record<RecordedNavalClip, string>> = {
      ...NAVAL_IMPACT_AUDIO_CUES,
      ...NAVAL_DESTRUCTION_AUDIO_CLIPS,
      ...NAVAL_GUNFIRE_AUDIO_CUES,
    };
    const cues = Object.keys(files) as RecordedNavalClip[];
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i]!;
      if (this.#impactBuffers.has(cue) || this.#impactLoads.has(cue)) continue;
      const request = new XMLHttpRequest();
      const buffer = new Promise<AudioBuffer | null>((resolve) => {
        request.open('GET', `${import.meta.env.BASE_URL}assets/audio/${files[cue]}`);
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
                if (this.#context === context) {
                  this.#impactBuffers.set(cue, decoded);
                  this.#impactAudio.registerBuffer(files[cue], decoded);
                  this.#artilleryAudio.registerBuffer(files[cue], decoded);
                }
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

  /** Preloads optional recorded `.mp3` clips configured in `NAVAL_EXTRA_AUDIO_CUES`. */
  #preloadExtraNavalAudio(context: AudioContext): void {
    const cues = Object.keys(NAVAL_EXTRA_AUDIO_CUES) as NavalExtraAudioCue[];
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i]!;
      const file = NAVAL_EXTRA_AUDIO_CUES[cue];
      if (!file || this.#extraBuffers.has(cue) || this.#extraLoads.has(cue)) continue;
      const request = new XMLHttpRequest();
      const buffer = new Promise<AudioBuffer | null>((resolve) => {
        request.open('GET', `${import.meta.env.BASE_URL}assets/audio/${file}`);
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
                if (this.#context === context) this.#extraBuffers.set(cue, decoded);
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
      this.#extraLoads.set(cue, { request, buffer });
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

  #syncSubmarineMix(): void {
    const context = this.#context;
    const navigation = this.#navigation;
    const filter = this.#hullFilter;
    if (!this.#playing || !context || !navigation || !filter) return;
    const config = SUBMARINE_AUDIO;
    const mix = config.perspective[this.#periscope ? 'periscope' : this.#perspective];
    const immersion = this.#immersion;
    const wet = Math.max(this.#listenerBlend, immersion * mix.depthShare);
    const cutoff = mix.airHz * (mix.wetHz / mix.airHz) ** Math.max(this.#listenerBlend, immersion);
    const now = context.currentTime;
    if (Math.abs(cutoff - this.#hullCutoffHz) > this.#hullCutoffHz * AUDIO_MIX.blendEpsilon) {
      this.#hullCutoffHz = cutoff;
      filter.frequency.setTargetAtTime(cutoff, now, AUDIO_MIX.cutoffTimeS);
    }

    const engines = engineMix(
      this.#shaftRpm,
      this.#driveMode,
      this.#speedMps,
      immersion,
      navigation,
      this.#engineMix,
      this.#targetRpm,
    );

    this.#syncSubmarineLoop(context, 'surface', mix.surface * (1 - wet) * engines.flow);
    this.#syncSubmarineLoop(context, 'submerged', mix.water * wet * engines.flow);
    this.#syncSubmarineLoop(context, 'diesel', mix.hull * engines.diesel, engines.dieselRate);
    this.#syncSubmarineLoop(context, 'pulses', mix.hull * engines.pulses, engines.pulseRate);
    this.#syncSubmarineLoop(context, 'armature', mix.hull * engines.armature, engines.armatureRate);
    this.#syncSubmarineLoop(context, 'electric', mix.hull * engines.electric, engines.electricRate);
    this.#syncSubmarineLoop(
      context,
      'propeller',
      mix.propeller * engines.propeller,
      engines.propellerRate,
    );
    this.#syncSubmarineLoop(context, 'flood', mix.hull * this.#flood);
    this.#syncSubmarineLoop(context, 'blow', mix.hull * this.#blow);
  }

  #syncSubmarineLoop(context: AudioContext, cue: SubmarineLoop, amount: number, rate = 1): void {
    const config = SUBMARINE_AUDIO;
    const requested = amount * AUDIO_CUES[cue].level;
    const level = requested >= config.minGain ? requested : 0;
    const now = context.currentTime;
    const loop = this.#submarineLoops.get(cue);
    if (!loop) {
      const buffer = this.#submarineBuffers.get(cue);
      if (level && buffer) {
        const voice = this.#playVoice(context, cue, buffer, level, rate);
        if (voice) this.#submarineLoops.set(cue, { voice, level, rate, retireTime: Infinity });
      }
      return;
    }
    if (level === 0 && now >= loop.retireTime) {
      this.#submarineLoops.delete(cue);
      loop.voice.source.stop();
      this.#releaseVoice(loop.voice);
      return;
    }
    if (Math.abs(loop.level - level) >= config.minGain || (level === 0 && loop.level !== 0)) {
      loop.level = level;
      loop.retireTime = level === 0 ? now + config.retireAfterS : Infinity;
      loop.voice.gain.gain.setTargetAtTime(level, now, config.fadeTimeS);
    }
    if (Math.abs(loop.rate - rate) >= config.rateEpsilon) {
      loop.rate = rate;
      loop.voice.source.playbackRate.setTargetAtTime(rate, now, config.fadeTimeS);
    }
  }

  #cueRate(): number {
    return 1 + (2 * this.#nextVariation() - 1) * SUBMARINE_AUDIO.cueRateVariation;
  }

  #queueSubmarineEffect(cue: SubmarineTransient): void {
    if (!this.#enabled || this.#submarineEffects.has(cue)) return;
    if (
      !this.#submarinePreloaded ||
      this.#loads.has(AUDIO_CUES[cue].file) ||
      this.#submarineBuffers.has(cue)
    ) {
      this.#pendingEffects.add(cue);
    }
    this.#flushSubmarineEffects();
  }

  #cancelSubmarineEffect(cue: SubmarineTransient): void {
    this.#pendingEffects.delete(cue);
    const voice = this.#submarineEffects.get(cue);
    if (voice) this.#fadeStopVoice(voice, SUBMARINE_AUDIO.cueReleaseS);
  }

  #flushSubmarineEffects(): void {
    const context = this.#context;
    if (!this.#playing || !context || !this.#pendingEffects.size) return;
    const mix = SUBMARINE_AUDIO.perspective[this.#periscope ? 'periscope' : this.#perspective];
    for (const cue of this.#pendingEffects) {
      const buffer = this.#submarineBuffers.get(cue);
      if (!buffer) continue;
      this.#pendingEffects.delete(cue);
      const voice = this.#playVoice(
        context,
        cue,
        buffer,
        AUDIO_CUES[cue].level * mix.hull,
        this.#cueRate(),
        () => {
          this.#submarineEffects.delete(cue);
        },
        cue === 'hatch' ? SUBMARINE_AUDIO.hatchDelayS : 0,
      );
      if (voice) this.#submarineEffects.set(cue, voice);
    }
  }

  #playVoice(
    context: AudioContext,
    cue: AudioCue | 'speech',
    buffer: AudioBuffer,
    level: number,
    rate: number,
    onEnded?: () => void,
    delayS = 0,
  ): Voice | null {
    const target =
      cue === 'speech'
        ? this.#sfxBus
        : busForCue(cue) === 'sfx'
          ? this.#hullFilter
          : this.#targetNode('ambience', AUDIO_CUES[cue].muffled);
    if (!target) return null;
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
    source.loop = cue !== 'speech' && AUDIO_CUES[cue].loop;
    source.playbackRate.value = rate;
    const now = context.currentTime;
    gain.gain.setValueAtTime(cue === 'speech' ? level : 0, now);
    const timeConstant = source.loop ? SUBMARINE_AUDIO.fadeTimeS : AUDIO_MIX.fadeS / 5;
    gain.gain.setTargetAtTime(level, now, timeConstant);
    source.connect(gain);
    gain.connect(target);
    source.addEventListener('ended', voice.onEnded, { once: true });
    this.#voices.add(voice);
    source.start(now + delayS);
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
    bus: AudioBus = 'sfx',
  ): Voice | null {
    const target = this.#targetNode(bus, muffled);
    if (!target) return null;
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
    tail.connect(target);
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
    sound: 'fireLoop' | 'bubbleLoop',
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
      const buffer = this.#extraBuffers.get(sound);
      if (!buffer) return;
      amb.voice = this.#playSpatial(
        context,
        buffer,
        x,
        y,
        z,
        0,
        refDistanceM,
        0,
        1,
        true,
        muffled,
        undefined,
        undefined,
        'ambience',
      );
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

  #loadClip(context: AudioContext, file: string): Promise<AudioBuffer | null> {
    const existing = this.#loads.get(file);
    if (existing) return existing.buffer;
    const request = new XMLHttpRequest();
    const buffer = new Promise<AudioBuffer | null>((resolve) => {
      // A full response lets Workbox serve the bundled MP3 without a media range request.
      request.open('GET', `${import.meta.env.BASE_URL}assets/audio/${file}`);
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
    this.#loads.set(file, { request, buffer });
    return buffer;
  }

  #forgetClip(file: string): void {
    const clip = this.#loads.get(file);
    this.#loads.delete(file);
    clip?.request.abort();
  }
}

type RecordedNavalClip = NavalImpactAudioCue | NavalDestructionAudioClip | NavalGunfireAudioClip;

/** Paths already preloaded by GameAudio (pushed via `registerBuffer` to avoid duplicate XHRs). */
const SHARED_AUDIO_PATHS: ReadonlySet<string> = new Set([
  ...Object.values(NAVAL_IMPACT_AUDIO_CUES),
  ...Object.values(NAVAL_DESTRUCTION_AUDIO_CLIPS),
  ...Object.values(NAVAL_GUNFIRE_AUDIO_CUES),
  ...Object.values(TORPEDO_AUDIO_CUES).map((c) => c.file),
]);

function isImpactAudioCue(kind: NavalSound): kind is NavalImpactAudioCue {
  return kind in NAVAL_IMPACT_AUDIO_CUES;
}

const IMPACT_SOUND_PROFILES = {
  impactHullLight: 'shell-hull-light',
  impactHullHeavy: 'shell-hull-heavy',
  shellHit: 'shell-hull-heavy',
  impactDeck: 'shell-deck',
  shellHitSuperstructure: 'shell-deck',
  impactWater: 'shell-water',
  shellSplash: 'shell-water',
  impactNearMiss: 'near-miss-water',
  impactUnderwater: 'underwater-explosion',
} as const satisfies Partial<Record<NavalSound, ImpactProfileId>>;

type ImpactProfileSound = keyof typeof IMPACT_SOUND_PROFILES;

function isImpactProfileSound(kind: NavalSound): kind is ImpactProfileSound {
  return kind in IMPACT_SOUND_PROFILES;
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

export interface EngineMix {
  /** Loop levels in [0, 1] before the perspective mix. */
  diesel: number;
  electric: number;
  propeller: number;
  pulses: number;
  armature: number;
  pulseRate: number;
  armatureRate: number;
  dieselRate: number;
  electricRate: number;
  propellerRate: number;
  /** Gain on the water ambience for flow past the hull (1 at rest). */
  flow: number;
}

export function createEngineMix(): EngineMix {
  return {
    diesel: 0,
    electric: 0,
    propeller: 0,
    pulses: 0,
    armature: 0,
    pulseRate: 1,
    armatureRate: 1,
    dieselRate: 1,
    electricRate: 1,
    propellerRate: 1,
    flow: 1,
  };
}

/**
 * Engine, shaft and flow mix from the simulated shafts (pure). Each drive is audible only while
 * its shafts turn: zero at rest, ramping in over the first `engagedRpm` revolutions; level and
 * pitch follow revolutions as a share of that drive's maximum. Shaft wash needs water around the
 * screws (immersion); flow noise grows with speed through the water.
 */
export function engineMix(
  shaftRpm: number,
  mode: PropulsionMode,
  speedMps: number,
  immersion: number,
  navigation: SubmarineConfig,
  out: EngineMix = createEngineMix(),
  targetRpm = shaftRpm,
): EngineMix {
  const config = SUBMARINE_AUDIO;
  const rpm = Math.abs(shaftRpm);
  const engaged = rpm < config.runningRpm ? 0 : clamp(rpm / config.engagedRpm, 0, 1);
  const fraction = clamp(rpm / maxRpm(mode, navigation.propulsion), 0, 1);
  // A reversal unloads the current drive until the shaft crosses zero.
  const demand = Math.max(0, Math.sign(shaftRpm) * targetRpm);
  const load = clamp((demand - rpm) / config.loadSpanRpm, -1, 1);
  const effort = 1 + load * (load > 0 ? config.accelerationBoost : config.coastReduction);
  const level =
    engaged * (config.propulsionIdleShare + (1 - config.propulsionIdleShare) * fraction);
  const electricShare =
    config.electricNearSurfaceShare + (1 - config.electricNearSurfaceShare) * immersion;
  const wash = clamp(rpm / maxRpm('electric', navigation.propulsion), 0, 1);
  out.diesel = mode === 'diesel' ? level : 0;
  out.electric = mode === 'electric' ? level * electricShare : 0;
  out.propeller = engaged * wash * immersion;
  out.pulses = Math.min(1, out.diesel * effort);
  out.armature = Math.min(1, out.electric * effort);
  out.pulseRate = Math.max(config.minimumPulseRpm, rpm) / config.pulseReferenceRpm;
  out.dieselRate = playbackRate(config.dieselRate, fraction);
  out.electricRate = playbackRate(config.electricRate, fraction);
  out.armatureRate = playbackRate(config.armatureRate, fraction);
  out.propellerRate = playbackRate(config.propellerRate, wash);
  out.flow = 1 + config.flowNoiseGain * clamp(speedMps / navigation.maxSpeedSurfacedMps, 0, 1);
  return out;
}

function playbackRate([low, high]: readonly [number, number], fraction: number): number {
  return low + (high - low) * fraction;
}
