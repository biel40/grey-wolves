import { Constants } from '@babylonjs/core/Engines/constants';
import { Light } from '@babylonjs/core/Lights/light';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3, type Matrix } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import {
  DEFAULT_PROJECTILE_CONFIG,
  interpolateBallisticShell,
  type BallisticShellState,
} from '../../simulation/artilleryProjectiles.ts';
import { clamp } from '../../simulation/math.ts';
import {
  shellPositionAt,
  SUBMARINE_TARGET_ID,
  type ArtilleryEvent,
  type ShellState,
} from '../../simulation/navalArtillery.ts';
import type { LightingConfig } from '../lighting.ts';
import type { QualityProfile } from '../quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import {
  ARTILLERY_FX_CONFIG,
  muzzleFlashEnvelope,
  type ArtilleryFxConfig,
} from './artilleryFxConfig.ts';
import type { NavalEffects, NavalSoundSink } from './navalEffects.ts';

/** Fills `outPos`/`outDir` with a mount's current world muzzle point and barrel axis. */
export type MuzzleResolver = (
  shipId: string,
  mountId: string,
  outPos: Vector3,
  outDir: Vector3,
) => boolean;

type ArtillerySoundKind =
  | 'gunFire'
  | 'deckGunFire'
  | 'deckGunReloadOpen'
  | 'deckGunReloadLock'
  | 'deckGunDeploy'
  | 'deckGunDryClick'
  | 'shellSplash'
  | 'shellHit'
  | 'shellHitSuperstructure';

export type ShipShellHitHandler = (event: ArtilleryEvent) => void;

interface FlashSlot {
  readonly node: TransformNode;
  readonly jet: Mesh;
  readonly core: Mesh;
  active: boolean;
  ageS: number;
  scale: number;
}

interface Tracer {
  readonly mesh: Mesh;
  shellId: number;
}

/** Spawn source shared by the particle systems (pre-allocated, allocation-free). */
interface Source {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  count: number;
}

const GRAVITY = 9.81;
const PARTICLE_STEP_S = 1 / 60;
const MAX_SOURCES = 24;
const TEX = 64;

/**
 * Presentation of naval gunfire, driven only by simulation artillery events and shells:
 * muzzle flash (flame jet + glow + shared point light) at the real barrel tip, drifting gun
 * smoke, a glowing shell streak along the shell's arc, a water column where a shell lands,
 * and sparks/smoke on the submarine's casing for a hit. Pooled and allocation-free per frame.
 * World-space only, so periscope, bridge and free cameras all see the same effects.
 */
export class ArtilleryEffects implements Disposable {
  readonly #scene: Scene;
  readonly #naval: NavalEffects;
  readonly #cfg: ArtilleryFxConfig;
  readonly #waves: readonly WaveComponent[];
  readonly #textures: Texture[] = [];
  readonly #materials: StandardMaterial[] = [];
  readonly #flashes: FlashSlot[] = [];
  readonly #tracers: Tracer[] = [];
  readonly #light: PointLight;
  readonly #smoke: ParticleSystem;
  readonly #spray: ParticleSystem;
  readonly #sparks: ParticleSystem;
  readonly #smokeSources: Source[] = [];
  readonly #spraySources: Source[] = [];
  readonly #sparkSources: Source[] = [];
  #smokeLen = 0;
  #sprayLen = 0;
  #sparkLen = 0;
  #smokeHead = 0;
  #sprayHead = 0;
  #sparkHead = 0;
  readonly #soundKinds: ArtillerySoundKind[] = [];
  readonly #soundData: number[] = [];
  #soundCount = 0;
  readonly #muzzlePos = new Vector3();
  readonly #muzzleDir = new Vector3();
  readonly #shellPos = { x: 0, y: 0, z: 0 };
  readonly #shellPrev = { x: 0, y: 0, z: 0 };
  readonly #smokeTint: Color4[] = [new Color4(), new Color4(), new Color4()];
  #lastEventId = 0;
  #primed = false;
  #lightAgeS = Number.POSITIVE_INFINITY;
  #lightScale = 1;
  #pendingShock = 0;
  #pendingDeckGunKick = 0;
  #quality = 1;
  #tracerVisibility: number;
  #cameraX = 0;
  #cameraY = 0;
  #cameraZ = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    naval: NavalEffects,
    profile: QualityProfile,
    lighting: LightingConfig,
    cfg: ArtilleryFxConfig = ARTILLERY_FX_CONFIG,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#scene = scene;
    this.#naval = naval;
    this.#cfg = cfg;
    this.#waves = waves;
    this.#tracerVisibility = cfg.tracerDayVisibility;

