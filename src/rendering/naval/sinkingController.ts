import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import type { ShipDamageState } from '../../simulation/types.ts';
import { createRng } from '../proceduralTextures.ts';
import {
  SINKING_VARIANTS,
  type Range,
  type ShipClassProfile,
  type SinkingVariant,
} from './shipProfiles.ts';

/**
 * Procedural sinking presentation (pure TypeScript, allocation-free per update).
 *
 * Gameplay owns damage (`ShipDamageState`, list, sinkage); this controller turns it into a
 * continuous, mass-conveying pose: AFLOAT → DAMAGED → UNSTABLE → SINKING → SUBMERGED. Phases
 * only move forward, so repeated impacts never reset sinking progress. Attitude and heave are
 * second-order springs chasing eased targets, integrated in fixed sub-steps so the result does
 * not depend on the frame rate. All variation comes from a seed.
 */

export const SINKING_PHASES = ['AFLOAT', 'DAMAGED', 'UNSTABLE', 'SINKING', 'SUBMERGED'] as const;
export type SinkingPhase = (typeof SINKING_PHASES)[number];

export interface SinkingInput {
  readonly damage: ShipDamageState;
  /** Gameplay list, degrees, positive = starboard down. */
  readonly listDeg: number;
  /** Gameplay flooding sinkage, metres. */
  readonly sinkM: number;
  /**
   * Gameplay seconds until the ship founders (`founderS - founderingS`) while it is mortally
   * damaged or sunk; undefined when there is no gameplay deadline (dev previews).
   */
  readonly founderRemainingS?: number | undefined;
}

/** Tunables shared by every profile (profile values scale per class). */
export const SINKING_TUNING = Object.freeze({
  /** Largest integration step, seconds. */
  maxStepS: 1 / 60,
  /** UNSTABLE: extra list and sinkage gained while stability is lost (fractions). */
  unstableListGain: 0.45,
  unstableSinkGain: 0.6,
  /** UNSTABLE: share of the variant's end trim taken before the hull goes under. */
  unstablePreTrim: 0.15,
  /** Peak residual roll oscillation while unstable, degrees. */
  wobbleDeg: 1.8,
  /** Share of sinkage driven by the final plunge curve. */
  plungeWeight: 0.45,
  /** End trim of a horizontal sinking, degrees. */
  horizontalTrimDeg: 3,
  /** Extra list a bow/stern-first sinking gains, fraction of the starting list. */
  trimmedListGain: 0.25,
  /** Pivot travels this fraction of the length aft (bow-first) or forward (stern-first). */
  pivotTravel: 0.2,
  /** The hull counts as submerged once its highest point is this far under, metres. */
  submergeMarginM: 2.5,
  /** Additional sinking speed if the springs lag behind the end pose, m/s. */
  overrunSinkMps: 0.6,
  /** Wreck terminal descent speed after full immersion, m/s. */
  wreckDescentMps: 1.6,
  /** SUBMERGED: share of the trim the wreck sheds while settling, and over how long. */
  wreckLevelOff: 0.4,
  wreckLevelOffS: 45,
  /** Smoothing of emitter intensities, seconds. */
  intensityTauS: 2.5,
  /** Lingering bubbles and foam over the wreck, seconds. */
  wreckBubblesTauS: 40,
  wreckFoamTauS: 35,
  /** Seconds between metal groans while the hull works (shortened near the plunge). */
  creakIntervalS: [4, 11] as Range,
  /** Each further hit while sinking speeds the flooding by this fraction (capped). */
  hitRateBoost: 0.18,
  /** With a gameplay deadline, aim to be fully under this long before the ship founders, s. */
  founderLeadS: 5,
  /** Bounds and smoothing of the pace that keeps the presentation on the gameplay deadline. */
  minPace: 0.5,
  maxPace: 4,
  paceTauS: 2,
  maxRateBoost: 1.6,
  /** Hit trim per impact at the hull end, degrees, and its bound. */
  hitTrimDeg: 2.2,
  maxHitTrimDeg: 6.5,
  /** Impulse of one explosion: roll (deg/s), heave (m/s upward) and pitch (deg/s). */
  impactRollKickDegPerS: 4.2,
  impactHeaveKickMps: 0.78,
  impactPitchKickDegPerS: 1.5,
});

