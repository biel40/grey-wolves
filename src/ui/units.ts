/** Unit conversions for presentation. The simulation itself only uses SI units. */

import { MPS_PER_KNOT } from '../simulation/math.ts';

export { MPS_PER_KNOT };

export function mpsToKnots(mps: number): number {
  return mps / MPS_PER_KNOT;
}

export function knotsToMps(knots: number): number {
  return knots * MPS_PER_KNOT;
}
