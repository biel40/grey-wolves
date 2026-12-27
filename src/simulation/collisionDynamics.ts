import type { CollisionPhysicsConfig, CollisionProfile } from './collisionConfig.ts';
import {
  HullShape,
  MAX_PIECES,
  PIECE_STRIDE,
  POSE_SIZE,
  POSE_STRIDE,
  type CompiledHull,
  type HullContact,
} from './collisionShapes.ts';
import { DEG_TO_RAD, clamp } from './math.ts';

/**
 * Rigid-body response of heavy hulls in contact. Every body has a different apparent mass
 * along its length, its beam and vertically, plus yaw and pitch inertia. Blows are inelastic:
 * plating crushes for a moment and the hulls then move together, without bouncing.
 */
export class CollisionBody {
  id = '';
  profile: CollisionProfile;
  readonly shape: HullShape;
  /** Pose at the start and end of the tick, and the one accepted by the solver. */
  readonly from = new Float64Array(POSE_SIZE);
  readonly to = new Float64Array(POSE_SIZE);
  readonly pose = new Float64Array(POSE_SIZE);
  /** World velocity (m/s); vertical speed per rigid piece, positive up. */
  vx = 0;
  vz = 0;
  readonly vy = new Float64Array(MAX_PIECES);
  /** Positive to starboard, rad/s. */
  yawRate = 0;
  /** Positive bow down, rad/s. Only bodies that simulate trim take part in the contact with it. */
  pitchRate = 0;
  /** Tilt rates added by contacts this tick, rad/s. */
  rollKick = 0;
  pitchKick = 0;
  /** Inverse apparent masses, 1/kg and 1/(kg m^2). Zero = immovable along that axis. */
  invSurge = 0;
  invSway = 0;
  readonly invHeave = new Float64Array(MAX_PIECES);
  invYaw = 0;
  invPitch = 0;
  invRoll = 0;
  touched = false;

  constructor(profile: CollisionProfile, hull: CompiledHull) {
    this.profile = profile;
    this.shape = new HullShape(hull);
  }

  /** Resets the per-tick state. `massKg` is the displacement; 0 makes the body immovable. */
  begin(id: string, profile: CollisionProfile, hull: CompiledHull, massKg: number): void {
    this.id = id;
    this.profile = profile;
    if (this.shape.hull !== hull) this.shape.setHull(hull);
    this.vx = this.vz = this.yawRate = this.pitchRate = 0;
    this.vy.fill(0);
    this.invHeave.fill(0);
    this.rollKick = this.pitchKick = 0;
    this.touched = false;
    const inv = massKg > 0 ? 1 / massKg : 0;
    this.invSurge = inv / profile.surgeMassFactor;
    this.invSway = inv / profile.swayMassFactor;
    this.invYaw = inv / (profile.yawGyradiusM * profile.yawGyradiusM);
    this.invPitch = this.invYaw;
    this.invRoll = inv / (profile.rollGyradiusM * profile.rollGyradiusM);
  }

  /** Places the hull at a fraction of its movement during the tick. */
  placeAt(fraction: number): void {
    if (fraction >= 1) this.pose.set(this.to);
    else
      for (let i = 0; i < POSE_SIZE; i++) {
        this.pose[i] = this.from[i]! + (this.to[i]! - this.from[i]!) * fraction;
      }
    this.shape.place(this.pose);
  }
}

/** Result of resolving one contact, before any change of velocity. */
export interface ContactResponse {
  /** Speed at which the hulls were closing along the contact direction, m/s. */
  closingMps: number;
  /** Sliding speed along the contact plane, m/s. */
  slipMps: number;
  /** Kinetic energy the collision has to dissipate, J. */
  energyJ: number;
}

const vel = { x: 0, y: 0, z: 0 };

function pieceOf(body: CollisionBody, part: number): number {
  return body.shape.hull.parts[part]!.piece;
}

function pointVelocity(b: CollisionBody, piece: number, c: HullContact, sign: number): void {
  const rx = c.x - b.pose[0]!;
  const rz = c.z - b.pose[1]!;
  const along = rx * Math.sin(b.pose[2]!) + rz * Math.cos(b.pose[2]!);
  vel.x += sign * (b.vx + b.yawRate * rz);
  vel.z += sign * (b.vz - b.yawRate * rx);
  vel.y += sign * (b.vy[piece]! - b.pitchRate * along);
}

