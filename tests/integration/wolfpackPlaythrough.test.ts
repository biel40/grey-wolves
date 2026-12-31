import { it, expect } from 'vitest';
import { MISSIONS, createMissionScenario } from '../../src/gameplay/missions.ts';
import { MissionRun } from '../../src/gameplay/missionRun.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { canLaunchTorpedo } from '../../src/simulation/torpedoes.ts';
import type { Command } from '../../src/simulation/types.ts';
import { DEG_TO_RAD } from '../../src/simulation/math.ts';

it(
  'intercepts the port column, sinks two merchants with real bow salvos and breaks contact',
  { timeout: 180000 },
  () => {
    const mission = MISSIONS[1];
    const base = createMissionScenario(mission);
    const sim = new Simulation(base.initialSubmarine, undefined, base.initialShips, {
      groups: base.initialGroups!,
      groupConfig: base.groupConfig!,
      perception: base.perception!,
      aviation: base.aviation!,
      wolfpack: base.wolfpack!,
      packSeed: 3,
    });
    const run = new MissionRun(mission);
    const a = mission.convoy.headingDeg * DEG_TO_RAD;
    const pending: Command[] = [
      { type: 'setHeading', headingDeg: 157.5 },
      { type: 'setEngineOrder', order: 'aheadFull' },
    ];
    let dive = false,
      stop = false,
      shots = 0,
      exit = false;
    const first = sim.snapshot.groups![0]!;
    let recon = false,
      cover = false;
    for (let i = 0; i < 30 * 2000 && !run.result; i++) {
      const s = sim.step(1 / 30, pending);
      recon ||= Boolean(s.aviation?.report);
      cover ||= Boolean(s.aviation?.flights.some((p) => p.model !== 'condor'));
      pending.length = 0;
      run.update(s, pending);
      const sub = s.submarine;
      const lead = s.ships[0]!;
      const gap =
        (lead.positionM.x - sub.positionM.x) * Math.cos(a) -
        (lead.positionM.z - sub.positionM.z) * Math.sin(a);
      if (!dive && gap < 2400) {
        dive = true;
        pending.push({ type: 'setDepth', depthM: 12 }, { type: 'setPeriscope', raised: true });
      }
      if (!stop && gap < 1270) {
        stop = true;
        pending.push({ type: 'toggleTorpedoDoor' }, { type: 'setEngineOrder', order: 'allStop' });
      }
      if (stop && !exit && canLaunchTorpedo(sub, sim.config)) {
        for (const v of s.ships) {
          if (v.hitCount || v.shipClass !== 'merchantCargo') continue;
          const dx = v.positionM.x - sub.positionM.x,
            dz = v.positionM.z - sub.positionM.z;
          const r = dx * Math.cos(a) - dz * Math.sin(a),
            f = dx * Math.sin(a) + dz * Math.cos(a);
          // Crossing shot. Include launch acceleration and the residual error in boat heading.
          const offset =
            f +
            first.speedMps * (r / sim.config.torpedoCruiseSpeedMps + 1.6) +
            Math.tan((sub.headingDeg - 157.5) * DEG_TO_RAD) * r;
          if (r > 0 && r < 1500 && Math.abs(offset) < 7.8) {
            pending.push({ type: 'launchTorpedo' });
            shots++;
            break;
          }
        }
      }
      if (!exit && shots >= 5) {
        exit = true;
        pending.push(
          { type: 'setPeriscope', raised: false },
          { type: 'setDepth', depthM: 120 },
          { type: 'setHeading', headingDeg: 337.5 },
          { type: 'setEngineOrder', order: 'aheadFull' },
        );
      }
    }
    expect(run.sighted).toBe(true);
    expect(recon && cover).toBe(true);
    expect(run.result).toMatchObject({ outcome: 'success', merchants: 2, launched: 5 });
    expect(run.result!.hits).toBeGreaterThanOrEqual(2);
    const group = sim.snapshot.groups![0]!;
    // The allied boats take their own share, and none of it counts for the player.
    expect(sim.snapshot.wolfpack!.tally.sunk).toBeGreaterThan(0);
    expect(group.members.filter((m) => m.role === 'merchant').length).toBeLessThan(40);
    expect(group.referenceM.x - first.referenceM.x).toBeGreaterThan(4500);
    for (const member of group.members)
      expect(member.slot).toEqual(first.members.find((m) => m.shipId === member.shipId)?.slot);
  },
);
