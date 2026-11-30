import type { DiveState, TorpedoDoorState } from '../simulation/types.ts';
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
  preparingDive: 'Preparing to dive',
  diving: 'Diving',
  crashDiving: 'Alarm dive',
  levelingOff: 'Leveling off',
  submerged: 'Submerged',
  ascending: 'Ascending',
  surfacing: 'Surfacing',
};

/** Dive state label; a boat holding inside the periscope band reads "Periscope depth". */
export function formatDiveState(state: DiveState, atPeriscopeDepth = false): string {
  if (state === 'submerged' && atPeriscopeDepth) return 'Periscope depth';
  return DIVE_STATE_LABELS[state];
}

export type PeriscopeStatus = 'retracted' | 'raising' | 'raised' | 'lowering';

export function getPeriscopeStatus(raised: boolean, extension: number): PeriscopeStatus {
  if (raised) return extension >= 1 ? 'raised' : 'raising';
  return extension <= 0 ? 'retracted' : 'lowering';
}

const PERISCOPE_STATUS_LABELS: Readonly<Record<PeriscopeStatus, string>> = {
  retracted: 'Periscope · down',
  raising: 'Periscope · raising',
  raised: 'Periscope · up',
  lowering: 'Periscope · lowering',
};

export function formatPeriscopeStatus(status: PeriscopeStatus): string {
  return PERISCOPE_STATUS_LABELS[status];
}

const TORPEDO_DOOR_LABELS: Readonly<Record<TorpedoDoorState, string>> = {
  CLOSED: 'Tube doors · closed',
  OPENING: 'Tube doors · opening',
  OPEN: 'Tube doors · open',
  CLOSING: 'Tube doors · closing',
};

export function formatTorpedoDoorState(state: TorpedoDoorState): string {
  return TORPEDO_DOOR_LABELS[state];
}

export function formatTorpedoCount(remaining: number, total: number): string {
  return `Torpedoes · ${remaining}/${total}`;
}

export function formatSternTorpedoCount(remaining: number, total: number): string {
  return `Stern V · ${remaining}/${total}`;
}

/** Contextual warning displayed when actual submarine depth meets or exceeds torpedo depth limit. */
export function formatTorpedoDepthLimitMessage(maxDepthM: number): string {
  const depthText = Number.isInteger(maxDepthM) ? String(maxDepthM) : maxDepthM.toFixed(1);
  return `Maximum torpedo operational depth exceeded. Ascend above ${depthText} meters.`;
}