/** Speed gained at the contact point along `d` per unit of impulse along `d`. */
function mobility(
  b: CollisionBody,
  piece: number,
  c: HullContact,
  x: number,
  y: number,
  z: number,
): number {
  const sinH = Math.sin(b.pose[2]!);
  const cosH = Math.cos(b.pose[2]!);
  const rx = c.x - b.pose[0]!;
  const rz = c.z - b.pose[1]!;
  const surge = x * sinH + z * cosH;
  const sway = x * cosH - z * sinH;
  const torque = rz * x - rx * z;
  const trim = (rx * sinH + rz * cosH) * y;
  return (
    surge * surge * b.invSurge +
    sway * sway * b.invSway +
    y * y * b.invHeave[piece]! +
    torque * torque * b.invYaw +
    (b.invHeave[piece]! > 0 ? trim * trim * b.invPitch : 0)
  );
}

function applyImpulse(
  b: CollisionBody,
  piece: number,
  c: HullContact,
  x: number,
  y: number,
  z: number,
): void {
  const sinH = Math.sin(b.pose[2]!);
  const cosH = Math.cos(b.pose[2]!);
  const rx = c.x - b.pose[0]!;
  const rz = c.z - b.pose[1]!;
  const surge = (x * sinH + z * cosH) * b.invSurge;
  const swayJ = x * cosH - z * sinH;
  const sway = swayJ * b.invSway;
  b.vx += surge * sinH + sway * cosH;
  b.vz += surge * cosH - sway * sinH;
  b.vy[piece]! += y * b.invHeave[piece]!;
  b.yawRate += (rz * x - rx * z) * b.invYaw;
  const along = rx * sinH + rz * cosH;
  const beam = rx * cosH - rz * sinH;
  const height = c.y + b.pose[POSE_STRIDE + piece * PIECE_STRIDE]!;
  if (b.invHeave[piece]! > 0) b.pitchRate -= along * y * b.invPitch;
  else b.pitchKick -= along * y * b.invPitch;
  b.rollKick += (height * swayJ - beam * y) * b.invRoll;
  b.touched = true;
}

/**
 * Resolves a contact found with both hulls at their current pose: removes the closing speed the
 * plating cannot take (all of it unless `crushing`), adds Coulomb friction and eases
 * overlapping hulls apart.
 */
export function resolveContact(
  a: CollisionBody,
  b: CollisionBody,
  c: HullContact,
  crushing: boolean,
  dtS: number,
  cfg: CollisionPhysicsConfig,
  out: ContactResponse,
): void {
  const pa = pieceOf(a, c.partA);
  const pb = pieceOf(b, c.partB);
  vel.x = vel.y = vel.z = 0;
  pointVelocity(a, pa, c, 1);
  pointVelocity(b, pb, c, -1);
  const closing = vel.x * c.nx + vel.y * c.ny + vel.z * c.nz;
  const k = mobility(a, pa, c, c.nx, c.ny, c.nz) + mobility(b, pb, c, c.nx, c.ny, c.nz);
  let tx = vel.x - closing * c.nx;
  let ty = vel.y - closing * c.ny;
  let tz = vel.z - closing * c.nz;
  const slip = Math.hypot(tx, ty, tz);
  out.closingMps = Math.max(0, closing);
  out.slipMps = slip;
  out.energyJ = closing > 0 && k > 0 ? (closing * closing) / (2 * k) : 0;
  if (!(k > 0)) return;

  // The deeper the plating has crushed, the less closing speed survives the tick.
  const allowed = crushing
    ? Math.max(0, cfg.crushDepthM - c.depthM) / Math.max(cfg.crushTimeS, dtS)
    : 0;
  const normal = Math.max(0, closing - allowed) / k;
  if (normal > 0) {
    applyImpulse(a, pa, c, -c.nx * normal, -c.ny * normal, -c.nz * normal);
    applyImpulse(b, pb, c, c.nx * normal, c.ny * normal, c.nz * normal);
    if (slip > 1e-4) {
      tx /= slip;
      ty /= slip;
      tz /= slip;
      const kt = mobility(a, pa, c, tx, ty, tz) + mobility(b, pb, c, tx, ty, tz);
      const drag = kt > 0 ? Math.min(slip / kt, cfg.friction * normal) : 0;
      applyImpulse(a, pa, c, -tx * drag, -ty * drag, -tz * drag);
      applyImpulse(b, pb, c, tx * drag, ty * drag, tz * drag);
    }
  }
  separate(a, pa, b, pb, c, dtS, cfg);
}

/** Shares the slow separation of two overlapping hulls according to how easily each moves. */
function separate(
  a: CollisionBody,
  pa: number,
  b: CollisionBody,
  pb: number,
  c: HullContact,
  dtS: number,
  cfg: CollisionPhysicsConfig,
): void {
  const excess = c.depthM - cfg.slopM;
  if (excess <= 0) return;
  const rate = cfg.separationSpeedMps + cfg.separationGainPerS * excess;
  const move = Math.min(excess, rate * dtS);
  const total = shift(a, pa, c, 0) + shift(b, pb, c, 0);
  if (!(total > 0)) return;
  shift(a, pa, c, -move / total);
  shift(b, pb, c, move / total);
}

