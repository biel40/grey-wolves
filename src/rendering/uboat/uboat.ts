import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { DEG_TO_RAD, clamp } from '../../simulation/math.ts';
import { depthToWorldY, type InterpolatedPose } from '../coordinates.ts';
import {
  DEFAULT_DIVE_VISUAL_CONFIG,
  hullSubmergenceM,
  waveCoupling,
  wakeFactor,
  type DiveVisualConfig,
} from '../diveVisuals.ts';
import type { LightingConfig } from '../lighting.ts';
import type { QualityProfile } from '../quality.ts';
import { DEFAULT_WAVE_COMPONENTS, sampleWaveHeight, type WaveComponent } from '../waves.ts';
import { PERISCOPE_TRAVEL_M } from './fittingsGeometry.ts';
import type { MeshData } from './meshBuilder.ts';
import { towerNavLightPositions } from './towerGeometry.ts';
import {
  BOW_TORPEDO_DOORS,
  BOW_TORPEDO_ROWS,
  KEEL_Y,
  smoothstep,
  STERN_TORPEDO_SHUTTER,
  torpedoShutterAngle,
} from './typeVIIC.ts';
import { UboatMaterials } from './uboatMaterials.ts';
import { buildUboatModel, type ModelMesh } from './uboatModel.ts';

