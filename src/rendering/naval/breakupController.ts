import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import { createRng } from '../proceduralTextures.ts';
import {
  MERCHANT_BREAK_Z,
  MERCHANT_HATCH_Z,
  MERCHANT_LIFEBOAT_POSITIONS,
} from '../ships/merchantGeometry.ts';
import type { Range, SinkingVariant } from './shipProfiles.ts';
import type { SinkingPhase } from './sinkingController.ts';

/**
 * Pure TypeScript structural breakup presentation controller (no Babylon, allocation-free).
 *
 * Reads `SinkingController` pose/progress and torpedo impacts, then drives realistic WWII
 * merchantman structural failure:
 * - Cargo hatch covers blast open on nearby torpedo hits or wash off as decks flood.
 * - Rigging snaps, funnel shears off and topples, masts buckle and crash down.
 * - Lifeboats tear free from davits to drop and float away.
 * - Hull girder cracks open along a forward or aft midships bulkhead, hinges under hogging /
 *   sagging load, snaps in two with buoyancy rebound on the surviving half, and plunges as
 *   two separate wreck halves.
 */

export type BreakState = 'intact' | 'cracking' | 'broken';
export type BreakSeam = 'none' | 'fore' | 'aft';

export type BreakupEventKind =
  'crack' | 'snap' | 'funnelFall' | 'mastFall' | 'hatchBlast' | 'lifeboatDrop' | 'boilerSteam';

export interface BreakupEvent {
  kind: BreakupEventKind;
  localX: number;
  localY: number;
  localZ: number;
  intensity: number;
  /** Optional part index (0..3 for hatches or lifeboats, 0=fore/1=main for masts). */
  index: number;
}

export interface PartTransform {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  detached: boolean;
  visible: boolean;
}

export interface BreakupInput {
  readonly phase: SinkingPhase;
  readonly progress: number;
  readonly sinkM: number;
  readonly pitchRad: number;
  readonly rollRad: number;
  readonly sinkRateMps: number;
  readonly variant: SinkingVariant;
  readonly immersion: number;
  /**
   * When false, cosmetic hull splitting is suppressed (gameplay structural dynamics owns
   * catastrophic two-body breakup so non-catastrophic sinkings keep an intact keel).
   */
  readonly allowHullBreak?: boolean;
}

/** Configurable structural breakup thresholds and dynamics (provisional, artistic). */
export const BREAKUP_CONFIG = Object.freeze({
  maxStepS: 1 / 60,
  /** Probability the hull girder breaks completely in two per sinking variant. */
  breakChance: Object.freeze<Record<SinkingVariant, number>>({
    bowFirst: 1.0,
    sternFirst: 1.0,
    horizontal: 0.9,
    capsize: 0.55,
  }),
  /** Sinking progress where structural hull cracking / hinging begins. */
  crackProgressRange: [0.18, 0.3] as Range,
  /** Sinking progress where the keel girder snaps completely into two halves. */
  snapProgressRange: [0.38, 0.54] as Range,
  /** Hinge pitch reached before the keel finally snaps, degrees. */
  maxHingePitchDeg: [13, 19] as Range,
  /** Additional pitch gained by the detached flooded half during its plunge, degrees. */
  brokenExtraPitchDeg: [28, 44] as Range,
  /** Independent roll drift of the detached half, degrees. */
  brokenRollDeg: [10, 24] as Range,
  /** Longitudinal drift separation between the two halves, metres. */
  separationZRange: [13, 22] as Range,
  /** Extra plunge depth gained by the rapidly flooding broken half, metres. */
  separationSinkM: [10, 18] as Range,
  /** Momentary buoyancy pitch/heave rebound of the surviving midships section after snap. */
  reboundPitchDeg: 6.5,
  reboundLiftM: 1.5,
  /** Sinking progress (or heel degrees) at which the tall funnel shears off its base. */
  funnelProgressRange: [0.22, 0.42] as Range,
  funnelListDeg: 22,
  /** Sinking progress at which foremast and mainmast buckle and topple. */
  mastProgressRange: [0.14, 0.48] as Range,
  /** Longitudinal blast radius (m) within which a torpedo hit blows a cargo hatch off. */
  hatchBlastRadiusM: 22.0,
  /** List angle range (deg) and sinking progress where lifeboats break free from davits. */
  lifeboatRollDeg: [13, 25] as Range,
  lifeboatProgressRange: [0.14, 0.55] as Range,
  /** Sinkage (m) or immersion where cold Atlantic seawater hits engine boilers. */
  boilerSteamSinkM: 5.8,
  boilerSteamImmersion: 0.46,
});