    const glow = this.#texture('artilleryGlow', glowTexture('round'));
    const flame = this.#texture('artilleryFlame', glowTexture('flame'));
    const puff = this.#texture('artillerySmoke', glowTexture('smoke'));

    const jetMat = this.#additive('artilleryFlameMat', flame, new Color3(1, 0.72, 0.38));
    const coreMat = this.#additive('artilleryCoreMat', glow, new Color3(1, 0.86, 0.6));
    const tracerMat = this.#additive('artilleryTracerMat', flame, new Color3(1, 0.62, 0.3));

    for (let i = 0; i < cfg.maxFlashes; i++) {
      const node = new TransformNode(`artilleryFlash_${i}`, scene);
      node.rotationQuaternion = null;
      const jet = crossedQuads(`artilleryFlashJet_${i}`, scene, cfg.flashWidthM, cfg.flashLengthM);
      jet.material = jetMat;
      jet.parent = node;
      const core = crossedQuads(
        `artilleryFlashCore_${i}`,
        scene,
        cfg.flashCoreM,
        cfg.flashCoreM,
        true,
      );
      core.material = coreMat;
      core.parent = node;
      core.billboardMode = Mesh.BILLBOARDMODE_ALL;
      for (const m of [jet, core]) {
        m.isPickable = false;
        m.renderingGroupId = 1;
        m.setEnabled(false);
      }
      this.#flashes.push({ node, jet, core, active: false, ageS: 0, scale: 1 });
    }
    for (let i = 0; i < cfg.maxTracers; i++) {
      const mesh = crossedQuads(`artilleryTracer_${i}`, scene, cfg.tracerWidthM, cfg.tracerLengthM);
      mesh.material = tracerMat;
      mesh.isPickable = false;
      mesh.renderingGroupId = 1;
      mesh.rotationQuaternion = null;
      mesh.setEnabled(false);
      this.#tracers.push({ mesh, shellId: -1 });
    }

    const light = new PointLight('artilleryFlashLight', Vector3.Zero(), scene);
    light.falloffType = Light.FALLOFF_STANDARD;
    light.range = cfg.lightRangeM;
    light.diffuse = new Color3(1, 0.68, 0.34);
    light.specular = new Color3(1, 0.72, 0.4);
    light.intensity = 0;
    this.#light = light;

