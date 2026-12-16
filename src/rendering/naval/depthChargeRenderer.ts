import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import type { DepthChargeState } from '../../simulation/depthCharges.ts';
import { clamp } from '../../simulation/math.ts';
import {
  DEFAULT_WAVE_COMPONENTS,
  sampleWaveHeight,
  type WaveComponent,
} from '../../simulation/waves.ts';
import type { LightingConfig } from '../lighting.ts';
import type { QualityProfile } from '../quality.ts';
import { bubbleAtlas, type TextureData } from './navalTextures.ts';

const MAX_RENDERED_CHARGES = 32;
const PARTICLE_STEP_S = 1 / 60;
const BUBBLE_CAPACITY = 260;

let cachedBubbleTex: TextureData | null = null;

/**
 * Pooled, lazily initialized, allocation-free 3D renderer for active WWII Mk VII cylindrical
 * depth charges. Zero GPU/CPU cost on calm patrol frames until the first charge deploys.
 */
export class DepthChargeRenderer implements Disposable {
  readonly #scene: Scene;
  readonly #matrices = new Float32Array(MAX_RENDERED_CHARGES * 16);
  readonly #bubbleTint = [new Color4(), new Color4(), new Color4()];
  readonly #waves: readonly WaveComponent[];
  readonly #trailX = new Float32Array(MAX_RENDERED_CHARGES);
  readonly #trailY = new Float32Array(MAX_RENDERED_CHARGES);
  readonly #trailZ = new Float32Array(MAX_RENDERED_CHARGES);
  readonly #tmpScale = new Vector3(1, 1, 1);
  readonly #tmpPos = new Vector3();
  readonly #tmpQuat = new Quaternion();
  readonly #tmpMat = new Matrix();
  #drumMesh: Mesh | null = null;
  #drumMat: PBRMaterial | null = null;
  #bubbles: ParticleSystem | null = null;
  #bubbleTex: Texture | null = null;
  #lighting: LightingConfig;
  #initialized = false;
  #trailCount = 0;
  #trailCursor = 0;
  #bubbleCarry = 0;
  #activeCount = 0;
  #quality = 1;
  #particlesRunning = false;
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#scene = scene;
    this.#waves = waves;
    this.#quality = clamp(profile.navalFxScale, 0.25, 1.5);
    this.#lighting = lighting;
    this.applyLighting(lighting);
  }

  /** Number of visible airborne or sinking depth-charge entities rendered this frame. */
  get activeCount(): number {
    return this.#activeCount;
  }

  /** Active bubble-trail particles belonging to sinking depth charges (debug telemetry). */
  get activeParticles(): number {
    return this.#bubbles?.getActiveCount() ?? 0;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = clamp(profile.navalFxScale, 0.25, 1.5);
  }

  applyLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    const uw = lighting.underwaterFog;
    const r = clamp(0.55 + uw.r * 1.4, 0, 1);
    const g = clamp(0.66 + uw.g * 1.4, 0, 1);
    const b = clamp(0.72 + uw.b * 1.3, 0, 1);
    this.#bubbleTint[0]!.set(r, g, b, 0);
    this.#bubbleTint[1]!.set(r, g, b, 0.52);
    this.#bubbleTint[2]!.set(r, g, b, 0);
  }

  /** Updates thin-instanced drums & sinking bubble trails (allocation-free). */
  update(
    previous: readonly DepthChargeState[] | undefined,
    current: readonly DepthChargeState[] | undefined,
    alpha: number,
    timeS: number,
    simDtS: number,
    depthLightScalar = 1,
  ): void {
    if (this.#disposed) return;

    const list = current;
    if (!list || list.length === 0) {
      if (!this.#initialized) return;
      if (this.#activeCount > 0) {
        this.#activeCount = 0;
        this.#drumMesh?.setEnabled(false);
      }
      this.#stepBubbles(0, simDtS);
      return;
    }

    if (!this.#initialized) this.#initPool();
    const drumMesh = this.#drumMesh!;

    const a = clamp(alpha, 0, 1);
    let rendered = 0;
    let trailCount = 0;

    for (let i = 0; i < list.length && rendered < MAX_RENDERED_CHARGES; i++) {
      const c = list[i];
      if (!c || c.state === 'DETONATED' || c.state === 'REMOVED') continue;

      let x = c.positionM.x;
      let z = c.positionM.z;
      let depthM = c.depthM;
      if (previous && previous.length > 0) {
        for (let j = 0; j < previous.length; j++) {
          const p = previous[j];
          if (p && p.id === c.id) {
            x = p.positionM.x + (c.positionM.x - p.positionM.x) * a;
            z = p.positionM.z + (c.positionM.z - p.positionM.z) * a;
            depthM = p.depthM + (c.depthM - p.depthM) * a;
            break;
          }
        }
      }

      const seaY = sampleWaveHeight(x, z, timeS, this.#waves);
      const y = seaY - depthM;

      // Tumble visibly during airborne deployment; stabilize slowly underwater.
      const age = c.ageS ?? Math.max(0, timeS - c.droppedAtS);
      const spinRate = c.state === 'DEPLOYED' ? 3.8 : 0.65;
      const rx =
        c.state === 'DEPLOYED'
          ? Math.PI * 0.5 + age * spinRate
          : Math.PI * 0.5 + Math.sin(age * 1.4 + c.id) * 0.25;
      const ry = c.id * 1.37 + age * (spinRate * 0.6);
      const rz = Math.cos(age * 1.1 + c.id * 0.7) * (c.state === 'DEPLOYED' ? 0.55 : 0.18);

      this.#tmpPos.set(x, y, z);
      Quaternion.FromEulerAnglesToRef(rx, ry, rz, this.#tmpQuat);
      Matrix.ComposeToRef(this.#tmpScale, this.#tmpQuat, this.#tmpPos, this.#tmpMat);
      this.#tmpMat.copyToArray(this.#matrices, rendered * 16);
      rendered++;

      if (c.state === 'SUBMERGED' || c.state === 'ACTIVE') {
        this.#trailX[trailCount] = x;
        this.#trailY[trailCount] = y + 0.25;
        this.#trailZ[trailCount] = z;
        trailCount++;
        // Fresh water entry entrains a brief extra pocket of air bubbles right after splashdown.
        if (
          c.waterEntryAtS !== undefined &&
          timeS - c.waterEntryAtS >= 0 &&
          timeS - c.waterEntryAtS < 1.1 &&
          trailCount < MAX_RENDERED_CHARGES
        ) {
          this.#trailX[trailCount] = x;
          this.#trailY[trailCount] = y + 0.55;
          this.#trailZ[trailCount] = z;
          trailCount++;
        }
      }
    }

    this.#activeCount = rendered;
    if (rendered > 0) {
      drumMesh.setEnabled(true);
      drumMesh.thinInstanceCount = rendered;
      drumMesh.thinInstanceBufferUpdated('matrix');
    } else {
      drumMesh.setEnabled(false);
    }

    // Scale bubble opacity slightly with deep-water ambient light.
    const lightFade = clamp(0.3 + 0.7 * depthLightScalar, 0.25, 1);
    this.#bubbleTint[1]!.a = 0.52 * lightFade;

    this.#trailCount = trailCount;
    this.#trailCursor = 0;
    this.#stepBubbles(trailCount, simDtS);
  }

  clear(): void {
    this.#activeCount = 0;
    this.#trailCount = 0;
    this.#bubbleCarry = 0;
    this.#drumMesh?.setEnabled(false);
    this.#bubbles?.reset();
    this.#bubbles?.stop();
    this.#particlesRunning = false;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#bubbles?.dispose(false);
    this.#bubbleTex?.dispose();
    this.#drumMesh?.dispose();
    this.#drumMat?.dispose();
    this.#bubbles = null;
    this.#bubbleTex = null;
    this.#drumMesh = null;
    this.#drumMat = null;
  }

  #initPool(): void {
    this.#initialized = true;
    const scene = this.#scene;

    const mat = new PBRMaterial('depthChargeDrumMat', scene);
    mat.albedoColor = new Color3(0.24, 0.27, 0.29);
    mat.metallic = 0.72;
    mat.roughness = 0.56;
    mat.maxSimultaneousLights = 2;
    this.#drumMat = mat;

    // WWII Royal Navy Mk VII cylindrical depth-charge drum (~0.72 m length, ~0.46 m diameter).
    const drum = CreateCylinder(
      'depthChargeDrums',
      { diameter: 0.46, height: 0.72, tessellation: 10 },
      scene,
    );
    drum.material = mat;
    drum.isPickable = false;
    drum.alwaysSelectAsActiveMesh = true;
    drum.doNotSyncBoundingInfo = true;
    drum.renderingGroupId = 1;
    drum.setEnabled(false);
    drum.thinInstanceSetBuffer('matrix', this.#matrices, 16, false);
    drum.thinInstanceCount = 1;
    this.#drumMesh = drum;

    cachedBubbleTex ??= bubbleAtlas(32, 4491);
    const tex = RawTexture.CreateRGBATexture(
      cachedBubbleTex.data,
      cachedBubbleTex.width,
      cachedBubbleTex.height,
      scene,
      false,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
    );
    tex.hasAlpha = true;
    this.#bubbleTex = tex;

    const bubbles = new ParticleSystem('depthChargeBubbles', BUBBLE_CAPACITY, scene);
    bubbles.particleTexture = tex;
    bubbles.isAnimationSheetEnabled = true;
    bubbles.spriteCellWidth = 32;
    bubbles.spriteCellHeight = 32;
    bubbles.startSpriteCellID = 0;
    bubbles.endSpriteCellID = 3;
    bubbles.spriteRandomStartCell = true;
    bubbles.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    bubbles.emitRate = 0;
    bubbles.manualEmitCount = 0;
    bubbles.minLifeTime = 1.1;
    bubbles.maxLifeTime = 2.6;
    bubbles.gravity.set(0, 0.95, 0);
    bubbles.addSizeGradient(0, 0.14, 0.26);
    bubbles.addSizeGradient(1, 0.28, 0.48);
    bubbles.addColorGradient(0, this.#bubbleTint[0]!);
    bubbles.addColorGradient(0.25, this.#bubbleTint[1]!);
    bubbles.addColorGradient(1, this.#bubbleTint[2]!);
    bubbles.startPositionFunction = this.#spawnBubble;
    bubbles.renderingGroupId = 1;
    this.#bubbles = bubbles;
    this.applyLighting(this.#lighting);
  }

  #stepBubbles(trailCount: number, simDtS: number): void {
    const bubbles = this.#bubbles;
    if (!bubbles) return;
    const running = simDtS > 0;
    if (trailCount > 0 && running) {
      const rate = trailCount * 10 * this.#quality;
      this.#bubbleCarry += rate * simDtS;
      const emit = Math.min(20, Math.floor(this.#bubbleCarry));
      this.#bubbleCarry -= emit;
      if (emit > 0) {
        if (!this.#particlesRunning) {
          bubbles.start();
          this.#particlesRunning = true;
        }
        bubbles.updateSpeed = PARTICLE_STEP_S;
        bubbles.manualEmitCount = emit;
        return;
      }
    }
    bubbles.manualEmitCount = 0;
    if (!this.#particlesRunning) return;
    bubbles.updateSpeed = running ? PARTICLE_STEP_S : 0;
    if (bubbles.getActiveCount() === 0 && trailCount === 0) {
      bubbles.stop();
      this.#particlesRunning = false;
    }
  }

  readonly #spawnBubble = (
    _worldMatrix: Matrix,
    positionToUpdate: Vector3,
    particle: Particle,
  ): void => {
    if (this.#trailCount <= 0) return;
    const idx = this.#trailCursor % this.#trailCount;
    this.#trailCursor++;
    const jx = (Math.random() - 0.5) * 0.45;
    const jy = (Math.random() - 0.5) * 0.3;
    const jz = (Math.random() - 0.5) * 0.45;
    positionToUpdate.set(
      (this.#trailX[idx] ?? 0) + jx,
      (this.#trailY[idx] ?? -5) + jy,
      (this.#trailZ[idx] ?? 0) + jz,
    );
    particle.direction.set(
      (Math.random() - 0.5) * 0.35,
      0.55 + Math.random() * 0.85,
      (Math.random() - 0.5) * 0.35,
    );
  };
}
