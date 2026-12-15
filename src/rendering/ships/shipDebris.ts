import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
// Side effect: registers thin-instance support on Mesh (tree-shaken Babylon ships stubs).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Meshes/thinInstanceMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import type { NavalEffects } from '../naval/navalEffects.ts';
import { NAVAL_FX_CONFIG } from '../naval/navalFxConfig.ts';
import { createRng } from '../proceduralTextures.ts';
import type { QualityProfile } from '../quality.ts';
import type { MeshData } from '../uboat/meshBuilder.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import { buildMerchantModel } from './merchantGeometry.ts';
import type { MerchantMaterialSet } from './merchantShip.ts';

export type DebrisKind = 'wood' | 'crate' | 'steel';

interface DebrisPiece {
  active: boolean;
  buoyant: boolean;
  inWater: boolean;
  ageS: number;
  floatLifeS: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  vrz: number;
  scale: number;
  phase: number;
}

interface DebrisChannel {
  readonly kind: DebrisKind;
  readonly mesh: Mesh;
  readonly matrices: Float32Array;
  readonly pieces: DebrisPiece[];
  cursor: number;
}

const GRAVITY = 9.81;
const SINK_FLOOR_Y = -55;

/**
 * Pooled, GPU thin-instanced 3D wreckage & buoyant flotsam (3 draw calls total: splintered
 * hatch planks, wooden cargo crates, twisted steel hull plates). Allocation-free per frame.
 *
 * Pieces fly ballistically from torpedo blasts or hull fractures, splash into the sea, and
 * either bob & drift on the Atlantic waves as flotsam (wood/crates) or tumble down into the
 * depths (torn steel plates).
 */
export class ShipDebrisPool implements Disposable {
  readonly #naval: NavalEffects;
  readonly #waves: readonly WaveComponent[];
  readonly #channels: Readonly<Record<DebrisKind, DebrisChannel>>;
  readonly #rng = createRng(1947);
  #quality = 1;
  #disposed = false;