    this.#smoke = this.#system('artillerySmoke', 420, puff);
    this.#smoke.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    this.#smoke.minLifeTime = cfg.smokeLifeS[0];
    this.#smoke.maxLifeTime = cfg.smokeLifeS[1];
    this.#smoke.addSizeGradient(0, cfg.smokeSizeM[0], cfg.smokeSizeM[0] * 1.3);
    this.#smoke.addSizeGradient(1, cfg.smokeSizeM[1], cfg.smokeSizeM[1] * 1.3);
    this.#smoke.gravity.set(
      DEFAULT_PROJECTILE_CONFIG.windX * 0.28,
      0.55,
      DEFAULT_PROJECTILE_CONFIG.windZ * 0.28,
    );
    this.#addColor(this.#smoke, this.#smokeTint, [0, 0.12, 1], [0, 0.62, 0]);
    this.#smoke.startPositionFunction = this.#spawnSmoke;

    this.#spray = this.#system('artillerySpray', 900, puff);
    this.#spray.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    this.#spray.gravity.set(0, -GRAVITY, 0);
    this.#spray.addSizeGradient(0, 1.1, 1.8);
    this.#spray.addSizeGradient(1, 3.4, 4.6);
    this.#spray.addColorGradient(0, new Color4(0.93, 0.96, 0.98, 0.95));
    this.#spray.addColorGradient(0.75, new Color4(0.88, 0.92, 0.95, 0.6));
    this.#spray.addColorGradient(1, new Color4(0.85, 0.9, 0.93, 0));
    this.#spray.startPositionFunction = this.#spawnSpray;

    this.#sparks = this.#system('artillerySparks', 260, glow);
    this.#sparks.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.#sparks.gravity.set(0, -GRAVITY, 0);
    this.#sparks.minLifeTime = 0.35;
    this.#sparks.maxLifeTime = 0.9;
    this.#sparks.minSize = 0.12;
    this.#sparks.maxSize = 0.32;
    this.#sparks.addColorGradient(0, new Color4(1, 0.88, 0.55, 1));
    this.#sparks.addColorGradient(1, new Color4(1, 0.35, 0.1, 0));
    this.#sparks.startPositionFunction = this.#spawnSpark;

    for (let i = 0; i < MAX_SOURCES; i++) {
      this.#smokeSources.push(source());
      this.#spraySources.push(source());
      this.#sparkSources.push(source());
    }
    for (let i = 0; i < cfg.maxSounds; i++) {
      this.#soundKinds.push('gunFire');
      this.#soundData.push(0, 0, 0, 0);
    }
    this.setQuality(profile);
    this.applyLighting(lighting);
  }

  /** Active muzzle flashes and shell streaks (diagnostics, tests). */
  get activeFlashes(): number {
    let n = 0;
    for (const f of this.#flashes) if (f.active) n++;
    return n;
  }

  get activeTracers(): number {
    let n = 0;
    for (const t of this.#tracers) if (t.shellId >= 0) n++;
    return n;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = clamp(profile.navalFxScale, 0.25, 1.5);
  }

  applyLighting(lighting: LightingConfig): void {
    const dark = lighting.id === 'night' || lighting.id === 'sunset';
    this.#tracerVisibility = dark ? this.#cfg.tracerNightVisibility : this.#cfg.tracerDayVisibility;
    // Gun smoke: brownish grey cordite, darker against a night sky.
    const k = dark ? 0.55 : 1;
    const rgb: ReadonlyArray<readonly [number, number, number]> = [
      [0.55, 0.5, 0.45],
      [0.62, 0.6, 0.58],
      [0.7, 0.7, 0.7],
    ];
    for (let i = 0; i < this.#smokeTint.length; i++) {
      const c = rgb[i]!;
      this.#smokeTint[i]!.set(c[0] * k, c[1] * k, c[2] * k, this.#smokeTint[i]!.a);
    }
  }

  /** Camera-shake impulse queued by hull hits and close shells (consumed once). */
  consumeShockImpulse(): number {
    const s = this.#pendingShock;
    this.#pendingShock = 0;
    return s;
  }

  /** Controlled recoil kick queued when the player's 8.8 cm deck gun fires (consumed once). */
  consumeDeckGunKick(): number {
    const k = this.#pendingDeckGunKick;
    this.#pendingDeckGunKick = 0;
    return k;
  }

  /** Hands queued gunfire cues (world positions) to `sink` and empties the queue. */
  drainSounds(sink: NavalSoundSink): void {
    const d = this.#soundData;
    for (let i = 0; i < this.#soundCount; i++) {
      sink(
        this.#soundKinds[i] ?? 'gunFire',
        d[i * 4] ?? 0,
        d[i * 4 + 1] ?? 0,
        d[i * 4 + 2] ?? 0,
        d[i * 4 + 3] ?? 0,
      );
    }
    this.#soundCount = 0;
  }

  /**
   * Per-frame update before `scene.render`. New events (by id) spawn effects once; shells
   * are drawn at the interpolated `timeS`, so pausing freezes them in the air.
   */
  update(
    events: readonly ArtilleryEvent[] | undefined,
    shells: readonly ShellState[] | undefined,
    timeS: number,
    simDtS: number,
    cameraPos: Vector3,
    muzzle: MuzzleResolver,
    ballisticShells?: readonly BallisticShellState[],
    alpha = 1,
    onShipShellHit?: ShipShellHitHandler,
  ): void {
    if (this.#disposed) return;
    this.#cameraX = cameraPos.x;
    this.#cameraY = cameraPos.y;
    this.#cameraZ = cameraPos.z;
    const running = simDtS > 0;
    const step = running ? PARTICLE_STEP_S : 0;
    this.#smoke.updateSpeed = step;
    this.#spray.updateSpeed = step;
    this.#sparks.updateSpeed = step;
    this.#smokeLen = this.#sprayLen = this.#sparkLen = 0;
    this.#smokeHead = this.#sprayHead = this.#sparkHead = 0;

    if (events) {
      // The first frame only records history (a restart never replays old shots).
      for (let i = 0; i < events.length; i++) {
        const ev = events[i]!;
        if (ev.id <= this.#lastEventId) continue;
        this.#lastEventId = ev.id;
        if (this.#primed) this.#onEvent(ev, timeS, muzzle, onShipShellHit);
      }
    }
    this.#primed = true;

    this.#updateFlashes(running ? simDtS : 0);
    this.#updateTracers(shells, ballisticShells, timeS, alpha);

    this.#smoke.manualEmitCount = countOf(this.#smokeSources, this.#smokeLen);
    this.#spray.manualEmitCount = countOf(this.#spraySources, this.#sprayLen);
    this.#sparks.manualEmitCount = countOf(this.#sparkSources, this.#sparkLen);
  }

  /** Drops every live effect (dev reset). */
  clear(): void {
    for (const f of this.#flashes) this.#endFlash(f);
    for (const t of this.#tracers) {
      t.shellId = -1;
      t.mesh.setEnabled(false);
    }
    this.#smoke.reset();
    this.#spray.reset();
    this.#sparks.reset();
    this.#light.intensity = 0;
    this.#soundCount = 0;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#smoke.dispose(false);
    this.#spray.dispose(false);
    this.#sparks.dispose(false);
    this.#light.dispose();
    for (const f of this.#flashes) f.node.dispose(false, false);
    for (const t of this.#tracers) t.mesh.dispose(false, false);
    for (const m of this.#materials) m.dispose(false, false);
    for (const tex of this.#textures) tex.dispose();
    this.#flashes.length = 0;
    this.#tracers.length = 0;
  }

  // --- events --------------------------------------------------------------------------------

  #onEvent(
    ev: ArtilleryEvent,
    timeS: number,
    muzzle: MuzzleResolver,
    onShipShellHit?: ShipShellHitHandler,
  ): void {
    const cfg = this.#cfg;
    const isSubDeckGun = ev.shipId === SUBMARINE_TARGET_ID;

    if (ev.kind === 'reloadStart') {
      this.#cue('deckGunReloadOpen', ev.positionM.x, ev.heightM, ev.positionM.z, 1);
      return;
    }
    if (ev.kind === 'reloadComplete') {
      this.#cue('deckGunReloadLock', ev.positionM.x, ev.heightM, ev.positionM.z, 1);
      return;
    }
    if (ev.kind === 'deployStart') {
      this.#cue('deckGunDeploy', ev.positionM.x, ev.heightM, ev.positionM.z, 0.85);
      return;
    }
    if (ev.kind === 'fireBlocked') {
      this.#cue('deckGunDryClick', ev.positionM.x, ev.heightM, ev.positionM.z, 0.7);
      return;
    }

    if (ev.kind === 'fire') {
      const pos = this.#muzzlePos;
      const dir = this.#muzzleDir;
      if (!muzzle(ev.shipId, ev.mountId, pos, dir)) {
        const b = ((ev.bearingDeg ?? 0) * Math.PI) / 180;
        const e = ((ev.elevationDeg ?? 7) * Math.PI) / 180;
        pos.set(ev.positionM.x, ev.heightM, ev.positionM.z);
        dir.set(Math.sin(b) * Math.cos(e), Math.sin(e), Math.cos(b) * Math.cos(e)).normalize();
      }
      const flashScale = isSubDeckGun ? 0.78 : 1;
      this.#spawnFlash(pos, dir, flashScale);
      this.#pushSource(
        this.#smokeSources,
        'smoke',
        pos,
        dir,
        cfg.smokePerShot * (isSubDeckGun ? 0.85 : 1) * this.#quality,
      );
      this.#cue(isSubDeckGun ? 'deckGunFire' : 'gunFire', pos.x, pos.y, pos.z, 1);
      if (isSubDeckGun) {
        this.#pendingDeckGunKick += 1;
        const dist = Math.hypot(
          pos.x - this.#cameraX,
          pos.y - this.#cameraY,
          pos.z - this.#cameraZ,
        );
        const falloff = 1 / (1 + Math.pow(dist / 28, 1.5));
        this.#pendingShock += 0.34 * falloff;
      }
      return;
    }

    const x = ev.positionM.x;
    const z = ev.positionM.z;
    const seaY = sampleWaveHeight(x, z, timeS, this.#waves);
    const dist = Math.hypot(x - this.#cameraX, seaY - this.#cameraY, z - this.#cameraZ);
    const falloff = 1 / (1 + Math.pow(dist / cfg.shockFalloffM, 1.5));
    const caliberScale = clamp((ev.caliberMm ?? 120) / 120, 0.55, 1.3);

    if (ev.kind === 'submarineHit' || ev.kind === 'shipHit') {
      // Ballistic hits already carry world Y in `ev.heightM`; arcade hits carry offset above sea.
      const y = ev.caliberMm !== undefined ? ev.heightM : seaY + ev.heightM;
      this.#muzzlePos.set(x, y, z);
      this.#muzzleDir.set(0, 1, 0);
      const isSuper = ev.damageZone === 'superstructure';
      const isWaterline = ev.damageZone === 'waterline';
      this.#spawnFlash(this.#muzzlePos, this.#muzzleDir, (isSuper ? 0.62 : 0.76) * caliberScale);
      this.#pushSource(
        this.#sparkSources,
        'spark',
        this.#muzzlePos,
        this.#muzzleDir,
        cfg.hitSparks * (isSuper ? 1.15 : 0.9) * caliberScale * this.#quality,
      );
      this.#pushSource(
        this.#smokeSources,
        'smoke',
        this.#muzzlePos,
        this.#muzzleDir,
        cfg.hitSmoke * (ev.fireIgnited ? 1.35 : 0.9) * caliberScale * this.#quality,
      );
      if (isWaterline || ev.kind === 'submarineHit') {
        this.#naval.spawnSplash(x, z, 0.85 * caliberScale);
      }
      if (ev.kind === 'shipHit') {
        onShipShellHit?.(ev);
      }
      this.#cue(isSuper ? 'shellHitSuperstructure' : 'shellHit', x, y, z, caliberScale);
      this.#pendingShock += cfg.hitShock * caliberScale * falloff;
      return;
    }

    // Water impact: locked to dynamic ocean wave surface with column, spray & expanding foam ring.
    this.#muzzlePos.set(x, seaY, z);
    this.#muzzleDir.set(0, 1, 0);
    this.#pushSource(
      this.#spraySources,
      'spray',
      this.#muzzlePos,
      this.#muzzleDir,
      cfg.columnParticles * caliberScale * this.#quality,
    );
    this.#naval.spawnSplash(x, z, 1.35 * caliberScale);
    this.#cue('shellSplash', x, seaY, z, caliberScale);
    this.#pendingShock += cfg.nearShock * caliberScale * falloff;
  }

  #spawnFlash(pos: Vector3, dir: Vector3, scale: number): void {
    let slot: FlashSlot | undefined;
    for (const f of this.#flashes) {
      if (!f.active) {
        slot = f;
        break;
      }
      if (!slot || f.ageS > slot.ageS) slot = f;
    }
    if (!slot) return;
    slot.active = true;
    slot.ageS = 0;
    slot.scale = scale;
    slot.node.position.copyFrom(pos);
    // Jet geometry runs along local +Z; yaw then pitch it onto the barrel axis.
    const horiz = Math.hypot(dir.x, dir.z);
    slot.node.rotation.set(-Math.atan2(dir.y, horiz), Math.atan2(dir.x, dir.z), 0);
    slot.jet.setEnabled(true);
    slot.core.setEnabled(true);
    this.#light.position.copyFrom(pos);
    this.#lightAgeS = 0;
    this.#lightScale = scale;
  }

  #endFlash(f: FlashSlot): void {
    f.active = false;
    f.jet.setEnabled(false);
    f.core.setEnabled(false);
  }

  #updateFlashes(dtS: number): void {
    for (const f of this.#flashes) {
      if (!f.active) continue;
      f.ageS += dtS;
      const env = muzzleFlashEnvelope(f.ageS, this.#cfg);
      if (env <= 0) {
        this.#endFlash(f);
        continue;
      }
      const s = f.scale * (0.7 + 0.5 * (1 - env));
      f.node.scaling.set(s, s, s * (0.6 + 0.6 * env));
      f.jet.visibility = env;
      f.core.visibility = env;
    }
    this.#lightAgeS += dtS;
    this.#light.intensity =
      this.#cfg.lightIntensity * this.#lightScale * muzzleFlashEnvelope(this.#lightAgeS, this.#cfg);
  }

  #updateTracers(
    shells: readonly ShellState[] | undefined,
    ballisticShells: readonly BallisticShellState[] | undefined,
    timeS: number,
    alpha: number,
  ): void {
    const list = shells ?? [];
    const ballistic = ballisticShells ?? [];
    // Release streaks whose shell has landed.
    for (const t of this.#tracers) {
      if (t.shellId < 0) continue;
      let alive = false;
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.id === t.shellId) {
          alive = true;
          break;
        }
      }
      if (!alive) {
        for (let i = 0; i < ballistic.length; i++) {
          if (ballistic[i]!.id === t.shellId) {
            alive = true;
            break;
          }
        }
      }
      if (!alive) {
        t.shellId = -1;
        t.mesh.setEnabled(false);
      }
    }

    const claimTracer = (shellId: number): Tracer | undefined => {
      let free: Tracer | undefined;
      for (const t of this.#tracers) {
        if (t.shellId === shellId) return t;
        if (!free && t.shellId < 0) free = t;
      }
      if (free) free.shellId = shellId;
      return free;
    };

    for (let i = 0; i < list.length; i++) {
      const shell = list[i]!;
      const tracer = claimTracer(shell.id);
      if (!tracer) continue;
      const p = this.#shellPos;
      const q = this.#shellPrev;
      const u = shellPositionAt(shell, timeS, p);
      shellPositionAt(shell, timeS - 0.05, q);
      const dx = p.x - q.x;
      const dy = p.y - q.y;
      const dz = p.z - q.z;
      const len = Math.hypot(dx, dy, dz);
      // Hidden right at the muzzle (inside the flash) and once it is about to splash.
      const visible = u > 0.04 && u < 0.995 && len > 1e-4;
      tracer.mesh.setEnabled(visible);
      if (!visible) continue;
      const m = tracer.mesh;
      m.position.set(
        p.x - (dx / len) * this.#cfg.tracerLengthM * 0.5,
        p.y - (dy / len) * this.#cfg.tracerLengthM * 0.5,
        p.z - (dz / len) * this.#cfg.tracerLengthM * 0.5,
      );
      m.rotation.set(-Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(dx, dz), 0);
      m.visibility = this.#tracerVisibility;
    }

    for (let i = 0; i < ballistic.length; i++) {
      const shell = ballistic[i]!;
      const tracer = claimTracer(shell.id);
      if (!tracer) continue;
      const p = this.#shellPos;
      interpolateBallisticShell(shell, alpha, p);
      const vx = shell.velocityMps.x;
      const vy = shell.velocityMps.y;
      const vz = shell.velocityMps.z;
      const spd = Math.hypot(vx, vy, vz);
      // Visible shortly after clearing the muzzle flash, tracking exact velocity tangent.
      const visible = shell.ageS > 0.025 && spd > 1;
      tracer.mesh.setEnabled(visible);
      if (!visible) continue;
      const m = tracer.mesh;
      const inv = 1 / spd;
      const halfLen = this.#cfg.tracerLengthM * 0.45;
      m.position.set(p.x - vx * inv * halfLen, p.y - vy * inv * halfLen, p.z - vz * inv * halfLen);
      m.rotation.set(-Math.atan2(vy, Math.hypot(vx, vz)), Math.atan2(vx, vz), 0);
      m.visibility = Math.min(1, this.#tracerVisibility * 1.35);
    }
  }

  #cue(kind: ArtillerySoundKind, x: number, y: number, z: number, intensity: number): void {
    const i = this.#soundCount;
    if (i >= this.#cfg.maxSounds) return;
    this.#soundKinds[i] = kind;
    const d = this.#soundData;
    d[i * 4] = x;
    d[i * 4 + 1] = y;
    d[i * 4 + 2] = z;
    d[i * 4 + 3] = intensity;
    this.#soundCount = i + 1;
  }

  // --- particles -------------------------------------------------------------------------------

  #pushSource(
    sources: Source[],
    kind: 'smoke' | 'spray' | 'spark',
    pos: Vector3,
    dir: Vector3,
    count: number,
  ): void {
    const len =
      kind === 'smoke' ? this.#smokeLen : kind === 'spray' ? this.#sprayLen : this.#sparkLen;
    const s = sources[len];
    if (!s) return;
    s.x = pos.x;
    s.y = pos.y;
    s.z = pos.z;
    s.dx = dir.x;
    s.dy = dir.y;
    s.dz = dir.z;
    s.count = Math.max(1, Math.floor(count));
    if (kind === 'smoke') this.#smokeLen++;
    else if (kind === 'spray') this.#sprayLen++;
    else this.#sparkLen++;
  }

  /** Muzzle smoke: a blast cone along the barrel that slows and drifts downwind. */
  readonly #spawnSmoke = (_w: Matrix, out: Vector3, p: Particle): void => {
    const s = this.#take(this.#smokeSources, 'smoke');
    if (!s) return kill(p, out);
    const along = Math.random() * 5;
    out.set(s.x + s.dx * along, s.y + s.dy * along, s.z + s.dz * along);
    const v = 2 + Math.random() * 7;
    p.direction.set(
      s.dx * v + (Math.random() - 0.5) * 2.2,
      s.dy * v + Math.random() * 1.1,
      s.dz * v + (Math.random() - 0.5) * 2.2,
    );
    p.lifeTime =
      this.#cfg.smokeLifeS[0] + Math.random() * (this.#cfg.smokeLifeS[1] - this.#cfg.smokeLifeS[0]);
  };

  /** Shell water column: a tall narrow spout that collapses back under gravity. */
  readonly #spawnSpray = (_w: Matrix, out: Vector3, p: Particle): void => {
    const s = this.#take(this.#spraySources, 'spray');
    if (!s) return kill(p, out);
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * 1.4;
    out.set(s.x + Math.cos(a) * r, s.y + 0.2, s.z + Math.sin(a) * r);
    const [lo, hi] = this.#cfg.columnSpeedMps;
    const up = lo + Math.random() * (hi - lo);
    const side = this.#cfg.columnSpreadMps * Math.random();
    p.direction.set(Math.cos(a) * side, up, Math.sin(a) * side);
    p.lifeTime = (2 * up) / GRAVITY;
  };

  /** Hull-hit sparks: a hemisphere burst. */
  readonly #spawnSpark = (_w: Matrix, out: Vector3, p: Particle): void => {
    const s = this.#take(this.#sparkSources, 'spark');
    if (!s) return kill(p, out);
    out.set(s.x, s.y, s.z);
    const a = Math.random() * Math.PI * 2;
    const v = 6 + Math.random() * 12;
    const up = 0.3 + Math.random() * 0.9;
    p.direction.set(Math.cos(a) * v, up * v, Math.sin(a) * v);
  };

  #take(sources: Source[], kind: 'smoke' | 'spray' | 'spark'): Source | null {
    const len =
      kind === 'smoke' ? this.#smokeLen : kind === 'spray' ? this.#sprayLen : this.#sparkLen;
    let head =
      kind === 'smoke' ? this.#smokeHead : kind === 'spray' ? this.#sprayHead : this.#sparkHead;
    while (head < len && (sources[head]?.count ?? 0) <= 0) head++;
    if (kind === 'smoke') this.#smokeHead = head;
    else if (kind === 'spray') this.#sprayHead = head;
    else this.#sparkHead = head;
    const s = head < len ? sources[head] : undefined;
    if (!s) return null;
    s.count--;
    return s;
  }

  // --- setup -----------------------------------------------------------------------------------

  #system(name: string, capacity: number, texture: Texture): ParticleSystem {
    const system = new ParticleSystem(name, capacity, this.#scene);
    system.particleTexture = texture;
    system.emitter = Vector3.Zero();
    system.isLocal = false;
    system.emitRate = 0;
    system.manualEmitCount = 0;
    system.updateSpeed = PARTICLE_STEP_S;
    system.minEmitPower = 1;
    system.maxEmitPower = 1;
    system.minAngularSpeed = -0.6;
    system.maxAngularSpeed = 0.6;
    system.minInitialRotation = 0;
    system.maxInitialRotation = Math.PI * 2;
    system.renderingGroupId = 1;
    system.applyFog = true;
    system.startDirectionFunction = keepDirection;
    // Started up front so shaders compile before the first shot (prewarm).
    system.start();
    return system;
  }

  #addColor(system: ParticleSystem, tints: Color4[], stops: number[], alphas: number[]): void {
    for (let i = 0; i < stops.length; i++) {
      const tint = tints[i]!;
      tint.a = alphas[i] ?? 0;
      system.addColorGradient(stops[i] ?? 0, tint);
    }
  }

  #additive(name: string, texture: Texture, color: Color3): StandardMaterial {
    const mat = new StandardMaterial(name, this.#scene);
    mat.diffuseTexture = texture;
    mat.opacityTexture = texture;
    mat.emissiveColor = color;
    mat.diffuseColor = Color3.Black();
    mat.specularColor = Color3.Black();
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.alphaMode = Constants.ALPHA_ADD;
    mat.useAlphaFromDiffuseTexture = false;
    mat.fogEnabled = true;
    this.#materials.push(mat);
    return mat;
  }

  #texture(name: string, data: Uint8Array): Texture {
    const tex = RawTexture.CreateRGBATexture(
      data,
      TEX,
      TEX,
      this.#scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    tex.name = name;
    tex.hasAlpha = true;
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    this.#textures.push(tex);
    return tex;
  }
}

