import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Meshes/thinInstanceMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../core/lifecycle.ts';
import type { LightingConfig } from './lighting.ts';
import type { QualityProfile } from './quality.ts';

const PARTICLE_STEP_S = 1 / 60;
const TEX_SIZE = 32;
const DEBRIS_COUNT = 42;

interface DebrisPiece {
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
  sx: number;
  sy: number;
  sz: number;
}

/**
 * Catastrophic submarine pressure-hull implosion visual sequence.
 *
 * Strictly distinct from a torpedo explosion:
 * - NO fireballs, NO flames, NO surface water columns.
 * - Extremely fast structural collapse (~0.22 s) with a compact high-pressure bubble &
 *   cavitation cloud, localized underwater shock disturbance, and tumbling dark hull-plate
 *   debris fragments sinking slowly under water drag.
 */
export class ImplosionEffects implements Disposable {
  readonly #bubbles: ParticleSystem;
  readonly #mist: ParticleSystem;
  readonly #bubbleTex: Texture;
  readonly #mistTex: Texture;
  readonly #emitter = new Vector3();
  readonly #debrisMesh: Mesh;
  readonly #debrisMat: PBRMaterial;
  readonly #debris: DebrisPiece[] = [];
  readonly #debrisMatrices = new Float32Array(DEBRIS_COUNT * 16);
  readonly #tmpScale = new Vector3();
  readonly #tmpPos = new Vector3();
  readonly #tmpQuat = new Quaternion();
  readonly #tmpMat = new Matrix();
  #triggered = false;
  #ageS = 0;
  #shockPending = 0;
  #scale = 1;
  #disposed = false;

