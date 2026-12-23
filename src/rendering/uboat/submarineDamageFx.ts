import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3, type Matrix } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Particles/particleSystemComponent';
import type { Scene } from '@babylonjs/core/scene';
import type { Disposable } from '../../core/lifecycle.ts';
import { clamp } from '../../simulation/math.ts';
import type {
  SubmarineCombatDamageState,
  SubmarineHitScar,
  SubmarineHitZone,
} from '../../simulation/submarineDamage.ts';
import type { LightingConfig } from '../lighting.ts';
import { ImpactTextureLoader } from '../naval/impactTextureLoader.ts';
import {
  blastSmokeAtlas,
  bubbleAtlas,
  flameAtlas,
  hullScorchTexture,
  type TextureData,
} from '../naval/navalTextures.ts';
import type { QualityProfile } from '../quality.ts';
import { hullHalfWidth, hullStation, TOWER } from './typeVIIC.ts';

const MAX_SCARS = 16;
const LEAK_SEAM_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [1.6, 1.4, 8.5],
  [-1.6, 1.3, 1.5],
  [1.5, 1.2, -9.5],
  [-1.4, 1.5, -16.5],
];
const PARTICLE_STEP_S = 1 / 60;
const UP = new Vector3(0, 1, 0);

let cachedScorchTex: TextureData | null = null;
let cachedSmokeAtlas: TextureData | null = null;
let cachedFlameAtlas: TextureData | null = null;
let cachedBubbleAtlas: TextureData | null = null;

export interface ProjectedHullSurfacePoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
}

/**
 * Projects a submarine-local impact coordinate onto the outer skin of the Type VIIC hull,
 * casing deck, or conning tower and computes the outward surface normal (pure, deterministic).
 */
export function projectScarToUboatSurface(
  localX: number,
  localY: number,
  localZ: number,
  zone: SubmarineHitZone,
): ProjectedHullSurfacePoint {
  const z = clamp(localZ, -31.8, 31.8);
  const st = hullStation(z);

  if (zone === 'conningTower') {
    const tz = clamp(z, TOWER.baseAftZ + 0.2, TOWER.baseFrontZ - 0.15);
    const ty = clamp(localY, st.deckY + 0.35, TOWER.floorY + 1.35);
    const towerHalfW = TOWER.baseHalfWidth * (1 - clamp((ty - st.deckY) / 3.4, 0, 0.16));
    if (tz > TOWER.baseFrontZ - 0.45 && Math.abs(localX) < towerHalfW * 0.65) {
      return {
        x: clamp(localX, -0.75, 0.75),
        y: ty,
        z: TOWER.baseFrontZ + 0.04,
        nx: 0,
        ny: 0.1,
        nz: 0.995,
      };
    }
    const side = localX >= 0 ? 1 : -1;
    return {
      x: side * (towerHalfW + 0.04),
      y: ty,
      z: tz,
      nx: side * 0.98,
      ny: 0.16,
      nz: 0,
    };
  }

  // Upper wooden/steel casing deck strike.
  const deckThreshold = st.deckY - 0.24;
  if (localY >= deckThreshold && Math.abs(localX) <= st.deckHalfWidth + 0.25) {
    return {
      x: clamp(localX, -st.deckHalfWidth * 0.88, st.deckHalfWidth * 0.88),
      y: st.deckY + 0.035,
      z,
      nx: 0,
      ny: 1,
      nz: 0,
    };
  }

  // Side pressure hull / saddle tank / waterline plating.
  const y = clamp(localY, st.keelY + 0.45, st.deckY - 0.12);
  const side = localX >= 0 ? 1 : -1;
  const hw = Math.max(0.35, hullHalfWidth(z, y));
  const hwUp = hullHalfWidth(z, Math.min(st.deckY, y + 0.22));
  const hwDn = hullHalfWidth(z, Math.max(st.keelY, y - 0.22));
  const hwFwd = hullHalfWidth(clamp(z + 0.45, -31.8, 31.8), y);
  const hwAft = hullHalfWidth(clamp(z - 0.45, -31.8, 31.8), y);
  const dwDy = (hwUp - hwDn) / 0.44;
  const dwDz = (hwFwd - hwAft) / 0.9;
  const nxRaw = side;
  const nyRaw = -dwDy;
  const nzRaw = -dwDz;
  const inv = 1 / (Math.hypot(nxRaw, nyRaw, nzRaw) || 1);
  return {
    x: side * (hw + 0.035),
    y,
    z,
    nx: nxRaw * inv,
    ny: nyRaw * inv,
    nz: nzRaw * inv,
  };
}

