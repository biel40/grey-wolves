import { isSubmergedPhase } from '../simulation/diving.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import { mpsToKnots } from './units.ts';

const RAD_TO_DEG = 180 / Math.PI;

const signed = (value: number, digits: number): string =>
  `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;

/**
 * Navigation readouts for the developer debug overlay (` key or `?debug`), straight from the
 * simulated state: what the physics computed this tick, never what was ordered alone. Developer
 * tool, not player UI, so it is not translated (like the performance lines above it).
 */
export function navigationDebugLines(snapshot: SimulationSnapshot): string[] {
  const sub = snapshot.submarine;
  const p = sub.propulsion;
  const st = sub.steering;
  const dive = sub.dive;
  const sea = sub.seaMotion;
  const route = sub.route;
  const rpm = p?.rpm ?? 0;
  const lines = [
    `— navigation —`,
    `speed      ord ${mpsToKnots(sub.targetSpeedMps).toFixed(1)} kn / act ${mpsToKnots(sub.speedMps).toFixed(2)} kn`,
    `shafts     P ${rpm.toFixed(0)} / S ${rpm.toFixed(0)} rpm (ord ${(p?.targetRpm ?? 0).toFixed(0)}, ${p?.mode ?? '—'})`,
    `thrust     ${((p?.thrustN ?? 0) / 1000).toFixed(1)} kN   drag ${((p?.resistanceN ?? 0) / 1000).toFixed(1)} kN`,
    `surge acc  ${signed(p?.accelerationMps2 ?? 0, 3)} m/s²`,
    `yaw rate   ${signed(st?.yawRateDegPerS ?? 0, 2)} °/s   sway ${signed(st?.swayMps ?? 0, 2)} m/s`,
    `rudder     ord ${signed(st?.rudderOrderDeg ?? 0, 1)}° / act ${signed(st?.rudderAngleDeg ?? 0, 1)}° (${st?.mode ?? '—'})`,
    `planes     ord ${signed(dive.planeAngle, 2)}  bow ${signed(dive.bowPlaneAngle, 2)}  stern ${signed(dive.sternPlaneAngle, 2)}`,
    `attitude   pitch ${signed(dive.pitchDeg, 1)}°  roll ${signed(dive.rollDeg, 1)}°  yaw ${sub.headingDeg.toFixed(1)}°`,
    `sea        heave ${signed(sea?.heaveM ?? 0, 2)} m  pitch ${signed((sea?.pitchRad ?? 0) * RAD_TO_DEG, 2)}°  roll ${signed((sea?.rollRad ?? 0) * RAD_TO_DEG, 2)}°`,
    `depth      ord ${sub.targetDepthM.toFixed(1)} m / keel ${sub.depthM.toFixed(1)} m   w ${signed(dive.verticalSpeedMps, 2)} m/s`,
    `buoyancy   ${dive.phase}${dive.emergency ? ' (alarm)' : ''}, ballast ${(dive.ballast * 100).toFixed(0)} %, ${isSubmergedPhase(dive.phase) ? 'submerged' : 'surface'}`,
  ];
  if (route && route.waypoints.length > 0) {
    lines.push(
      `route      WP${Math.min(route.activeIndex + 1, route.waypoints.length)}/${route.waypoints.length} ${route.engaged ? 'following' : 'idle'}`,
    );
  }
  const blast = sub.blastDynamics;
  if (blast && (blast.phase !== 'idle' || blast.totalBlastCount > 0)) {
    lines.push(
      `blast      ${blast.phase} (#${blast.totalBlastCount}, imp ${blast.lastImpulseIntensity.toFixed(2)}, vib ${blast.structuralVibration.toFixed(2)})`,
      `blast disp ${blast.episodeDisplacementM.toFixed(2)} m  v(${signed(blast.surgeVelMps, 2)}, ${signed(blast.swayVelMps, 2)}, ${signed(blast.heaveDriftVelMps, 2)}) m/s`,
      `blast rot  roll ${signed(blast.rollDeg, 1)}° (pk ${blast.peakRollDeg.toFixed(1)}°)  pitch ${signed(blast.pitchDeg, 1)}° (pk ${blast.peakPitchDeg.toFixed(1)}°)  yaw ${signed(blast.yawRateDegPerS, 2)}°/s`,
      `blast auto hdgSupp ${(blast.headingSuppression * 100).toFixed(0)}%  depthSupp ${(blast.depthSuppression * 100).toFixed(0)}%`,
    );
  }
  lines.push(`sim        t ${snapshot.timeS.toFixed(1)} s, tick ${snapshot.tick}`);
  return lines;
}
