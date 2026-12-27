import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Scene } from '@babylonjs/core/scene';
import { describe, expect, it } from 'vitest';
import { collectRefractionMeshes } from '../../src/rendering/ocean.ts';

describe('ocean refraction render list', () => {
  function setup() {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera('eye', new Vector3(0, 2, 0), scene);
    camera.setTarget(new Vector3(0, 2, 10));
    const add = (name: string, z: number) => {
      const mesh = CreateBox(name, { size: 1 }, scene);
      mesh.position.set(0, 2, z);
      mesh.computeWorldMatrix(true);
      return mesh;
    };
    const ocean = add('ocean', 5);
    const hull = add('hull', 20);
    const astern = add('astern', -20);
    const pooled = add('pooled', -20);
    pooled.alwaysSelectAsActiveMesh = true;
    add('ship_sternWake', 20);
    const seabed = add('seabedChunk_0', 20);
    const sky = add('skyDome', 20);
    scene.updateTransformMatrix(true);
    // Babylon observes the mutating methods of a render list. Filling it must not call them.
    const list: AbstractMesh[] = [astern, astern, astern, astern, astern, astern];
    list.push = () => {
      throw new Error('push marks every material in the scene as dirty');
    };
    return { engine, scene, ocean, hull, pooled, seabed, sky, list };
  }

  it('keeps only meshes in view above water, without touching observed array methods', () => {
    const { engine, scene, ocean, hull, pooled, seabed, list } = setup();
    expect(collectRefractionMeshes(scene, ocean, false, list)).toBeNull();
    expect([...list]).toEqual([hull, pooled, seabed]);
    engine.dispose();
  });

  it('adds the sky and drops the seabed when looking up from below', () => {
    const { engine, scene, ocean, hull, pooled, sky, list } = setup();
    expect(collectRefractionMeshes(scene, ocean, true, list)).toBe(sky);
    expect([...list]).toEqual([hull, pooled, sky]);
    engine.dispose();
  });
});
