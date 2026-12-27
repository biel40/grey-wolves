import type { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import type { ShipDamageZone } from '../../simulation/artilleryImpacts.ts';
import { clamp, normalizeHeadingDeg, shortestHeadingDeltaDeg } from '../../simulation/math.ts';
import type { ShipArtilleryState } from '../../simulation/navalArtillery.ts';
import type { ImpactEvent, NavalShipState, ShipClass } from '../../simulation/types.ts';
import type { LightingConfig } from '../lighting.ts';
import type { ExplosionOptions, NavalEffects } from '../naval/navalEffects.ts';
import {
  SHIP_CLASS_PROFILES,
  profileForShipClass,
  type ShipProfileId,
  type SinkingVariant,
} from '../naval/shipProfiles.ts';
import { hashSeed, type SinkingPhase } from '../naval/sinkingController.ts';
import type { Ocean } from '../ocean.ts';
import type { QualityProfile } from '../quality.ts';
import { getDestroyerArchetype, isDestroyerArchetype } from './destroyerArchetypes.ts';
import { DestroyerMaterialSet, DestroyerShip } from './destroyerShip.ts';
import {
  MerchantMaterialSet,
  MerchantShip,
  type NavalEntityView,
  type PreviewDamage,
} from './merchantShip.ts';
import { ShipDebrisPool } from './shipDebris.ts';
import { ConvoyLod, convoyDetailRange } from './convoyLod.ts';

/** Dev sandbox overrides applied to the test vessel (the first ship). */
export interface NavalPreviewSettings {
  readonly profile: ShipProfileId;
  /** Undefined = seeded by the profile weights. */
  readonly variant: SinkingVariant | undefined;
}

/**
 * Dev sandbox torpedo hit depths (m below the surface; negative = above it). The high hit
 * puts most of the hull opening above the waterline so the interior is visible from the surface.
 */
const DEV_HIT_DEPTH_M = 3.2;
const DEV_HIGH_HIT_DEPTH_M = -2.5;

const FAR_UPDATE_M = 1800;
const FAR_INTERVAL_S = 1 / 10;
interface ViewRecord {
  elapsedS: number;
  readonly view: NavalEntityView;
  readonly shipClass: ShipClass;
  readonly generation: number;
}

/**
 * Reusable naval entity renderer: synchronizes Babylon ship views against
 * `SimulationSnapshot.ships`, sharing geometry and PBR materials per ship class,
 * smoothly interpolating moving hulls across fixed ticks, and turning torpedo
 * impacts into explosions (via `NavalEffects`) and hull damage on the struck view.
 */
export class NavalFleetRenderer {
  readonly #scene: Scene;
  readonly #naval: NavalEffects;
  readonly #ocean: Ocean;
  readonly #isHeadless: boolean;
  readonly #merchantMaterials: MerchantMaterialSet;
  readonly #debris: ShipDebrisPool;
  readonly #views = new Map<string, ViewRecord>();
  #distant?: ConvoyLod;
  /** Nearest silhouette waiting for its full model: a zoom change must not build a dozen at once. */
  #promoteId: string | null = null;
  readonly #seenIds = new Set<string>();
  readonly #prevById = new Map<string, NavalShipState>();
  /** Reused mutable state object for allocation-free snapshot interpolation. */
  readonly #interpPos = { x: 0, z: 0 };
  readonly #interpShip: {
    -readonly [K in keyof NavalShipState]: NavalShipState[K];
  } = {
    id: '',
    name: '',
    shipClass: 'merchantCargo',
    positionM: { x: 0, z: 0 },
    headingDeg: 0,
    speedMps: 0,
    hull: { halfBeamM: 1, halfLengthM: 1, draughtM: 1, freeboardM: 1 },
    hitCount: 0,
    maxHits: 1,
    damageState: 'intact',
    damageListDeg: 0,
    damageSinkM: 0,
    founderS: 60,
    founderingS: 0,
  };
  /** Reused transient tilt of a hull contact between two ticks. */
  readonly #interpTilt = {
    driftX: 0,
    driftZ: 0,
    yawRateDegPerS: 0,
    rollDeg: 0,
    rollRateDegPerS: 0,
    pitchDeg: 0,
    pitchRateDegPerS: 0,
  };
  readonly #destroyerMaterials = new Map<ShipClass, DestroyerMaterialSet>();
  #quality: QualityProfile;
  #lighting: LightingConfig;
  #preview: NavalPreviewSettings | null = null;
  #lastDevExplosion:
    (ExplosionOptions & { localX: number; localZ: number; impactDepthM: number }) | null = null;
  #devSeed = 0;
  #disposed = false;
  #debugMarkers = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    isHeadless: boolean,
    naval: NavalEffects,
    ocean: Ocean,
  ) {
    this.#scene = scene;
    this.#naval = naval;
    this.#ocean = ocean;
    this.#isHeadless = isHeadless;
    this.#quality = profile;
    this.#lighting = lighting;
    this.#merchantMaterials = new MerchantMaterialSet(scene, profile, isHeadless, ocean);
    this.#debris = new ShipDebrisPool(scene, this.#merchantMaterials, naval);
    this.#debris.setQuality(profile);
  }

  get count(): number {
    return this.#views.size + (this.#distant?.count ?? 0);
  }

  get debrisCount(): number {
    return this.#debris.activeCount;
  }

  /** Sinking presentation phase of a ship (null if unknown). */
  phaseOf(id: string): SinkingPhase | null {
    return this.#views.get(id)?.view.phase ?? null;
  }

  /** Dev inspection: shows the funnel smoke emitter points of every ship. */
  setDebugMarkersVisible(visible: boolean): void {
    this.#debugMarkers = visible;
    for (const rec of this.#views.values()) rec.view.setDebugMarkers?.(visible);
  }

  /** Returns the rendered view for an entity id (diagnostics, tests). */
  viewOf(id: string): NavalEntityView | null {
    return this.#views.get(id)?.view ?? null;
  }

  /** Iterates every currently rendered ship view without heap allocations. */
  forEachView(sink: (view: NavalEntityView) => void): void {
    for (const rec of this.#views.values()) sink(rec.view);
  }

  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    this.#quality = profile;
    this.#merchantMaterials.setQuality(profile);
    for (const mat of this.#destroyerMaterials.values()) mat.setQuality(profile);
    this.#debris.setQuality(profile);
    for (const rec of this.#views.values()) rec.view.setQuality(profile);
  }

  applyLighting(lighting: LightingConfig): void {
    if (this.#disposed) return;
    this.#lighting = lighting;
    for (const rec of this.#views.values()) rec.view.applyLighting(lighting);
  }

  /** Poses gun mounts from the simulation batteries (call after `update`). Allocation-free. */
  updateArtillery(batteries: readonly ShipArtilleryState[] | undefined, timeS: number): void {
    if (this.#disposed || !batteries) return;
    for (let i = 0; i < batteries.length; i++) {
      const battery = batteries[i]!;
      const view = this.#views.get(battery.shipId)?.view;
      if (view instanceof DestroyerShip) view.applyArtillery(battery, timeS);
    }
  }

  /** World muzzle point, bore axis and optional vessel velocity of a gun mount (false when not rendered). */
  readonly muzzleOf = (
    shipId: string,
    mountId: string,
    outPos: Vector3,
    outDir: Vector3,
    barrelIndex?: number,
    outVel?: Vector3,
  ): boolean => {
    const view = this.#views.get(shipId)?.view;
    return view instanceof DestroyerShip
      ? view.getMuzzleWorld(mountId, outPos, outDir, barrelIndex, outVel)
      : false;
  };

  /** Torpedo hit: explosion at the hull side, scar, fire source and a shudder of the hull. */
  notifyImpact(impact: ImpactEvent): void {
    if (this.#disposed) return;
    const view = this.#views.get(impact.targetId)?.view;
    if (!view) return;
    const power = impact.powerFraction ?? 1;
    view.registerImpact(impact.localX, impact.localZ, impact.depthM, power);
    this.#naval.spawnExplosion(
      this.#explosionAt(
        view,
        impact.positionM.x,
        impact.positionM.z,
        impact.localX,
        impact.depthM,
        hashSeed(impact.targetId, impact.id),
        power,
      ),
    );
  }

  /** Ballistic shell hit against a ship: localized scar, zone fire/smoke, splinters and light shudder. */
  notifyShellImpact(
    shipId: string,
    localX: number,
    localY: number,
    localZ: number,
    zone: ShipDamageZone,
    fireIgnited: boolean,
    power = 1,
  ): void {
    if (this.#disposed) return;
    const view = this.#views.get(shipId)?.view;
    view?.registerShellImpact?.(localX, localY, localZ, zone, fireIgnited, power);
  }

  /**
   * Updates all naval vessels from the latest snapshot (with optional snapshot interpolation
   * for smooth motion at high refresh rates). Allocation-free in steady state.
   */
  update(
    ships: readonly NavalShipState[],
    timeS: number,
    dtS: number,
    previousShips?: readonly NavalShipState[],
    alpha = 1,
    cameraPos?: Vector3,
    zoom = 1,
  ): void {
    if (this.#disposed) return;
    this.#seenIds.clear();
    this.#prevById.clear();
    if (previousShips && alpha < 0.999) {
      for (let i = 0; i < previousShips.length; i++) {
        const p = previousShips[i];
        if (p) this.#prevById.set(p.id, p);
      }
    }

    const promoteId = this.#promoteId;
    let nextPromoteM = Infinity;
    this.#promoteId = null;
    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i];
      if (!ship) continue;
      this.#seenIds.add(ship.id);
      const gen = ship.spawnGeneration ?? 0;
      let rec = this.#views.get(ship.id);
      if (ship.convoyType) {
        // Damaged ships skip the queue: their impact effects need the full model this frame.
        if (cameraPos && ship.damageState === 'intact' && !ship.hitCount) {
          const rangeM = Math.hypot(
            cameraPos.x - ship.positionM.x,
            cameraPos.y,
            cameraPos.z - ship.positionM.z,
          );
          const far = rangeM > convoyDetailRange(this.#quality.lodDistanceScale, zoom, !!rec);
          if (far || (!rec && ship.id !== promoteId)) {
            if (!far && rangeM < nextPromoteM) {
              nextPromoteM = rangeM;
              this.#promoteId = ship.id;
            }
            if (rec) {
              rec.view.dispose();
              this.#views.delete(ship.id);
            }
            this.#distant ??= new ConvoyLod(this.#scene, this.#naval, this.#lighting);
            // Paint is baked while the mission loads, not when the first escort closes in.
            if (isDestroyerArchetype(ship.shipClass)) this.#destroyerMaterialsFor(ship.shipClass);
            this.#distant.update(
              ship,
              ship.convoyType,
              timeS,
              this.#quality.wakeAndFoam && cameraPos.y > 0,
            );
            continue;
          }
        }
        this.#distant?.remove(ship.id);
      }
      const fresh = !rec || rec.shipClass !== ship.shipClass || rec.generation !== gen;
      if (!rec || rec.shipClass !== ship.shipClass || rec.generation !== gen) {
        if (rec) rec.view.dispose();
        const view = this.#createView(ship);
        if (this.#debugMarkers) view.setDebugMarkers?.(true);
        view.setQuality(this.#quality);
        rec = { view, shipClass: ship.shipClass, generation: gen, elapsedS: 0 };
        this.#views.set(ship.id, rec);
      }

      rec.elapsedS += dtS;
      // Keep the full simulation rate. Throttle only distant, undamaged presentation.
      if (
        cameraPos &&
        ship.variant &&
        ship.damageState === 'intact' &&
        rec.elapsedS < FAR_INTERVAL_S &&
        Math.hypot(cameraPos.x - ship.positionM.x, cameraPos.z - ship.positionM.z) >
          FAR_UPDATE_M * this.#quality.lodDistanceScale * zoom &&
        !fresh &&
        dtS > 0
      )
        continue;
      const viewDt = rec.elapsedS;
      rec.elapsedS = 0;
      const prev = this.#prevById.get(ship.id);
      if (
        prev &&
        prev !== ship &&
        (prev.spawnGeneration ?? 0) === gen &&
        (prev.positionM.x !== ship.positionM.x ||
          prev.positionM.z !== ship.positionM.z ||
          prev.headingDeg !== ship.headingDeg ||
          prev.contactMotion !== ship.contactMotion ||
          prev.hullMotion !== ship.hullMotion)
      ) {
        this.#interpPos.x = prev.positionM.x + (ship.positionM.x - prev.positionM.x) * alpha;
        this.#interpPos.z = prev.positionM.z + (ship.positionM.z - prev.positionM.z) * alpha;
        const headingDeg = normalizeHeadingDeg(
          prev.headingDeg + shortestHeadingDeltaDeg(prev.headingDeg, ship.headingDeg) * alpha,
        );
        const speedMps = prev.speedMps + (ship.speedMps - prev.speedMps) * alpha;
        const rudderAngle =
          (prev.rudderAngle ?? 0) + ((ship.rudderAngle ?? 0) - (prev.rudderAngle ?? 0)) * alpha;
        const turnHeelDeg =
          (prev.turnHeelDeg ?? 0) + ((ship.turnHeelDeg ?? 0) - (prev.turnHeelDeg ?? 0)) * alpha;
        const interp = this.#interpShip;
        interp.id = ship.id;
        interp.name = ship.name;
        interp.shipClass = ship.shipClass;
        interp.positionM = this.#interpPos;
        interp.headingDeg = headingDeg;
        interp.speedMps = speedMps;
        interp.hull = ship.hull;
        interp.hitCount = ship.hitCount;
        interp.maxHits = ship.maxHits;
        interp.damageState = ship.damageState;
        if (ship.survivalState) interp.survivalState = ship.survivalState;
        else delete interp.survivalState;
        interp.damageListDeg = ship.damageListDeg;
        interp.damageSinkM = ship.damageSinkM;
        interp.founderS = ship.founderS;
        interp.founderingS = ship.founderingS;
        interp.rudderAngle = rudderAngle;
        interp.turnHeelDeg = turnHeelDeg;
        if (ship.contactMotion || prev.contactMotion) {
          const tilt = this.#interpTilt;
          const roll = prev.contactMotion?.rollDeg ?? 0;
          const pitch = prev.contactMotion?.pitchDeg ?? 0;
          tilt.rollDeg = roll + ((ship.contactMotion?.rollDeg ?? 0) - roll) * alpha;
          tilt.pitchDeg = pitch + ((ship.contactMotion?.pitchDeg ?? 0) - pitch) * alpha;
          interp.contactMotion = tilt;
        } else delete interp.contactMotion;
        if (ship.artilleryDamage) interp.artilleryDamage = ship.artilleryDamage;
        else delete interp.artilleryDamage;
        if (ship.structure) interp.structure = ship.structure;
        else delete interp.structure;
        if (ship.hullMotion) interp.hullMotion = ship.hullMotion;
        else delete interp.hullMotion;
        if (ship.damageTrimDeg !== undefined) interp.damageTrimDeg = ship.damageTrimDeg;
        else delete interp.damageTrimDeg;
        rec.view.update(interp, timeS, viewDt, cameraPos, prev.hullMotion, alpha, zoom);
      } else {
        rec.view.update(ship, timeS, viewDt, cameraPos, undefined, 1, zoom);
      }
    }
    this.#debris.update(timeS, dtS);
    this.#distant?.prune(this.#seenIds);

    // Dispose views for any ships removed from the simulation.
    for (const [id, rec] of this.#views) {
      if (!this.#seenIds.has(id)) {
        rec.view.dispose();
        this.#views.delete(id);
      }
    }
  }

  // --- dev sandbox (cosmetic only: gameplay state is never touched) ------------------------

  /** Test vessel: the first ship (null before the first update). */
  get testVessel(): NavalEntityView | null {
    return this.#views.values().next().value?.view ?? null;
  }

  /** Applies a presentation profile and sinking variant to the test vessel and resets it. */
  setPreview(settings: NavalPreviewSettings): void {
    const view = this.testVessel;
    if (!view) return;
    this.#preview = settings;
    view.setPresentation(SHIP_CLASS_PROFILES[settings.profile], settings.variant);
  }

  /** Forces a presentation damage state on the test vessel (null = follow gameplay). */
  setPreviewDamage(damage: PreviewDamage): void {
    this.testVessel?.setPreviewDamage(damage);
  }

  setPreviewTimeScale(scale: number): void {
    this.testVessel?.setTimeScale(scale);
  }

  /** Fresh test vessel: presentation, scars, smoke sources, 3D debris and all live effects released. */
  resetPreview(): void {
    const view = this.testVessel;
    if (!view) return;
    this.#naval.clear();
    this.#debris.clear();
    view.setPreviewDamage('intact');
    view.resetPresentation();
  }

  /**
   * Cosmetic explosion at a seeded point along the test vessel's side. `aboveWaterline`
   * raises the hull opening so the exposed interior is visible from the surface;
   * `underKeel` detonates beneath the keel (magnetic influence hit with towering water dome).
   */
  previewExplosion(aboveWaterline = false, underKeel = false): void {
    const view = this.testVessel;
    if (!view) return;
    const seed = hashSeed(view.id, 1000 + ++this.#devSeed);
    const r1 = ((seed & 0xffff) / 0xffff) * 2 - 1;
    // Alternate sides, starting with starboard (the inspection viewpoints look from there).
    const side = this.#devSeed % 2 === 1 ? 1 : -1;
    const hull = view.profile.hull;
    const localZ = r1 * hull.lengthM * 0.25;
    const localX = underKeel ? side * hull.beamM * 0.16 : side * hull.beamM * 0.5;
    const m = view.root.getWorldMatrix().m;
    // Model-space point on the hull side -> world (no allocation needed).
    const x = localX * (m[0] ?? 0) + localZ * (m[8] ?? 0) + (m[12] ?? 0);
    const z = localX * (m[2] ?? 0) + localZ * (m[10] ?? 0) + (m[14] ?? 0);
    const impactDepthM = underKeel
      ? hull.draughtM + 1.2
      : aboveWaterline
        ? DEV_HIGH_HIT_DEPTH_M
        : DEV_HIT_DEPTH_M;
    const options = this.#explosionAt(view, x, z, localX, impactDepthM, seed, underKeel ? 1.15 : 1);
    this.#lastDevExplosion = { ...options, localX, localZ, impactDepthM };
    view.registerImpact(localX, localZ, impactDepthM, underKeel ? 1.15 : 1);
    this.#naval.spawnExplosion(options);
  }

  /** Replays the last cosmetic explosion with the same seed and position. */
  replayExplosion(): void {
    const view = this.testVessel;
    const last = this.#lastDevExplosion;
    if (!view || !last) {
      this.previewExplosion();
      return;
    }
    view.registerImpact(last.localX, last.localZ, last.impactDepthM);
    this.#naval.spawnExplosion(last);
  }

  /** Fires a simultaneous 3-torpedo spread along the test vessel's starboard side (sandbox stress test). */
  previewSalvo(): void {
    const view = this.testVessel;
    if (!view) return;
    const hull = view.profile.hull;
    const m = view.root.getWorldMatrix().m;
    const offsets = [-0.28, 0.02, 0.28] as const;
    for (let i = 0; i < offsets.length; i++) {
      const seed = hashSeed(view.id, 4000 + ++this.#devSeed);
      const localZ = hull.lengthM * (offsets[i] ?? 0);
      const localX = hull.beamM * 0.5;
      const x = localX * (m[0] ?? 0) + localZ * (m[8] ?? 0) + (m[12] ?? 0);
      const z = localX * (m[2] ?? 0) + localZ * (m[10] ?? 0) + (m[14] ?? 0);
      const options = this.#explosionAt(view, x, z, localX, DEV_HIT_DEPTH_M, seed);
      if (i === 1) {
        this.#lastDevExplosion = { ...options, localX, localZ, impactDepthM: DEV_HIT_DEPTH_M };
      }
      view.registerImpact(localX, localZ, DEV_HIT_DEPTH_M);
      this.#naval.spawnExplosion(options);
    }
  }

  get previewSettings(): NavalPreviewSettings | null {
    return this.#preview;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const rec of this.#views.values()) rec.view.dispose();
    this.#views.clear();
    this.#distant?.dispose();
    this.#prevById.clear();
    this.#debris.dispose();
    this.#merchantMaterials.dispose();
    for (const mat of this.#destroyerMaterials.values()) mat.dispose();
    this.#destroyerMaterials.clear();
  }

  #destroyerMaterialsFor(shipClass: ShipClass): DestroyerMaterialSet {
    let mats = this.#destroyerMaterials.get(shipClass);
    if (!mats) {
      mats = new DestroyerMaterialSet(
        this.#scene,
        this.#quality,
        this.#isHeadless,
        this.#ocean,
        getDestroyerArchetype(shipClass),
      );
      this.#destroyerMaterials.set(shipClass, mats);
    }
    return mats;
  }

  #createView(ship: NavalShipState): NavalEntityView {
    const profile = profileForShipClass(ship.shipClass);
    if (isDestroyerArchetype(ship.shipClass)) {
      const meshName = this.#views.size === 0 ? 'destroyerShip' : `destroyerShip_${ship.id}`;
      return new DestroyerShip(
        this.#scene,
        ship,
        this.#destroyerMaterialsFor(ship.shipClass),
        this.#quality,
        this.#lighting,
        this.#naval,
        profile,
        meshName,
        undefined,
        this.#debris,
      );
    }
    const meshName = this.#views.size === 0 ? 'merchantShip' : `merchantShip_${ship.id}`;
    return new MerchantShip(
      this.#scene,
      ship,
      this.#merchantMaterials,
      this.#lighting,
      this.#naval,
      profile,
      meshName,
      undefined,
      this.#debris,
      this.#quality,
    );
  }

  #explosionAt(
    view: NavalEntityView,
    x: number,
    z: number,
    localX: number,
    depthM: number,
    seed: number,
    power = 1,
  ): ExplosionOptions {
    const profile = view.profile;
    const m = view.root.getWorldMatrix().m;
    // Outward = the struck side's model +X/-X axis in world XZ.
    const side = localX >= 0 ? 1 : -1;
    // Exact collision world Y (negative depthM = upper-hull strike above waterline).
    const worldY = -depthM;
    const hullY =
      depthM < 0
        ? Math.max(0.4, -depthM)
        : (m[13] ?? 0) +
          Math.min(
            profile.hull.deckM * 0.45,
            Math.max(0.55, profile.hull.deckM * 0.36 - depthM * 0.1),
          );
    const phaseBoost =
      view.phase === 'SINKING' || view.phase === 'UNSTABLE' || view.phase === 'SUBMERGED'
        ? 0.32
        : view.phase === 'DAMAGED'
          ? 0.18
          : 0;
    const severity = clamp(0.75 + power * 0.35 + phaseBoost, 0.45, 1.75);
    return {
      x,
      z,
      depthM,
      outX: (m[0] ?? 0) * side,
      outZ: (m[2] ?? 0) * side,
      hullY,
      worldY,
      draughtM: profile.hull.draughtM,
      severity,
      scale: profile.explosion.scale * power,
      seed,
      debris: Math.round(profile.explosion.debris * power),
      oily: profile.smoke.oily,
      deep: view.phase === 'SUBMERGED',
    };
  }
}
