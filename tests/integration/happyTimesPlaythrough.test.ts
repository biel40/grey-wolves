import { describe, expect, it } from 'vitest';
import { MISSIONS, createMissionScenario } from '../../src/gameplay/missions.ts';
import { MissionRun, type MissionNotice } from '../../src/gameplay/missionRun.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { canLaunchTorpedo } from '../../src/simulation/torpedoes.ts';
import type { Command, SimulationSnapshot } from '../../src/simulation/types.ts';
import { bearingDeg, estimatedPosition } from '../../src/ui/chartStation.ts';

const DT = 1 / 30;
const mission = MISSIONS[0]!;

function start() {
  const scenario = createMissionScenario(mission);
  const sim = new Simulation(scenario.initialSubmarine, undefined, scenario.initialShips, {
    groups: scenario.initialGroups!,
    encounters: scenario.encounters!,
    perception: scenario.perception!,
  });
  const notices: MissionNotice[] = [];
  const run = new MissionRun(mission, (kind) => notices.push(kind));
  const pending: Command[] = [];
  const step = (): SimulationSnapshot => {
    const s = sim.step(DT, pending.splice(0));
    run.update(s, pending);
    return s;
  };
  return { sim, run, notices, pending, step };
}

type Run = ReturnType<typeof start>;

/**
 * Plays the approach as a player would: surfaced at full ahead, steering every half minute for a
 * point `leadM` ahead of the latest report's dead-reckoned position, until `standoffM` west of
 * the reported track.
 */
function closeOnReports(
  { run, pending, step }: Run,
  leadM: number,
  standoffM: number,
): SimulationSnapshot {
  pending.push({ type: 'setEngineOrder', order: 'aheadFull' });
  let s = step();
  for (let i = 0; i < 3600 / DT && !run.withdrawing && !s.submarine.pressure?.imploded; i++) {
    if (i % (30 / DT) === 0 && run.reports.length > 0) {
      const report = run.reports.at(-1)!;
      const at = estimatedPosition(report, s.timeS);
      const rad = (report.courseDeg * Math.PI) / 180;
      const aim = { x: at.x + Math.sin(rad) * leadM, z: at.z + Math.cos(rad) * leadM };
      pending.push({ type: 'setHeading', headingDeg: bearingDeg(s.submarine.positionM, aim) });
    }
    s = step();
    if (run.result || s.submarine.positionM.x > run.reports[0]!.positionM.x - standoffM) break;
  }
  return s;
}

/** Real simulation, real torpedoes: the mission must be winnable through ordinary orders. */
describe('Happy Times playthrough (simulation only)', () => {
  it(
    'closes on radio reports, sinks with torpedoes from periscope depth, withdraws west and succeeds',
    { timeout: 180_000 },
    () => {
      const game = start();
      const { sim, run, notices, pending, step } = game;
      let s = closeOnReports(game, 4000, 2500);
      expect(notices[0]).toBe('report');
      const approachS = s.timeS;
      expect(run.result).toBeNull();

      // Ahead of the convoy and west of its track: bow east, stop, periscope depth, doors open.
      pending.push(
        { type: 'setHeading', headingDeg: 90 },
        { type: 'setEngineOrder', order: 'allStop' },
        { type: 'setDepth', depthM: 12 },
      );
      while (s.submarine.depthM < 10 || Math.abs(s.submarine.headingDeg - 90) > 2) s = step();
      pending.push({ type: 'toggleTorpedoDoor' }, { type: 'setPeriscope', raised: true });

      // Fire only with a merchant close ahead of the bow, as the columns cross it.
      for (let i = 0; i < 1500 / DT && run.merchants === 0; i++) {
        s = step();
        const sub = s.submarine;
        const target = s.ships.some(
          (ship) =>
            ship.shipClass === 'merchantCargo' &&
            ship.damageState !== 'sunk' &&
            Math.hypot(ship.positionM.x - sub.positionM.x, ship.positionM.z - sub.positionM.z) <
              2500 &&
            Math.abs(bearingDeg(sub.positionM, ship.positionM) - sub.headingDeg) < 4,
        );
        if (target && sub.torpedoDoorState === 'OPEN' && canLaunchTorpedo(sub, sim.config))
          pending.push({ type: 'launchTorpedo' });
      }
      expect(notices).toContain('sighted');
      expect(run.merchants).toBeGreaterThan(0);
      expect(s.submarine.pressure?.imploded).toBeFalsy();

      // Shortcut the rest of the quota through the structural damage path, not the ledger.
      let quota = run.grt;
      for (const ship of s.ships) {
        if (quota >= mission.objectives.merchantGrt) break;
        if (ship.shipClass !== 'merchantCargo' || ship.damageState === 'sunk') continue;
        pending.push({ type: 'debugSetVessel', shipId: ship.id, integrity: 0 });
        quota += ship.tonnageGrt ?? 0;
      }
      for (let i = 0; i < 600 / DT && !run.withdrawing; i++) s = step();
      expect(run.withdrawing).toBe(true);
      expect(run.result).toBeNull();

      pending.push(
        { type: 'toggleTorpedoDoor' },
        { type: 'setPeriscope', raised: false },
        { type: 'setDepth', depthM: 40 },
        { type: 'setHeading', headingDeg: 270 },
        { type: 'setEngineOrder', order: 'aheadFull' },
      );
      for (let i = 0; i < 1800 / DT && !run.result; i++) s = step();
      expect(run.result).toMatchObject({ outcome: 'success' });
      expect(run.result!.grt).toBeGreaterThanOrEqual(mission.objectives.merchantGrt);
      expect(run.result!.hits).toBeGreaterThan(0);
      // Allow 45–90 seconds at 8x to manoeuvre before diving for the attack.
      expect(approachS / 8).toBeGreaterThan(45);
      expect(approachS / 8).toBeLessThan(90);
    },
  );

  it(
    'brings the escort onto a boat that closes and attacks on the surface, ending as lost',
    { timeout: 180_000 },
    () => {
      const game = start();
      const { sim, run, pending, step } = game;
      let s = closeOnReports(game, 4000, 2500);
      pending.push({ type: 'toggleTorpedoDoor' });
      // Stays surfaced, steering straight at the nearest merchant and firing when it bears.
      for (let i = 0; i < 1800 / DT && !run.result; i++) {
        s = step();
        const sub = s.submarine;
        const near = s.ships
          .filter((ship) => ship.shipClass === 'merchantCargo' && ship.damageState !== 'sunk')
          .map((ship) => ({
            ship,
            range: Math.hypot(
              ship.positionM.x - sub.positionM.x,
              ship.positionM.z - sub.positionM.z,
            ),
          }))
          .sort((a, b) => a.range - b.range)[0];
        if (!near) continue;
        const bearing = bearingDeg(sub.positionM, near.ship.positionM);
        if (i % (5 / DT) === 0) pending.push({ type: 'setHeading', headingDeg: bearing });
        if (
          near.range < 2000 &&
          Math.abs(bearing - sub.headingDeg) < 4 &&
          sub.torpedoDoorState === 'OPEN' &&
          canLaunchTorpedo(sub, sim.config)
        )
          pending.push({ type: 'launchTorpedo' });
      }
      expect(s.diveState).toBe('surfaced');
      expect(run.result).toMatchObject({ outcome: 'lost', damage: 1 });
    },
  );
});