/** Moves a body along the contact direction by `amount` per unit of mobility; returns its mobility. */
function shift(b: CollisionBody, piece: number, c: HullContact, amount: number): number {
  const sinH = Math.sin(b.pose[2]!);
  const cosH = Math.cos(b.pose[2]!);
  const surge = (c.nx * sinH + c.nz * cosH) * b.invSurge;
  const sway = (c.nx * cosH - c.nz * sinH) * b.invSway;
  const heave = c.ny * b.invHeave[piece]!;
  if (amount !== 0) {
    b.pose[0]! += (surge * sinH + sway * cosH) * amount;
    b.pose[1]! += (surge * cosH - sway * sinH) * amount;
    b.pose[POSE_STRIDE + piece * PIECE_STRIDE]! -= heave * amount;
    b.touched = true;
  }
  return surge * (c.nx * sinH + c.nz * cosH) + sway * (c.nx * cosH - c.nz * sinH) + heave * c.ny;
}

/** Drift, swing and tilt a surface ship keeps after a blow (absent once it has died out). */
export interface ShipContactMotion {
  /** World velocity on top of the ship's own way, m/s. */
  readonly driftX: number;
  readonly driftZ: number;
  /** Swing of a ship nobody steers, deg/s (positive to starboard). */
  readonly yawRateDegPerS: number;
  /** Transient heel (positive starboard down) and trim (positive bow down). */
  readonly rollDeg: number;
  readonly rollRateDegPerS: number;
  readonly pitchDeg: number;
  readonly pitchRateDegPerS: number;
}

export const NO_CONTACT_MOTION: ShipContactMotion = Object.freeze({
  driftX: 0,
  driftZ: 0,
  yawRateDegPerS: 0,
  rollDeg: 0,
  rollRateDegPerS: 0,
  pitchDeg: 0,
  pitchRateDegPerS: 0,
});

/** Lets drag kill the drift and buoyancy right the hull. Undefined once it is negligible. */
export function decayContactMotion(
  m: ShipContactMotion,
  headingDeg: number,
  profile: CollisionProfile,
  dtS: number,
  cfg: CollisionPhysicsConfig,
): ShipContactMotion | undefined {
  const sinH = Math.sin(headingDeg * DEG_TO_RAD);
  const cosH = Math.cos(headingDeg * DEG_TO_RAD);
  const surge = (m.driftX * sinH + m.driftZ * cosH) * Math.exp(-dtS / cfg.driftSurgeTauS);
  const sway = (m.driftX * cosH - m.driftZ * sinH) * Math.exp(-dtS / cfg.driftSwayTauS);
  const roll = damp(m.rollDeg, m.rollRateDegPerS, profile.rollRadPerS, dtS, cfg);
  const pitch = damp(m.pitchDeg, m.pitchRateDegPerS, profile.pitchRadPerS, dtS, cfg);
  const yawRateDegPerS = m.yawRateDegPerS * Math.exp(-dtS / cfg.driftYawTauS);
  if (
    Math.abs(surge) < 0.004 &&
    Math.abs(sway) < 0.004 &&
    Math.abs(yawRateDegPerS) < 0.003 &&
    Math.abs(roll.value) + Math.abs(roll.rate) < 0.02 &&
    Math.abs(pitch.value) + Math.abs(pitch.rate) < 0.02
  ) {
    return undefined;
  }
  return {
    driftX: surge * sinH + sway * cosH,
    driftZ: surge * cosH - sway * sinH,
    yawRateDegPerS,
    rollDeg: roll.value,
    rollRateDegPerS: roll.rate,
    pitchDeg: pitch.value,
    pitchRateDegPerS: pitch.rate,
  };
}

/** Exact step of an underdamped oscillator, stable for any time step. */
function damp(
  value: number,
  rate: number,
  omega: number,
  dtS: number,
  cfg: CollisionPhysicsConfig,
): { readonly value: number; readonly rate: number } {
  const z = cfg.tiltDampingRatio * omega;
  const w = omega * Math.sqrt(1 - cfg.tiltDampingRatio * cfg.tiltDampingRatio);
  const decay = Math.exp(-z * dtS);
  const cos = Math.cos(w * dtS);
  const sin = Math.sin(w * dtS);
  const b = (rate + z * value) / w;
  return {
    value: clamp(decay * (value * cos + b * sin), -cfg.maxTiltDeg, cfg.maxTiltDeg),
    rate: decay * (rate * cos - (z * b + w * value) * sin),
  };
}
