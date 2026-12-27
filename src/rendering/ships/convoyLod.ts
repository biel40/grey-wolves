import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import type { NavalShipState } from '../../simulation/types.ts';
import type { NavalEffects, ShipEffectsEmitter } from '../naval/navalEffects.ts';
import { profileForShipClass } from '../naval/shipProfiles.ts';
import { hashSeed } from '../naval/sinkingController.ts';
import { box, cylinder, extrude, MeshBuilder } from '../uboat/meshBuilder.ts';
import { sampleWaveHeight, DEFAULT_WAVE_COMPONENTS } from '../waves.ts';
import { createFoamTexture } from '../wake.ts';
import type { LightingConfig } from '../lighting.ts';

type ManifestType = NonNullable<NavalShipState['convoyType']>;
const DETAIL_M = 570;
const RELEASE_FACTOR = 1.28;
export function convoyDetailRange(scale: number, zoom: number, detailed: boolean): number {
  return DETAIL_M * scale * Math.sqrt(Math.max(1, zoom)) * (detailed ? RELEASE_FACTOR : 1);
}

/** Vary the load line and topsides without stretching the combat hull or moving the guns. */
export function convoyLoad(type: ManifestType, seed: number) {
  const load = (seed & 255) / 255;
  return {
    height:
      type === 'flower'
        ? 0.88
        : type === 'small'
          ? 0.91
          : type === 'heavy'
            ? 1.06
            : type === 'transport'
              ? 1.09
              : 1,
    draft: (load - 0.5) * 0.62 + (type === 'heavy' || type === 'tanker' ? 0.22 : 0),
    exhaust: 0.68 + (0.56 * ((seed >>> 8) & 255)) / 255,
  };
}

/** One shared, single-material waterline model per silhouette. Metres in the class hull frame. */
function buildProfile(
  ship: NavalShipState,
  type: ManifestType,
  scene: Scene,
  material: StandardMaterial,
) {
  const b = new MeshBuilder();
  const { halfBeamM: w, halfLengthM: l, freeboardM: d } = ship.hull;
  const block = (width: number, height: number, length: number, y: number, z: number, x = 0) =>
    b.place({ x, y, z }, box(b, width, height, length));
  const funnel = (z: number, top: number, r: number) => b.place({ z }, cylinder(b, r, d, top, 9));
  const mast = (z: number, top: number) => {
    b.place({ z }, cylinder(b, 0.32, d, top, 5));
    block(7, 0.33, 0.36, top - 3, z);
  };
  const half: [number, number][] = [
    [0, -l],
    [w * 0.73, -l * 0.91],
    [w, -l * 0.56],
    [w, l * 0.56],
    [w * 0.67, l * 0.79],
  ];
  const outline: [number, number][] = [
    ...half,
    [0, l],
    ...half
      .slice(1)
      .reverse()
      .map(([x, z]): [number, number] => [-x, z]),
  ];
  b.place({ rx: Math.PI / 2, y: d / 2 - 3 }, extrude(b, outline, d + 6));
  b.shade((_x, y) => (y < 0 ? 0.36 : 0.74));
  block(w * 1.35, 1.8, l * 0.27, d + 0.8, l * 0.69);
  if (ship.shipClass === 'merchantCargo') {
    block(14, 5, 23, 7, 0);
    block(11, 4, 11, 11.4, 6);
    block(13, 1.55, 7, 13.7, 7);
    funnel(-5, 19.7, type === 'tanker' ? 2.15 : 1.55);
    for (const z of [-28, 28]) {
      mast(z, type === 'tanker' ? 15 : type === 'small' || type === 'rescue' ? 20 : 26);
      if (type === 'tanker') block(4, 1.1, 29, 5.7, z);
      else if (type === 'transport' || type === 'rescue')
        block(12, type === 'transport' ? 5 : 3, 18, 6.8, z);
      else if (type === 'heavy' || (type === 'medium' && z > 0)) block(10, 3.8, 14, 6.5, z);
    }
  } else {
    const corvette = type === 'flower';
    block(9, 4, 22, 5, 11);
    block(8, 4.7, 9, 9, 15);
    mast(11, corvette ? 18 : 23);
    funnel(-4, 15, corvette ? 2.2 : 1.5);
    if (!corvette) {
      funnel(4, 16, 1.65);
      mast(-19, 16);
    }
    block(7, 3, 14, 5, -21);
    for (const side of [-1, 1]) {
      block(4.5, 2.7, 5, 6, side * l * 0.71);
      block(0.55, 0.55, 6, 6.3, side * l * 0.8);
    }
  }
  const mesh = new Mesh('convoyLod_' + type + '_' + ship.shipClass, scene);
  const vertices = new VertexData();
  const data = b.toMeshData();
  vertices.positions = data.positions;
  vertices.normals = data.normals;
  vertices.indices = data.indices;
  vertices.colors = data.colors;
  vertices.applyToMesh(mesh);
  mesh.material = material;
  mesh.isVisible = false;
  mesh.isPickable = false;
  return mesh;
}

interface DistantShip {
  readonly mesh: InstancedMesh;
  readonly wake: InstancedMesh;
  readonly emitter: ShipEffectsEmitter;
  readonly load: ReturnType<typeof convoyLoad>;
}