export type BreakupConfig = typeof BREAKUP_CONFIG;

const MAX_QUEUED_EVENTS = 24;

interface SpringChannel {
  x: number;
  v: number;
}

interface MastRuntime {
  triggered: boolean;
  settled: boolean;
  angle: number;
  vel: number;
  targetAngle: number;
  yawDir: number;
  collapseAt: number;
}

interface FunnelRuntime {
  state: 'intact' | 'tilting' | 'falling';
  tilt: number;
  tiltVel: number;
  fallX: number;
  fallY: number;
  vx: number;
  vy: number;
  dir: number;
  collapseAt: number;
}

function createTransform(): PartTransform {
  return { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, detached: false, visible: true };
}

function resetTransform(t: PartTransform): void {
  t.x = t.y = t.z = t.rx = t.ry = t.rz = 0;
  t.detached = false;
  t.visible = true;
}

function lerpRange(range: Range, t: number): number {
  return range[0] + (range[1] - range[0]) * t;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / Math.max(1e-6, b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function stepSpring(
  s: SpringChannel,
  target: number,
  omega: number,
  zeta: number,
  h: number,
): void {
  const acc = omega * omega * (target - s.x) - 2 * zeta * omega * s.v;
  s.v += acc * h;
  s.x += s.v * h;
}

export class BreakupController {
  readonly #cfg: BreakupConfig;
  readonly #bowPose = createTransform();
  readonly #sternPose = createTransform();
  readonly #midshipsPose = createTransform();
  readonly #funnelPose = createTransform();
  readonly #foremastPose = createTransform();
  readonly #mainmastPose = createTransform();
  readonly #hatchPoses: readonly PartTransform[] = [
    createTransform(),
    createTransform(),
    createTransform(),
    createTransform(),
  ];
  readonly #lifeboatPoses: readonly PartTransform[] = [
    createTransform(),
    createTransform(),
    createTransform(),
    createTransform(),
  ];

  // Pre-allocated event ring to stay allocation-free per frame.
  readonly #events: BreakupEvent[] = Array.from({ length: MAX_QUEUED_EVENTS }, () => ({
    kind: 'crack' as BreakupEventKind,
    localX: 0,
    localY: 0,
    localZ: 0,
    intensity: 0,
    index: -1,
  }));
  #eventCount = 0;

  // Hull fracture springs.
  readonly #halfPitch: SpringChannel = { x: 0, v: 0 };
  readonly #halfRoll: SpringChannel = { x: 0, v: 0 };
  readonly #halfSepZ: SpringChannel = { x: 0, v: 0 };
  readonly #halfSinkY: SpringChannel = { x: 0, v: 0 };
  readonly #midPitch: SpringChannel = { x: 0, v: 0 };
  readonly #midLiftY: SpringChannel = { x: 0, v: 0 };

  // Seeded structural parameters.
  #variant: SinkingVariant = 'bowFirst';
  #willBreak = true;
  #preferredSeam: BreakSeam = 'fore';
  #breakSeam: BreakSeam = 'none';
  #breakState: BreakState = 'intact';
  #crackAt = 0.22;
  #snapAt = 0.44;
  #maxHingeRad = 16 * DEG_TO_RAD;
  #extraPitchRad = 34 * DEG_TO_RAD;
  #brokenRollRad = 16 * DEG_TO_RAD;
  #separationZ = 17;
  #separationSinkM = 13;
  #rollSign = 1;
  #brokenAgeS = 0;
  #riggingIntact = true;
  #boilerSteamFired = false;

  // Impact history bias.
  #impactCount = 0;
  #impactZSum = 0;
  #impactSideBias = 0;

  // Component runtimes.
  readonly #funnel: FunnelRuntime = {
    state: 'intact',
    tilt: 0,
    tiltVel: 0,
    fallX: 0,
    fallY: 0,
    vx: 0,
    vy: 0,
    dir: 1,
    collapseAt: 0.3,
  };
  readonly #foremast: MastRuntime = {
    triggered: false,
    settled: false,
    angle: 0,
    vel: 0,
    targetAngle: 1.55,
    yawDir: 1,
    collapseAt: 0.25,
  };
  readonly #mainmast: MastRuntime = {
    triggered: false,
    settled: false,
    angle: 0,
    vel: 0,
    targetAngle: 1.55,
    yawDir: -1,
    collapseAt: 0.38,
  };
  readonly #lifeboatAt = new Float32Array(4);
  readonly #lifeboatRoll = new Float32Array(4);

  constructor(seed: number, variant: SinkingVariant, config: BreakupConfig = BREAKUP_CONFIG) {
    this.#cfg = config;
    this.reset(seed, variant);
  }

  get breakSeam(): BreakSeam {
    return this.#breakSeam;
  }

  get breakState(): BreakState {
    return this.#breakState;
  }

  /** Normalized structural breakup progress in [0, 1]. */
  get fractureProgress(): number {
    if (this.#breakState === 'intact') return 0;
    if (this.#breakState === 'cracking') {
      return clamp(Math.abs(this.#halfPitch.x) / Math.max(0.05, this.#maxHingeRad), 0, 1) * 0.5;
    }
    return 0.5 + 0.5 * (1 - Math.exp(-this.#brokenAgeS / 12));
  }

  get riggingIntact(): boolean {
    return this.#riggingIntact;
  }

  get showForeFracture(): boolean {
    return this.#breakState !== 'intact' && this.#breakSeam === 'fore';
  }

  get showAftFracture(): boolean {
    return this.#breakState !== 'intact' && this.#breakSeam === 'aft';
  }

  get bowPose(): Readonly<PartTransform> {
    return this.#bowPose;
  }
  get sternPose(): Readonly<PartTransform> {
    return this.#sternPose;
  }
  get midshipsPose(): Readonly<PartTransform> {
    return this.#midshipsPose;
  }
  get funnelPose(): Readonly<PartTransform> {
    return this.#funnelPose;
  }
  get foremastPose(): Readonly<PartTransform> {
    return this.#foremastPose;
  }
  get mainmastPose(): Readonly<PartTransform> {
    return this.#mainmastPose;
  }
  get hatchPoses(): readonly Readonly<PartTransform>[] {
    return this.#hatchPoses;
  }
  get lifeboatPoses(): readonly Readonly<PartTransform>[] {
    return this.#lifeboatPoses;
  }

  reset(seed: number, variant: SinkingVariant): void {
    const rng = createRng((seed ^ 0x51a7b3) >>> 0);
    const c = this.#cfg;
    this.#variant = variant;
    this.#willBreak = rng() <= c.breakChance[variant];
    this.#preferredSeam =
      variant === 'bowFirst'
        ? 'fore'
        : variant === 'sternFirst'
          ? 'aft'
          : rng() < 0.5
            ? 'fore'
            : 'aft';
    this.#breakSeam = 'none';
    this.#breakState = 'intact';
    this.#crackAt = lerpRange(c.crackProgressRange, rng());
    this.#snapAt = Math.max(this.#crackAt + 0.14, lerpRange(c.snapProgressRange, rng()));
    this.#maxHingeRad = lerpRange(c.maxHingePitchDeg, rng()) * DEG_TO_RAD;
    this.#extraPitchRad = lerpRange(c.brokenExtraPitchDeg, rng()) * DEG_TO_RAD;
    this.#brokenRollRad = lerpRange(c.brokenRollDeg, rng()) * DEG_TO_RAD;
    this.#separationZ = lerpRange(c.separationZRange, rng());
    this.#separationSinkM = lerpRange(c.separationSinkM, rng());
    this.#rollSign = rng() < 0.5 ? 1 : -1;
    this.#brokenAgeS = 0;
    this.#riggingIntact = true;
    this.#boilerSteamFired = false;
    this.#impactCount = 0;
    this.#impactZSum = 0;
    this.#impactSideBias = 0;
    this.#eventCount = 0;

    for (const s of [
      this.#halfPitch,
      this.#halfRoll,
      this.#halfSepZ,
      this.#halfSinkY,
      this.#midPitch,
      this.#midLiftY,
    ]) {
      s.x = 0;
      s.v = 0;
    }

    resetTransform(this.#bowPose);
    resetTransform(this.#sternPose);
    resetTransform(this.#midshipsPose);
    resetTransform(this.#funnelPose);
    resetTransform(this.#foremastPose);
    resetTransform(this.#mainmastPose);
    for (const h of this.#hatchPoses) resetTransform(h);
    for (const b of this.#lifeboatPoses) resetTransform(b);

    this.#funnel.state = 'intact';
    this.#funnel.tilt = 0;
    this.#funnel.tiltVel = 0;
    this.#funnel.fallX = 0;
    this.#funnel.fallY = 0;
    this.#funnel.vx = 0;
    this.#funnel.vy = 0;
    this.#funnel.dir = this.#rollSign;
    this.#funnel.collapseAt = lerpRange(c.funnelProgressRange, rng());

    for (const [mast, defaultSign] of [
      [this.#foremast, 1],
      [this.#mainmast, -1],
    ] as const) {
      mast.triggered = false;
      mast.settled = false;
      mast.angle = 0;
      mast.vel = 0;
      mast.targetAngle = (84 + rng() * 18) * DEG_TO_RAD;
      mast.yawDir = (rng() < 0.7 ? this.#rollSign : -this.#rollSign) * defaultSign;
      mast.collapseAt = lerpRange(c.mastProgressRange, rng());
    }

    for (let i = 0; i < 4; i++) {
      this.#lifeboatAt[i] = lerpRange(c.lifeboatProgressRange, rng());
      this.#lifeboatRoll[i] = lerpRange(c.lifeboatRollDeg, rng()) * DEG_TO_RAD;
    }
  }

  /** Records a torpedo impact against the hull: blasts nearby hatches and stresses nearby masts/seams. */
  recordImpact(localX: number, localZ: number, strength = 1): void {
    this.#impactCount++;
    this.#impactZSum += localZ;
    this.#impactSideBias += localX >= 0 ? 1 : -1;
    this.#rollSign = this.#impactSideBias >= 0 ? 1 : -1;

    // Blast open any cargo hatch cover within the blast shock radius.
    for (let i = 0; i < MERCHANT_HATCH_Z.length; i++) {
      const hz = MERCHANT_HATCH_Z[i]!;
      const hatch = this.#hatchPoses[i]!;
      if (!hatch.detached && Math.abs(localZ - hz) <= this.#cfg.hatchBlastRadiusM) {
        hatch.detached = true;
        this.#emit('hatchBlast', localX * 0.2, 6.2, hz, clamp(strength, 0.5, 1.5), i);
      }
    }

    // Hits right next to a mast weaken it so it collapses sooner when flooding starts.
    if (localZ > 12) this.#foremast.collapseAt = Math.min(this.#foremast.collapseAt, 0.08);
    if (localZ < -12) this.#mainmast.collapseAt = Math.min(this.#mainmast.collapseAt, 0.08);

    // Extra hits while the hull is already cracking immediately push it closer to snapping.
    if (this.#breakState === 'cracking') {
      this.#snapAt = Math.max(0.05, this.#snapAt - 0.14 * strength);
    }
    // Multiple fatal hits almost guarantee structural hull fracture.
    if (this.#impactCount >= 2) this.#willBreak = true;
  }

  /** Advances structural breakup dynamics by `dtS` seconds. Allocation-free. */
  update(input: BreakupInput, dtS: number): void {
    if (!(dtS > 0)) return;
    if (input.phase === 'AFLOAT' || input.phase === 'DAMAGED') return;

    const maxStep = this.#cfg.maxStepS;
    const steps = Math.max(1, Math.ceil(dtS / maxStep));
    const h = dtS / steps;
    for (let i = 0; i < steps; i++) this.#step(input, h);
  }

  /** Hands queued breakup events to `sink` and clears the buffer. */
  drainEvents(sink: (event: Readonly<BreakupEvent>) => void): void {
    for (let i = 0; i < this.#eventCount; i++) {
      sink(this.#events[i]!);
    }
    this.#eventCount = 0;
  }

  #step(input: BreakupInput, h: number): void {
    const sinking = input.phase === 'SINKING' || input.phase === 'SUBMERGED';
    const progress = input.phase === 'SUBMERGED' ? 1 : input.progress;
    const absRoll = Math.abs(input.rollRad);
    if (absRoll > 0.08) {
      this.#rollSign = input.rollRad >= 0 ? 1 : -1;
    }

    // 1. Hull girder fracture (intact -> cracking -> broken).
    if (sinking && this.#willBreak && input.allowHullBreak !== false) {
      if (this.#breakState === 'intact' && progress >= this.#crackAt) {
        this.#breakSeam = this.#chooseBreakSeam();
        this.#breakState = 'cracking';
        this.#riggingIntact = false;
        const bz = this.#breakSeam === 'fore' ? MERCHANT_BREAK_Z.fore : MERCHANT_BREAK_Z.aft;
        this.#emit('crack', 0, 3.6, bz, 1, -1);
      }
      if (this.#breakState === 'cracking' && progress >= this.#snapAt) {
        this.#breakState = 'broken';
        this.#brokenAgeS = 0;
        const bz = this.#breakSeam === 'fore' ? MERCHANT_BREAK_Z.fore : MERCHANT_BREAK_Z.aft;
        this.#emit('snap', 0, 1.5, bz, 1.25, -1);
      }
    }

    // Integrate broken/cracking half springs + surviving midships buoyancy rebound.
    if (this.#breakState !== 'intact') {
      const dir = this.#breakSeam === 'fore' ? 1 : -1;
      let targetPitch = 0;
      let targetRoll = 0;
      let targetSepZ = 0;
      let targetSinkY = 0;
      let targetMidPitch = 0;
      let targetMidLift = 0;

      if (this.#breakState === 'cracking') {
        const crackT = smoothstep(this.#crackAt, this.#snapAt, progress);
        targetPitch = dir * this.#maxHingeRad * crackT;
        targetRoll = this.#rollSign * 0.08 * crackT;
      } else {
        this.#brokenAgeS += h;
        const sepT = 1 - Math.exp(-this.#brokenAgeS / 12);
        const dropT = 1 - Math.exp(-this.#brokenAgeS / 10);
        targetPitch = dir * (this.#maxHingeRad + this.#extraPitchRad * sepT);
        targetRoll = this.#rollSign * this.#brokenRollRad * sepT;
        targetSepZ = dir * this.#separationZ * sepT;
        targetSinkY = -this.#separationSinkM * dropT * dropT;

        // Momentary buoyancy rebound on the surviving half when freed from the flooded end.
        const reboundEnv =
          Math.exp(-this.#brokenAgeS / 9.5) * (1 - Math.exp(-this.#brokenAgeS / 2.4));
        targetMidPitch = -dir * this.#cfg.reboundPitchDeg * DEG_TO_RAD * reboundEnv;
        targetMidLift = this.#cfg.reboundLiftM * reboundEnv;
      }

      stepSpring(this.#halfPitch, targetPitch, 0.8, 0.85, h);
      stepSpring(this.#halfRoll, targetRoll, 0.7, 0.85, h);
      stepSpring(this.#halfSepZ, targetSepZ, 0.65, 0.9, h);
      stepSpring(this.#halfSinkY, targetSinkY, 0.7, 0.9, h);
      stepSpring(this.#midPitch, targetMidPitch, 0.9, 0.8, h);
      stepSpring(this.#midLiftY, targetMidLift, 0.9, 0.8, h);

      const brokenPose = this.#breakSeam === 'fore' ? this.#bowPose : this.#sternPose;
      brokenPose.x = 0;
      brokenPose.y = this.#halfSinkY.x;
      brokenPose.z = this.#halfSepZ.x;
      brokenPose.rx = this.#halfPitch.x;
      brokenPose.ry = this.#rollSign * 0.09 * smoothstep(0, 12, this.#brokenAgeS);
      brokenPose.rz = -this.#halfRoll.x;
      brokenPose.detached = this.#breakState === 'broken';

      this.#midshipsPose.y = this.#midLiftY.x;
      this.#midshipsPose.rx = this.#midPitch.x;
    }

    // 2. Funnel collapse (tilts under gravity, then shears off the fidley into the sea).
    const f = this.#funnel;
    if (
      f.state === 'intact' &&
      ((sinking && progress >= f.collapseAt) ||
        absRoll >= this.#cfg.funnelListDeg * DEG_TO_RAD ||
        this.#breakState !== 'intact')
    ) {
      f.state = 'tilting';
      f.dir = this.#rollSign;
      f.tiltVel = 0.08;
      this.#riggingIntact = false;
      this.#emit('funnelFall', 0, 12.2, -5.2, 1, -1);
    }
    if (f.state === 'tilting') {
      const alpha = 0.28 + 1.35 * Math.sin(Math.min(Math.PI * 0.5, f.tilt + 0.12));
      f.tiltVel += alpha * h;
      f.tilt += f.tiltVel * h;
      // Babylon +rz lifts starboard, so listing starboard down = negative rz.
      this.#funnelPose.rz = -f.dir * f.tilt;
      this.#funnelPose.rx = 0.14 * f.tilt;
      if (f.tilt >= 0.92) {
        f.state = 'falling';
        this.#funnelPose.detached = true;
        f.vx = f.dir * 2.8;
        f.vy = -0.8;
      }
    } else if (f.state === 'falling') {
      f.tilt = Math.min(2.35, f.tilt + f.tiltVel * 0.7 * h);
      f.vy -= 7.2 * h;
      // Slow underwater drag once the fallen funnel has dropped well below the deck.
      if (f.fallY < -11) {
        f.vx *= Math.exp(-h * 1.4);
        f.vy = Math.max(f.vy, -3.2);
      }
      f.fallX += f.vx * h;
      f.fallY += f.vy * h;
      this.#funnelPose.x = f.fallX;
      this.#funnelPose.y = f.fallY;
      this.#funnelPose.rz = -f.dir * f.tilt;
      this.#funnelPose.rx = 0.18 * f.tilt;
    }

    // 3. Foremast and Mainmast buckling & toppling.
    this.#stepMast(this.#foremast, this.#foremastPose, 27.2, 0, 1, sinking, progress, absRoll, h);
    this.#stepMast(this.#mainmast, this.#mainmastPose, -26.8, 1, -1, sinking, progress, absRoll, h);

    // 4. Cargo hatches washing free as their well deck dips below green water.
    if (sinking) {
      for (let i = 0; i < MERCHANT_HATCH_Z.length; i++) {
        const hatch = this.#hatchPoses[i]!;
        if (hatch.detached) continue;
        const hz = MERCHANT_HATCH_Z[i]!;
        // Approximate hatch cover world height above calm sea level.
        const hatchWorldY = -input.sinkM + 5.8 - hz * Math.sin(input.pitchRad);
        if (hatchWorldY < 0.8 || absRoll > 42 * DEG_TO_RAD) {
          hatch.detached = true;
          this.#emit('hatchBlast', 0, 5.8, hz, 0.45, i);
        }
      }
    }

    // 5. Lifeboats tearing free from davits during heavy list / sinking plunge.
    for (let i = 0; i < 4; i++) {
      const lb = this.#lifeboatPoses[i]!;
      if (lb.detached) continue;
      const pos = MERCHANT_LIFEBOAT_POSITIONS[i]!;
      const rollTrigger = absRoll >= (this.#lifeboatRoll[i] ?? 0.35);
      const progTrigger = sinking && progress >= (this.#lifeboatAt[i] ?? 0.35);
      if (rollTrigger || progTrigger) {
        lb.detached = true;
        this.#emit('lifeboatDrop', pos[0], pos[1], pos[2], 0.7, i);
      }
    }

    // 6. Engine-room boiler steam eruption as midships machinery casing floods.
    if (
      !this.#boilerSteamFired &&
      sinking &&
      (input.sinkM >= this.#cfg.boilerSteamSinkM ||
        input.immersion >= this.#cfg.boilerSteamImmersion)
    ) {
      this.#boilerSteamFired = true;
      this.#emit('boilerSteam', 0, 7.6, -5.2, 1.2, -1);
    }
  }

  #stepMast(
    m: MastRuntime,
    pose: PartTransform,
    mastZ: number,
    index: number,
    endSign: 1 | -1,
    sinking: boolean,
    progress: number,
    absRoll: number,
    h: number,
  ): void {
    if (
      !m.triggered &&
      ((sinking && progress >= m.collapseAt) ||
        absRoll >= 28 * DEG_TO_RAD ||
        (this.#breakState !== 'intact' &&
          ((index === 0 && this.#breakSeam === 'fore') ||
            (index === 1 && this.#breakSeam === 'aft'))))
    ) {
      m.triggered = true;
      m.vel = 0.1;
      this.#riggingIntact = false;
      this.#emit('mastFall', 0, 14.5, mastZ, 0.9, index);
    }
    if (!m.triggered || m.settled) return;

    const alpha = 0.25 + 1.15 * Math.sin(Math.min(Math.PI * 0.5, m.angle + 0.1));
    m.vel += alpha * h;
    m.angle += m.vel * h;
    if (m.angle >= m.targetAngle) {
      m.angle = m.targetAngle;
      // Small damped metallic bounce when hitting the deck/gunwale, then settle.
      if (m.vel > 0.35) {
        m.vel = -m.vel * 0.22;
      } else {
        m.vel = 0;
        m.settled = true;
      }
    }
    const sideDir = this.#rollSign;
    pose.rz = -sideDir * m.angle * 0.85;
    pose.rx = endSign * m.angle * 0.42;
    pose.detached = m.settled;
  }

  #chooseBreakSeam(): BreakSeam {
    if (this.#variant === 'bowFirst') return 'fore';
    if (this.#variant === 'sternFirst') return 'aft';
    if (this.#impactCount > 0) {
      return this.#impactZSum / this.#impactCount >= 0 ? 'fore' : 'aft';
    }
    return this.#preferredSeam;
  }

  #emit(
    kind: BreakupEventKind,
    localX: number,
    localY: number,
    localZ: number,
    intensity: number,
    index: number,
  ): void {
    if (this.#eventCount >= MAX_QUEUED_EVENTS) return;
    const ev = this.#events[this.#eventCount++]!;
    ev.kind = kind;
    ev.localX = localX;
    ev.localY = localY;
    ev.localZ = localZ;
    ev.intensity = intensity;
    ev.index = index;
  }
}
