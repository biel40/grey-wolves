// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { afterEach, describe, expect, it } from 'vitest';
import { GameRenderer } from '../../src/rendering/gameRenderer.ts';
import type { SimulationSnapshot } from '../../src/simulation/types.ts';
import { PACK_BOAT_IDS } from '../../src/simulation/packConfig.ts';
import { packSimulation, STEP_S } from '../helpers/packSimulation.ts';

/** The first tick of the mission with the allied boats alongside the player. */
function alongside(): SimulationSnapshot {
  const { snapshot } = packSimulation(1).sim;
  const { positionM: own } = snapshot.submarine;
  return {
    ...snapshot,
    wolfpack: {
      ...snapshot.wolfpack!,
      boats: snapshot.wolfpack!.boats.map((b, i) => ({
        ...b,
        submarine: { ...b.submarine, positionM: { x: own.x + 90 * (i + 1), z: own.z } },
      })),
    },
  };
}

describe('allied boats on screen (NullEngine)', () => {
  let engine: NullEngine | null = null;
  let renderer: GameRenderer | null = null;
  const open = () => {
    engine = new NullEngine();
    renderer = new GameRenderer(engine, {
      fixedDtS: STEP_S,
      attachCameraControls: false,
      lighting: 'night',
    });
    return renderer;
  };
  const draw = (view: GameRenderer, s: SimulationSnapshot, frames: number) => {
    for (let i = 0; i < frames; i++) view.render(s, s, 1, 1 / 60);
  };
  const hull = (view: GameRenderer, id: string) => view.scene.getMeshByName(`${id}_submarine`);

  afterEach(() => {
    renderer?.dispose();
    engine?.dispose();
    renderer = engine = null;
  });

  it('builds one hull per frame, sharing geometry and textures but not paint', () => {
    const view = open();
    const s = alongside();
    draw(view, s, 1);
    expect(PACK_BOAT_IDS.filter((id) => hull(view, id))).toHaveLength(1);
    draw(view, s, 6);
    const own = view.scene.getMeshByName('uboatLod0_paint')!;
    const paints = PACK_BOAT_IDS.map((id) => {
      const mesh = view.scene.getMeshByName(`${id}_uboatLod0_paint`)!;
      expect(mesh.geometry).toBe(own.geometry);
      expect(mesh.material!.getActiveTextures()).toEqual(
        expect.arrayContaining(own.material!.getActiveTextures()),
      );
      return mesh.material;
    });
    expect(new Set([...paints, own.material]).size).toBe(5);
  });

  it('releases boats that leave the scene and hides deep ones from a camera in the air', () => {
    const view = open();
    const s = alongside();
    draw(view, s, 6);
    const pack = s.wolfpack!;
    const [gone, deep, ...rest] = pack.boats;
    const next: SimulationSnapshot = {
      ...s,
      wolfpack: {
        ...pack,
        boats: [{ ...deep!, submarine: { ...deep!.submarine, depthM: 80 } }, ...rest],
      },
    };
    const meshes = view.scene.meshes.length;
    draw(view, next, 2);
    expect(hull(view, gone!.id)).toBeNull();
    expect(view.scene.meshes.length).toBeLessThan(meshes);
    expect(hull(view, deep!.id)!.isEnabled()).toBe(false);
    expect(hull(view, rest[0]!.id)!.isEnabled()).toBe(true);
  });

  it('launches allied torpedoes from their own tubes and reuses finished bodies', () => {
    const view = open();
    const s = alongside();
    draw(view, s, 6);
    const ally = s.wolfpack!.boats[2]!;
    const bodies = () => view.scene.meshes.filter((m) => /^torpedo_\d+_body$/.test(m.name));
    const shot = (id: number): SimulationSnapshot => ({
      ...s,
      torpedoes: [
        {
          id,
          ownerId: ally.id,
          positionM: { x: ally.submarine.positionM.x, z: ally.submarine.positionM.z },
          depthM: 3,
          targetDepthM: 3,
          headingDeg: ally.submarine.headingDeg,
          speedMps: 8,
          ageS: 0,
          maxLifetimeS: 90,
          distanceTravelledM: 0,
          maxRangeM: 1800,
          tubeSide: 'starboard',
          tubeIndex: 1,
        },
      ],
    });
    draw(view, shot(1), 1);
    const at = bodies()[0]!.getAbsolutePosition();
    const from = hull(view, ally.id)!.position;
    expect(Vector3.Distance(at, from)).toBeLessThan(45);
    draw(view, s, 1);
    draw(view, shot(2), 1);
    expect(bodies()).toHaveLength(1);
  });
});
