import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { expect, it } from 'vitest';
import { AircraftRenderer } from '../../src/rendering/aviation/aircraftRenderer.ts';
import { AIRFRAMES } from '../../src/simulation/aviationConfig.ts';
import { createFlight } from '../../src/simulation/aviation.ts';
import { buildAircraft } from '../../src/rendering/aviation/airframe.ts';

for (const model of ['sunderland', 'hudson', 'catalina', 'condor'] as const) {
  it('builds a bounded, articulated ' + model + ' and streams its silhouette', () => {
    const low = buildAircraft(model, false),
      high = buildAircraft(model, true);
    const spec = AIRFRAMES[model];
    expect(high.props.length).toBe(spec.engines);
    expect(high.body.positions.every(Number.isFinite)).toBe(true);
    const xs = high.body.positions.filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(spec.span, 1);
    expect(low.body.indices.length).toBeLessThan(high.body.indices.length / 2);
    expect(low.body.indices.length / 3).toBeLessThan(2000);
    expect(high.body.indices.length / 3).toBeLessThan(22000);
    const engine = new NullEngine(),
      scene = new Scene(engine);
    const view = new AircraftRenderer(scene);
    const p = createFlight(1, model, { x: 0, z: 100 }, 0, { x: 0, z: 0 });
    const camera = Vector3.Zero();
    view.update([], [p], 1, 1, camera, 1, 1);
    const count = scene.meshes.length;
    expect(count).toBeGreaterThan(spec.engines);
    for (let i = 0; i < 60; i++) view.update([p], [p], 1, 2 + i / 30, camera, 1, 1);
    expect(scene.meshes.length).toBe(count);
    camera.z = 5000;
    view.update([p], [p], 1, 5, camera, 1, 1);
    expect(scene.meshes.filter((m) => m.isEnabled())).toHaveLength(1);
    view.update([p], [], 1, 6, camera, 1, 1);
    expect(scene.meshes.filter((m) => m.isEnabled())).toHaveLength(0);
    view.dispose();
    expect(scene.meshes).toHaveLength(0);
    scene.dispose();
    engine.dispose();
  });
}
