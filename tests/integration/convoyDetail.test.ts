import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { afterEach, describe, expect, it } from 'vitest';
import { createMissionScenario, MISSIONS } from '../../src/gameplay/missions.ts';
import { GameRenderer } from '../../src/rendering/gameRenderer.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command } from '../../src/simulation/types.ts';

const DT = 1 / 30;

describe('convoy detail streaming (NullEngine)', () => {
  let renderer: GameRenderer | null = null;
  let engine: NullEngine | null = null;
  afterEach(() => {
    renderer?.dispose();
    engine?.dispose();
    renderer = engine = null;
  });

  /** The boat waits inside the convoy, where zooming in brings many hulls into detail range. */
  function insideConvoy() {
    const scenario = createMissionScenario(MISSIONS[1]);
    const { x, z } = scenario.initialShips![14]!.positionM;
    const sim = new Simulation(
      { ...scenario.initialSubmarine, positionM: { x: x - 300, z: z + 200 } },
      undefined,
      scenario.initialShips,
      { groups: scenario.initialGroups!, groupConfig: scenario.groupConfig! },
    );
    engine = new NullEngine();
    renderer = new GameRenderer(engine, {
      attachCameraControls: false,
      fixedDtS: DT,
      quality: 'high',
      lighting: 'night',
      atlanticFogDensity: 0.000145,
    });
    const view = renderer;
    let current = sim.snapshot;
    return {
      ships: () => current.ships,
      frame(commands: Command[] = []) {
        const previous = current;
        current = sim.step(DT, commands);
        view.render(previous, current, 1, DT);
      },
      /** Ships still drawn as a shared distant silhouette. */
      distant: () =>
        new Set(
          current.ships
            .filter((s) => view.scene.getMeshByName('convoy_' + s.id) !== null)
            .map((s) => s.id),
        ),
    };
  }

  it('builds at most one full hull per frame when the periscope zooms in, nearest first', () => {
    const { ships, frame, distant } = insideConvoy();
    frame([{ type: 'setPeriscope', raised: true }]);
    for (let i = 0; i < 30; i++) frame();
    renderer!.setCameraMode('periscope');
    for (let i = 0; i < 30; i++) frame();
    const before = distant();
    renderer!.cycleOpticZoom();
    const order: string[] = [];
    let pending = before;
    for (let i = 0; i < 60; i++) {
      frame();
      const now = distant();
      const built = [...pending].filter((id) => !now.has(id));
      expect(built.length).toBeLessThanOrEqual(1);
      order.push(...built);
      pending = now;
    }
    expect(order.length).toBeGreaterThan(5);
    const eye = renderer!.scene.activeCamera!.globalPosition;
    const range = (id: string) => {
      const { positionM } = ships().find((s) => s.id === id)!;
      return Math.hypot(positionM.x - eye.x, positionM.z - eye.z);
    };
    for (let i = 1; i < order.length; i++)
      expect(range(order[i]!)).toBeGreaterThan(range(order[i - 1]!) - 25);
  });

  it('shows a hit ship in full detail on the same frame, without waiting for its turn', () => {
    const { ships, frame, distant } = insideConvoy();
    for (let i = 0; i < 20; i++) frame();
    const far = [...distant()].slice(0, 3);
    expect(far).toHaveLength(3);
    expect(ships().length).toBe(50);
    frame(far.map((shipId) => ({ type: 'debugSetVessel', shipId, integrity: 0.4 })));
    for (const id of far) expect(distant().has(id)).toBe(false);
  });
});
