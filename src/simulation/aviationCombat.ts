import type { Vec3Point } from './artilleryMount.ts';
import { clamp, DEG_TO_RAD } from './math.ts';
import type { Flight } from './aviationTypes.ts';
import { AIRFRAMES } from './aviationConfig.ts';

// Sweep a full projectile tick against two ellipsoids in the moving aircraft frame.
export function crossesAirframe(p: Flight, a: Vec3Point, b: Vec3Point, dt = 0) {
  const spec = AIRFRAMES[p.model];
  const c = Math.cos(p.headingDeg * DEG_TO_RAD),
    s = Math.sin(p.headingDeg * DEG_TO_RAD);
  // Match the interpolated model's heading, climb and bank. Backtrack the start of the tick.
  const forward = p.speedMps * dt;
  const x = a.x - p.x + s * forward,
    z = a.z - p.z + c * forward,
    y = a.y - p.altitudeM + p.climb * dt;
  const dx = b.x - p.x - x,
    dz = b.z - p.z - z,
    dy = b.y - p.altitudeM - y;
  const radius = spec.span / 2;
  if (
    Math.abs(x) > radius + Math.abs(dx) ||
    Math.abs(y) > radius + Math.abs(dy) ||
    Math.abs(z) > radius + Math.abs(dz)
  )
    return false;
  const pitch = Math.atan2(p.climb, p.speedMps);
  const cp = Math.cos(pitch),
    sp = Math.sin(pitch),
    cr = Math.cos(p.bankDeg * DEG_TO_RAD),
    sr = Math.sin(p.bankDeg * DEG_TO_RAD);
  const right = x * c - z * s,
    ahead = x * s + z * c,
    up = y * cp - ahead * sp;
  const dr = dx * c - dz * s,
    df = dx * s + dz * c,
    dh = dy * cp - df * sp;
  const intersects = (rx: number, ry: number, rz: number) => {
    const u = (right * cr - up * sr) / rx,
      v = (right * sr + up * cr) / ry,
      w = (ahead * cp + y * sp) / rz;
    const du = (dr * cr - dh * sr) / rx,
      dv = (dr * sr + dh * cr) / ry,
      dw = (df * cp + dy * sp) / rz;
    const t = clamp(-(u * du + v * dv + w * dw) / (du * du + dv * dv + dw * dw || 1), 0, 1);
    return (u + t * du) ** 2 + (v + t * dv) ** 2 + (w + t * dw) ** 2 <= 1;
  };
  return (
    intersects(spec.span / 2, 1.3, spec.length * 0.14) ||
    intersects(spec.length * 0.075, spec.length * 0.09, spec.length / 2)
  );
}
