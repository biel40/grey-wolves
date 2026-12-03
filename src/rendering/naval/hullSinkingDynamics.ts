import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import {
  deriveStructuralMetrics,
  jointZ,
  type HullStructureLayout,
  type ShipStructureState,
  type StructuralMetrics,
} from '../../simulation/structuralDamage.ts';
import type { ShipDamageState } from '../../simulation/types.ts';
import { createRng } from '../proceduralTextures.ts';

/**
 * Sectional sinking and breakup presentation (pure TypeScript, allocation-free per frame).
 *
 * Instead of a canned sinking variant, every hull body (the whole ship, or its two halves once
 * the girder fails) is driven by the flooding of the sections it contains:
 * - Afloat, the hull settles, trims and lists from where the water sits (sim metrics).
 * - Once a body's flood water exceeds its reserve buoyancy it loses buoyancy and descends,
 *   pitching towards its heavy end (bow-first, stern-first, nearly level) or capsizing when its
 *   list passes the capsize angle.
 * - A broken half pivots about its own remaining buoyancy: its open (broken) end goes down,
 *   the far end rises, the halves drift apart and sink at their own speeds and attitudes.
 * Pose outputs are relative offsets in ship model space; views apply them to body nodes.
 */

export const HULL_DYNAMICS_TUNING = Object.freeze({
  maxStepS: 1 / 30,
  /** Waist freeboard: settling depth when reserve buoyancy is used up, m. */
  freeboardM: 2.5,
  /** Height of the tallest superstructure above the waterline used for "fully under", m. */
  topHeightM: 9,
  submergeMarginM: 1.5,
  /** Descent acceleration per unit of missing buoyancy, and terminal descent speed, m/s(^2). */
  descentAccel: 0.22,
  terminalDescentMps: 2.4,
  /** Extra descent pull while gameplay says the ship founders / has sunk. */
  founderPull: 0.35,
  /** Attitude spring natural frequency and damping. */
  attitudeOmega: 0.55,
  heaveOmega: 0.7,
  damping: 0.9,
  /** Afloat trim and list limits, degrees. */
  maxAfloatTrimDeg: 10,
  maxAfloatListDeg: 22,
  /** Plunge trim of a whole hull losing buoyancy (bow/stern first), degrees. */
  plungeTrimDeg: [28, 52] as readonly [number, number],
  /** Hinge angle each half takes at the moment of the break, and its plunge angle, degrees. */
  breakHingeDeg: 9,
  brokenPlungeDeg: [55, 78] as readonly [number, number],
  brokenRollDeg: [6, 22] as readonly [number, number],
  /** Capsize end roll, degrees. */
  capsizeRollDeg: [105, 150] as readonly [number, number],
  /** Separation of the halves along the hull, m, and its time constant, s. */
  separationM: [9, 17] as readonly [number, number],
  separationTauS: 6,
  /** Wrecks stop being simulated (and can be hidden) below this depth, m. */
  restDepthM: 70,
  /** Impulse of a side detonation: heave (m/s), roll and pitch rates (rad/s). */
  kickHeaveMps: 0.9,
  kickRollRadPerS: 0.16,
  kickPitchRadPerS: 0.05,
  /** Seconds between hull groans while a body is losing buoyancy. */
  creakIntervalS: [3.5, 8] as readonly [number, number],
});

interface Spring {
  x: number;
  v: number;
}

/** One rigid hull body (whole ship or one half). */
export interface HullBodyPose {
  /** Present (the fore body only exists after a break). */
  active: boolean;
  /** Sinkage below the afloat waterline, m (positive down). */
  sinkM: number;
  /** Positive = bow down, rad. */
  pitchRad: number;
  /** Positive = starboard down, rad. */
  rollRad: number;
  /** Pivot of pitch/roll along the hull, model Z, m. */
  pivotZ: number;
  /** Drift along the hull axis after a break, m. */
  zShift: number;
  /** Small yaw drift of a broken half, rad. */
  yawRad: number;
  /** Highest point of the body relative to the sea surface, m. */
  topM: number;
  submerged: boolean;
  /** Below `restDepthM`: frozen and safe to hide. */
  resting: boolean;
  /** Descent speed, m/s. */
  sinkRateMps: number;
}

