import type { SimulationSnapshot } from '../simulation/types.ts';
import type { ArtilleryMountConfig } from '../simulation/artilleryMount.ts';
import { DEG_TO_RAD, RAD_TO_DEG, normalizeHeadingDeg } from '../simulation/math.ts';
import type { Flight } from '../simulation/aviationTypes.ts';
import type { NavalAimAssist } from './uiPreferences.ts';

interface Sight {
  readonly eye: { readonly x: number; readonly y: number; readonly z: number };
  projectToNdc(x: number, y: number, z: number, out: { x: number; y: number }): void;
}

/** Optical estimate from an already sighted aircraft. Never controls the mount. */
export class FlakSight {
  target: Flight | null = null;
  rangeM = 0;
  bearing = 0;
  readonly lead = { x: NaN, y: NaN };
  notice: 'hit' | 'down' | 'friendlyHit' | 'dive' | null = null;
  untilS = 0;
  update(
    s: SimulationSnapshot,
    camera: Sight,
    config: ArtilleryMountConfig,
    assist: NavalAimAssist,
  ) {
    this.target = null;
    this.lead.x = this.lead.y = NaN;
    const flights = s.aviation?.flights;
    if (!flights || assist === 'simulation') return;
    const eye = camera.eye;
    for (let i = 0; i < flights.length; i++) {
      const p = flights[i]!;
      if (!p.spotted || p.health <= 0 || p.model === 'condor') continue;
      const d = Math.hypot(p.x - eye.x, p.z - eye.z, p.altitudeM - eye.y);
      if (!this.target || d < this.rangeM) {
        this.target = p;
        this.rangeM = d;
      }
    }
    const p = this.target;
    if (!p) return;
    this.bearing = normalizeHeadingDeg(Math.atan2(p.x - eye.x, p.z - eye.z) * RAD_TO_DEG);
    const sub = s.submarine;
    const h = p.headingDeg * DEG_TO_RAD,
      b = sub.headingDeg * DEG_TO_RAD;
    const vx = p.speedMps * Math.sin(h) - sub.speedMps * Math.sin(b);
    const vz = p.speedMps * Math.cos(h) - sub.speedMps * Math.cos(b);
    const drag = config.dragCoeffPerM;
    let d = this.rangeM;
    for (let i = 0; i < 3; i++) {
      const t = (drag ? Math.expm1(drag * d) / drag : d) / config.muzzleVelocityMps;
      if (t > (config.maxFlightS ?? Infinity)) return;
      const x = p.x + vx * t,
        z = p.z + vz * t,
        y = p.altitudeM + p.climb * t + 4.905 * t * t;
      if (i === 2) camera.projectToNdc(x, y, z, this.lead);
      else d = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
    }
  }
}
