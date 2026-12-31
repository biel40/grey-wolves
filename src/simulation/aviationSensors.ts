import { clamp, DEG_TO_RAD } from './math.ts';
import { getWeatherProfile, getLightingVisibilityProfile } from './navalAiConfig.ts';
import { computeSubmarineVisualProfile } from './navalDetection.ts';
import { AIR, AIRFRAMES } from './aviationConfig.ts';
import type { AirWorld, Flight } from './aviationTypes.ts';
import type { Vec2 } from './types.ts';

export function weather(w: Pick<AirWorld, 'perception'>) {
  const p = w.perception;
  return getWeatherProfile(
    p.weather ?? getLightingVisibilityProfile(p.lightingPreset ?? 'day').defaultWeather,
  );
}
export function visibility(w: Pick<AirWorld, 'perception'>) {
  const p = w.perception;
  const daylight = p.lightingPreset === 'night' ? AIR.night : 1;
  return p.visibilityFactor * weather(w).visibilityMultiplier * daylight;
}
export function range(p: Flight, target: Vec2) {
  return Math.hypot(target.x - p.x, target.z - p.z, p.altitudeM);
}
export function inView(p: Flight, target: Vec2) {
  const r = p.headingDeg * DEG_TO_RAD;
  const dx = target.x - p.x,
    dz = target.z - p.z;
  return (
    dx * Math.sin(r) + dz * Math.cos(r) >= Math.cos(AIR.halfCone * DEG_TO_RAD) * Math.hypot(dx, dz)
  );
}
// Only this observation stage may read a boat to steer a hostile flight.
export function airSignal(p: Flight, w: AirWorld, sub = w.submarine, smoke = w.smoke) {
  const exposure = computeSubmarineVisualProfile(sub);
  if (exposure.exposedPart === 'none' || !inView(p, sub.positionM)) return 0;
  const model = AIRFRAMES[p.model];
  const d = range(p, sub.positionM);
  const sea = 1 - (1 - weather(w).sonarMultiplier) * AIR.seaPenalty;
  const visual =
    visibility(w) *
    sea *
    (exposure.rangeScale + smoke) *
    Math.exp(-d * (w.perception.fogDensityAir ?? 0));
  const radar =
    w.mission.year >= model.radarYear && exposure.exposedPart === 'fullHull'
      ? AIR.radarStrength * sea * Math.max(0, 1 - d / AIR.radarRangeM)
      : 0;
  return clamp(Math.max(0, visual - d / model.range) + radar, 0, 1.5);
}