/** Wave sampling arm lengths along the hull (m) for realistic buoyancy pitch and roll. */
const BUOYANCY_HALF_LENGTH_M = 25;
const MAX_RUDDER_RAD = 0.48;
const MAX_PLANE_RAD = 0.4;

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
  readonly #lod1Parts = new Map<string, TransformNode>();
  readonly #partRestY = new Map<string, number>();
  readonly #navLightMats: StandardMaterial[] = [];
  readonly #navLightMeshes: Mesh[] = [];
  readonly #muzzleStarboard: TransformNode;
  readonly #muzzlePort: TransformNode;
  readonly #muzzleLowerStarboard: TransformNode;
  readonly #muzzleLowerPort: TransformNode;
  readonly #muzzleStern: TransformNode;
  readonly #bowSoundAnchor: TransformNode;
  readonly #waves: readonly WaveComponent[];
  readonly #visual: DiveVisualConfig;

  #profile: QualityProfile;
  #activeLod = -1;
  #heaveM = 0;
  #pitchRad = 0;
  #rollRad = 0;
  #propAngleRad = 0;
  #rudderRad = 0;
  #planeRad = 0;
  #wetness = 0.25;
  #surfaceFactor = 1;
  #deepColor = new Color3(0.05, 0.13, 0.15);

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    isHeadless: boolean,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    visual: DiveVisualConfig = DEFAULT_DIVE_VISUAL_CONFIG,
  ) {
    this.#scene = scene;
    this.#profile = profile;
    this.#waves = waves;
    this.#visual = visual;
    this.#deepColor.copyFrom(lighting.underwaterFog);
    this.#materials = new UboatMaterials(scene, profile, isHeadless);

    const root = new Mesh('submarine', scene);
    root.isPickable = false;
    root.rotationQuaternion = null;
    this.mesh = root;

    // Model-aligned torpedo launch attachment nodes (Tubes I-IV bow, Tube V stern).
    this.#muzzleStarboard = new TransformNode('uboat_torpedoMuzzleStarboard', scene);
    this.#muzzleStarboard.parent = root;
    this.#muzzleStarboard.position.set(
      BOW_TORPEDO_DOORS.muzzleLateralM,
      -BOW_TORPEDO_DOORS.muzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.muzzleForwardM,
    );
    this.#muzzlePort = new TransformNode('uboat_torpedoMuzzlePort', scene);
    this.#muzzlePort.parent = root;
    this.#muzzlePort.position.set(
      -BOW_TORPEDO_DOORS.muzzleLateralM,
      -BOW_TORPEDO_DOORS.muzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.muzzleForwardM,
    );
    this.#muzzleLowerStarboard = new TransformNode('uboat_torpedoMuzzleLowerStarboard', scene);
    this.#muzzleLowerStarboard.parent = root;
    this.#muzzleLowerStarboard.position.set(
      BOW_TORPEDO_DOORS.lowerMuzzleLateralM,
      -BOW_TORPEDO_DOORS.lowerMuzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.lowerMuzzleForwardM,
    );
    this.#muzzleLowerPort = new TransformNode('uboat_torpedoMuzzleLowerPort', scene);
    this.#muzzleLowerPort.parent = root;
    this.#muzzleLowerPort.position.set(
      -BOW_TORPEDO_DOORS.lowerMuzzleLateralM,
      -BOW_TORPEDO_DOORS.lowerMuzzleDepthOffsetM,
      BOW_TORPEDO_DOORS.lowerMuzzleForwardM,
    );
    this.#muzzleStern = new TransformNode('uboat_torpedoMuzzleStern', scene);
    this.#muzzleStern.parent = root;
    this.#muzzleStern.position.set(0, STERN_TORPEDO_SHUTTER.y, STERN_TORPEDO_SHUTTER.z);

    this.#bowSoundAnchor = new TransformNode('uboat_bowSoundAnchor', scene);
    this.#bowSoundAnchor.parent = root;
    this.#bowSoundAnchor.position.set(0, -2.0, 30.2);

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

      const parts = i === 0 ? this.#parts : this.#lod1Parts;
      const prefix = i === 0 ? 'uboat' : 'uboatLod1';
      const pivotsByName = new Map<string, { x: number; y: number; z: number }>();
      for (const part of lod.animated) {
        pivotsByName.set(part.name, part.pivot);
      }
      for (const part of lod.animated) {
        const node = new TransformNode(`${prefix}_${part.name}`, scene);
        node.rotationQuaternion = null;
        const parentNode = part.parent ? parts.get(part.parent) : undefined;
        const parentPivot = part.parent ? pivotsByName.get(part.parent) : undefined;
        if (parentNode && parentPivot) {
          node.parent = parentNode;
          node.position.set(
            part.pivot.x - parentPivot.x,
            part.pivot.y - parentPivot.y,
            part.pivot.z - parentPivot.z,
          );
        } else {
          node.parent = lodRoot;
          node.position.set(part.pivot.x, part.pivot.y, part.pivot.z);
        }
        node.rotation.x = part.restRotationX;
        node.rotation.y = part.restRotationY;
        for (const pm of part.meshes) {
          this.#buildBabylonMesh(`${prefix}_${part.name}_${pm.material}`, pm, node);
        }
        parts.set(part.name, node);
        if (i === 0) this.#partRestY.set(part.name, node.position.y);
      }

      if (i === 0) this.#buildNavLights(lodRoot);
    }

    this.applyLighting(lighting);
    this.#setActiveLod(0);
  }

  /** Current active LOD index (0 = closest, 3 = farthest). */
  get activeLod(): number {
    return this.#activeLod;
  }

  /** Surface wake / bow foam strength: 1 surfaced, fading to 0 as casing and tower go under. */
  get surfaceFactor(): number {
    return this.#surfaceFactor;
  }

  /** Current surface wetness factor in [0, 1]. */
  get wetness(): number {
    return this.#wetness;
  }

  /** Copies the model-aligned bow or stern torpedo tube world position into `out` (allocation-free). */
  getTorpedoMuzzleWorldPosition(
    tube: 1 | 2 | 3 | 4 | 5 | 'starboard' | 'port' | 'stern',
    out: Vector3,
  ): Vector3 {
    const node = this.#muzzleNodeFor(tube);
    this.mesh.computeWorldMatrix(true);
    node.computeWorldMatrix(true);
    out.copyFrom(node.getAbsolutePosition());
    return out;
  }

  /** Copies the world-space muzzle origin and unit firing direction into `outPos` and `outDir`. */
  getTorpedoMuzzleWorldPose(
    tube: 1 | 2 | 3 | 4 | 5 | 'starboard' | 'port' | 'stern',
    outPos: Vector3,
    outDir: Vector3,
  ): void {
    const node = this.#muzzleNodeFor(tube);
    const world = this.mesh.computeWorldMatrix(true);
    node.computeWorldMatrix(true);
    outPos.copyFrom(node.getAbsolutePosition());
    const dirZ = tube === 5 || tube === 'stern' ? -1 : 1;
    Vector3.TransformNormalFromFloatsToRef(0, 0, dirZ, world, outDir);
    outDir.normalize();
  }

  /** Copies the bow torpedo compartment world position into `out` (allocation-free). */
  getBowWorldPosition(out: Vector3): Vector3 {
    this.mesh.computeWorldMatrix(true);
    this.#bowSoundAnchor.computeWorldMatrix(true);
    out.copyFrom(this.#bowSoundAnchor.getAbsolutePosition());
    return out;
  }

  #muzzleNodeFor(tube: 1 | 2 | 3 | 4 | 5 | 'starboard' | 'port' | 'stern'): TransformNode {
    if (tube === 1 || tube === 'starboard') return this.#muzzleStarboard;
    if (tube === 2 || tube === 'port') return this.#muzzlePort;
    if (tube === 3) return this.#muzzleLowerStarboard;
    if (tube === 4) return this.#muzzleLowerPort;
    return this.#muzzleStern;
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

    // 1. Surface wave interaction, decaying with depth (orbital motion ~ exp(-kz)).
    //    Dive trim and heel come from the simulation; waves only add to them.
    const vis = this.#visual;
    const submergence = hullSubmergenceM(pose.depthM);
    const coupling = waveCoupling(submergence, vis);
    this.#surfaceFactor = wakeFactor(submergence, vis);
    const maxWavePitch = vis.maxWavePitchDeg * DEG_TO_RAD;
    const maxWaveRoll = vis.maxWaveRollDeg * DEG_TO_RAD;
    const rollArm = vis.waveRollArmM;

    let targetHeave = 0;
    let targetWavePitch = 0;
    let targetWaveRoll = 0;

    if (coupling > 0) {
      const bowX = pose.x + sinH * BUOYANCY_HALF_LENGTH_M;
      const bowZ = pose.z + cosH * BUOYANCY_HALF_LENGTH_M;
      const sternX = pose.x - sinH * BUOYANCY_HALF_LENGTH_M;
      const sternZ = pose.z - cosH * BUOYANCY_HALF_LENGTH_M;
      const stbdX = pose.x + cosH * rollArm;
      const stbdZ = pose.z - sinH * rollArm;
      const portX = pose.x - cosH * rollArm;
      const portZ = pose.z + sinH * rollArm;

      const hBow = sampleWaveHeight(bowX, bowZ, timeS, this.#waves);
      const hStern = sampleWaveHeight(sternX, sternZ, timeS, this.#waves);
      const hStbd = sampleWaveHeight(stbdX, stbdZ, timeS, this.#waves);
      const hPort = sampleWaveHeight(portX, portZ, timeS, this.#waves);

      // Gentle low-pass average over hull footprint.
      targetHeave = (hBow + hStern + hStbd + hPort) * 0.25 * coupling;
      // Positive rx pitches bow (+Z) downward in Babylon left-handed Y-up.
      targetWavePitch =
        clamp(Math.atan2(hStern - hBow, BUOYANCY_HALF_LENGTH_M * 2), -maxWavePitch, maxWavePitch) *
        coupling;
      // Positive rz lifts starboard (+X) toward +Y in Babylon left-handed Y-up.
      targetWaveRoll =
        clamp(Math.atan2(hStbd - hPort, rollArm * 2), -maxWaveRoll, maxWaveRoll) * coupling;
    }

    // Wave motion is smoothed (hull inertia); the simulated trim/heel are already smooth.
    const heaveBlend = dt > 0 ? 1 - Math.exp(-dt * vis.waveHeaveResponsePerS) : 1;
    const rotBlend = dt > 0 ? 1 - Math.exp(-dt * vis.waveAttitudeResponsePerS) : 1;
    this.#heaveM += (targetHeave - this.#heaveM) * heaveBlend;
    this.#pitchRad += (targetWavePitch - this.#pitchRad) * rotBlend;
    this.#rollRad += (targetWaveRoll - this.#rollRad) * rotBlend;

    // Model origin y = 0 is the design waterline; the simulation tracks the keel (KEEL_Y).
    this.mesh.position.set(pose.x, depthToWorldY(pose.depthM) - KEEL_Y + this.#heaveM, pose.z);
    this.mesh.rotation.set(
      pose.pitchRad + this.#pitchRad,
      pose.headingRad,
      pose.rollRad + this.#rollRad,
    );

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

    // 3. Animate fittings at close range and keep the outer shutters moving at LOD1.
    if (this.#activeLod === 0) {
      this.#animateFittings(pose, dt);
    }
    if (this.#activeLod <= 1) {
      this.#animateTorpedoShutters(pose.torpedoDoorProgress);
    }

    // 4. Hull wetness (soaking when submerged, drying gradually after surfacing, spray at speed).
    const sprayWet = coupling * clamp(0.18 + Math.abs(pose.speedMps) * 0.045, 0.18, 0.55);
    const targetWet = submergence > 2.2 ? 1.0 : sprayWet;
    const wetRate = targetWet > this.#wetness ? 1.8 : 0.055;
    if (dt > 0) {
      this.#wetness += (targetWet - this.#wetness) * (1 - Math.exp(-dt * wetRate));
    }
    this.#materials.updateSurface(this.#wetness, Math.max(0, submergence), this.#deepColor);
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

    // Bow and stern hydroplanes follow the simulated planesman's order.
    const targetPlane = clamp(pose.planeAngle, -1, 1) * MAX_PLANE_RAD;
    this.#planeRad += (targetPlane - this.#planeRad) * ctrlBlend;
    const bowPlanes = this.#parts.get('bowPlanes');
    const sternPlanes = this.#parts.get('sternPlanes');
    if (bowPlanes) bowPlanes.rotation.x = this.#planeRad;
    if (sternPlanes) sternPlanes.rotation.x = -this.#planeRad;

    // Periscopes follow the manual simulation extension smoothly.
    const scopeFactor = smoothstep(0, 1, pose.periscopeExtension);
    const attackScope = this.#parts.get('attackPeriscope');
    const skyScope = this.#parts.get('skyPeriscope');
    if (attackScope) {
      attackScope.position.y =
        (this.#partRestY.get('attackPeriscope') ?? 0) + scopeFactor * PERISCOPE_TRAVEL_M.attack;
    }
    if (skyScope) {
      skyScope.position.y =
        (this.#partRestY.get('skyPeriscope') ?? 0) + scopeFactor * PERISCOPE_TRAVEL_M.sky;
    }
  }

  #animateTorpedoShutters(progress: number): void {
    const parts = this.#activeLod === 0 ? this.#parts : this.#lod1Parts;
    for (let row = 0; row < BOW_TORPEDO_ROWS.length; row++) {
      const { names } = BOW_TORPEDO_ROWS[row]!;
      const starboard = parts.get(names.starboard);
      const port = parts.get(names.port);
      if (starboard) starboard.rotation.y = torpedoShutterAngle(progress, names.starboard);
      if (port) port.rotation.y = -torpedoShutterAngle(progress, names.port);
    }
    const stern = parts.get(STERN_TORPEDO_SHUTTER.name);
    if (stern) stern.rotation.y = torpedoShutterAngle(progress, STERN_TORPEDO_SHUTTER.name);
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
    const specs = towerNavLightPositions();
    for (const s of specs) {
      const m = CreateBox(s.name, { width: 0.09, height: 0.11, depth: 0.09 }, this.#scene);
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