interface BodyRuntime {
  first: number;
  last: number;
  zMin: number;
  zMax: number;
  sink: Spring;
  pitch: Spring;
  roll: Spring;
  descentMps: number;
  pose: HullBodyPose;
  plungeSign: number;
  plungeDeg: number;
  rollDriftDeg: number;
  separationM: number;
  pivot: number;
}

function createPose(): HullBodyPose {
  return {
    active: false,
    sinkM: 0,
    pitchRad: 0,
    rollRad: 0,
    pivotZ: 0,
    zShift: 0,
    yawRad: 0,
    topM: HULL_DYNAMICS_TUNING.topHeightM,
    submerged: false,
    resting: false,
    sinkRateMps: 0,
  };
}

function stepSpring(s: Spring, target: number, omega: number, zeta: number, h: number): void {
  const acc = omega * omega * (target - s.x) - 2 * zeta * omega * s.v;
  s.v += acc * h;
  s.x += s.v * h;
}

const lerp = (r: readonly [number, number], t: number): number => r[0] + (r[1] - r[0]) * t;
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export interface HullDynamicsInput {
  readonly structure: ShipStructureState;
  readonly damageState: ShipDamageState;
  /** Gameplay seconds left before the ship founders (undefined while not foundering). */
  readonly founderRemainingS: number | undefined;
  readonly founderS: number;
}

export class HullSinkingDynamics {
  readonly layout: HullStructureLayout;
  /** Whole hull before a break; the aft half after it. */
  readonly aft: HullBodyPose;
  /** Fore half after a break (inactive before). */
  readonly fore: HullBodyPose;
  #bodies: [BodyRuntime, BodyRuntime];
  #rng: () => number;
  #brokenJoint = -1;
  #breakTimeS = 0;
  #timeS = 0;
  #nextCreakS = Infinity;
  #creaks = 0;
  #plunges = 0;
  #breaks = 0;
  #capsizeSign = 1;
  #metricsOf: ShipStructureState | null = null;
  #metrics: StructuralMetrics | null = null;

  constructor(layout: HullStructureLayout, seed: number) {
    this.layout = layout;
    this.#rng = createRng(seed >>> 0);
    const n = layout.sections.length;
    this.#bodies = [this.#makeBody(0, n - 1), this.#makeBody(n, n - 1)];
    this.aft = this.#bodies[0].pose;
    this.fore = this.#bodies[1].pose;
    this.aft.active = true;
    this.#capsizeSign = this.#rng() < 0.5 ? -1 : 1;
  }

  get broken(): boolean {
    return this.#brokenJoint >= 0;
  }

  get brokenJoint(): number {
    return this.#brokenJoint;
  }

  /** Model-space Z of the break (0 before). */
  get breakZ(): number {
    return this.#brokenJoint >= 0 ? jointZ(this.layout, this.#brokenJoint) : 0;
  }

  get secondsSinceBreak(): number {
    return this.#brokenJoint >= 0 ? this.#timeS - this.#breakTimeS : 0;
  }

  /** Monotonic counters for audio cues. */
  get creakCount(): number {
    return this.#creaks;
  }
  get plungeCount(): number {
    return this.#plunges;
  }
  get breakCount(): number {
    return this.#breaks;
  }

  /** True once every active body is under water. */
  get allSubmerged(): boolean {
    return this.aft.submerged && (!this.fore.active || this.fore.submerged);
  }

  /** Largest descent rate of the active bodies, m/s. */
  get sinkRateMps(): number {
    return Math.max(this.aft.sinkRateMps, this.fore.active ? this.fore.sinkRateMps : 0);
  }

  /** Whether the body containing model Z `z` is the fore half. */
  isForeAt(z: number): boolean {
    return this.#brokenJoint >= 0 && z > this.breakZ;
  }

