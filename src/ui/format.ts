import type { DiveState } from '../simulation/types.ts';
import { mpsToKnots } from './units.ts';

/**
 * Display quantization. HUD values are compared in these integer units so the DOM
 * is only touched when the visible text would change.
 */
export function headingDisplayUnits(headingDeg: number): number {
  const rounded = Math.round(headingDeg);
  return rounded >= 360 ? rounded - 360 : rounded;
}

/** Tenths of a knot. */
export function speedDisplayUnits(speedMps: number): number {
  const tenths = Math.round(mpsToKnots(speedMps) * 10);
  return tenths === 0 ? 0 : tenths; // avoid "-0.0"
}

/** Whole metres. */
export function depthDisplayUnits(depthM: number): number {
  const rounded = Math.round(depthM);
  return rounded === 0 ? 0 : rounded;
}

export function formatHeading(units: number): string {
  return `${String(units).padStart(3, '0')}°`;
}

export function formatSpeed(tenthsOfKnot: number): string {
  const sign = tenthsOfKnot < 0 ? '−' : '';
  const abs = Math.abs(tenthsOfKnot);
  return `${sign}${Math.floor(abs / 10)}.${abs % 10} kn`;
}

export function formatDepth(metres: number): string {
  return `${metres} m`;
}

const DIVE_STATE_LABELS: Readonly<Record<DiveState, string>> = {
  surfaced: 'Surfaced',
  diving: 'Diving',
  surfacing: 'Surfacing',
  periscope: 'Periscope depth',
  submerged: 'Submerged',
};

export function formatDiveState(state: DiveState): string {
  return DIVE_STATE_LABELS[state];
}
