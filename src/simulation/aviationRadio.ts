import { DEG_TO_RAD, RAD_TO_DEG, normalizeHeadingDeg } from './math.ts';
import { AIR, AIRFRAMES } from './aviationConfig.ts';
import { range, inView, visibility } from './aviationSensors.ts';
import type { AirReport, AirWorld, Flight, Airspace, Fix } from './aviationTypes.ts';
import type { Vec2 } from './types.ts';

export function estimate(position: Vec2, timeS: number, errorM: number, angle: number): Fix {
  return {
    positionM: {
      x: position.x + Math.sin(angle) * errorM,
      z: position.z + Math.cos(angle) * errorM,
    },
    timeS,
    errorM,
  };
}

export function relay(p: Flight, w: AirWorld, timeS: number, out: { shipId: string; fix: Fix }[]) {
  if (!p.fix || timeS - p.fix.timeS > AIR.radioMaxAgeS) return;
  const fix = estimate(p.fix.positionM, p.fix.timeS, AIR.radioErrorM, p.id + timeS);
  for (const ship of w.ships) {
    if (
      ship.faction === 'royalNavy' &&
      ship.damageState !== 'sunk' &&
      range(p, ship.positionM) < AIR.radioRangeM
    )
      out.push({ shipId: ship.id, fix });
  }
}

// Observe an actual merchant. Never transmit the group's hidden formation reference.
export function recon(p: Flight, w: AirWorld, timeS: number): AirReport | null {
  const spec = AIRFRAMES.condor;
  const limit =
    spec.range * Math.max(visibility(w), w.mission.year >= spec.radarYear ? AIR.radarStrength : 0);
  for (const ship of w.ships) {
    if (
      ship.faction !== 'alliedMerchant' ||
      ship.damageState === 'sunk' ||
      range(p, ship.positionM) > limit ||
      !inView(p, ship.positionM)
    )
      continue;
    const group = w.groups.find((g) => g.id === ship.groupId);
    const round = (x: number) => Math.round(x / AIR.reportGridM) * AIR.reportGridM;
    return {
      groupId: group?.id ?? ship.id,
      name: group?.name ?? ship.name,
      timeS,
      errorM: AIR.reportGridM,
      positionM: { x: round(ship.positionM.x), z: round(ship.positionM.z) },
      courseDeg: Math.round(ship.headingDeg),
      speedMps: Math.round(ship.speedMps),
    };
  }
  return null;
}

// Off-scene pack stations dead reckon solely from the last received radio message.
export function vectorPack(
  pack: Airspace['pack'],
  report: AirReport | null,
  t: number,
  dt: number,
) {
  if (!pack.length || (!report && !pack[0]?.report)) return pack;
  return pack.map((member) => {
    if (!report) return { ...member, report: null };
    const leg = (t - report.timeS) * report.speedMps;
    const bearing = report.courseDeg * DEG_TO_RAD;
    const dx = report.positionM.x + leg * Math.sin(bearing) - member.positionM.x;
    const dz = report.positionM.z + leg * Math.cos(bearing) - member.positionM.z;
    const course = Math.atan2(dx, dz);
    const step = Math.min(AIR.packSpeed * dt, Math.hypot(dx, dz));
    return {
      report,
      headingDeg: normalizeHeadingDeg(course * RAD_TO_DEG),
      positionM: {
        x: member.positionM.x + step * Math.sin(course),
        z: member.positionM.z + step * Math.cos(course),
      },
    };
  });
}
