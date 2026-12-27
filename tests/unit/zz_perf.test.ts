import { it } from 'vitest';
import { WOLFPACK_CONFIG } from '../../src/simulation/config.ts';
import { wolfpackConvoy } from '../../src/gameplay/wolfpack.ts';
import { spawnNavalGroup } from '../../src/simulation/navalGroups.ts';
import { boat, collisionRun } from '../helpers/collisions.ts';
import { applyShipHit } from '../../src/simulation/ships.ts';
it.each([[0, 60, 5], [1, 13, 4], [2, 5, 6]])('hunt %s', (k, depth, speed) => {
  const { group, ships } = spawnNavalGroup(wolfpackConvoy(), WOLFPACK_CONFIG.groupConfig);
  const lead = ships[20 + k]!;
  const hurt = ships.map((s, i) => (i % 9 === k ? applyShipHit(s, 8, undefined, 1, 0, -45, 4) : s));
  const run = collisionRun(boat({ positionM: { x: lead.positionM.x + 250, z: lead.positionM.z + 200 }, headingDeg: lead.headingDeg, targetHeadingDeg: lead.headingDeg, speedMps: speed, targetSpeedMps: speed, depthM: depth, targetDepthM: depth }), hurt,
    { groups: [group], groupConfig: WOLFPACK_CONFIG.groupConfig, perception: { enabled: true } });
  let av = 0, minGap = 1e9, flips = 0; const sign = new Map<string, number>();
  for (let i = 0; i < 600; i++) { run.advance(1); const S = run.sim.snapshot.ships;
    for (const s of S) { if (s.avoidance) { av++; const g = Math.sign(s.avoidance.headingOffsetDeg); const p = sign.get(s.id); if (g && p && p !== g) flips++; if (g) sign.set(s.id, g); } }
  }
  console.log(`P hunt${k} hull=${run.sim.snapshot.submarine.pressure!.hullIntegrity.toFixed(2)} avoidShipSeconds=${av} flips=${flips} impacts=${run.impacts.length} ` + run.impacts.map((e) => `${run.sim.snapshot.timeS > 0 ? e.timeS.toFixed(0) : ''}s ${e.a.id}/${e.b.id} ${e.severity} v${e.closingMps.toFixed(1)}`).join('; ') + ' states ' + JSON.stringify(run.sim.snapshot.ships.reduce((o: any, s) => (o[s.ai?.state ?? 'x'] = (o[s.ai?.state ?? 'x'] ?? 0) + 1, o), {})));
}, 60000);
