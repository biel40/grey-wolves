import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { clamp } from '../../simulation/math.ts';
import { depthToWorldY, type InterpolatedPose } from '../coordinates.ts';
import type { LightingConfig } from '../lighting.ts';
import type { QualityProfile } from '../quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import type { MeshData } from './meshBuilder.ts';
import { planHalfWidthAt, TOWER_LEVELS } from './towerGeometry.ts';
import { TOWER } from './typeVIIC.ts';
import { UboatMaterials } from './uboatMaterials.ts';
import { buildUboatModel, type ModelMesh } from './uboatModel.ts';

/** Wave sampling arm lengths along the hull (m) for realistic buoyancy pitch and roll. */
const BUOYANCY_HALF_LENGTH_M = 25;
const BUOYANCY_HALF_BEAM_M = 3.1;
/** Depth at which surface wave heave/pitch/roll fade completely to zero. */
const SURFACE_WAVE_FADE_DEPTH_M = 6.5;
const MAX_DIVE_PITCH_RAD = 0.14;
const PITCH_PER_MPS = 0.075;
const MAX_WAVE_PITCH_RAD = 0.08;
const MAX_WAVE_ROLL_RAD = 0.12;
const MAX_RUDDER_RAD = 0.48;
const MAX_PLANE_RAD = 0.4;
const PERISCOPE_MAX_EXTEND_M = 2.6;
const PERISCOPE_DEPTH_MIN_M = 4;
const PERISCOPE_DEPTH_MAX_M = 17;

/**
 * Playable Type VIIC (U 96, 4th patrol, Apr–May 1941) rendered in Babylon.js.
 * Owns four distance-switched LODs, pivoted animated fittings (propellers, rudders,
 * hydroplanes, periscopes, guns), progressive PBR textures, wave floating and wetness.
 */
export class Uboat {
  /** Root mesh named 'submarine' (target for CameraRig and scene tests). */
  readonly mesh: Mesh;
  readonly #scene: Scene;
  readonly #materials: UboatMaterials;
  readonly #lodRoots: TransformNode[] = [];
  readonly #lodDistances: number[] = [];
  readonly #parts = new Map<string, TransformNode>();
  readonly #partRestY = new Map<string, number>();
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #waves: readonly WaveComponent[];