/** Mutable spring channel. */
interface Spring {
  x: number;
  v: number;
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerpRange = (range: Range, t: number): number => range[0] + (range[1] - range[0]) * t;

/** FNV-1a hash, used to derive a stable seed from a ship id. */
export function hashSeed(text: string, salt = 0): number {
  let h = (0x811c9dc5 ^ salt) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Highest point of the hull above the mean water level, metres (negative = fully under).
 * Approximates the ship as a hull box up to deck height plus a midships superstructure
 * block up to the air draft, rotated about a pivot on the keel line.
 * Convention: pitch positive = bow down, roll positive = starboard down.
 */
export function highestPointAboveWaterM(
  hull: ShipClassProfile['hull'],
  pitchRad: number,
  rollRad: number,
  pivotZ: number,
  sinkM: number,
): number {
  const halfL = hull.lengthM / 2;
  const halfB = hull.beamM / 2;
  const sr = Math.sin(rollRad);
  const cr = Math.cos(rollRad);
  const sp = Math.sin(pitchRad);
  const cp = Math.cos(pitchRad);
  let best = -Infinity;
  // Hull box (keel to deck, full length) and superstructure block (deck to air draft, ±12%).
  for (let block = 0; block < 2; block++) {
    const yLow = block === 0 ? -hull.draughtM : hull.deckM;
    const yHigh = block === 0 ? hull.deckM : hull.airDraftM;
    const zSpan = block === 0 ? halfL : hull.lengthM * 0.12;
    for (let ix = -1; ix <= 1; ix += 2) {
      for (let iy = 0; iy < 2; iy++) {
        for (let iz = -1; iz <= 1; iz += 2) {
          const x = ix * halfB;
          const y = iy === 0 ? yLow : yHigh;
          const z = iz * zSpan;
          const yRolled = -x * sr + y * cr;
          const worldY = -sinkM + yRolled * cp - (z - pivotZ) * sp;
          if (worldY > best) best = worldY;
        }
      }
    }
  }
  return best;
}

/**
 * World offset of the model origin so that the keel-line pivot stays at its plan position:
 * `root = anchor + out` (with `out.y` added to `-sinkM`). Heading 0 = +Z, pitch + = bow down.
 */
export function pivotRootOffset(
  pitchRad: number,
  headingRad: number,
  pivotZ: number,
  out: { x: number; y: number; z: number },
): void {
  const cp = Math.cos(pitchRad);
  const lever = pivotZ * (1 - cp);
  out.x = Math.sin(headingRad) * lever;
  out.y = pivotZ * Math.sin(pitchRad);
  out.z = Math.cos(headingRad) * lever;
}

export class SinkingController {
  readonly profile: ShipClassProfile;
  readonly seed: number;
  readonly variant: SinkingVariant;

  #phase: SinkingPhase = 'AFLOAT';
  #phaseTimeS = 0;
  #progress = 0;
  #rateBoost = 1;
  #overrunS = 0;
  /** Presentation time multiplier that lands the plunge on the gameplay deadline. */
  #pace = 1;
  /** Paced seconds spent UNSTABLE. */
  #unstableClockS = 0;
  #timeS = 0;
  #rng: () => number;

  // Seeded per-ship variation.
  readonly #unstableS: number;
  readonly #durationS: number;
  readonly #endPitchRad: number;
  readonly #endRollRad: number;
  readonly #endPivotZ: number;
  readonly #wobblePhase: number;
  readonly #wobbleOmega: number;

  // Pose springs.
  readonly #sink: Spring = { x: 0, v: 0 };
  readonly #pitch: Spring = { x: 0, v: 0 };
  readonly #roll: Spring = { x: 0, v: 0 };
  #pivotZ = 0;

  // Targets and the pose captured when SINKING starts.
  #targetSink = 0;
  #targetPitch = 0;
  #targetRoll = 0;
  #targetPivot = 0;
  #startSink = 0;
  #startPitch = 0;
  #startRoll = 0;
  #endSink = 0;
  #rollSign = 1;
  #hitTrimRad = 0;

  // Presentation outputs.
  #immersion = 0;
  #speedFactor = 1;
  #smoke = 0;
  #fire = 0;
  #bubbles = 0;
  #foam = 0;
  #sinkRateMps = 0;
  #fatalTimeS = -1;
  #nextCreakS = Infinity;
  #creaks = 0;
  #plunges = 0;

  // Brief high-frequency structural whipping / shudder after a torpedo detonation.
  #shudderTimeS = 0;
  #shudderAmp = 0;
  #shudderSide = 1;
  #shudderEnd = 0;
  #vibrationY = 0;
  #vibrationRollRad = 0;
  #vibrationPitchRad = 0;

  constructor(profile: ShipClassProfile, seed: number, forcedVariant?: SinkingVariant) {
    this.profile = profile;
    this.seed = seed >>> 0;
    this.#rng = createRng(this.seed);
    const s = profile.sinking;
    this.variant = forcedVariant ?? pickVariant(s.variantWeights, this.#rng());
    this.#unstableS = lerpRange(s.unstableS, this.#rng());
    this.#durationS = lerpRange(s.durationS, this.#rng());
    const pitchDeg = lerpRange(s.maxPitchDeg, this.#rng());
    const rollDeg = lerpRange(s.maxRollDeg, this.#rng());
    const capsizeDeg = lerpRange(s.capsizeRollDeg, this.#rng());
    const trimSign = this.#rng() < 0.5 ? -1 : 1;
    this.#wobblePhase = this.#rng() * Math.PI * 2;
    this.#wobbleOmega = profile.inertia.attitudeOmega * (0.8 + this.#rng() * 0.3);
    this.#rollSign = this.#rng() < 0.5 ? -1 : 1;

    const travel = SINKING_TUNING.pivotTravel * profile.hull.lengthM;
    const flatTrim = trimSign * SINKING_TUNING.horizontalTrimDeg * DEG_TO_RAD;
    if (this.variant === 'bowFirst' || this.variant === 'sternFirst') {
      const bow = this.variant === 'bowFirst' ? 1 : -1;
      this.#endPitchRad = bow * pitchDeg * DEG_TO_RAD;
      this.#endRollRad = 0;
      this.#endPivotZ = -bow * travel;
    } else if (this.variant === 'horizontal') {
      this.#endPitchRad = flatTrim;
      this.#endRollRad = rollDeg * DEG_TO_RAD;
      this.#endPivotZ = 0;
    } else {
      this.#endPitchRad = flatTrim * 0.5;
      this.#endRollRad = capsizeDeg * DEG_TO_RAD;
      this.#endPivotZ = 0;
    }
  }

  get phase(): SinkingPhase {
    return this.#phase;
  }
  get phaseTimeS(): number {
    return this.#phaseTimeS;
  }
  /** Sinking progress in [0, 1] (0 until SINKING starts; never decreases). */
  get progress(): number {
    return this.#progress;
  }
  /** Sinkage at the pivot, metres (positive down). */
  get sinkM(): number {
    return this.#sink.x;
  }
  /** Trim, radians, positive = bow down. */
  get pitchRad(): number {
    return this.#pitch.x;
  }
  /** Heel, radians, positive = starboard down. */
  get rollRad(): number {
    return this.#roll.x;
  }
  /** Keel-line pivot of the trim, metres from midships (+ forward). */
  get pivotZ(): number {
    return this.#pivotZ;
  }
  /** Brief damped structural vertical shudder after an impact, metres (+ up). */
  get vibrationY(): number {
    return this.#vibrationY;
  }
  /** Brief damped structural roll shudder after an impact, radians. */
  get vibrationRollRad(): number {
    return this.#vibrationRollRad;
  }
  /** Brief damped structural pitch shudder after an impact, radians. */
  get vibrationPitchRad(): number {
    return this.#vibrationPitchRad;
  }
  /** How much of the hull is under water, [0, 1]. */
  get immersion(): number {
    return this.#immersion;
  }
  /** Share of wave-driven heave/pitch/roll still applied, [0, 1]. */
  get waveCoupling(): number {
    return this.#phase === 'SUBMERGED' ? 0 : clamp(1 - this.#immersion * 1.15, 0, 1);
  }
  /** Fraction of the ordered speed still carried (the hull loses way once mortally hit). */
  get speedFactor(): number {
    return this.#speedFactor;
  }
  /** Normalized emitter intensities in [0, 1]. */
  get smoke(): number {
    return this.#smoke;
  }
  get fire(): number {
    return this.#fire;
  }
  get bubbles(): number {
    return this.#bubbles;
  }
  get foam(): number {
    return this.#foam;
  }
  /** Rate the hull is going down, m/s (positive = sinking). */
  get sinkRateMps(): number {
    return this.#sinkRateMps;
  }
  /** Monotonic counters: metal groans and the final plunge (consumers diff them). */
  get creakCount(): number {
    return this.#creaks;
  }
  get plungeCount(): number {
    return this.#plunges;
  }
  /** Navigation lights: on while afloat, flickering while unstable, dead once going under. */
  get lightsOn(): boolean {
    if (this.#phase === 'AFLOAT' || this.#phase === 'DAMAGED') return true;
    if (this.#phase !== 'UNSTABLE') return false;
    const t = this.#phaseTimeS;
    return Math.sin(t * 23.0 + this.#wobblePhase) + Math.sin(t * 7.3) > -0.6 - t * 0.05;
  }

  /** Explosion against the hull: a shudder conveying mass; hurries flooding once sinking. */
  applyImpact(localX: number, localZ: number, strength = 1): void {
    const t = SINKING_TUNING;
    const k = strength * this.profile.inertia.impulseScale;
    const side = localX >= 0 ? 1 : -1;
    const endFactor = clamp(localZ / (this.profile.hull.lengthM / 2), -1, 1);
    this.#roll.v += side * t.impactRollKickDegPerS * DEG_TO_RAD * k;
    this.#sink.v -= t.impactHeaveKickMps * k;
    this.#pitch.v += endFactor * t.impactPitchKickDegPerS * DEG_TO_RAD * k;
    this.#hitTrimRad = clamp(
      this.#hitTrimRad + endFactor * t.hitTrimDeg * DEG_TO_RAD,
      -t.maxHitTrimDeg * DEG_TO_RAD,
      t.maxHitTrimDeg * DEG_TO_RAD,
    );
    // Excite damped structural hull whipping without resetting or jolting sinking progress.
    this.#shudderTimeS = 0;
    this.#shudderAmp = clamp(this.#shudderAmp * 0.45 + Math.max(0.2, strength), 0, 1.8);
    this.#shudderSide = side;
    this.#shudderEnd = endFactor;
    if (this.#phase === 'SINKING') {
      this.#rateBoost = Math.min(t.maxRateBoost, this.#rateBoost + t.hitRateBoost);
    }
  }

  /** Advances the presentation by `dtS` seconds of game time. Allocation-free. */
  update(input: SinkingInput, dtS: number): void {
    if (!(dtS > 0)) return;
    const maxStep = SINKING_TUNING.maxStepS;
    const steps = Math.max(1, Math.ceil(dtS / maxStep));
    const h = dtS / steps;
    const sinkBefore = this.#sink.x;
    for (let i = 0; i < steps; i++) this.#step(input, h);
    this.#sinkRateMps = (this.#sink.x - sinkBefore) / dtS;
    this.#updateOutputs(dtS);
  }

  #step(input: SinkingInput, h: number): void {
    this.#timeS += h;
    this.#phaseTimeS += h;
    this.#advancePhase(input);
    this.#updatePace(input, h);
    const paced = h * this.#pace;
    if (this.#phase === 'UNSTABLE') this.#unstableClockS += paced;
    if (this.#phase === 'SINKING') {
      if (this.#progress < 1) {
        this.#progress = Math.min(1, this.#progress + (this.#rateBoost * paced) / this.#durationS);
      } else {
        this.#overrunS += paced;
      }
    }
    this.#computeTargets(input);

    const inertia = this.profile.inertia;
    stepSpring(this.#sink, this.#targetSink, inertia.heaveOmega, inertia.damping, h);
    stepSpring(this.#pitch, this.#targetPitch, inertia.attitudeOmega, inertia.damping, h);
    stepSpring(this.#roll, this.#targetRoll, inertia.attitudeOmega, inertia.damping, h);
    this.#pivotZ += (this.#targetPivot - this.#pivotZ) * (1 - Math.exp(-h / 3));

    if (this.#shudderAmp > 0) {
      this.#shudderTimeS += h;
      const env = this.#shudderAmp * Math.exp(-this.#shudderTimeS / inertia.shudderTauS);
      if (env < 1e-4) {
        this.#shudderAmp = 0;
        this.#vibrationY = 0;
        this.#vibrationRollRad = 0;
        this.#vibrationPitchRad = 0;
      } else {
        const w = inertia.shudderFreqHz * Math.PI * 2;
        const ts = this.#shudderTimeS;
        const hull = this.profile.hull;
        // Brief initial shock lift transitions smoothly into a damped whipping oscillation.
        const amp = env * inertia.shudderAmpM;
        this.#vibrationY = amp * Math.sin(w * ts);
        this.#vibrationRollRad =
          (amp / Math.max(2, hull.beamM * 0.5)) *
          this.#shudderSide *
          0.45 *
          Math.sin(w * 1.18 * ts + 0.4);
        this.#vibrationPitchRad =
          (amp / Math.max(8, hull.lengthM * 0.5)) *
          this.#shudderEnd *
          0.55 *
          Math.sin(w * 0.86 * ts + 0.9);
      }
    }

    if (this.#fatalTimeS >= 0) {
      this.#speedFactor = Math.exp(-(this.#timeS - this.#fatalTimeS) / this.profile.inertia.coastS);
    }
    if (this.#timeS >= this.#nextCreakS) {
      this.#creaks++;
      const [lo, hi] = SINKING_TUNING.creakIntervalS;
      const urgency = 1 - 0.5 * this.#progress;
      this.#nextCreakS =
        this.#phase === 'UNSTABLE' || this.#phase === 'SINKING'
          ? this.#timeS + (lo + (hi - lo) * this.#rng()) * urgency
          : Infinity;
    }
  }

  #advancePhase(input: SinkingInput): void {
    const fatal = input.damage === 'heavilyDamaged' || input.damage === 'sunk';
    if (this.#phase === 'AFLOAT' && input.damage !== 'intact') {
      this.#enter('DAMAGED');
    }
    if ((this.#phase === 'AFLOAT' || this.#phase === 'DAMAGED') && fatal) {
      this.#enter('UNSTABLE');
      this.#unstableClockS = 0;
      this.#fatalTimeS = this.#timeS;
      if (input.listDeg !== 0) this.#rollSign = input.listDeg > 0 ? 1 : -1;
      this.#nextCreakS = this.#timeS + 1;
    }
    if (this.#phase === 'UNSTABLE' && this.#unstableClockS >= this.#unstableS) {
      this.#startSink = this.#targetSink;
      this.#startPitch = this.#targetPitch;
      this.#startRoll = this.#targetRoll;
      this.#endSink =
        highestPointAboveWaterM(
          this.profile.hull,
          this.#endPitchRad + this.#hitTrimRad * 0.5,
          this.#endRoll(),
          this.#endPivotZ,
          0,
        ) + SINKING_TUNING.submergeMarginM;
      this.#enter('SINKING');
    }
    if (this.#phase === 'SINKING' && this.#progress >= 1) {
      const top = highestPointAboveWaterM(
        this.profile.hull,
        this.#pitch.x,
        this.#roll.x,
        this.#pivotZ,
        this.#sink.x,
      );
      if (top < -0.5) {
        this.#enter('SUBMERGED');
        this.#plunges++;
        this.#startSink = this.#targetSink;
      }
    }
  }

  /**
   * With a gameplay deadline, speeds the presentation up or slows it down (within bounds and
   * smoothly) so the hull goes under just before the ship founders in gameplay. Hits that hurry
   * the flooding are already in the deadline, so the presentation's own boost is discounted.
   */
  #updatePace(input: SinkingInput, h: number): void {
    const t = SINKING_TUNING;
    const remaining = input.founderRemainingS;
    let target = 1;
    if (remaining !== undefined && (this.#phase === 'UNSTABLE' || this.#phase === 'SINKING')) {
      const planned =
        (this.#phase === 'UNSTABLE'
          ? Math.max(0, this.#unstableS - this.#unstableClockS) + this.#durationS
          : (1 - this.#progress) * this.#durationS) / this.#rateBoost;
      const left = remaining - t.founderLeadS;
      target = left <= 0.5 ? t.maxPace : clamp(planned / left, t.minPace, t.maxPace);
    }
    this.#pace += (target - this.#pace) * (1 - Math.exp(-h / t.paceTauS));
  }

  #enter(phase: SinkingPhase): void {
    this.#phase = phase;
    this.#phaseTimeS = 0;
  }

  /** End heel; valid once the SINKING start pose is captured. */
  #endRoll(): number {
    if (this.variant === 'bowFirst' || this.variant === 'sternFirst') {
      return this.#startRoll * (1 + SINKING_TUNING.trimmedListGain);
    }
    // Never right the hull while it floods: end at least a little past the list reached so far.
    const reached = Math.abs(this.#startRoll) * (1 + SINKING_TUNING.trimmedListGain);
    return this.#rollSign * Math.max(this.#endRollRad, reached);
  }

  #computeTargets(input: SinkingInput): void {
    const t = SINKING_TUNING;
    const listRad = clamp(input.listDeg, -45, 45) * DEG_TO_RAD;
    const baseSink = Math.max(0, input.sinkM);
    switch (this.#phase) {
      case 'AFLOAT':
        this.#targetSink = 0;
        this.#targetPitch = this.#hitTrimRad;
        this.#targetRoll = 0;
        this.#targetPivot = 0;
        break;
      case 'DAMAGED':
        this.#targetSink = baseSink;
        this.#targetPitch = this.#hitTrimRad;
        this.#targetRoll = listRad;
        this.#targetPivot = 0;
        break;
      case 'UNSTABLE': {
        const u = smoothstep(0, 1, this.#unstableClockS / this.#unstableS);
        const list = listRad !== 0 ? listRad : this.#rollSign * 4 * DEG_TO_RAD;
        const wobble =
          t.wobbleDeg *
          DEG_TO_RAD *
          u *
          Math.sin(this.#timeS * this.#wobbleOmega + this.#wobblePhase);
        this.#targetSink = baseSink * (1 + t.unstableSinkGain * u) + 0.4 * u;
        this.#targetPitch = this.#hitTrimRad + this.#endPitchRad * t.unstablePreTrim * u;
        this.#targetRoll = list * (1 + t.unstableListGain * u) + wobble;
        this.#targetPivot = this.#endPivotZ * 0.15 * u;
        break;
      }
      case 'SINKING': {
        const s = this.profile.sinking;
        const p = this.#progress;
        const k = this.variant === 'capsize' ? s.curveExponent + 0.4 : s.curveExponent;
        const sinkFrac =
          (1 - t.plungeWeight) * Math.pow(p, k) + t.plungeWeight * smoothstep(s.plungeAt, 1, p);
        let pitchFrac: number;
        let rollFrac: number;
        if (this.variant === 'bowFirst' || this.variant === 'sternFirst') {
          pitchFrac = 0.55 * smoothstep(0, s.plungeAt, p) + 0.45 * smoothstep(s.plungeAt, 1, p);
          rollFrac = p;
        } else if (this.variant === 'horizontal') {
          pitchFrac = smoothstep(0, 1, p);
          rollFrac = smoothstep(0, 0.8, p);
        } else {
          pitchFrac = smoothstep(0, 1, p);
          rollFrac = smoothstep(0.04, 0.6, p);
        }
        const endPitch = this.#endPitchRad + this.#hitTrimRad * 0.5;
        const wobble =
          t.wobbleDeg *
          DEG_TO_RAD *
          (1 - p) *
          Math.sin(this.#timeS * this.#wobbleOmega + this.#wobblePhase);
        this.#targetSink =
          this.#startSink +
          (this.#endSink - this.#startSink) * sinkFrac +
          this.#overrunS * t.overrunSinkMps;
        this.#targetPitch = this.#startPitch + (endPitch - this.#startPitch) * pitchFrac;
        this.#targetRoll =
          this.#startRoll + (this.#endRoll() - this.#startRoll) * rollFrac + wobble;
        this.#targetPivot = this.#endPivotZ * (0.15 + 0.85 * smoothstep(0, 0.7, p));
        break;
      }
      case 'SUBMERGED': {
        const rest = this.profile.sinking.restDepthM;
        const tau = rest / t.wreckDescentMps;
        const descent = rest * (1 - Math.exp(-this.#phaseTimeS / tau));
        const endPitch = this.#endPitchRad + this.#hitTrimRad * 0.5;
        this.#targetSink = this.#startSink + descent;
        this.#targetPitch =
          endPitch * (1 - t.wreckLevelOff * smoothstep(0, t.wreckLevelOffS, this.#phaseTimeS));
        this.#targetRoll = this.#endRoll();
        this.#targetPivot = this.#endPivotZ;
        break;
      }
    }
  }

  #updateOutputs(dtS: number): void {
    const t = SINKING_TUNING;
    const top = highestPointAboveWaterM(
      this.profile.hull,
      this.#pitch.x,
      this.#roll.x,
      this.#pivotZ,
      this.#sink.x,
    );
    this.#immersion = clamp(1 - top / this.profile.hull.airDraftM, 0, 1);

    const flood = clamp(this.#sinkRateMps / 1.2, 0, 1);
    let smoke = 0;
    let fire = 0;
    let bubbles = 0;
    let foam = 0;
    switch (this.#phase) {
      case 'DAMAGED':
        smoke = 0.45;
        fire = 0.3;
        foam = 0.12;
        break;
      case 'UNSTABLE':
        smoke = 0.9;
        fire = 1;
        bubbles = 0.12;
        foam = 0.3;
        break;
      case 'SINKING':
        smoke = 1;
        fire = 1;
        bubbles = 0.25 + 0.75 * flood;
        foam = 0.45 + 0.55 * flood;
        break;
      case 'SUBMERGED':
        bubbles = Math.exp(-this.#phaseTimeS / t.wreckBubblesTauS);
        foam = 0.8 * Math.exp(-this.#phaseTimeS / t.wreckFoamTauS);
        break;
      default:
        break;
    }
    const a = 1 - Math.exp(-dtS / t.intensityTauS);
    this.#smoke += (smoke - this.#smoke) * a;
    this.#fire += (fire - this.#fire) * a;
    // Bubbles and foam react quickly to the hull going down, then linger.
    this.#bubbles += (bubbles - this.#bubbles) * (bubbles > this.#bubbles ? 4 * a : a);
    this.#foam += (foam - this.#foam) * (foam > this.#foam ? 2 * a : a);
  }
}

function stepSpring(s: Spring, target: number, omega: number, zeta: number, h: number): void {
  const acc = omega * omega * (target - s.x) - 2 * zeta * omega * s.v;
  s.v += acc * h;
  s.x += s.v * h;
}

function pickVariant(weights: Readonly<Record<SinkingVariant, number>>, r: number): SinkingVariant {
  let total = 0;
  for (const variant of SINKING_VARIANTS) total += Math.max(0, weights[variant]);
  let pick = r * total;
  for (const variant of SINKING_VARIANTS) {
    pick -= Math.max(0, weights[variant]);
    if (pick < 0) return variant;
  }
  return 'bowFirst';
}