  reset(seed: number): void {
    this.#rng = createRng(seed >>> 0);
    const n = this.layout.sections.length;
    this.#bodies = [this.#makeBody(0, n - 1, this.aft), this.#makeBody(n, n - 1, this.fore)];
    this.aft.active = true;
    this.#brokenJoint = -1;
    this.#breakTimeS = 0;
    this.#nextCreakS = Infinity;
    this.#capsizeSign = this.#rng() < 0.5 ? -1 : 1;
  }

  /**
   * Hull reaction to a detonation against the side: the gas bubble heaves the hull up, rolls it
   * away from the struck side and pitches it about the hit; the springs then bring it back.
   */
  kick(localX: number, localZ: number, power: number): void {
    const p = clamp(power, 0.2, 2);
    const side = localX >= 0 ? 1 : -1;
    for (const body of this.#bodies) {
      if (!body.pose.active || body.pose.resting) continue;
      body.sink.v -= HULL_DYNAMICS_TUNING.kickHeaveMps * p;
      body.roll.v -= side * HULL_DYNAMICS_TUNING.kickRollRadPerS * p;
      body.pitch.v -=
        clamp(localZ / this.layout.halfLengthM, -1, 1) * HULL_DYNAMICS_TUNING.kickPitchRadPerS * p;
    }
  }

  update(input: HullDynamicsInput, dtS: number): void {
    if (!(dtS > 0)) return;
    if (this.#brokenJoint < 0 && input.structure.brokenJoint >= 0) {
      this.#split(input.structure.brokenJoint);
    }
    const steps = Math.max(1, Math.ceil(dtS / HULL_DYNAMICS_TUNING.maxStepS));
    const h = dtS / steps;
    for (let i = 0; i < steps; i++) this.#step(input, h);
  }

  #makeBody(first: number, last: number, pose: HullBodyPose = createPose()): BodyRuntime {
    const secs = this.layout.sections;
    pose.active = false;
    pose.sinkM = 0;
    pose.pitchRad = 0;
    pose.rollRad = 0;
    pose.pivotZ = 0;
    pose.zShift = 0;
    pose.yawRad = 0;
    pose.topM = HULL_DYNAMICS_TUNING.topHeightM;
    pose.submerged = false;
    pose.resting = false;
    pose.sinkRateMps = 0;
    return {
      first,
      last,
      zMin: secs[first]?.zMinM ?? 0,
      zMax: secs[last]?.zMaxM ?? 0,
      sink: { x: 0, v: 0 },
      pitch: { x: 0, v: 0 },
      roll: { x: 0, v: 0 },
      descentMps: 0,
      pose,
      plungeSign: 0,
      plungeDeg: lerp(HULL_DYNAMICS_TUNING.plungeTrimDeg, this.#rng()),
      rollDriftDeg: 0,
      separationM: 0,
      pivot: 0,
    };
  }