function source(): Source {
  return { x: 0, y: 0, z: 0, dx: 0, dy: 1, dz: 0, count: 0 };
}

function countOf(sources: readonly Source[], len: number): number {
  let n = 0;
  for (let i = 0; i < len; i++) n += sources[i]?.count ?? 0;
  return n;
}

function keepDirection(): void {}

function kill(p: Particle, out: Vector3): void {
  p.lifeTime = 0;
  out.set(0, -10000, 0);
}

/**
 * Two perpendicular quads: along local +Z from the origin (`length`), or centred (`centred`).
 * UV v runs 0 at the base to 1 at the tip.
 */
function crossedQuads(
  name: string,
  scene: Scene,
  width: number,
  length: number,
  centred = false,
): Mesh {
  const h = width / 2;
  const z0 = centred ? -length / 2 : 0;
  const z1 = centred ? length / 2 : length;
  // prettier-ignore
  const positions = [
    -h, 0, z0, h, 0, z0, h, 0, z1, -h, 0, z1,
    0, -h, z0, 0, h, z0, 0, h, z1, 0, -h, z1,
  ];
  const uvs = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1];
  const indices = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7];
  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);
  const data = new VertexData();
  data.positions = positions;
  data.indices = indices;
  data.uvs = uvs;
  data.normals = normals;
  const mesh = new Mesh(name, scene);
  data.applyToMesh(mesh);
  return mesh;
}

