import type { Scene } from '@babylonjs/core/scene';
import type { ImpactEvent, NavalShipState } from '../../simulation/types.ts';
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
import { MerchantMaterialSet, MerchantShip, type PreviewDamage } from './merchantShip.ts';
import { ShipDebrisPool } from './shipDebris.ts';

/** Dev sandbox overrides applied to the test vessel (the first ship). */
export interface NavalPreviewSettings {
  readonly profile: ShipProfileId;
  /** Undefined = seeded by the profile weights. */
  readonly variant: SinkingVariant | undefined;
}

/**
 * Reusable naval entity renderer: synchronizes Babylon ship views against
 * `SimulationSnapshot.ships`, sharing geometry and PBR materials per ship class, and turns
 * torpedo impacts into explosions (via `NavalEffects`) and hull damage on the struck view.
 */
export class NavalFleetRenderer {
  readonly #scene: Scene;
  readonly #naval: NavalEffects;
  readonly #merchantMaterials: MerchantMaterialSet;
  readonly #debris: ShipDebrisPool;
  readonly #views = new Map<string, MerchantShip>();
  readonly #seenIds = new Set<string>();
  #lighting: LightingConfig;
  #preview: NavalPreviewSettings | null = null;
  #lastDevExplosion: (ExplosionOptions & { localX: number; localZ: number }) | null = null;
  #devSeed = 0;
  #disposed = false;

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
    this.#lighting = lighting;
    this.#merchantMaterials = new MerchantMaterialSet(scene, profile, isHeadless, ocean);
    this.#debris = new ShipDebrisPool(scene, this.#merchantMaterials, naval);
    this.#debris.setQuality(profile);
  }

  get count(): number {
    return this.#views.size;
  }

  get debrisCount(): number {
    return this.#debris.activeCount;
  }

  /** Sinking presentation phase of a ship (null if unknown). */
  phaseOf(id: string): SinkingPhase | null {
    return this.#views.get(id)?.phase ?? null;
  }

  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    this.#merchantMaterials.setQuality(profile);
    this.#debris.setQuality(profile);
    for (const view of this.#views.values()) view.setQuality(profile);
  }

  applyLighting(lighting: LightingConfig): void {
    if (this.#disposed) return;
    this.#lighting = lighting;
    for (const view of this.#views.values()) view.applyLighting(lighting);
  }

  /** Torpedo hit: explosion at the hull side, scar, fire source and a shudder of the hull. */
  notifyImpact(impact: ImpactEvent): void {
    if (this.#disposed) return;
    const view = this.#views.get(impact.targetId);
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

  /** Updates all naval vessels from the latest snapshot. Allocation-free in steady state. */
  update(ships: readonly NavalShipState[], timeS: number, dtS: number): void {
    if (this.#disposed) return;
    this.#seenIds.clear();

    for (let i = 0; i < ships.length; i++) {
      const ship = ships[i];
      if (!ship) continue;
      this.#seenIds.add(ship.id);
      let view = this.#views.get(ship.id);
      if (!view) {
        const meshName = this.#views.size === 0 ? 'merchantShip' : `merchantShip_${ship.id}`;
        view = new MerchantShip(
          this.#scene,
          ship,
          this.#merchantMaterials,
          this.#lighting,
          this.#naval,
          profileForShipClass(ship.shipClass),
          meshName,
          undefined,
          this.#debris,
        );
        this.#views.set(ship.id, view);
      }
      view.update(ship, timeS, dtS);
    }
    this.#debris.update(timeS, dtS);

    // Dispose views for any ships removed from the simulation.
    for (const [id, view] of this.#views) {
      if (!this.#seenIds.has(id)) {
        view.dispose();
        this.#views.delete(id);
      }
    }
  }

  // --- dev sandbox (cosmetic only: gameplay state is never touched) ------------------------

  /** Test vessel: the first ship (null before the first update). */
  get testVessel(): MerchantShip | null {
    return this.#views.values().next().value ?? null;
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

  /** Cosmetic explosion at a seeded point along the test vessel's side. */
  previewExplosion(): void {
    const view = this.testVessel;
    if (!view) return;
    const seed = hashSeed(view.id, 1000 + ++this.#devSeed);
    const r1 = ((seed & 0xffff) / 0xffff) * 2 - 1;
    // Alternate sides, starting with starboard (the inspection viewpoints look from there).
    const side = this.#devSeed % 2 === 1 ? 1 : -1;
    const hull = view.profile.hull;
    const localZ = r1 * hull.lengthM * 0.25;
    const localX = side * hull.beamM * 0.5;
    const m = view.root.getWorldMatrix().m;
    // Model-space point on the waterline at the hull side -> world (no allocation needed).
    const x = localX * (m[0] ?? 0) + localZ * (m[8] ?? 0) + (m[12] ?? 0);
    const z = localX * (m[2] ?? 0) + localZ * (m[10] ?? 0) + (m[14] ?? 0);
    const options = this.#explosionAt(view, x, z, localX, 3.2, seed);
    this.#lastDevExplosion = { ...options, localX, localZ };
    view.registerImpact(localX, localZ, 3.2);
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
    view.registerImpact(last.localX, last.localZ, last.depthM);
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
      const options = this.#explosionAt(view, x, z, localX, 3.2, seed);
      if (i === 1) this.#lastDevExplosion = { ...options, localX, localZ };
      view.registerImpact(localX, localZ, 3.2);
      this.#naval.spawnExplosion(options);
    }
  }

  get previewSettings(): NavalPreviewSettings | null {
    return this.#preview;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const view of this.#views.values()) view.dispose();
    this.#views.clear();
    this.#debris.dispose();
    this.#merchantMaterials.dispose();
  }

  #explosionAt(
    view: MerchantShip,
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
    return {
      x,
      z,
      depthM,
      outX: (m[0] ?? 0) * side,
      outZ: (m[2] ?? 0) * side,
      hullY: (m[13] ?? 0) + profile.hull.deckM * 0.4,
      scale: profile.explosion.scale * power,
      seed,
      debris: Math.round(profile.explosion.debris * power),
      oily: profile.smoke.oily,
      deep: view.phase === 'SUBMERGED',
    };
  }
}