  constructor(scene: Scene, profile: QualityProfile, lighting: LightingConfig) {
    this.#scale = profile.navalFxScale;
    this.#bubbleTex = createTexture(scene, 'implosionBubbleTex', (u, v) => {
      const r = Math.hypot(u, v);
      if (r >= 1) return 0;
      const rim = Math.exp(-((r - 0.72) ** 2) / 0.015);
      return Math.min(1, rim * 0.9 + (1 - r) * 0.35);
    });
    this.#mistTex = createTexture(scene, 'implosionCavitationTex', (u, v) => {
      const r = Math.hypot(u, v);
      return r >= 1 ? 0 : Math.pow(1 - r, 1.7);
    });

    // Compact pressurized air-bubble cloud escaping from the crushed pressure hull.
    const bubbles = new ParticleSystem('implosionBubbles', 480, scene);
    bubbles.particleTexture = this.#bubbleTex;
    bubbles.emitter = this.#emitter;
    bubbles.isLocal = false;
    bubbles.emitRate = 0;
    bubbles.updateSpeed = PARTICLE_STEP_S;
    bubbles.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    bubbles.minLifeTime = 1.6;
    bubbles.maxLifeTime = 5.2;
    bubbles.minSize = 0.22;
    bubbles.maxSize = 0.85;
    bubbles.minEmitPower = 1;
    bubbles.maxEmitPower = 1;
    bubbles.startPositionFunction = this.#spawnBubble;
    bubbles.startDirectionFunction = noop;
    bubbles.renderingGroupId = 1;
    bubbles.start();
    this.#bubbles = bubbles;

    // Brief dark cavitation/pressure-disturbance cloud (implosive flashless turbulence).
    const mist = new ParticleSystem('implosionDisturbance', 180, scene);
    mist.particleTexture = this.#mistTex;
    mist.emitter = this.#emitter;
    mist.isLocal = false;
    mist.emitRate = 0;
    mist.updateSpeed = PARTICLE_STEP_S;
    mist.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    mist.minLifeTime = 0.55;
    mist.maxLifeTime = 1.85;
    mist.minSize = 1.8;
    mist.maxSize = 5.2;
    mist.addSizeGradient(0, 0.45);
    mist.addSizeGradient(0.2, 1.15);
    mist.addSizeGradient(1, 1.65);
    mist.minEmitPower = 1;
    mist.maxEmitPower = 1;
    mist.startPositionFunction = this.#spawnMist;
    mist.startDirectionFunction = noop;
    mist.renderingGroupId = 1;
    mist.start();
    this.#mist = mist;

    // Pooled instanced dark bent-steel debris fragments (1 draw call via ThinInstances).
    const mat = new PBRMaterial('implosionDebrisMat', scene);
    mat.albedoColor = new Color3(0.11, 0.125, 0.13);
    mat.metallic = 0.72;
    mat.roughness = 0.68;
    mat.maxSimultaneousLights = 2;
    this.#debrisMat = mat;

    const mesh = CreateBox('implosionDebris', { width: 1, height: 0.18, depth: 1.5 }, scene);
    mesh.material = mat;
    mesh.isPickable = false;
    mesh.setEnabled(false);
    this.#debrisMesh = mesh;

    for (let i = 0; i < DEBRIS_COUNT; i++) {
      this.#debris.push({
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
        sx: 1,
        sy: 1,
        sz: 1,
      });
    }

    this.applyLighting(lighting);
  }

  get triggered(): boolean {
    return this.#triggered;
  }

  /** Fast structural collapse deformation progress in [0, 1] (completes in ~0.22 s). */
  get collapseDeformation(): number {
    if (!this.#triggered) return 0;
    return Math.min(1, this.#ageS / 0.22);
  }

  /** Consumes one-shot localized underwater pressure shock impulse for camera shake. */
  consumeShockImpulse(): number {
    const s = this.#shockPending;
    this.#shockPending = 0;
    return s;
  }

  setQuality(profile: QualityProfile): void {
    this.#scale = profile.navalFxScale;
  }

  applyLighting(lighting: LightingConfig): void {
    const u = lighting.underwaterFog;
    setFade(this.#bubbles, 0.42 + u.r * 1.4, 0.5 + u.g * 1.5, 0.54 + u.b * 1.6, 0.58);
    setFade(this.#mist, 0.14 + u.r * 0.9, 0.18 + u.g * 1.0, 0.2 + u.b * 1.1, 0.45);
  }

  /** Triggers the implosion visual sequence exactly once at the submarine's world position. */
  trigger(worldX: number, worldY: number, worldZ: number, headingRad: number): void {
    if (this.#disposed || this.#triggered) return;
    this.#triggered = true;
    this.#ageS = 0;
    this.#shockPending = 1.05;
    this.#emitter.set(worldX, worldY, worldZ);

    // Compact immediate burst (no prolonged explosion).
    const scale = Math.max(0.35, this.#scale);
    this.#bubbles.manualEmitCount = Math.round(220 * scale);
    this.#mist.manualEmitCount = Math.round(95 * scale);

    // Seed compact hull-plating debris burst along the crushed pressure hull.
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);
    let seed = 0x51a7c3;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let i = 0; i < DEBRIS_COUNT; i++) {
      const p = this.#debris[i];
      if (!p) continue;
      const along = (rand() - 0.5) * 28;
      const across = (rand() - 0.5) * 4.5;
      const vert = (rand() - 0.5) * 3.0;
      p.x = worldX + sinH * along + cosH * across;
      p.y = worldY + vert;
      p.z = worldZ + cosH * along - sinH * across;
      const angle = rand() * Math.PI * 2;
      const speed = 1.8 + rand() * 4.8;
      p.vx = Math.cos(angle) * speed;
      p.vy = (rand() - 0.6) * 2.6;
      p.vz = Math.sin(angle) * speed;
      p.rx = rand() * Math.PI * 2;
      p.ry = rand() * Math.PI * 2;
      p.rz = rand() * Math.PI * 2;
      p.vrx = (rand() - 0.5) * 3.4;
      p.vry = (rand() - 0.5) * 3.4;
      p.vrz = (rand() - 0.5) * 3.4;
      p.sx = 0.45 + rand() * 1.15;
      p.sy = 0.35 + rand() * 0.9;
      p.sz = 0.5 + rand() * 1.4;
    }
    this.#syncDebrisInstances();
    this.#debrisMesh.setEnabled(true);
  }

  update(worldX: number, worldY: number, worldZ: number, simDtS: number): void {
    if (this.#disposed || !this.#triggered) return;
    const step = simDtS > 0 ? PARTICLE_STEP_S : 0;
    this.#bubbles.updateSpeed = step;
    this.#mist.updateSpeed = step;
    this.#emitter.set(worldX, worldY, worldZ);

    if (simDtS <= 0) return;
    this.#ageS += simDtS;

    // Short tapering residual bubbles escaping the sinking wreck (dies down after ~5 s).
    const bubbleTail = Math.max(0, 1 - this.#ageS / 5.5);
    this.#bubbles.emitRate = 65 * this.#scale * bubbleTail * bubbleTail;
    this.#mist.emitRate = this.#ageS < 0.35 ? 110 * this.#scale : 0;

    // Integrate compact underwater debris with heavy water drag & gentle negative buoyancy.
    const drag = Math.exp(-1.85 * simDtS);
    const spinDrag = Math.exp(-0.9 * simDtS);
    for (let i = 0; i < DEBRIS_COUNT; i++) {
      const p = this.#debris[i];
      if (!p) continue;
      p.vx *= drag;
      p.vz *= drag;
      p.vy = p.vy * drag - 1.15 * simDtS;
      p.x += p.vx * simDtS;
      p.y += p.vy * simDtS;
      p.z += p.vz * simDtS;
      p.vrx *= spinDrag;
      p.vry *= spinDrag;
      p.vrz *= spinDrag;
      p.rx += p.vrx * simDtS;
      p.ry += p.vry * simDtS;
      p.rz += p.vrz * simDtS;
    }
    this.#syncDebrisInstances();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#bubbles.dispose(false);
    this.#mist.dispose(false);
    this.#bubbleTex.dispose();
    this.#mistTex.dispose();
    this.#debrisMesh.dispose();
    this.#debrisMat.dispose();
  }

  #syncDebrisInstances(): void {
    for (let i = 0; i < DEBRIS_COUNT; i++) {
      const p = this.#debris[i];
      if (!p) continue;
      this.#tmpScale.set(p.sx, p.sy, p.sz);
      this.#tmpPos.set(p.x, p.y, p.z);
      Quaternion.FromEulerAnglesToRef(p.rx, p.ry, p.rz, this.#tmpQuat);
      Matrix.ComposeToRef(this.#tmpScale, this.#tmpQuat, this.#tmpPos, this.#tmpMat);
      this.#tmpMat.copyToArray(this.#debrisMatrices, i * 16);
    }
    this.#debrisMesh.thinInstanceSetBuffer('matrix', this.#debrisMatrices, 16, false);
  }

  readonly #spawnBubble = (_world: unknown, out: Vector3, particle: Particle): void => {
    const angle = Math.random() * Math.PI * 2;
    const rad = Math.random() * 5.2;
    out.set(
      this.#emitter.x + Math.cos(angle) * rad,
      this.#emitter.y + (Math.random() - 0.5) * 3.5,
      this.#emitter.z + Math.sin(angle) * rad,
    );
    const outSpeed = 0.8 + Math.random() * 2.6;
    particle.direction.set(
      Math.cos(angle) * outSpeed,
      0.9 + Math.random() * 2.1,
      Math.sin(angle) * outSpeed,
    );
  };

  readonly #spawnMist = (_world: unknown, out: Vector3, particle: Particle): void => {
    const angle = Math.random() * Math.PI * 2;
    const rad = Math.random() * 4.5;
    out.set(
      this.#emitter.x + Math.cos(angle) * rad,
      this.#emitter.y + (Math.random() - 0.5) * 2.8,
      this.#emitter.z + Math.sin(angle) * rad,
    );
    // Initial implosive turbulence stays compact around the crushed hull.
    const speed = 1.6 + Math.random() * 3.4;
    particle.direction.set(
      Math.cos(angle) * speed,
      (Math.random() - 0.4) * 1.4,
      Math.sin(angle) * speed,
    );
  };
}

function noop(): void {}

function setFade(system: ParticleSystem, r: number, g: number, b: number, alpha: number): void {
  system.removeColorGradient(0);
  system.removeColorGradient(0.15);
  system.removeColorGradient(1);
  system.addColorGradient(0, new Color4(r, g, b, 0));
  system.addColorGradient(0.15, new Color4(r, g, b, alpha));
  system.addColorGradient(1, new Color4(r, g, b, 0));
}

function createTexture(
  scene: Scene,
  name: string,
  shape: (u: number, v: number) => number,
): Texture {
  const data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
  for (let y = 0; y < TEX_SIZE; y++) {
    for (let x = 0; x < TEX_SIZE; x++) {
      const u = ((x + 0.5) / TEX_SIZE) * 2 - 1;
      const v = ((y + 0.5) / TEX_SIZE) * 2 - 1;
      const o = (y * TEX_SIZE + x) * 4;
      data[o] = 255;
      data[o + 1] = 255;
      data[o + 2] = 255;
      data[o + 3] = Math.round(255 * Math.min(1, Math.max(0, shape(u, v))));
    }
  }
  const texture = RawTexture.CreateRGBATexture(
    data,
    TEX_SIZE,
    TEX_SIZE,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = name;
  texture.hasAlpha = true;
  return texture;
}
