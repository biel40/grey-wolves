import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';

const GRAVITY_MPS2 = 9.81;
const SHRINK_S = 0.15;

/** Ejection in the gun's elevating frame: +X starboard of the bore, +Z towards the muzzle. */
const CASINGS = Object.freeze({
  flak: {
    pool: 10,
    diameterM: 0.026,
    lengthM: 0.11,
    port: [0.11, 0.09, 0.04],
    velocity: [1.5, 1.5, 1.1],
    jitter: 0.5,
    spinRadPerS: 17,
    floorM: 1.18,
    bounce: 0.3,
    lifeS: 1.1,
  },
  deckGun: {
    pool: 3,
    diameterM: 0.1,
    lengthM: 0.42,
    port: [0, 0, -1.05],
    velocity: [0.15, 0.35, -2.5],
    jitter: 0.35,
    spinRadPerS: 5,
    floorM: 1.22,
    bounce: 0.28,
    lifeS: 2.4,
  },
} as const);

export type CasingKind = keyof typeof CASINGS;
const KINDS: readonly CasingKind[] = ['flak', 'deckGun'];

interface Casing {
  readonly mesh: Mesh;
  firedAtS: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  spin: number;
}

/**
 * Pooled spent brass, posed in the hull frame as a function of time so it follows the boat and
 * freezes on pause. Allocation-free after construction.
 */
export class GunCasings {
  readonly #pools: Record<CasingKind, Casing[]> = { flak: [], deckGun: [] };
  readonly #next: Record<CasingKind, number> = { flak: 0, deckGun: 0 };
  readonly #material: StandardMaterial;
  #seed = 4057;

  constructor(scene: Scene, parent: TransformNode) {
    // A trace of emission keeps the brass readable against the sea at night.
    const material = new StandardMaterial('uboat_casingMat', scene);
    material.diffuseColor = new Color3(0.86, 0.62, 0.26);
    material.specularColor = new Color3(0.9, 0.75, 0.45);
    material.emissiveColor = new Color3(0.3, 0.2, 0.07);
    this.#material = material;
    for (const kind of KINDS) {
      const cfg = CASINGS[kind];
      for (let i = 0; i < cfg.pool; i++) {
        const mesh = CreateCylinder(
          `uboat_casing_${kind}_${i}`,
          {
            height: cfg.lengthM,
            diameterBottom: cfg.diameterM,
            diameterTop: cfg.diameterM * 0.8,
            tessellation: 10,
          },
          scene,
        );
        mesh.material = material;
        mesh.parent = parent;
        mesh.isPickable = false;
        mesh.setEnabled(false);
        this.#pools[kind].push({
          mesh,
          firedAtS: Infinity,
          x: 0,
          y: 0,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          yaw: 0,
          spin: 0,
        });
      }
    }
  }

  /** Throws one case from the gun whose trunnion is at `(px, py, pz)` in the hull frame. */
  eject(
    kind: CasingKind,
    px: number,
    py: number,
    pz: number,
    azimuthRad: number,
    elevationRad: number,
    timeS: number,
  ): void {
    const cfg = CASINGS[kind];
    const pool = this.#pools[kind];
    const c = pool[this.#next[kind]]!;
    this.#next[kind] = (this.#next[kind] + 1) % pool.length;
    const ca = Math.cos(azimuthRad);
    const sa = Math.sin(azimuthRad);
    const ce = Math.cos(elevationRad);
    const se = Math.sin(elevationRad);
    const [lx, ly, lz] = cfg.port;
    const forward = lz * ce - ly * se;
    c.x = px + lx * ca + forward * sa;
    c.y = py + ly * ce + lz * se;
    c.z = pz - lx * sa + forward * ca;
    const side = cfg.velocity[0] + this.#jitter(cfg.jitter);
    const along = cfg.velocity[2] + this.#jitter(cfg.jitter);
    c.vx = side * ca + along * sa;
    c.vy = cfg.velocity[1] + this.#jitter(cfg.jitter);
    c.vz = along * ca - side * sa;
    c.yaw = azimuthRad;
    c.spin = cfg.spinRadPerS * (1 + this.#jitter(0.4));
    c.firedAtS = timeS;
  }

  update(timeS: number): void {
    for (const kind of KINDS) {
      const cfg = CASINGS[kind];
      const pool = this.#pools[kind];
      for (let i = 0; i < pool.length; i++) {
        const c = pool[i]!;
        const age = timeS - c.firedAtS;
        const alive = age >= 0 && age < cfg.lifeS;
        c.mesh.setEnabled(alive);
        if (!alive) continue;
        const landS =
          (c.vy + Math.sqrt(c.vy * c.vy + 2 * GRAVITY_MPS2 * cfg.floorM)) / GRAVITY_MPS2;
        const flying = Math.min(age, landS);
        const rolling = age - flying;
        // After landing it keeps a third of its run, hops once and lies flat.
        const run = flying + (1 - Math.exp(-rolling * 3)) * 0.33;
        let drop = c.vy * flying - 0.5 * GRAVITY_MPS2 * flying * flying;
        if (rolling > 0) {
          const hop = cfg.bounce * (GRAVITY_MPS2 * landS - c.vy);
          drop += Math.max(0, hop * rolling - 0.5 * GRAVITY_MPS2 * rolling * rolling);
        }
        c.mesh.position.set(c.x + c.vx * run, c.y + drop, c.z + c.vz * run);
        c.mesh.rotation.set(
          Math.PI / 2 + (rolling > 0 ? 0 : c.spin * flying),
          c.yaw + c.spin * 0.3 * run,
          0,
        );
        c.mesh.scaling.setAll(Math.min(1, (cfg.lifeS - age) / SHRINK_S));
      }
    }
  }

  dispose(): void {
    for (const kind of KINDS) {
      for (const c of this.#pools[kind]) c.mesh.dispose(false, false);
      this.#pools[kind].length = 0;
    }
    this.#material.dispose();
  }

  #jitter(amplitude: number): number {
    this.#seed = (this.#seed * 48271) % 2147483647;
    return (this.#seed / 2147483647 - 0.5) * 2 * amplitude;
  }
}
