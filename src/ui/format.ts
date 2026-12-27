import { localeTag, t } from '../i18n/index.ts';
import type { TorpedoTubeStatus } from '../simulation/torpedoSystem.ts';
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

/** Gunnery distance: whole metres below 1 km, kilometres beyond ("850 m", "1,25 km"). */
export function formatGunRange(metres: number): string {
  if (metres < 1000) return `${Math.round(metres)} m`;
  const km = metres / 1000;
  return `${km.toLocaleString(localeTag(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} km`;
}

/** Dive state label; a boat holding inside the periscope band reads "Periscope depth". */
export function formatDiveState(state: DiveState, atPeriscopeDepth = false): string {
  if (state === 'submerged' && atPeriscopeDepth) return t('dive.periscopeDepth');
  return t(`dive.${state}`);
}

export type PeriscopeStatus = 'retracted' | 'raising' | 'raised' | 'lowering';

export function getPeriscopeStatus(raised: boolean, extension: number): PeriscopeStatus {
  if (raised) return extension >= 1 ? 'raised' : 'raising';
  return extension <= 0 ? 'retracted' : 'lowering';
}

export function formatPeriscopeStatus(status: PeriscopeStatus): string {
  return t(`periscope.${status}`);
}

export function formatTorpedoDoorState(state: TorpedoDoorState): string {
  return t(`doors.${state}`);
}

export function formatTorpedoCount(remaining: number, total: number): string {
  return t('torpedo.count', { remaining, total });
}

export function formatSternTorpedoCount(remaining: number, total: number): string {
  return t('torpedo.sternCount', { remaining, total });
}

export function formatTorpedoTubeStatus(status: TorpedoTubeStatus): string {
  switch (status) {
    case 'READY':
      return t('tube.ready');
    case 'FIRING':
      return t('tube.firing');
    case 'RELOADING':
      return t('tube.reloading');
    case 'DISABLED':
      return t('tube.disabled');
    case 'EMPTY':
      return t('tube.empty');
  }
}

export function formatTorpedoReserve(reserve: number): string {
  return `${t('hud.torpedoes.reserve')}: ${Math.max(0, Math.round(reserve))}`;
}

/** Contextual warning displayed when actual submarine depth meets or exceeds torpedo depth limit. */
export function formatTorpedoDepthLimitMessage(maxDepthM: number): string {
  const depth = Number.isInteger(maxDepthM) ? String(maxDepthM) : maxDepthM.toFixed(1);
  return t('torpedo.depthLimit', { depth });
}
