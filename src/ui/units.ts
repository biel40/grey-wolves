/** Unit conversions for presentation. The simulation itself only uses SI units. */

export const MPS_PER_KNOT = 1852 / 3600;

export function mpsToKnots(mps: number): number {
  return mps / MPS_PER_KNOT;
}

export function knotsToMps(knots: number): number {
  return knots * MPS_PER_KNOT;
}