/** Near wakes store a curved history. At range a single tapered strip follows each stern. */
function buildWash(scene: Scene, lighting: LightingConfig) {
  const mesh = new Mesh('convoy_sternWake', scene);
  const mat = new StandardMaterial('convoyWash', scene);
  mat.disableLighting = true;
  mat.emissiveColor.copyFrom(lighting.foamColor);
  mat.specularColor.setAll(0);
  mat.opacityTexture = createFoamTexture(scene, 'convoyWash');
  mat.disableDepthWrite = true;
  mat.backFaceCulling = false;
  mat.zOffset = -2;
  mat.alpha = 0.85;
  const strip = new VertexData();
  strip.positions = [-4, 0, 0, 4, 0, 0, -13, 0, -36, 13, 0, -36, -23, 0, -125, 23, 0, -125];
  strip.uvs = [0, 0, 1, 0, 0, 1.6, 1, 1.6, 0, 6, 1, 6];
  strip.indices = [0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5];
  strip.colors = [
    1, 1, 1, 0.95, 1, 1, 1, 0.95, 1, 1, 1, 0.51, 1, 1, 1, 0.51, 1, 1, 1, 0, 1, 1, 1, 0,
  ];
  strip.applyToMesh(mesh);
  mesh.hasVertexAlpha = true;
  mesh.material = mat;
  mesh.isVisible = false;
  mesh.isPickable = false;
  mesh.alphaIndex = 200;
  return mesh;
}

/** Full section meshes, interiors, collision proxies and animation are only needed nearby or on damage. */
export class ConvoyLod {
  readonly #sources = new Map<string, Mesh>();
  readonly #ships = new Map<string, DistantShip>();
  readonly #material: StandardMaterial;
  readonly #wash: Mesh;
  readonly #scene: Scene;
  readonly #naval: NavalEffects;
  constructor(scene: Scene, naval: NavalEffects, lighting: LightingConfig) {
    this.#scene = scene;
    this.#naval = naval;
    this.#wash = buildWash(scene, lighting);
    this.#material = new StandardMaterial('convoyIron', scene);
    this.#material.diffuseColor.set(0.25, 0.28, 0.31);
    this.#material.emissiveColor.set(0.061, 0.079, 0.095);
    this.#material.specularColor.set(0.13, 0.15, 0.16);
    this.#material.specularPower = 48;
  }
  get count() {
    return this.#ships.size;
  }
  update(ship: NavalShipState, type: ManifestType, timeS: number, showWash: boolean) {
    let record = this.#ships.get(ship.id);
    if (!record) {
      const key = type + ship.shipClass;
      let source = this.#sources.get(key);
      if (!source) {
        source = buildProfile(ship, type, this.#scene, this.#material);
        this.#sources.set(key, source);
      }
      const mesh = source.createInstance('convoy_' + ship.id);
      mesh.isPickable = false;
      const load = convoyLoad(type, hashSeed(ship.id));
      mesh.scaling.y = load.height;
      const emitter = this.#naval.createShipEmitter(profileForShipClass(ship.shipClass));
      emitter.setFunnels([[0, ship.shipClass === 'merchantCargo' ? 19.8 : 15, -5]], 1.65);
      const wake = this.#wash.createInstance(ship.id + '_sternWake');
      wake.alphaIndex = this.#wash.alphaIndex;
      wake.isPickable = false;
      record = { mesh, emitter, load, wake };
      this.#ships.set(ship.id, record);
    }
    const { mesh, emitter: e, load, wake } = record;
    const { x, z } = ship.positionM;
    const h = ship.headingDeg * DEG_TO_RAD;
    const heave = sampleWaveHeight(x, z, timeS, DEFAULT_WAVE_COMPONENTS);
    mesh.position.set(x, heave * 0.42 - load.draft, z);
    mesh.rotation.y = h;
    wake.isVisible = showWash && ship.speedMps > 0.4;
    if (wake.isVisible) {
      const stern = ship.hull.halfLengthM - 3;
      wake.position.set(x - stern * Math.sin(h), 0.21, z - stern * Math.cos(h));
      wake.rotation.y = h;
      wake.scaling.z = clamp(ship.speedMps / 5, 0.1, 1.6);
    }
    e.world.copyFrom(mesh.computeWorldMatrix(true));
    e.foamX = x;
    e.foamZ = z;
    e.headingRad = h;
    e.velX = Math.sin(h) * ship.speedMps;
    e.velZ = Math.cos(h) * ship.speedMps;
    e.funnelExhaust[0] = clamp((0.15 + ship.speedMps * 0.14) * load.exhaust, 0, 1);
    e.funnelSoot[0] = 0.78;
  }
  remove(id: string) {
    const rec = this.#ships.get(id);
    if (!rec) return;
    rec.mesh.dispose();
    rec.wake.dispose();
    this.#naval.releaseShipEmitter(rec.emitter);
    this.#ships.delete(id);
  }
  prune(seen: ReadonlySet<string>) {
    for (const id of this.#ships.keys()) if (!seen.has(id)) this.remove(id);
  }
  dispose() {
    for (const id of this.#ships.keys()) this.remove(id);
    for (const mesh of this.#sources.values()) mesh.dispose();
    this.#sources.clear();
    this.#material.dispose();
    this.#wash.dispose(false, true);
  }
}