/** Procedural RGBA sprites (no external assets): soft glow, flame jet, cordite smoke puff. */
function glowTexture(kind: 'round' | 'flame' | 'smoke'): Uint8Array {
  const out = new Uint8Array(TEX * TEX * 4);
  for (let y = 0; y < TEX; y++) {
    for (let x = 0; x < TEX; x++) {
      const u = (x + 0.5) / TEX;
      const v = (y + 0.5) / TEX;
      const r = 255;
      let g = 255;
      let b = 255;
      let a: number;
      if (kind === 'flame') {
        // Bright base fading toward the tip, narrowing with length.
        const width = 0.5 * (1 - 0.75 * v);
        const across = Math.abs(u - 0.5) / Math.max(0.02, width);
        const lobe = 0.75 + 0.25 * Math.sin(v * 21 + u * 7);
        a = clamp(1 - across, 0, 1) ** 1.6 * (1 - v) ** 1.2 * lobe;
        g = Math.round(255 * (0.85 - 0.35 * v));
        b = Math.round(255 * (0.6 - 0.45 * v));
      } else {
        const d = Math.hypot(u - 0.5, v - 0.5) * 2;
        if (kind === 'round') {
          a = clamp(1 - d, 0, 1) ** 2.2;
        } else {
          const n =
            0.75 +
            0.12 * Math.sin(u * 19.1 + v * 7.3) +
            0.08 * Math.sin(u * 5.7 - v * 23.9) +
            0.05 * Math.sin((u + v) * 41);
          a = clamp((1 - d) * 1.4, 0, 1) ** 1.5 * n;
        }
      }
      const o = (y * TEX + x) * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = Math.round(clamp(a, 0, 1) * 255);
    }
  }
  return out;
}
