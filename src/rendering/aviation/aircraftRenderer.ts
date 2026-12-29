import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Flight } from '../../simulation/aviationTypes.ts';
import type { Model } from '../../simulation/aviationConfig.ts';
import { DEG_TO_RAD, shortestHeadingDeltaDeg } from '../../simulation/math.ts';
import type { MeshData } from '../uboat/meshBuilder.ts';
import type { NavalEffects } from '../naval/navalEffects.ts';
import { buildAircraft } from './airframe.ts';

const DETAIL_M = 1050;
const CULL_M = 11500;
const SMOKE_INTERVAL = 0.085;
type View = {
  model: Model;
  id: number;
  far: Mesh;
  near: Mesh | null;
  props: Mesh[];
  seen: boolean;
  detailed: boolean;
  lastSmoke: number;
};

function mesh(scene: Scene, name: string, data: MeshData, material: StandardMaterial) {
  const m = new Mesh(name, scene);
  const vertices = new VertexData();
  vertices.positions = data.positions;
  vertices.indices = data.indices;
  vertices.colors = data.colors;
  vertices.normals = data.normals;
  vertices.applyToMesh(m);
  m.material = material;
  m.isPickable = false;
  return m;
}

// One silhouette per concurrent instance of each type. Near geometry is built only on first approach.
export class AircraftRenderer {
  readonly #pool: View[] = [];
  readonly #material: StandardMaterial;
  readonly #scene: Scene;
  constructor(scene: Scene) {
    this.#scene = scene;
    this.#material = new StandardMaterial('aircraft enamel', scene);
    this.#material.specularColor.setAll(0.14);
    this.#material.specularPower = 28;
  }
  #acquire(p: Flight) {
    for (let i = 0; i < this.#pool.length; i++) {
      const v = this.#pool[i]!;
      if (v.id === p.id) return v;
    }
    for (let i = 0; i < this.#pool.length; i++) {
      const v = this.#pool[i]!;
      if (v.id === 0 && v.model === p.model) {
        v.id = p.id;
        v.lastSmoke = -1;
        return v;
      }
    }
    const low = buildAircraft(p.model, false);
    const far = mesh(this.#scene, p.model + ' distant', low.body, this.#material);
    const view: View = {
      id: p.id,
      model: p.model,
      far,
      near: null,
      props: [],
      seen: false,
      detailed: false,
      lastSmoke: -1,
    };
    this.#pool.push(view);
    return view;
  }
  #detail(v: View) {
    const high = buildAircraft(v.model, true);
    const body = mesh(this.#scene, v.model, high.body, this.#material);
    v.near = body;
    for (const pivot of high.props) {
      const blade =
        v.props[0]?.clone('propeller', body) ??
        mesh(this.#scene, 'propeller', high.blade!, this.#material);
      blade.parent = body;
      blade.position.copyFromFloats(pivot.x, pivot.y, pivot.z);
      v.props.push(blade);
    }
  }
  update(
    previous: readonly Flight[],
    current: readonly Flight[],
    alpha: number,
    t: number,
    camera: Vector3,
    scale: number,
    zoom: number,
    fx?: NavalEffects,
  ) {
    for (let i = 0; i < this.#pool.length; i++) this.#pool[i]!.seen = false;
    for (let i = 0; i < current.length; i++) {
      const p = current[i]!;
      const distance = Math.hypot(p.x - camera.x, p.altitudeM - camera.y, p.z - camera.z);
      if (distance > CULL_M) continue;
      const v = this.#acquire(p);
      v.seen = true;
      v.detailed =
        distance < DETAIL_M * scale * Math.sqrt(Math.max(1, zoom)) * (v.detailed ? 1.2 : 1);
      if (v.detailed && !v.near) this.#detail(v);
      v.far.setEnabled(!v.detailed);
      v.near?.setEnabled(v.detailed);
      const body = v.detailed ? v.near! : v.far;
      let a = p;
      for (let j = 0; j < previous.length; j++)
        if (previous[j]!.id === p.id) {
          a = previous[j]!;
          break;
        }
      body.position.set(
        a.x + (p.x - a.x) * alpha,
        a.altitudeM + (p.altitudeM - a.altitudeM) * alpha,
        a.z + (p.z - a.z) * alpha,
      );
      body.rotation.set(
        -Math.atan2(a.climb + (p.climb - a.climb) * alpha, p.speedMps),
        (a.headingDeg + shortestHeadingDeltaDeg(a.headingDeg, p.headingDeg) * alpha) * DEG_TO_RAD,
        -(a.bankDeg + (p.bankDeg - a.bankDeg) * alpha) * DEG_TO_RAD,
      );
      if (v.detailed) {
        for (let j = 0; j < v.props.length; j++) {
          if (j >= p.enginesOut && p.health > 0) v.props[j]!.rotation.z = t * (72 + j * 0.31) + j;
        }
      }
      if (fx && p.enginesOut && t - v.lastSmoke >= SMOKE_INTERVAL) {
        v.lastSmoke = t;
        const x = v.props[0]?.position.x ?? 0;
        fx.spawnStructuralBurst(
          body.position.x + x * Math.cos(body.rotation.y),
          body.position.y,
          body.position.z - x * Math.sin(body.rotation.y),
          'engineSmoke',
        );
      }
    }
    for (let i = 0; i < this.#pool.length; i++) {
      const v = this.#pool[i]!;
      if (!v.seen && v.id) {
        v.id = 0;
        v.far.setEnabled(false);
        v.near?.setEnabled(false);
      }
    }
  }
  dispose() {
    for (const v of this.#pool) {
      v.far.dispose();
      v.near?.dispose();
    }
    this.#pool.length = 0;
    this.#material.dispose();
  }
}
