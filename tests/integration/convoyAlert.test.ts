import { describe, it, expect } from 'vitest';
import { MISSIONS, createMissionScenario } from '../../src/gameplay/missions.ts';
import { Simulation } from '../../src/simulation/simulation.ts';

const dt = 1 / 30;
function setup(visible = false) {
  const s = createMissionScenario(MISSIONS[0]!);
  const g = s.initialShips.find((v) => v.id === 'griffin')!;
  const sim = new Simulation(
    visible
      ? {
          ...s.initialSubmarine,
          positionM: { x: g.positionM.x, z: g.positionM.z + 450 },
          depthM: 0,
        }
      : s.initialSubmarine,
    undefined,
    s.initialShips,
    { groups: s.initialGroups!, perception: s.perception!, encounters: s.encounters! },
  );
  const escort = () => sim.snapshot.ships.find((v) => v.id === 'griffin')!;
  const group = () => sim.snapshot.groups![0]!;
  const hit = (i: number) =>
    sim.step(dt, [{ type: 'debugDamageVessel', shipId: s.initialShips[i]!.id }]);
  const advance = (n: number) => {
    for (let i = 0; i < n; i++) sim.step(dt);
  };
  return { sim, escort, group, hit, advance };
}
describe('Happy Times convoy incidents', () => {
  it('responds on the first planning tick, without a fix, and escalates without calling distant patrols', () => {
    const { sim, escort, group, hit, advance } = setup();
    advance(1);
    expect(group().status).toBe('cruising');
    hit(0);
    const first = group().alertRemainingS;
    advance(1);
    expect(escort().ai?.state).toBe('INVESTIGATING');
    expect(escort().targeting?.selectedTarget).toBeNull();
    expect(escort().ai?.knowledge.lastKnownPositionM).toBeNull();
    expect(escort().ai?.knowledge.datumPositionM).toBeTruthy();
    hit(1);
    advance(1);
    expect(group().events.filter((e) => e.kind === 'contactShared')).toHaveLength(2);
    expect(group().alertRemainingS).toBeGreaterThan(first);
    advance(300);
    expect(sim.snapshot.asdicPings?.some((p) => p.inActiveHunt)).toBe(true);
    expect(
      sim.snapshot.ships.some(
        (s) =>
          s.role === 'merchant' &&
          s.damageState === 'intact' &&
          Math.abs(Math.sin((s.headingDeg * Math.PI) / 180)) > 0.02,
      ),
    ).toBe(true);
    expect(sim.snapshot.ships.find((s) => s.id === 'greyhound')?.ai?.state).toBe('PATROL');
    advance(2400);
    expect(['INVESTIGATING', 'SEARCHING']).toContain(escort().ai?.state);
    expect(escort().targeting?.selectedTarget).toBeNull();
  });
  it('confirms an unobstructed surfaced boat and alerts the formation', () => {
    const { sim, escort, group, advance } = setup(true);
    advance(90);
    expect(escort().targeting?.selectedTarget?.hasVisualLock).toBe(true);
    expect(escort().ai?.state).toBe('ENGAGING');
    expect(group().status).toBe('alerted');
    const fix = escort().ai?.knowledge.lastKnownPositionM;
    sim.step(dt, [
      { type: 'setPerceptionConfig', enabled: false },
      { type: 'debugForceContactLost', shipId: 'griffin' },
    ]);
    advance(1800);
    expect(escort().ai?.state).toBe('SEARCHING');
    expect(escort().ai?.knowledge.lastKnownPositionM).toEqual(fix);
    expect(escort().targeting?.selectedTarget).toBeNull();
  });
});
