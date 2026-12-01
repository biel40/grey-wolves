import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../core/lifecycle.ts';
import type { SeabedContactState } from '../simulation/seabedCollision.ts';
import type { LightingConfig } from './lighting.ts';
import type { QualityProfile } from './quality.ts';

const PARTICLE_STEP_S = 1 / 60;
const TEX_SIZE = 32;

/**
 * Pooled underwater ambient suspended sediment ("marine snow") around the active camera
 * plus localized billowing silt clouds stirred up when the submarine contacts soft seabed.
 * Allocation-free per frame; scaled by `QualityProfile.underwaterParticlesScale`.
 */
export class UnderwaterParticles implements Disposable {
  readonly #motes: ParticleSystem;
  readonly #sediment: ParticleSystem;
  readonly #moteEmitter = new Vector3();
  readonly #sedimentEmitter = new Vector3();
  readonly #moteTex: Texture;
  readonly #siltTex: Texture;
  #scale = 1;
  #cameraDepthM = 0;
  #disposed = false;

  constructor(scene: Scene, profile: QualityProfile, lighting: LightingConfig) {
    this.#moteTex = createSoftTexture(scene, 'underwaterMoteTex', (u, v) => {
      const r = Math.hypot(u, v);
      return r >= 1 ? 0 : Math.pow(1 - r, 2.2);
    });
    this.#siltTex = createSoftTexture(scene, 'seabedSiltTex', (u, v) => {
      const r = Math.hypot(u, v);
      if (r >= 1) return 0;
      const wisp = 0.8 + 0.2 * Math.sin(u * 4.5 + v * 3.1);
      return Math.pow(1 - r, 1.55) * wisp;
    });

    // 1. Subtle suspended marine snow / sediment particles around the underwater camera.
    const motes = new ParticleSystem('underwaterSuspendedMotes', 220, scene);
    motes.particleTexture = this.#moteTex;
    motes.emitter = this.#moteEmitter;
    motes.isLocal = false;
    motes.emitRate = 0;
    motes.updateSpeed = PARTICLE_STEP_S;
    motes.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    motes.minLifeTime = 2.8;
    motes.maxLifeTime = 5.5;
    motes.minSize = 0.05;
    motes.maxSize = 0.16;
    motes.minEmitPower = 1;
    motes.maxEmitPower = 1;
    motes.startPositionFunction = this.#spawnMote;
    motes.startDirectionFunction = noopDirection;
    motes.renderingGroupId = 1;
    motes.start();
    this.#motes = motes;

    // 2. Localized seabed impact / scraping sediment clouds on soft ocean floor.
    const sediment = new ParticleSystem('seabedSedimentCloud', 280, scene);
    sediment.particleTexture = this.#siltTex;
    sediment.emitter = this.#sedimentEmitter;
    sediment.isLocal = false;
    sediment.emitRate = 0;
    sediment.updateSpeed = PARTICLE_STEP_S;
    sediment.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    sediment.minLifeTime = 3.2;
    sediment.maxLifeTime = 7.0;
    sediment.minSize = 1.6;
    sediment.maxSize = 4.4;
    sediment.addSizeGradient(0, 0.55);
    sediment.addSizeGradient(0.4, 1.35);
    sediment.addSizeGradient(1, 2.35);
    sediment.minEmitPower = 1;
    sediment.maxEmitPower = 1;
    sediment.minAngularSpeed = -0.22;
    sediment.maxAngularSpeed = 0.22;
    sediment.gravity.set(0, -0.04, 0);
    sediment.startPositionFunction = this.#spawnSediment;
    sediment.startDirectionFunction = noopDirection;
    sediment.renderingGroupId = 1;
    sediment.start();
    this.#sediment = sediment;

    this.setQuality(profile);
    this.applyLighting(lighting);
  }

  get activeParticles(): number {
    return this.#motes.getActiveCount() + this.#sediment.getActiveCount();
  }

  setQuality(profile: QualityProfile): void {
    this.#scale = profile.underwaterParticlesScale;
    if (this.#scale <= 0) {
      this.#motes.emitRate = 0;
      this.#sediment.emitRate = 0;
      this.#motes.reset();
      this.#sediment.reset();
    }
  }

  applyLighting(lighting: LightingConfig): void {
    const u = lighting.underwaterFog;
    setColorFade(this.#motes, 0.45 + u.r * 2.2, 0.52 + u.g * 2.2, 0.54 + u.b * 2.1, 0.28);
    setColorFade(this.#sediment, 0.24 + u.r * 0.9, 0.23 + u.g * 0.9, 0.19 + u.b * 0.8, 0.48);
  }

  update(
    cameraPos: Vector3,
    cameraWaterBlend: number,
    cameraDepthM: number,
    underwaterLight: number,
    contact: SeabedContactState | undefined,
    simDtS: number,
    particleDensity = 1,
  ): void {
    if (this.#disposed) return;
    const step = simDtS > 0 ? PARTICLE_STEP_S : 0;
    this.#motes.updateSpeed = step;
    this.#sediment.updateSpeed = step;
    if (this.#scale <= 0 || simDtS <= 0) {
      this.#motes.emitRate = 0;
      this.#sediment.emitRate = 0;
      return;
    }

    this.#cameraDepthM = Math.max(0, cameraDepthM);
    this.#moteEmitter.copyFrom(cameraPos);

    // Emit suspended particles only when camera is underwater; density respects ocean optics config.
    if (cameraWaterBlend >= 0.55 && particleDensity > 0.01) {
      const depthPresence = 0.75 + 0.45 * Math.min(1, this.#cameraDepthM / 150);
      this.#motes.emitRate = 36 * this.#scale * particleDensity * depthPresence;
      // Modulate alpha softly with physical depth lighting so motes dim naturally toward the abyss.
      const l = 0.14 + 0.86 * Math.min(1, Math.max(0, underwaterLight));
      this.#motes.color1.a = 0.24 * l;
      this.#motes.color2.a = 0.16 * l;
    } else {
      this.#motes.emitRate = 0;
    }

    // Localized seabed sediment cloud when contacting soft terrain.
    if (contact && contact.sedimentIntensity > 0.02) {
      this.#sedimentEmitter.set(
        contact.contactPointM.x,
        -contact.contactDepthM + 0.45,
        contact.contactPointM.z,
      );
      this.#sediment.emitRate = 58 * this.#scale * contact.sedimentIntensity;
    } else {
      this.#sediment.emitRate = 0;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#motes.dispose(false);
    this.#sediment.dispose(false);
    this.#moteTex.dispose();
    this.#siltTex.dispose();
  }

  readonly #spawnMote = (_world: unknown, out: Vector3, particle: Particle): void => {
    const r = 4 + Math.random() * 28;
    const theta = Math.random() * Math.PI * 2;
    const dy = (Math.random() - 0.5) * 20;
    out.set(
      this.#moteEmitter.x + Math.cos(theta) * r,
      Math.min(-0.6, this.#moteEmitter.y + dy),
      this.#moteEmitter.z + Math.sin(theta) * r,
    );
    particle.direction.set(
      (Math.random() - 0.5) * 0.14,
      -0.06 - Math.random() * 0.1,
      (Math.random() - 0.5) * 0.14,
    );
  };

  readonly #spawnSediment = (_world: unknown, out: Vector3, particle: Particle): void => {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.random() * 4.2;
    out.set(
      this.#sedimentEmitter.x + Math.cos(angle) * radius,
      this.#sedimentEmitter.y + Math.random() * 0.6,
      this.#sedimentEmitter.z + Math.sin(angle) * radius,
    );
    const radialSpeed = 0.65 + Math.random() * 1.45;
    particle.direction.set(
      Math.cos(angle) * radialSpeed,
      0.22 + Math.random() * 0.65,
      Math.sin(angle) * radialSpeed,
    );
  };
}

function noopDirection(): void {}

function setColorFade(
  system: ParticleSystem,
  r: number,
  g: number,
  b: number,
  alpha: number,
): void {
  system.removeColorGradient(0);
  system.removeColorGradient(0.18);
  system.removeColorGradient(1);
  system.addColorGradient(0, new Color4(r, g, b, 0));
  system.addColorGradient(0.18, new Color4(r, g, b, alpha));
  system.addColorGradient(1, new Color4(r, g, b, 0));
}

function createSoftTexture(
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
