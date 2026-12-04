import { HULL_DYNAMICS_TUNING as T } from '../../simulation/config.ts';
import type { HullBodyPose, HullMotionState } from '../../simulation/hullSinkingDynamics.ts';
import { jointZ, type HullStructureLayout } from '../../simulation/structuralDamage.ts';

export type { HullBodyPose } from '../../simulation/hullSinkingDynamics.ts';

function createPose(): HullBodyPose {
  return {
    active: false,
    sinkM: 0,
    pitchRad: 0,
    rollRad: 0,
    pivotZ: 0,
    zShift: 0,
    yawRad: 0,
    topM: T.topHeightM,
    submerged: false,
    resting: false,
    sinkRateMps: 0,
  };
}

function copyPose(
  out: HullBodyPose,
  pose: Readonly<HullBodyPose>,
  previous: Readonly<HullBodyPose>,
  alpha: number,
): void {
  out.active = pose.active;
  out.resting = pose.resting;
  out.submerged = pose.submerged;
  out.sinkRateMps = pose.sinkRateMps;
  out.sinkM = previous.sinkM + (pose.sinkM - previous.sinkM) * alpha;
  out.pitchRad = previous.pitchRad + (pose.pitchRad - previous.pitchRad) * alpha;
  out.rollRad = previous.rollRad + (pose.rollRad - previous.rollRad) * alpha;
  out.pivotZ = previous.pivotZ + (pose.pivotZ - previous.pivotZ) * alpha;
  out.zShift = previous.zShift + (pose.zShift - previous.zShift) * alpha;
  out.yawRad = previous.yawRad + (pose.yawRad - previous.yawRad) * alpha;
  out.topM = previous.topM + (pose.topM - previous.topM) * alpha;
}

const INTACT_POSE: Readonly<HullBodyPose> = Object.freeze({ ...createPose(), active: true });
const INACTIVE_POSE: Readonly<HullBodyPose> = Object.freeze(createPose());

/** Interpolates fixed-tick hull poses and emits sound cues. */
export class HullSinkingView {
  readonly aft = { ...INTACT_POSE };
  readonly fore = createPose();
  #brokenJoint = -1;
  #creaks = 0;
  #plunges = 0;
  #breaks = 0;
  #lastCreakS = -Infinity;
  readonly layout: HullStructureLayout;

  constructor(layout: HullStructureLayout) {
    this.layout = layout;
  }

  get broken(): boolean {
    return this.#brokenJoint >= 0;
  }
  get brokenJoint(): number {
    return this.#brokenJoint;
  }
  get breakZ(): number {
    return this.broken ? jointZ(this.layout, this.#brokenJoint) : 0;
  }
  get allSubmerged(): boolean {
    return this.aft.submerged && (!this.fore.active || this.fore.submerged);
  }
  get sinkRateMps(): number {
    return Math.max(this.aft.sinkRateMps, this.fore.active ? this.fore.sinkRateMps : 0);
  }
  get creakCount(): number {
    return this.#creaks;
  }
  get plungeCount(): number {
    return this.#plunges;
  }
  get breakCount(): number {
    return this.#breaks;
  }

  isForeAt(z: number): boolean {
    return this.broken && z > this.breakZ;
  }

  reset(): void {
    this.#brokenJoint = -1;
    this.#lastCreakS = -Infinity;
    Object.assign(this.aft, INTACT_POSE);
    Object.assign(this.fore, INACTIVE_POSE);
  }

  update(
    motion: HullMotionState | undefined,
    previous: HullMotionState | undefined,
    alpha: number,
    timeS: number,
  ): void {
    const j = motion?.brokenJoint ?? -1;
    if (j >= 0 && !this.broken) {
      this.#breaks++;
      this.#creaks++;
      this.#lastCreakS = timeS;
    }
    const beforeAft = this.aft.submerged;
    const beforeFore = this.fore.submerged;
    this.#brokenJoint = j;
    const aft = motion?.aft ?? INTACT_POSE;
    const fore = motion?.fore;
    copyPose(this.aft, aft, previous?.aft ?? (alpha === 1 ? aft : INTACT_POSE), alpha);
    if (fore) copyPose(this.fore, fore, previous?.fore ?? previous?.aft ?? aft, alpha);
    else Object.assign(this.fore, INACTIVE_POSE);
    if (this.aft.submerged && !beforeAft) this.#plunges++;
    if (this.fore.submerged && !beforeFore) this.#plunges++;
    if (
      !this.allSubmerged &&
      this.sinkRateMps > 0.1 &&
      timeS - this.#lastCreakS > T.creakIntervalS
    ) {
      this.#creaks++;
      this.#lastCreakS = timeS;
    }
  }
}