  #profile: QualityProfile;
  #activeLod = -1;
  #heaveM = 0;
  #pitchRad = 0;
  #rollRad = 0;
  #propAngleRad = 0;
  #rudderRad = 0;
  #planeRad = 0;
  #periscopeExtM = 0;
  #wetness = 0.25;
  #surfaceFactor = 1;
  #deepColor = new Color3(0.05, 0.13, 0.15);

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    isHeadless: boolean,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
  ) {
    this.#scene = scene;
    this.#profile = profile;
    this.#waves = waves;
    this.#deepColor.copyFrom(lighting.underwaterFog);
    this.#materials = new UboatMaterials(scene, profile, isHeadless);

    const root = new Mesh('submarine', scene);
    root.isPickable = false;
    root.rotationQuaternion = null;
    this.mesh = root;

    const model = buildUboatModel();
    for (let i = 0; i < model.lods.length; i++) {
      const lod = model.lods[i];
      if (!lod) continue;
      const lodRoot = new TransformNode(`uboatLod${i}`, scene);
      lodRoot.parent = root;
      for (const partMesh of lod.meshes) {
        this.#buildBabylonMesh(`uboatLod${i}_${partMesh.material}`, partMesh, lodRoot);
      }
      this.#lodRoots.push(lodRoot);
      this.#lodDistances.push(lod.maxDistanceM);
    }

    // Build LOD0 pivoted animated hierarchy.
    const lod0Root = this.#lodRoots[0];
    if (lod0Root) {
      const pivotsByName = new Map<string, { x: number; y: number; z: number }>();
      for (const part of model.animated) {
        pivotsByName.set(part.name, part.pivot);
      }
      for (const part of model.animated) {
        const node = new TransformNode(`uboat_${part.name}`, scene);
        node.rotationQuaternion = null;
        const parentNode = part.parent ? this.#parts.get(part.parent) : undefined;
        const parentPivot = part.parent ? pivotsByName.get(part.parent) : undefined;
        if (parentNode && parentPivot) {
          node.parent = parentNode;
          node.position.set(
            part.pivot.x - parentPivot.x,
            part.pivot.y - parentPivot.y,
            part.pivot.z - parentPivot.z,
          );
        } else {
          node.parent = lod0Root;
          node.position.set(part.pivot.x, part.pivot.y, part.pivot.z);
        }
        node.rotation.x = part.restRotationX;
        for (const pm of part.meshes) {
          this.#buildBabylonMesh(`uboat_${part.name}_${pm.material}`, pm, node);
        }
        this.#parts.set(part.name, node);
        this.#partRestY.set(part.name, node.position.y);
      }

      this.#buildNavLights(lod0Root);
    }

    this.applyLighting(lighting);
    this.#setActiveLod(0);
  }

  /** Current active LOD index (0 = closest, 3 = farthest). */
  get activeLod(): number {
    return this.#activeLod;
  }

  /** 1 when surfaced, fading smoothly to 0 as the boat submerges. */
  get surfaceFactor(): number {
    return this.#surfaceFactor;
  }

  /** Current surface wetness factor in [0, 1]. */
  get wetness(): number {
    return this.#wetness;
  }

  setQuality(profile: QualityProfile, isHeadless: boolean): void {
    this.#profile = profile;
    this.#materials.setQuality(profile, isHeadless);
  }

  applyLighting(lighting: LightingConfig): void {
    this.#deepColor.copyFrom(lighting.underwaterFog);
    const navOn = lighting.navLightIntensity > 0.01;
    for (let i = 0; i < this.#navLightMeshes.length; i++) {
      const m = this.#navLightMeshes[i];
      if (m) m.setEnabled(navOn);
    }
    if (navOn) {
      const s = lighting.navLightIntensity;
      this.#navLightMats[0]?.emissiveColor.set(0.15 * s, 0.95 * s, 0.35 * s); // starboard green
      this.#navLightMats[1]?.emissiveColor.set(1.0 * s, 0.16 * s, 0.12 * s); // port red
      this.#navLightMats[2]?.emissiveColor.set(0.95 * s, 0.92 * s, 0.8 * s); // stern white
    }
  }

  /** Places the boat, updates wave floating, LOD, animations and wetness. Allocation-free. */
  update(pose: InterpolatedPose, timeS: number, frameDtS: number, cameraPos?: Vector3): void {
    const dt = Math.max(0, frameDtS);
    const sinH = Math.sin(pose.headingRad);
    const cosH = Math.cos(pose.headingRad);

    // 1. Wave buoyancy (fades cleanly to zero when submerged).
    const surfaceFactor = clamp(1 - pose.depthM / SURFACE_WAVE_FADE_DEPTH_M, 0, 1);
    this.#surfaceFactor = surfaceFactor;

    let targetHeave = 0;
    let targetWavePitch = 0;
    let targetWaveRoll = 0;

    if (surfaceFactor > 0.001) {
      const bowX = pose.x + sinH * BUOYANCY_HALF_LENGTH_M;
      const bowZ = pose.z + cosH * BUOYANCY_HALF_LENGTH_M;
      const sternX = pose.x - sinH * BUOYANCY_HALF_LENGTH_M;
      const sternZ = pose.z - cosH * BUOYANCY_HALF_LENGTH_M;
      const stbdX = pose.x + cosH * BUOYANCY_HALF_BEAM_M;
      const stbdZ = pose.z - sinH * BUOYANCY_HALF_BEAM_M;
      const portX = pose.x - cosH * BUOYANCY_HALF_BEAM_M;
      const portZ = pose.z + sinH * BUOYANCY_HALF_BEAM_M;

      const hBow = sampleWaveHeight(bowX, bowZ, timeS, this.#waves);
      const hStern = sampleWaveHeight(sternX, sternZ, timeS, this.#waves);
      const hStbd = sampleWaveHeight(stbdX, stbdZ, timeS, this.#waves);
      const hPort = sampleWaveHeight(portX, portZ, timeS, this.#waves);

      // Gentle low-pass average over hull footprint.
      targetHeave = (hBow + hStern + hStbd + hPort) * 0.25 * surfaceFactor;
      // Positive rx pitches bow (+Z) downward in Babylon left-handed Y-up.
      targetWavePitch =
        clamp(
          Math.atan2(hStern - hBow, BUOYANCY_HALF_LENGTH_M * 2),
          -MAX_WAVE_PITCH_RAD,
          MAX_WAVE_PITCH_RAD,
        ) * surfaceFactor;
      // Positive rz lifts starboard (+X) toward +Y in Babylon left-handed Y-up.
      targetWaveRoll =
        clamp(
          Math.atan2(hStbd - hPort, BUOYANCY_HALF_BEAM_M * 2),
          -MAX_WAVE_ROLL_RAD,
          MAX_WAVE_ROLL_RAD,
        ) * surfaceFactor;
    }

    const divePitch = clamp(
      pose.verticalSpeedMps * PITCH_PER_MPS,
      -MAX_DIVE_PITCH_RAD,
      MAX_DIVE_PITCH_RAD,
    );
    const targetPitch = divePitch + targetWavePitch;

    const heaveBlend = dt > 0 ? 1 - Math.exp(-dt * 2.8) : 1;
    const rotBlend = dt > 0 ? 1 - Math.exp(-dt * 2.2) : 1;
    this.#heaveM += (targetHeave - this.#heaveM) * heaveBlend;
    this.#pitchRad += (targetPitch - this.#pitchRad) * rotBlend;
    this.#rollRad += (targetWaveRoll - this.#rollRad) * rotBlend;

    // Model origin y = 0 sits right on the design waterline (draught = 4.74 m below y = 0).
    this.mesh.position.set(pose.x, depthToWorldY(pose.depthM) + this.#heaveM, pose.z);
    this.mesh.rotation.set(this.#pitchRad, pose.headingRad, this.#rollRad);

    // 2. Distance-based LOD selection.
    if (cameraPos) {
      const dx = cameraPos.x - this.mesh.position.x;
      const dy = cameraPos.y - this.mesh.position.y;
      const dz = cameraPos.z - this.mesh.position.z;
      const dist = Math.hypot(dx, dy, dz) / Math.max(0.1, this.#profile.lodDistanceScale);
      let lodIndex = this.#lodDistances.length - 1;
      for (let i = 0; i < this.#lodDistances.length; i++) {
        if (dist <= (this.#lodDistances[i] ?? Number.POSITIVE_INFINITY)) {
          lodIndex = i;
          break;
        }
      }
      this.#setActiveLod(lodIndex);
    }

    // 3. Animate movable fittings when LOD0 is active.
    if (this.#activeLod === 0) {
      this.#animateFittings(pose, dt);
    }

    // 4. Hull wetness (soaking when submerged, drying gradually after surfacing, spray at speed).
    const sprayWet = surfaceFactor * clamp(0.18 + Math.abs(pose.speedMps) * 0.045, 0.18, 0.55);
    const targetWet = pose.depthM > 2.2 ? 1.0 : sprayWet;
    const wetRate = targetWet > this.#wetness ? 1.8 : 0.055;
    if (dt > 0) {
      this.#wetness += (targetWet - this.#wetness) * (1 - Math.exp(-dt * wetRate));
    }
    this.#materials.updateSurface(this.#wetness, pose.depthM, this.#deepColor);
  }

  dispose(): void {
    this.#materials.dispose();
  }

  #animateFittings(pose: InterpolatedPose, dt: number): void {
    // Counter-rotating twin propellers.
    this.#propAngleRad = (this.#propAngleRad + pose.speedMps * dt * 2.4) % (Math.PI * 2);
    const propStbd = this.#parts.get('propellerStarboard');
    const propPort = this.#parts.get('propellerPort');
    if (propStbd) propStbd.rotation.z = this.#propAngleRad;
    if (propPort) propPort.rotation.z = -this.#propAngleRad;

    // Twin rudders deflect smoothly toward ordered turn.
    const targetRudder = clamp(
      (-pose.turnDeltaDeg / 25) * MAX_RUDDER_RAD,
      -MAX_RUDDER_RAD,
      MAX_RUDDER_RAD,
    );
    const ctrlBlend = dt > 0 ? 1 - Math.exp(-dt * 4) : 1;
    this.#rudderRad += (targetRudder - this.#rudderRad) * ctrlBlend;
    const rudStbd = this.#parts.get('rudderStarboard');
    const rudPort = this.#parts.get('rudderPort');
    if (rudStbd) rudStbd.rotation.y = this.#rudderRad;
    if (rudPort) rudPort.rotation.y = this.#rudderRad;

    // Bow and stern hydroplanes deflect with dive rate and depth order.
    const diveSignal = pose.verticalSpeedMps * 0.45 + clamp(pose.depthDeltaM * 0.05, -0.6, 0.6);
    const targetPlane = clamp(diveSignal * MAX_PLANE_RAD, -MAX_PLANE_RAD, MAX_PLANE_RAD);
    this.#planeRad += (targetPlane - this.#planeRad) * ctrlBlend;
    const bowPlanes = this.#parts.get('bowPlanes');
    const sternPlanes = this.#parts.get('sternPlanes');
    if (bowPlanes) bowPlanes.rotation.x = this.#planeRad;
    if (sternPlanes) sternPlanes.rotation.x = -this.#planeRad;

    // Periscopes raise smoothly at periscope depth and retract when deep or surfaced.
    const atPeriscopeBand =
      pose.depthM >= PERISCOPE_DEPTH_MIN_M && pose.depthM <= PERISCOPE_DEPTH_MAX_M;
    const targetExt = atPeriscopeBand ? PERISCOPE_MAX_EXTEND_M : 0;
    const scopeBlend = dt > 0 ? 1 - Math.exp(-dt * 1.4) : 1;
    this.#periscopeExtM += (targetExt - this.#periscopeExtM) * scopeBlend;

    const attackScope = this.#parts.get('attackPeriscope');
    const skyScope = this.#parts.get('skyPeriscope');
    if (attackScope) {
      attackScope.position.y = (this.#partRestY.get('attackPeriscope') ?? 0) + this.#periscopeExtM;
    }
    if (skyScope) {
      skyScope.position.y = (this.#partRestY.get('skyPeriscope') ?? 0) + this.#periscopeExtM * 0.75;
    }
  }

  #setActiveLod(index: number): void {
    if (index === this.#activeLod) return;
    this.#activeLod = index;
    for (let i = 0; i < this.#lodRoots.length; i++) {
      this.#lodRoots[i]?.setEnabled(i === index);
    }
  }

  #buildBabylonMesh(name: string, modelMesh: ModelMesh, parent: TransformNode): Mesh {
    const mesh = new Mesh(name, this.#scene);
    applyMeshData(mesh, modelMesh.data);
    mesh.material = this.#materials.bySlot[modelMesh.material];
    mesh.parent = parent;
    mesh.isPickable = false;
    mesh.receiveShadows = false;
    return mesh;
  }

  #buildNavLights(parent: TransformNode): void {
    const level = TOWER_LEVELS[4];
    if (!level) return;
    const lz = 3.55;
    const specs: ReadonlyArray<{
      readonly name: string;
      readonly x: number;
      readonly y: number;
      readonly z: number;
    }> = [
      { name: 'navLightStbd', x: planHalfWidthAt(level, lz) + 0.085, y: 3.28, z: lz + 0.165 },
      { name: 'navLightPort', x: -(planHalfWidthAt(level, lz) + 0.085), y: 3.28, z: lz + 0.165 },
      { name: 'navLightStern', x: 0, y: TOWER.floorY - 0.2, z: level.aft - 0.115 },
    ];
    for (const s of specs) {
      const m = CreateBox(s.name, { width: 0.07, height: 0.13, depth: 0.07 }, this.#scene);
      m.position.set(s.x, s.y, s.z);
      m.parent = parent;
      m.isPickable = false;
      const mat = new StandardMaterial(`${s.name}_mat`, this.#scene);
      mat.disableLighting = true;
      mat.diffuseColor = Color3.Black();
      mat.specularColor = Color3.Black();
      mat.emissiveColor = Color3.Black();
      m.material = mat;
      this.#navLightMats.push(mat);
      this.#navLightMeshes.push(m);
    }
  }
}

function applyMeshData(mesh: Mesh, data: MeshData): void {
  const vd = new VertexData();
  vd.positions = data.positions;
  vd.normals = data.normals;
  vd.uvs = data.uvs;
  vd.colors = data.colors;
  vd.indices = data.indices;
  vd.applyToMesh(mesh, false);
}