  /** The girder failed at joint `j`: the whole body splits into an aft and a fore half. */
  #split(j: number): void {
    const t = HULL_DYNAMICS_TUNING;
    const whole = this.#bodies[0];
    const n = this.layout.sections.length;
    const fore = this.#makeBody(j + 1, n - 1, this.fore);
    // Both halves inherit the whole hull's sinkage, attitude and motion.
    fore.sink.x = whole.sink.x;
    fore.sink.v = whole.sink.v;
    fore.pitch.x = whole.pitch.x;
    fore.pitch.v = whole.pitch.v;
    fore.roll.x = whole.roll.x;
    fore.roll.v = whole.roll.v;
    fore.descentMps = whole.descentMps;
    fore.pivot = whole.pivot;
    fore.pose.active = true;
    fore.pose.sinkM = whole.pose.sinkM;
    fore.pose.pitchRad = whole.pose.pitchRad;
    fore.pose.rollRad = whole.pose.rollRad;
    whole.last = j;
    whole.zMax = this.layout.sections[j]?.zMaxM ?? whole.zMax;
    // Open ends go down: the fore half sinks stern (its aft end) first, the aft half bow first.
    fore.plungeSign = -1;
    whole.plungeSign = 1;
    fore.plungeDeg = lerp(t.brokenPlungeDeg, this.#rng());
    whole.plungeDeg = lerp(t.brokenPlungeDeg, this.#rng());
    fore.rollDriftDeg = (this.#rng() < 0.5 ? -1 : 1) * lerp(t.brokenRollDeg, this.#rng());
    whole.rollDriftDeg = (this.#rng() < 0.5 ? -1 : 1) * lerp(t.brokenRollDeg, this.#rng());
    fore.separationM = lerp(t.separationM, this.#rng()) * 0.5;
    whole.separationM = -fore.separationM;
    // A violent kick of the hinge at the moment of failure.
    fore.pitch.v -= 0.12;
    whole.pitch.v += 0.12;
    this.#bodies = [whole, fore];
    this.#brokenJoint = j;
    this.#breakTimeS = this.#timeS;
    this.#breaks++;
    this.#creaks++;
    this.#nextCreakS = this.#timeS + 2;
  }

  #step(input: HullDynamicsInput, h: number): void {
    const t = HULL_DYNAMICS_TUNING;
    this.#timeS += h;
    const layout = this.layout;
    const s = input.structure;
    // Structures are immutable: derive metrics once per new state (no per-frame allocation).
    if (this.#metricsOf !== s || !this.#metrics) {
      this.#metrics = deriveStructuralMetrics(layout, s);
      this.#metricsOf = s;
    }
    const metrics = this.#metrics;
    const founderUrgency =
      input.damageState === 'sunk'
        ? 1
        : input.founderRemainingS !== undefined
          ? clamp(1 - input.founderRemainingS / Math.max(5, input.founderS), 0, 1)
          : 0;
    const broken = this.#brokenJoint >= 0;
    let anyLosing = false;

    for (let b = 0; b < 2; b++) {
      const body = this.#bodies[b]!;
      const pose = body.pose;
      if (!pose.active || pose.resting) continue;

      // Buoyancy budget of this body: its share of displacement vs. the water it carries.
      let share = 0;
      let water = 0;
      for (let i = body.first; i <= body.last; i++) {
        const lay = layout.sections[i];
        const sec = s.sections[i];
        if (!lay || !sec) continue;
        share += lay.buoyancyShare;
        water += sec.flooding * lay.buoyancyShare * layout.floodCapacityScale;
      }
      const reserve = Math.max(0.02, share * layout.reserveBuoyancy);
      const ratio = water / reserve;
      const losing = ratio >= 1 || (input.damageState !== 'intact' && founderUrgency >= 1);
      if (losing) anyLosing = true;

      // Heave: settle towards the deck edge, then descend once buoyancy is gone.
      let targetSink = t.freeboardM * 0.9 * clamp(ratio, 0, 1);
      if (losing || founderUrgency > 0) {
        const missing =
          Math.max(0, ratio - 1) + (losing ? 0.25 : 0) + founderUrgency * t.founderPull;
        body.descentMps = Math.min(
          t.terminalDescentMps,
          body.descentMps + t.descentAccel * missing * h,
        );
      } else {
        body.descentMps = Math.max(0, body.descentMps - 0.3 * h);
      }
      // Never rise back once the wreck is going down: the settle spring only follows the descent.
      if (body.descentMps > 0) targetSink = Math.max(targetSink, body.sink.x);
      stepSpring(body.sink, targetSink, t.heaveOmega, t.damping, h);
      body.sink.x += body.descentMps * h;
      pose.sinkRateMps = body.descentMps + Math.max(0, body.sink.v);

      // Attitude targets.
      const plunge = smooth(0, 1, (body.sink.x - t.freeboardM) / 12);
      let pitchTarget: number;
      let rollTarget: number;
      let pivot: number;
      if (!broken) {
        const trim = clamp(metrics.trimDeg, -t.maxAfloatTrimDeg, t.maxAfloatTrimDeg);
        const list = clamp(metrics.listDeg, -t.maxAfloatListDeg, t.maxAfloatListDeg);
        if (body.plungeSign === 0 && losing) {
          body.plungeSign =
            Math.abs(metrics.trimDeg) < 1.2 ? 0.15 * Math.sign(trim || 1) : Math.sign(trim);
        }
        const plungeTrim = body.plungeSign * body.plungeDeg;
        pitchTarget = (trim + (plungeTrim - trim) * plunge) * DEG_TO_RAD;
        const capsizing = metrics.lossCause === 'capsized' || Math.abs(metrics.listDeg) >= 30;
        const capsizeSign = metrics.listDeg !== 0 ? Math.sign(metrics.listDeg) : this.#capsizeSign;
        const capsizeEnd = capsizeSign * lerp(t.capsizeRollDeg, 0.5);
        rollTarget = capsizing
          ? (list +
              (capsizeEnd - list) * smooth(0, 1, (Math.abs(metrics.listDeg) - 20) / 25 + plunge)) *
            DEG_TO_RAD
          : list * (1 + 0.6 * plunge) * DEG_TO_RAD;
        pivot = -Math.sign(pitchTarget) * layout.halfLengthM * 0.25 * plunge;
      } else {
        // Each half pivots about its buoyant middle; its open end hangs and then leads the plunge.
        const sinceBreak = this.#timeS - this.#breakTimeS;
        const hinge = t.breakHingeDeg * smooth(0, 3, sinceBreak);
        const endFlood = clamp(ratio, 0, 1);
        const angle =
          hinge + (body.plungeDeg - hinge) * Math.max(plunge, smooth(0.6, 1.4, endFlood) * 0.55);
        pitchTarget = body.plungeSign * angle * DEG_TO_RAD;
        rollTarget =
          (clamp(metrics.listDeg, -t.maxAfloatListDeg, t.maxAfloatListDeg) * 0.5 +
            body.rollDriftDeg * smooth(0, 20, sinceBreak)) *
          DEG_TO_RAD;
        pivot = (body.zMin + body.zMax) * 0.5;
        pose.zShift = body.separationM * (1 - Math.exp(-sinceBreak / t.separationTauS));
        pose.yawRad = body.rollDriftDeg * 0.004 * smooth(0, 30, sinceBreak);
      }
      stepSpring(body.pitch, pitchTarget, t.attitudeOmega, t.damping, h);
      stepSpring(body.roll, rollTarget, t.attitudeOmega * 0.8, t.damping, h);

      pose.sinkM = body.sink.x;
      pose.pitchRad = body.pitch.x;
      pose.rollRad = body.roll.x;
      // The pivot glides to its new place so the split and plunge never snap the hull.
      body.pivot += (pivot - body.pivot) * Math.min(1, h / 1.5);
      pose.pivotZ = body.pivot;

      // Highest point: ends at deck/superstructure height, rotated about the pivot.
      const sp = Math.sin(pose.pitchRad);
      const cp = Math.cos(pose.pitchRad);
      const cr = Math.abs(Math.cos(pose.rollRad));
      const top = t.topHeightM * cp * cr;
      const endA = -(body.zMax - body.pivot) * sp;
      const endB = -(body.zMin - body.pivot) * sp;
      pose.topM = Math.max(endA, endB) + top - pose.sinkM;
      const wasSubmerged = pose.submerged;
      pose.submerged = pose.topM < -t.submergeMarginM;
      if (pose.submerged && !wasSubmerged) this.#plunges++;
      if (pose.sinkM > t.restDepthM) pose.resting = true;
    }

    if (anyLosing || broken) {
      if (this.#nextCreakS === Infinity) this.#nextCreakS = this.#timeS + 1;
      if (this.#timeS >= this.#nextCreakS && !this.allSubmerged) {
        this.#creaks++;
        this.#nextCreakS = this.#timeS + lerp(t.creakIntervalS, this.#rng());
      }
    }
  }
}