interface ScarSlot {
  readonly anchor: TransformNode;
  readonly scorch: Mesh;
  readonly breach: Mesh;
}

/**
 * Persistent visual combat damage on the Type VIIC submarine:
 * - Pre-allocated normal-aligned radial scorch decals & jagged buckled steel breach rims
 *   projected tightly onto the 3D Type VIIC hull/casing/conning tower in submarine-local space
 * - Stays rigidly attached during navigation, rotation, diving, surfacing and hull shudder
 * - Severity-scaled persistent dark blast smoke & flickering topside fire (quenched when diving)
 * - Supports optional Phase 2 external `hull-damage` textures via `ImpactTextureLoader`
 */
export class SubmarineDamageEffects implements Disposable {
  readonly #scene: Scene;
  readonly #parent: TransformNode;
  readonly #textureLoader: ImpactTextureLoader;
  readonly #scars: ScarSlot[] = [];
  readonly #worldPoints: Vector3[] = [];
  readonly #leakPoints: Vector3[] = [];
  readonly #burnFlags = new Uint8Array(MAX_SCARS);
  readonly #smokeWeights = new Float32Array(MAX_SCARS);
  readonly #previewScars: SubmarineHitScar[] = [];
  readonly #tmpLocal = new Vector3();
  readonly #tmpNormal = new Vector3();
  readonly #tmpAxis = new Vector3();
  readonly #tmpQuat = new Quaternion();
  readonly #tmpSpin = new Quaternion();
  #scorchMat: StandardMaterial | null = null;
  #breachMat: StandardMaterial | null = null;
  #emberMat: StandardMaterial | null = null;
  #scorchTex: Texture | null = null;
  #smokeTex: Texture | null = null;
  #flameTex: Texture | null = null;
  #bubbleTex: Texture | null = null;
  #smoke: ParticleSystem | null = null;
  #fire: ParticleSystem | null = null;
  #bubbles: ParticleSystem | null = null;
  #lighting: LightingConfig;
  #initialized = false;
  #activePointCount = 0;
  #activeBurnCount = 0;
  #activeLeakPointCount = 0;
  #lastScarKey = -1;
  #previewSerial = 10_000;
  #previewVersion = 0;
  #quality = 1;
  #smokeCarry = 0;
  #fireCarry = 0;
  #bubbleCarry = 0;
  #smokePick = 0;
  #firePick = 0;
  #bubblePick = 0;
  #disposed = false;

  constructor(
    scene: Scene,
    submarineParent: TransformNode,
    profile: QualityProfile,
    lighting: LightingConfig,
  ) {
    this.#scene = scene;
    this.#parent = submarineParent;
    this.#textureLoader = new ImpactTextureLoader(scene);
    this.#quality = clamp(profile.navalFxScale, 0.25, 1.5);
    this.#lighting = lighting;
  }

  get activeScarCount(): number {
    return this.#activePointCount;
  }

  /** Active submerged hull leak bubble emission points (diagnostics & tests). */
  get activeLeakBubblePoints(): number {
    return this.#activeLeakPointCount;
  }

  setQuality(profile: QualityProfile): void {
    this.#quality = clamp(profile.navalFxScale, 0.25, 1.5);
  }

  applyLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    if (!this.#breachMat || !this.#emberMat) return;
    const dark = lighting.id === 'night' || lighting.id === 'sunset';
    this.#breachMat.emissiveColor.set(dark ? 0.04 : 0.015, dark ? 0.02 : 0.008, 0.005);
    this.#emberMat.emissiveColor.set(dark ? 0.58 : 0.32, dark ? 0.16 : 0.08, 0.02);
  }

  /** Adds a cosmetic preview scar (dev impact test panel only; never mutates simulation state). */
  addPreviewScar(
    localX: number,
    localY: number,
    localZ: number,
    zone: SubmarineHitZone,
    severity: number,
    burning: boolean,
  ): void {
    if (this.#disposed) return;
    const scar: SubmarineHitScar = {
      id: ++this.#previewSerial,
      localX,
      localY,
      localZ,
      zone,
      severity: clamp(severity, 0.35, 1.25),
      burning,
      timeS: 0,
    };
    if (this.#previewScars.length >= MAX_SCARS) this.#previewScars.shift();
    this.#previewScars.push(scar);
    this.#previewVersion++;
  }

  /** Clears cosmetic preview scars (dev reset). */
  clearPreviewScars(): void {
    if (this.#previewScars.length === 0) return;
    this.#previewScars.length = 0;
    this.#previewVersion++;
    this.#smoke?.reset();
    this.#fire?.reset();
    this.#bubbles?.reset();
  }

  /**
   * Updates scar meshes, topside smoke/fire (surfaced), and rising trapped-air bubble streams
   * from hull breaches/critical flooding when submerged. Allocation-free per frame.
   */
  update(
    damage: SubmarineCombatDamageState | undefined,
    depthM: number,
    simDtS: number,
    hullIntegrity = 1,
    flooding = 0,
    imploded = false,
  ): void {
    if (this.#disposed) return;

    const simScars = damage?.scars ?? [];
    const totalCount = Math.min(MAX_SCARS, simScars.length + this.#previewScars.length);
    const submerged = depthM > 5.5;
    const leakSignal = submerged
      ? clamp(
          (damage?.leakRatePerS ?? 0) * 32 +
            clamp((0.48 - hullIntegrity) / 0.48, 0, 1) * 0.72 +
            clamp((flooding - 0.14) / 0.86, 0, 1) * 0.85 +
            (imploded ? 1.0 : 0),
          0,
          1,
        )
      : 0;

    if (totalCount === 0 && leakSignal <= 0.02 && !this.#initialized) {
      this.#activePointCount = 0;
      this.#activeBurnCount = 0;
      this.#activeLeakPointCount = 0;
      return;
    }
    if (!this.#initialized) this.#initPool();

    const smoke = this.#smoke!;
    const fire = this.#fire!;
    const bubbles = this.#bubbles!;
    const running = simDtS > 0;
    const step = running ? PARTICLE_STEP_S : 0;
    smoke.updateSpeed = step;
    fire.updateSpeed = step;
    bubbles.updateSpeed = step;

    const key =
      totalCount * 10_000 +
      (damage?.hitCount ?? 0) * 100 +
      this.#previewVersion * 7 +
      (damage?.fireIntensity ? 1 : 0);
    if (key !== this.#lastScarKey) {
      this.#lastScarKey = key;
      for (let i = 0; i < MAX_SCARS; i++) {
        const slot = this.#scars[i]!;
        const s = i < simScars.length ? simScars[i] : this.#previewScars[i - simScars.length];
        if (!s) {
          slot.anchor.setEnabled(false);
          continue;
        }
        slot.anchor.setEnabled(true);
        const surf = projectScarToUboatSurface(s.localX, s.localY, s.localZ, s.zone);
        slot.anchor.position.set(surf.x, surf.y, surf.z);
        this.#orientAnchor(slot.anchor, surf.nx, surf.ny, surf.nz, (s.id * 1.37) % (Math.PI * 2));

        // Severity scales scorch width, surface relief and whether a dark jagged breach cavity appears.
        const sev = clamp(s.severity, 0.35, 1.35);
        const scorchScale = 0.85 + sev * 1.15;
        slot.scorch.scaling.set(scorchScale, 1, scorchScale * (0.9 + (s.id % 3) * 0.1));
        const showBreach = sev >= 0.62;
        slot.breach.setEnabled(showBreach);
        if (showBreach) {
          const breachScale = 0.55 + sev * 0.72;
          slot.breach.scaling.set(breachScale, 0.75 + sev * 0.45, breachScale * 1.08);
          slot.breach.material = s.burning ? this.#emberMat : this.#breachMat;
        }
      }
    }

    const surfaced = depthM <= 6.5;
    let previewSmoke = 0;
    let previewFire = 0;
    for (let i = 0; i < this.#previewScars.length; i++) {
      const ps = this.#previewScars[i]!;
      if (ps.severity >= 0.62) previewSmoke = Math.max(previewSmoke, 0.35 + ps.severity * 0.4);
      if (ps.burning) previewFire = Math.max(previewFire, 0.55 + ps.severity * 0.35);
    }

    const smokeLevel = surfaced
      ? clamp(Math.max(damage?.smokeIntensity ?? 0, previewSmoke), 0, 1)
      : 0;
    const fireLevel = surfaced ? clamp(Math.max(damage?.fireIntensity ?? 0, previewFire), 0, 1) : 0;

    if (!running || (totalCount === 0 && leakSignal <= 0.02)) {
      smoke.manualEmitCount = 0;
      fire.manualEmitCount = 0;
      bubbles.manualEmitCount = 0;
      this.#activePointCount = totalCount;
      this.#activeBurnCount = 0;
      this.#activeLeakPointCount = 0;
      return;
    }

    const worldMatrix = this.#parent.getWorldMatrix();

    // Submerged leaking / critical pressure-hull air-bubble streams (from scars or hull seams).
    if (submerged && leakSignal > 0.02) {
      let leakCount = 0;
      for (let i = 0; i < totalCount && leakCount < this.#leakPoints.length; i++) {
        const s = i < simScars.length ? simScars[i]! : this.#previewScars[i - simScars.length]!;
        const surf = projectScarToUboatSurface(s.localX, s.localY, s.localZ, s.zone);
        this.#tmpLocal.set(
          surf.x + surf.nx * 0.22,
          surf.y + surf.ny * 0.22,
          surf.z + surf.nz * 0.22,
        );
        Vector3.TransformCoordinatesToRef(
          this.#tmpLocal,
          worldMatrix,
          this.#leakPoints[leakCount++]!,
        );
      }
      if (leakCount === 0) {
        const seamCount =
          imploded || leakSignal > 0.55
            ? LEAK_SEAM_OFFSETS.length
            : Math.min(2, LEAK_SEAM_OFFSETS.length);
        for (let i = 0; i < seamCount; i++) {
          const seam = LEAK_SEAM_OFFSETS[i]!;
          this.#tmpLocal.set(seam[0], seam[1], seam[2]);
          Vector3.TransformCoordinatesToRef(
            this.#tmpLocal,
            worldMatrix,
            this.#leakPoints[leakCount++]!,
          );
        }
      }
      this.#activeLeakPointCount = leakCount;
      const bubbleRate = (8 + leakSignal * 46) * this.#quality;
      this.#bubbleCarry += bubbleRate * simDtS;
      const emitBubbles = Math.floor(this.#bubbleCarry);
      this.#bubbleCarry -= emitBubbles;
      bubbles.manualEmitCount = Math.min(26, emitBubbles);
    } else {
      bubbles.manualEmitCount = 0;
      this.#activeLeakPointCount = 0;
    }

    if (totalCount === 0 || (smokeLevel <= 0.02 && fireLevel <= 0.02)) {
      smoke.manualEmitCount = 0;
      fire.manualEmitCount = 0;
      this.#activePointCount = totalCount;
      this.#activeBurnCount = 0;
      return;
    }

    let burnCount = 0;
    let smokePoints = 0;
    for (let i = 0; i < totalCount; i++) {
      const s = i < simScars.length ? simScars[i]! : this.#previewScars[i - simScars.length]!;
      const surf = projectScarToUboatSurface(s.localX, s.localY, s.localZ, s.zone);
      this.#tmpLocal.set(
        surf.x + surf.nx * 0.18,
        surf.y + surf.ny * 0.18 + 0.15,
        surf.z + surf.nz * 0.18,
      );
      Vector3.TransformCoordinatesToRef(this.#tmpLocal, worldMatrix, this.#worldPoints[i]!);
      const burning = s.burning && fireLevel > 0.05 ? 1 : 0;
      this.#burnFlags[i] = burning;
      const emitsSmoke = s.severity >= 0.58 || burning === 1 ? clamp(s.severity, 0.35, 1) : 0;
      this.#smokeWeights[i] = emitsSmoke;
      if (emitsSmoke > 0) smokePoints++;
      if (burning) burnCount++;
    }
    this.#activePointCount = totalCount;
    this.#activeBurnCount = burnCount;

    if (smokePoints > 0 && smokeLevel > 0.02) {
      const smokeRate = (6 + smokeLevel * 22) * this.#quality;
      this.#smokeCarry += smokeRate * simDtS;
      const emitSmoke = Math.floor(this.#smokeCarry);
      this.#smokeCarry -= emitSmoke;
      smoke.manualEmitCount = Math.min(18, emitSmoke);
    } else {
      smoke.manualEmitCount = 0;
    }

    if (fireLevel > 0.05 && burnCount > 0) {
      const fireRate = (9 + fireLevel * 24) * this.#quality;
      this.#fireCarry += fireRate * simDtS;
      const emitFire = Math.floor(this.#fireCarry);
      this.#fireCarry -= emitFire;
      fire.manualEmitCount = Math.min(16, emitFire);
    } else {
      fire.manualEmitCount = 0;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#textureLoader.dispose();
    this.#smoke?.dispose(false);
    this.#fire?.dispose(false);
    this.#bubbles?.dispose(false);
    for (const slot of this.#scars) slot.anchor.dispose(false, false);
    this.#scars.length = 0;
    this.#scorchMat?.dispose(false, false);
    this.#breachMat?.dispose(false, false);
    this.#emberMat?.dispose(false, false);
    this.#scorchTex?.dispose();
    this.#smokeTex?.dispose();
    this.#flameTex?.dispose();
    this.#bubbleTex?.dispose();
  }

  #orientAnchor(node: TransformNode, nx: number, ny: number, nz: number, spinRad: number): void {
    this.#tmpNormal.set(nx, ny, nz).normalize();
    const dot = clamp(Vector3.Dot(UP, this.#tmpNormal), -1, 1);
    if (dot > 0.9995) {
      this.#tmpQuat.set(0, 0, 0, 1);
    } else if (dot < -0.9995) {
      Quaternion.RotationAxisToRef(Vector3.Right(), Math.PI, this.#tmpQuat);
    } else {
      Vector3.CrossToRef(UP, this.#tmpNormal, this.#tmpAxis);
      this.#tmpAxis.normalize();
      Quaternion.RotationAxisToRef(this.#tmpAxis, Math.acos(dot), this.#tmpQuat);
    }
    Quaternion.RotationAxisToRef(UP, spinRad, this.#tmpSpin);
    this.#tmpQuat.multiplyToRef(this.#tmpSpin, node.rotationQuaternion!);
  }

  #initPool(): void {
    this.#initialized = true;
    cachedScorchTex ??= hullScorchTexture(128, 4707);
    cachedSmokeAtlas ??= blastSmokeAtlas(64, 4606);
    cachedFlameAtlas ??= flameAtlas(64, 4303);
    cachedBubbleAtlas ??= bubbleAtlas(32, 4404);

    this.#scorchTex = this.#createTexture('subDamageScorchTex', cachedScorchTex);
    this.#smokeTex = this.#createTexture('subDamageSmokeTex', cachedSmokeAtlas);
    this.#flameTex = this.#createTexture('subDamageFlameTex', cachedFlameAtlas);
    this.#bubbleTex = this.#createTexture('subDamageBubbleTex', cachedBubbleAtlas);

    const scorchMat = new StandardMaterial('subDamageScorchMat', this.#scene);
    scorchMat.diffuseTexture = this.#scorchTex;
    scorchMat.useAlphaFromDiffuseTexture = true;
    scorchMat.diffuseColor = new Color3(0.95, 0.92, 0.9);
    scorchMat.specularColor = new Color3(0.06, 0.06, 0.06);
    scorchMat.roughness = 0.92;
    scorchMat.backFaceCulling = false;
    scorchMat.zOffset = -2;
    this.#scorchMat = scorchMat;

    // Optional Phase 2 external texture override for hull damage marks.
    this.#textureLoader.tryLoadExternal('hull-damage', (externalTex) => {
      if (this.#scorchMat) this.#scorchMat.diffuseTexture = externalTex;
    });

    const breachMat = new StandardMaterial('subDamageBreachMat', this.#scene);
    breachMat.diffuseColor = new Color3(0.055, 0.052, 0.05);
    breachMat.specularColor = new Color3(0.14, 0.13, 0.12);
    breachMat.roughness = 0.78;
    breachMat.backFaceCulling = false;
    this.#breachMat = breachMat;

    const emberMat = new StandardMaterial('subDamageEmberMat', this.#scene);
    emberMat.diffuseColor = new Color3(0.05, 0.04, 0.035);
    emberMat.specularColor = new Color3(0.12, 0.1, 0.08);
    emberMat.roughness = 0.8;
    emberMat.backFaceCulling = false;
    this.#emberMat = emberMat;

    const scorchGeo = buildScorchPlateGeometry();
    const breachGeo = buildJaggedBreachGeometry();

    for (let i = 0; i < MAX_SCARS; i++) {
      const anchor = new TransformNode(`subDamageAnchor_${i}`, this.#scene);
      anchor.parent = this.#parent;
      anchor.rotationQuaternion = new Quaternion();

      const scorch = new Mesh(`subDamageScar_${i}`, this.#scene);
      scorchGeo.applyToMesh(scorch, false);
      scorch.material = scorchMat;
      scorch.parent = anchor;
      scorch.isPickable = false;

      const breach = new Mesh(`subDamageBreach_${i}`, this.#scene);
      breachGeo.applyToMesh(breach, false);
      breach.material = breachMat;
      breach.parent = anchor;
      breach.position.y = 0.015;
      breach.isPickable = false;

      anchor.setEnabled(false);
      this.#scars.push({ anchor, scorch, breach });
      this.#worldPoints.push(new Vector3());
      this.#leakPoints.push(new Vector3());
    }

    const smoke = this.#createSystem('subDamageSmoke', 200, this.#smokeTex, false, 64);
    smoke.minLifeTime = 2.6;
    smoke.maxLifeTime = 5.4;
    smoke.minAngularSpeed = -0.35;
    smoke.maxAngularSpeed = 0.35;
    smoke.addSizeGradient(0, 0.75, 1.2);
    smoke.addSizeGradient(0.35, 2.2, 3.0);
    smoke.addSizeGradient(1, 4.4, 5.8);
    smoke.gravity.set(1.2, 0.55, -0.45);
    smoke.addColorGradient(0, new Color4(0.08, 0.075, 0.07, 0));
    smoke.addColorGradient(0.14, new Color4(0.1, 0.095, 0.09, 0.76));
    smoke.addColorGradient(0.6, new Color4(0.16, 0.155, 0.15, 0.45));
    smoke.addColorGradient(1, new Color4(0.24, 0.24, 0.23, 0));
    smoke.startPositionFunction = this.#spawnSmoke;
    this.#smoke = smoke;

    const fire = this.#createSystem('subDamageFire', 96, this.#flameTex, true, 64);
    fire.minLifeTime = 0.32;
    fire.maxLifeTime = 0.68;
    fire.addSizeGradient(0, 0.45, 0.82);
    fire.addSizeGradient(0.55, 0.95, 1.35);
    fire.addSizeGradient(1, 0.25, 0.45);
    fire.gravity.set(0.55, 2.6, -0.2);
    fire.addColorGradient(0, new Color4(1.0, 0.88, 0.45, 0.95));
    fire.addColorGradient(0.45, new Color4(1.0, 0.42, 0.08, 0.78));
    fire.addColorGradient(1, new Color4(0.35, 0.06, 0.01, 0));
    fire.startPositionFunction = this.#spawnFire;
    this.#fire = fire;

    const bubbles = this.#createSystem('subDamageLeakBubbles', 180, this.#bubbleTex, false, 32);
    bubbles.minLifeTime = 1.6;
    bubbles.maxLifeTime = 3.8;
    bubbles.minAngularSpeed = -0.45;
    bubbles.maxAngularSpeed = 0.45;
    bubbles.addSizeGradient(0, 0.14, 0.28);
    bubbles.addSizeGradient(0.45, 0.34, 0.62);
    bubbles.addSizeGradient(1, 0.52, 0.85);
    bubbles.gravity.set(0, 1.35, 0);
    bubbles.addColorGradient(0, new Color4(0.76, 0.9, 0.96, 0));
    bubbles.addColorGradient(0.16, new Color4(0.8, 0.93, 0.98, 0.62));
    bubbles.addColorGradient(0.72, new Color4(0.72, 0.86, 0.92, 0.38));
    bubbles.addColorGradient(1, new Color4(0.65, 0.82, 0.9, 0));
    bubbles.startPositionFunction = this.#spawnLeakBubble;
    this.#bubbles = bubbles;

    this.applyLighting(this.#lighting);
  }

  readonly #spawnSmoke = (_w: Matrix, out: Vector3, p: Particle): void => {
    const n = this.#activePointCount;
    if (n <= 0) {
      p.lifeTime = 0;
      out.set(0, -10000, 0);
      return;
    }
    let idx = this.#smokePick++ % n;
    for (let tries = 0; tries < n; tries++) {
      if ((this.#smokeWeights[idx] ?? 0) > 0) break;
      idx = (idx + 1) % n;
    }
    const pt = this.#worldPoints[idx]!;
    out.set(pt.x + (Math.random() - 0.5) * 0.55, pt.y, pt.z + (Math.random() - 0.5) * 0.55);
    p.direction.set(
      (Math.random() - 0.5) * 1.15,
      1.9 + Math.random() * 1.7,
      (Math.random() - 0.5) * 1.15,
    );
  };

  readonly #spawnFire = (_w: Matrix, out: Vector3, p: Particle): void => {
    const n = this.#activePointCount;
    if (n <= 0 || this.#activeBurnCount <= 0) {
      p.lifeTime = 0;
      out.set(0, -10000, 0);
      return;
    }
    let idx = this.#firePick++ % n;
    for (let tries = 0; tries < n; tries++) {
      if (this.#burnFlags[idx]) break;
      idx = (idx + 1) % n;
    }
    const pt = this.#worldPoints[idx]!;
    out.set(pt.x + (Math.random() - 0.5) * 0.35, pt.y, pt.z + (Math.random() - 0.5) * 0.35);
    p.direction.set(
      (Math.random() - 0.5) * 0.65,
      1.6 + Math.random() * 1.45,
      (Math.random() - 0.5) * 0.65,
    );
  };

  readonly #spawnLeakBubble = (_w: Matrix, out: Vector3, p: Particle): void => {
    const n = this.#activeLeakPointCount;
    if (n <= 0) {
      p.lifeTime = 0;
      out.set(0, -10000, 0);
      return;
    }
    const pt = this.#leakPoints[this.#bubblePick++ % n]!;
    out.set(
      pt.x + (Math.random() - 0.5) * 0.9,
      pt.y + (Math.random() - 0.5) * 0.35,
      pt.z + (Math.random() - 0.5) * 1.1,
    );
    p.direction.set(
      (Math.random() - 0.5) * 0.85,
      1.45 + Math.random() * 1.85,
      (Math.random() - 0.5) * 0.85,
    );
  };

  #createSystem(
    name: string,
    cap: number,
    texture: Texture,
    additive: boolean,
    cellSize: number,
  ): ParticleSystem {
    const sys = new ParticleSystem(name, cap, this.#scene);
    sys.particleTexture = texture;
    sys.emitter = Vector3.Zero();
    sys.isLocal = false;
    sys.emitRate = 0;
    sys.manualEmitCount = 0;
    sys.updateSpeed = PARTICLE_STEP_S;
    sys.minEmitPower = 1;
    sys.maxEmitPower = 1;
    sys.minInitialRotation = 0;
    sys.maxInitialRotation = Math.PI * 2;
    sys.renderingGroupId = 1;
    sys.applyFog = true;
    sys.blendMode = additive ? ParticleSystem.BLENDMODE_ADD : ParticleSystem.BLENDMODE_STANDARD;
    sys.isAnimationSheetEnabled = true;
    sys.spriteCellWidth = cellSize;
    sys.spriteCellHeight = cellSize;
    sys.startSpriteCellID = 0;
    sys.endSpriteCellID = 3;
    sys.spriteCellChangeSpeed = 0;
    sys.spriteRandomStartCell = true;
    sys.startDirectionFunction = noopDirection;
    sys.start();
    return sys;
  }

  #createTexture(name: string, data: TextureData): Texture {
    const tex = RawTexture.CreateRGBATexture(
      data.data,
      data.width,
      data.height,
      this.#scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    tex.name = name;
    tex.hasAlpha = true;
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    return tex;
  }
}

function noopDirection(): void {}

/** Slightly cupped 12-segment radial scorch disc on the XZ plane (+Y normal) to hug curved plating. */
function buildScorchPlateGeometry(): VertexData {
  const segs = 12;
  const positions: number[] = [0, 0.02, 0];
  const normals: number[] = [0, 1, 0];
  const uvs: number[] = [0.5, 0.5];
  const indices: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // Slight negative droop at perimeter so the scorch conforms cleanly over convex hull plates.
    positions.push(c * 0.92, -0.025, s * 0.92);
    normals.push(c * 0.12, 0.99, s * 0.12);
    uvs.push(0.5 + c * 0.5, 0.5 + s * 0.5);
  }
  for (let i = 1; i <= segs; i++) {
    indices.push(0, i + 1, i);
  }
  const vd = new VertexData();
  vd.positions = new Float32Array(positions);
  vd.normals = new Float32Array(normals);
  vd.uvs = new Float32Array(uvs);
  vd.indices = new Uint16Array(indices);
  return vd;
}

/** Jagged buckled steel rim + recessed dark cavity polygon for severe shell breaches. */
function buildJaggedBreachGeometry(): VertexData {
  const verts = 9;
  const positions: number[] = [0, -0.02, 0];
  const normals: number[] = [0, 1, 0];
  const indices: number[] = [];
  for (let i = 0; i <= verts; i++) {
    const a = (i / verts) * Math.PI * 2;
    const jag = 0.24 + 0.14 * Math.sin(i * 3.7 + 0.6) + 0.06 * Math.cos(i * 5.3);
    const lipY = 0.04 + 0.045 * Math.abs(Math.sin(i * 2.9));
    positions.push(Math.cos(a) * jag, lipY, Math.sin(a) * jag);
    normals.push(Math.cos(a) * 0.4, 0.92, Math.sin(a) * 0.4);
  }
  for (let i = 1; i <= verts; i++) {
    indices.push(0, i + 1, i);
  }
  const vd = new VertexData();
  vd.positions = new Float32Array(positions);
  vd.normals = new Float32Array(normals);
  vd.indices = new Uint16Array(indices);
  return vd;
}