  constructor(
    scene: Scene,
    materials: MerchantMaterialSet,
    naval: NavalEffects,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#naval = naval;
    this.#waves = waves;
    const model = buildMerchantModel();
    this.#channels = {
      wood: this.#makeChannel(
        scene,
        'merchantDebrisWood',
        model.woodDebrisMesh,
        materials.bySlot.palette,
        56,
        true,
      ),
      crate: this.#makeChannel(
        scene,
        'merchantDebrisCrate',
        model.crateDebrisMesh,
        materials.bySlot.palette,
        28,
        true,
      ),
      steel: this.#makeChannel(
        scene,
        'merchantDebrisSteel',
        model.steelDebrisMesh,
        materials.bySlot.damage,
        44,
        false,
      ),
    };
  }

  get activeCount(): number {
    let n = 0;
    for (const ch of Object.values(this.#channels)) {
      for (const p of ch.pieces) if (p.active) n++;
    }
    return n;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = profile.navalFxScale;
  }

  /** Launches a mix of splintered wood, crates and torn steel plates from a world impact/fracture point. */
  spawnBurst(
    x: number,
    y: number,
    z: number,
    outX: number,
    outZ: number,
    woodCount: number,
    crateCount: number,
    steelCount: number,
    power = 1,
  ): void {
    if (this.#disposed || !this.#naval.isLayerEnabled('debris')) return;
    const scaleCount = (n: number): number =>
      n <= 0 ? 0 : Math.max(1, Math.round(n * this.#quality));
    this.#spawnKind('wood', x, y, z, outX, outZ, scaleCount(woodCount), power);
    this.#spawnKind('crate', x, y, z, outX, outZ, scaleCount(crateCount), power * 0.85);
    this.#spawnKind('steel', x, y, z, outX, outZ, scaleCount(steelCount), power * 0.95);
  }

  /** Releases all active debris & flotsam (dev sandbox reset). */
  clear(): void {
    for (const ch of Object.values(this.#channels)) {
      for (const p of ch.pieces) p.active = false;
      this.#parkIdle(ch);
    }
  }

  /** Advances ballistic flight, splashes, wave-bobbing flotsam and sinking steel. Allocation-free. */
  update(timeS: number, dtS: number): void {
    if (this.#disposed) return;
    const dt = Math.min(0.1, Math.max(0, dtS));
    const windX = NAVAL_FX_CONFIG.windXMps * 0.14;
    const windZ = NAVAL_FX_CONFIG.windZMps * 0.14;

    for (const ch of Object.values(this.#channels)) {
      let drawn = 0;
      const pieces = ch.pieces;
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i]!;
        if (!p.active) continue;

        if (dt > 0) {
          p.ageS += dt;
          const waveY = sampleWaveHeight(p.x, p.z, timeS, this.#waves);

          if (!p.inWater) {
            const drag = p.buoyant ? 0.34 : 0.14;
            const damp = Math.exp(-drag * dt);
            p.vx *= damp;
            p.vz *= damp;
            p.vy -= GRAVITY * dt;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.z += p.vz * dt;
            p.rx += p.vrx * dt;
            p.ry += p.vry * dt;
            p.rz += p.vrz * dt;

            if (p.y <= waveY) {
              p.inWater = true;
              const speed = Math.abs(p.vy);
              if (speed > 3.5) {
                this.#naval.spawnSplash(p.x, p.z, Math.min(1.4, 0.35 + speed * 0.05));
              }
              if (p.buoyant) {
                p.y = waveY - 0.15;
                p.vx *= 0.22;
                p.vz *= 0.22;
                p.vy *= 0.15;
                p.vrx *= 0.18;
                p.vry *= 0.2;
                p.vrz *= 0.18;
              } else {
                p.vx *= 0.25;
                p.vz *= 0.25;
                p.vy = -1.6 - this.#rng() * 1.1;
                p.vrx *= 0.3;
                p.vry *= 0.3;
                p.vrz *= 0.3;
              }
            }
          } else if (p.buoyant) {
            // Buoyant flotsam: bobs on the displaced wave surface & drifts slowly downwind, then waterlogs.
            const waterlogged = p.ageS > p.floatLifeS;
            if (waterlogged) {
              p.vy = Math.max(-1.2, p.vy - 0.38 * dt);
              p.y += p.vy * dt;
              // Smoothly shrink waterlogged flotsam as it sinks beneath the surface so it never pops out.
              const fadeDepth = Math.max(0, waveY - p.y - 2.5);
              if (fadeDepth > 14) {
                p.active = false;
                continue;
              }
            } else {
              const targetY = waveY - 0.08 + Math.sin(timeS * 2.1 + p.phase) * 0.08;
              const spring = (targetY - p.y) * 9 - p.vy * 4.2;
              p.vy += spring * dt;
              p.y += p.vy * dt;
              // Gently align planks/crates flat with the swell while bobbing.
              const waveSlopeX =
                (sampleWaveHeight(p.x + 1.5, p.z, timeS, this.#waves) - waveY) / 1.5;
              const waveSlopeZ =
                (sampleWaveHeight(p.x, p.z + 1.5, timeS, this.#waves) - waveY) / 1.5;
              p.rx += (waveSlopeZ * 0.85 - p.rx) * Math.min(1, dt * 2.5);
              p.rz += (-waveSlopeX * 0.85 - p.rz) * Math.min(1, dt * 2.5);
              p.ry += p.vry * dt;
              p.vry *= Math.exp(-dt * 0.6);
            }
            p.vx += (windX - p.vx) * Math.min(1, dt * 0.7);
            p.vz += (windZ - p.vz) * Math.min(1, dt * 0.7);
            p.x += p.vx * dt;
            p.z += p.vz * dt;
          } else {
            // Heavy steel hull shards sink slowly through the water column, tumbling softly.
            p.vx *= Math.exp(-dt * 1.3);
            p.vz *= Math.exp(-dt * 1.3);
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.z += p.vz * dt;
            p.rx += p.vrx * dt;
            p.ry += p.vry * dt;
            p.rz += p.vrz * dt;
            if (p.y < SINK_FLOOR_Y) {
              p.active = false;
              continue;
            }
          }
        }

        let drawScale = p.scale;
        if (p.inWater) {
          if (p.buoyant && p.ageS > p.floatLifeS) {
            const waveY = sampleWaveHeight(p.x, p.z, timeS, this.#waves);
            const fade = Math.max(0, 1 - Math.max(0, waveY - p.y - 2.5) / 14);
            drawScale *= fade;
          } else if (!p.buoyant && p.y < -28) {
            drawScale *= Math.max(0, 1 - (-28 - p.y) / 27);
          }
        }
        writeMatrix(ch.matrices, drawn * 16, p.x, p.y, p.z, p.rx, p.ry, p.rz, drawScale);
        drawn++;
      }

      if (drawn > 0 && this.#naval.isLayerEnabled('debris')) {
        ch.mesh.isVisible = true;
        ch.mesh.thinInstanceCount = drawn;
        ch.mesh.thinInstanceBufferUpdated('matrix');
      } else {
        this.#parkIdle(ch);
      }
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const ch of Object.values(this.#channels)) {
      ch.mesh.dispose(false, false);
    }
  }

  #spawnKind(
    kind: DebrisKind,
    x: number,
    y: number,
    z: number,
    outX: number,
    outZ: number,
    count: number,
    power: number,
  ): void {
    const ch = this.#channels[kind];
    const len = ch.pieces.length;
    for (let i = 0; i < count; i++) {
      const p = ch.pieces[ch.cursor % len]!;
      ch.cursor++;
      const a = this.#rng() * Math.PI * 2;
      const spread = (4.5 + this.#rng() * 15) * power;
      const bias = (5.5 + this.#rng() * 9.5) * power;
      p.active = true;
      p.inWater = false;
      p.ageS = 0;
      p.floatLifeS = 105 + this.#rng() * 65;
      p.x = x + (this.#rng() - 0.5) * 4.5;
      p.y = y + this.#rng() * 3.5;
      p.z = z + (this.#rng() - 0.5) * 5.5;
      p.vx = Math.cos(a) * spread + outX * bias;
      p.vy = (10 + this.#rng() * 22) * power;
      p.vz = Math.sin(a) * spread + outZ * bias;
      p.rx = this.#rng() * Math.PI * 2;
      p.ry = this.#rng() * Math.PI * 2;
      p.rz = this.#rng() * Math.PI * 2;
      p.vrx = (this.#rng() - 0.5) * 11;
      p.vry = (this.#rng() - 0.5) * 9;
      p.vrz = (this.#rng() - 0.5) * 11;
      p.scale = 0.85 + this.#rng() * 0.95;
      p.phase = this.#rng() * Math.PI * 2;
    }
  }

  #makeChannel(
    scene: Scene,
    name: string,
    data: MeshData,
    material: MerchantMaterialSet['bySlot'][keyof MerchantMaterialSet['bySlot']],
    capacity: number,
    buoyant: boolean,
  ): DebrisChannel {
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = data.positions;
    vd.normals = data.normals;
    vd.uvs = data.uvs;
    vd.colors = data.colors;
    vd.indices = data.indices;
    vd.applyToMesh(mesh, false);
    mesh.material = material;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    // Keep 1 zero-scale degenerate instance visible so the thin-instance PBR shader prewarms on boot.
    mesh.isVisible = true;

    const matrices = new Float32Array(capacity * 16);
    writeMatrix(matrices, 0, 0, -1000, 0, 0, 0, 0, 0);
    mesh.thinInstanceSetBuffer('matrix', matrices, 16, false);
    mesh.thinInstanceCount = 1;

    const pieces: DebrisPiece[] = Array.from({ length: capacity }, () => ({
      active: false,
      buoyant,
      inWater: false,
      ageS: 0,
      floatLifeS: 110,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      vrx: 0,
      vry: 0,
      vrz: 0,
      scale: 1,
      phase: 0,
    }));

    return {
      kind: buoyant ? (name.includes('Crate') ? 'crate' : 'wood') : 'steel',
      mesh,
      matrices,
      pieces,
      cursor: 0,
    };
  }

  #parkIdle(ch: DebrisChannel): void {
    writeMatrix(ch.matrices, 0, 0, -1000, 0, 0, 0, 0, 0);
    ch.mesh.isVisible = true;
    ch.mesh.thinInstanceCount = 1;
    ch.mesh.thinInstanceBufferUpdated('matrix');
  }
}

/** Writes column-major Babylon transform matrix (T * Ry * Rx * Rz * S) directly into `out`. */
function writeMatrix(
  out: Float32Array,
  o: number,
  x: number,
  y: number,
  z: number,
  rx: number,
  ry: number,
  rz: number,
  s: number,
): void {
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  // Babylon left-handed Y-X-Z Euler rotation matrix (row-vector convention).
  const r00 = (cy * cz + sy * sx * sz) * s;
  const r01 = cx * sz * s;
  const r02 = (-sy * cz + cy * sx * sz) * s;
  const r10 = (-cy * sz + sy * sx * cz) * s;
  const r11 = cx * cz * s;
  const r12 = (sy * sz + cy * sx * cz) * s;
  const r20 = sy * cx * s;
  const r21 = -sx * s;
  const r22 = cy * cx * s;

  out[o] = r00;
  out[o + 1] = r01;
  out[o + 2] = r02;
  out[o + 3] = 0;
  out[o + 4] = r10;
  out[o + 5] = r11;
  out[o + 6] = r12;
  out[o + 7] = 0;
  out[o + 8] = r20;
  out[o + 9] = r21;
  out[o + 10] = r22;
  out[o + 11] = 0;
  out[o + 12] = x;
  out[o + 13] = y;
  out[o + 14] = z;
  out[o + 15] = 1;
}
