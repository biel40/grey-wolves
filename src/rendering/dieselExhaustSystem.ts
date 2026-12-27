import type { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3, type Matrix } from '@babylonjs/core/Maths/math.vector';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// Side effect: registers the particle effect factory on the engine (tree-shaken Babylon).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../core/lifecycle.ts';
import { DEFAULT_PROPULSION_CONFIG } from '../simulation/config.ts';
import { clamp } from '../simulation/math.ts';
import { atlasToTexture } from './bubbleTextures.ts';
import {
  DIESEL_EXHAUST_CONFIG,
  DieselExhaustModel,
  outletExposure,
  puffFade,
  type DieselDrive,
  type DieselExhaustConfig,
} from './dieselExhaust.ts';
import type { LightingConfig } from './lighting.ts';
import { NAVAL_FX_CONFIG, navalLodScale } from './naval/navalFxConfig.ts';
import { cloudAtlas } from './naval/navalTextures.ts';
import type { QualityProfile } from './quality.ts';
import { surfacePoint } from './uboat/hullGeometry.ts';
import { deckYAt, EXHAUST, EXHAUST_Z } from './uboat/typeVIIC.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from './waves.ts';

/** An exhaust opening in model space, with the outward direction of its gas. */
export interface ExhaustOutlet {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

/** The two Type VIIC outlets, on the flanges modelled on each flank (starboard, port). */
export function typeVIICExhaustOutlets(): ExhaustOutlet[] {
  const y = deckYAt(EXHAUST_Z) - EXHAUST.offsetBelowDeck;
  return (['starboard', 'port'] as const).map((side) => {
    const { p, n } = surfacePoint(side, EXHAUST_Z, y);
    return { x: p.x, y: p.y, z: p.z, nx: n.x, ny: n.y, nz: n.z };
  });
}

export interface DieselExhaustOptions {
  /** Openings fed by the diesels; a snorkel head would be one more entry or its own system. */
  readonly outlets?: readonly ExhaustOutlet[];
  readonly config?: DieselExhaustConfig;
  readonly waves?: readonly WaveComponent[];
  /** Sea-level wind, m/s (world X/Z). */
  readonly windXMps?: number;
  readonly windZMps?: number;
}

interface OutletRuntime {
  readonly def: ExhaustOutlet;
  readonly position: Vector3;
  readonly previous: Vector3;
  readonly normal: Vector3;
  carry: number;
  pending: number;
  exposure: number;
}

const ATLAS_CELL = 128;
const ATLAS_SEED = 5203;
/** Outlet jump between frames (m) read as a teleport: nothing is smeared along it. */
const TELEPORT_M = 60;
/** Puffs below this height above the mean sea are checked against the local wave, metres. */
const WAVE_CHECK_M = 4;
/** Pale ash and dark grey tint before the puff texture's own shading (never black). */
const ASH = 0.86;
const SOOT = 0.2;

/**
 * Diesel exhaust smoke. One pooled world-space particle system fed by `DieselExhaustModel`:
 * puffs leave the hull outlets with the boat's way, give it up to the air and drift downwind,
 * so they never follow later turns. Emission is counted in simulated time and does not depend
 * on the camera beyond LOD. Allocation-free per frame.
 */
export class DieselExhaustSystem implements Disposable {
  readonly #cfg: DieselExhaustConfig;
  readonly #waves: readonly WaveComponent[];
  readonly #anchor: TransformNode;
  readonly #model: DieselExhaustModel;
  readonly #outlets: OutletRuntime[];
  readonly #system: ParticleSystem;
  readonly #texture: RawTexture;
  readonly #light = new Color3(1, 1, 1);
  readonly #windX: number;
  readonly #windZ: number;
  #quality = 1;
  #lodDistanceScale = 1;
  #placed = false;
  #spawnOutlet = 0;
  #dtS = 0;
  #timeS = 0;
  #velX = 0;
  #velZ = 0;
  #cameraX = 0;
  #cameraY = 0;
  #cameraZ = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    anchor: TransformNode,
    profile: QualityProfile,
    lighting: LightingConfig,
    options: DieselExhaustOptions = {},
  ) {
    const cfg = options.config ?? DIESEL_EXHAUST_CONFIG;
    this.#cfg = cfg;
    this.#waves = options.waves ?? DEFAULT_WAVE_COMPONENTS;
    this.#anchor = anchor;
    this.#windX = (options.windXMps ?? NAVAL_FX_CONFIG.windXMps) * cfg.windInfluence;
    this.#windZ = (options.windZMps ?? NAVAL_FX_CONFIG.windZMps) * cfg.windInfluence;
    this.#outlets = (options.outlets ?? typeVIICExhaustOutlets()).map((def) => ({
      def,
      position: new Vector3(),
      previous: new Vector3(),
      normal: new Vector3(),
      carry: 0,
      pending: 0,
      exposure: 0,
    }));
    this.#model = new DieselExhaustModel(this.#outlets.length, DEFAULT_PROPULSION_CONFIG, cfg);

    this.#texture = atlasToTexture('dieselSmoke', cloudAtlas(ATLAS_CELL, ATLAS_SEED), scene);
    const system = new ParticleSystem('dieselExhaust', cfg.maxParticles, scene);
    system.particleTexture = this.#texture;
    system.emitter = Vector3.Zero();
    system.isLocal = false;
    system.emitRate = 0;
    system.manualEmitCount = 0;
    system.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    system.maxInitialRotation = Math.PI * 2;
    system.minAngularSpeed = -0.35;
    system.maxAngularSpeed = 0.35;
    system.minScaleX = 0.82;
    system.maxScaleX = 1.2;
    system.minScaleY = 0.82;
    system.maxScaleY = 1.2;
    // Babylon paints newborn puffs once before the first update: keep them invisible until then.
    system.color1 = new Color4(0, 0, 0, 0);
    system.color2 = new Color4(0, 0, 0, 0);
    system.isAnimationSheetEnabled = true;
    system.spriteCellWidth = ATLAS_CELL;
    system.spriteCellHeight = ATLAS_CELL;
    system.startSpriteCellID = 0;
    system.endSpriteCellID = 3;
    system.spriteCellChangeSpeed = 0;
    system.spriteRandomStartCell = true;
    // Drawn after the translucent sea, against its depth (group set up by `NavalEffects`).
    system.renderingGroupId = 1;
    system.applyFog = true;
    system.startPositionFunction = this.#spawn;
    system.startDirectionFunction = keepDirection;
    system.updateFunction = this.#advance;
    system.start();
    this.#system = system;

    this.setQuality(profile);
    this.applyLighting(lighting);
  }

  get activeParticles(): number {
    return this.#system.getActiveCount();
  }

  /** Emission envelope (diagnostics and tests). */
  get model(): DieselExhaustModel {
    return this.#model;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = profile.navalFxScale;
    this.#lodDistanceScale = profile.lodDistanceScale;
  }

  /** Smoke scatters the light of the sky around it, with some direct sun by day. */
  applyLighting(lighting: LightingConfig): void {
    const sun = 0.15 * lighting.sunIntensity * (1 - lighting.night);
    const { horizonHaze: haze, sunColor } = lighting;
    this.#light.set(
      haze.r * 1.1 + sunColor.r * sun,
      haze.g * 1.1 + sunColor.g * sun,
      haze.b * 1.1 + sunColor.b * sun,
    );
  }

  /** Per-frame update before `scene.render`, once the hull pose is final. */
  update(
    drive: DieselDrive | undefined,
    timeS: number,
    simDtS: number,
    cameraPos: Vector3,
    opticMagnification = 1,
  ): void {
    if (this.#disposed) return;
    this.#dtS = Math.max(0, simDtS);
    this.#timeS = timeS;
    this.#cameraX = cameraPos.x;
    this.#cameraY = cameraPos.y;
    this.#cameraZ = cameraPos.z;
    if (drive) this.#model.step(drive, this.#dtS);

    const parent = this.#anchor.parent;
    if (parent) parent.computeWorldMatrix(true);
    const world = this.#anchor.computeWorldMatrix(true);
    let total = 0;
    for (let i = 0; i < this.#outlets.length; i++) {
      const o = this.#outlets[i]!;
      const { def, position } = o;
      o.previous.copyFrom(position);
      Vector3.TransformCoordinatesFromFloatsToRef(def.x, def.y, def.z, world, position);
      Vector3.TransformNormalFromFloatsToRef(def.nx, def.ny, def.nz, world, o.normal);
      if (!this.#placed || Vector3.DistanceSquared(position, o.previous) > TELEPORT_M ** 2) {
        o.previous.copyFrom(position);
      }
      o.pending = 0;
      const sea = sampleWaveHeight(position.x, position.z, timeS, this.#waves);
      o.exposure = outletExposure(position.y, sea, this.#cfg);
      if (!drive || !this.#model.running || o.exposure <= 0) {
        o.carry = 0;
        continue;
      }
      const lod = navalLodScale(
        Vector3.Distance(position, cameraPos),
        this.#lodDistanceScale,
        this.#cfg,
        opticMagnification,
      );
      o.carry += this.#model.outlets[i]!.puffs * o.exposure * lod * this.#quality;
      o.pending = Math.floor(o.carry);
      o.carry -= o.pending;
      total += o.pending;
    }
    const first = this.#outlets[0];
    if (first && this.#dtS > 0) {
      this.#velX = (first.position.x - first.previous.x) / this.#dtS;
      this.#velZ = (first.position.z - first.previous.z) / this.#dtS;
    }
    this.#placed = true;
    this.#spawnOutlet = 0;
    this.#system.manualEmitCount = total;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#system.dispose(false);
    this.#texture.dispose();
  }

  /** Places one puff at the next outlet owing one, somewhere along this frame's travel. */
  readonly #spawn = (_world: Matrix, out: Vector3, p: Particle): void => {
    while (
      this.#spawnOutlet < this.#outlets.length &&
      this.#outlets[this.#spawnOutlet]!.pending <= 0
    ) {
      this.#spawnOutlet++;
    }
    const o = this.#outlets[this.#spawnOutlet];
    if (!o) {
      p.lifeTime = 0;
      out.set(0, -10000, 0);
      return;
    }
    o.pending--;
    const cfg = this.#cfg;
    const level = this.#model.outlets[this.#spawnOutlet]!;
    const back = Math.random();
    const n = o.normal;
    const speed = level.exitSpeedMps * (0.75 + 0.5 * Math.random());
    p.direction.set(
      this.#velX + n.x * speed + (Math.random() - 0.5) * 0.6,
      n.y * speed + (Math.random() - 0.4) * 0.5,
      this.#velZ + n.z * speed + (Math.random() - 0.5) * 0.6,
    );
    // Born `back` of a frame ago: it has already left the outlet by then.
    const age = back * this.#dtS;
    const travel = Math.min(age, 0.5);
    out.set(
      o.position.x + (o.previous.x - o.position.x) * back + n.x * (0.12 + speed * travel),
      o.position.y + (o.previous.y - o.position.y) * back + n.y * (0.12 + speed * travel),
      o.position.z + (o.previous.z - o.position.z) * back + n.z * (0.12 + speed * travel),
    );
    p.age = age;
    p.lifeTime = cfg.lifeS[0] + (cfg.lifeS[1] - cfg.lifeS[0]) * Math.random();
    // Per-puff traits: reflectance, peak opacity, eddy phase and final size factor. The stock
    // updater never touches `initialColor`, and it survives Babylon's pool recycling.
    const shade = (ASH + (SOOT - ASH) * level.soot) * (0.88 + 0.24 * Math.random());
    p.initialColor.set(
      shade,
      level.opacity * (0.65 + 0.7 * Math.random()),
      Math.random() * Math.PI * 2,
      // Fewer, slightly larger puffs keep the same volume on lower quality.
      (0.75 + 0.5 * Math.random()) * (1 + 0.25 * (1 - this.#quality)),
    );
  };

  /** Drag towards the wind, eddies, cooling lift, growth, fade and light. */
  readonly #advance = (particles: Particle[]): void => {
    const dt = this.#dtS;
    const cfg = this.#cfg;
    const k = cfg.dragPerS;
    const keep = Math.exp(-k * dt);
    // Exact position integral of an exponentially decaying velocity difference.
    const glide = (1 - keep) / k;
    const light = this.#light;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!;
      p.age += dt;
      if (p.age >= p.lifeTime) {
        this.#system.recycleParticle(p);
        i--;
        continue;
      }
      const traits = p.initialColor;
      const phase = traits.b;
      const eddy = cfg.turbulenceMps;
      const airX = this.#windX + eddy * Math.sin(p.age * 1.7 + phase);
      const airY =
        cfg.buoyancyMps * Math.exp(-p.age / cfg.coolingS) +
        0.1 +
        0.35 * eddy * Math.sin(p.age * 2.3 + phase * 3);
      const airZ = this.#windZ + eddy * Math.cos(p.age * 1.3 + phase * 2);
      const v = p.direction;
      p.position.x += airX * dt + (v.x - airX) * glide;
      p.position.y += airY * dt + (v.y - airY) * glide;
      p.position.z += airZ * dt + (v.z - airZ) * glide;
      v.x = airX + (v.x - airX) * keep;
      v.y = airY + (v.y - airY) * keep;
      v.z = airZ + (v.z - airZ) * keep;
      p.angle += p.angularSpeed * dt;

      const t = p.age / p.lifeTime;
      p.size = cfg.sizeStartM + (cfg.sizeEndM * traits.a - cfg.sizeStartM) * Math.pow(t, 0.7);
      if (p.position.y < WAVE_CHECK_M) {
        // Smoke rides over the sea instead of being sliced by it.
        const floor =
          sampleWaveHeight(p.position.x, p.position.z, this.#timeS, this.#waves) + 0.22 * p.size;
        if (p.position.y < floor) p.position.y += (floor - p.position.y) * (1 - Math.exp(-4 * dt));
      }
      const camera = Math.hypot(
        p.position.x - this.#cameraX,
        p.position.y - this.#cameraY,
        p.position.z - this.#cameraZ,
      );
      // Soot thins to ash grey as the puff mixes with air.
      const shade = traits.r + (ASH - traits.r) * 0.5 * t;
      p.color.set(
        Math.min(1, shade * light.r),
        Math.min(1, shade * light.g),
        Math.min(1, shade * light.b),
        traits.g * puffFade(t) * clamp(camera / cfg.cameraFadeM - 0.2, 0, 1),
      );
    }
  };
}

/** The spawn function writes the direction (it knows the outlet). */
function keepDirection(): void {}
