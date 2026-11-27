import type { Scene } from '@babylonjs/core/scene';
import type { ImpactEvent, NavalShipState } from '../../simulation/types.ts';
import type { LightingConfig } from '../lighting.ts';
import type { QualityProfile } from '../quality.ts';
import { MerchantMaterialSet, MerchantShip, type NavalEntityView } from './merchantShip.ts';

/**
 * Reusable naval entity renderer: synchronizes Babylon ship views against
 * `SimulationSnapshot.ships`, sharing geometry and PBR materials per ship class.
 */
export class NavalFleetRenderer {
  readonly #scene: Scene;
  readonly #merchantMaterials: MerchantMaterialSet;
  readonly #views = new Map<string, NavalEntityView>();
  readonly #seenIds = new Set<string>();
  #lighting: LightingConfig;
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    isHeadless: boolean,
  ) {
    this.#scene = scene;
    this.#lighting = lighting;
    this.#merchantMaterials = new MerchantMaterialSet(scene, profile, isHeadless);
    this.#merchantMaterials.applyLighting(lighting);
  }

  get count(): number {
    return this.#views.size;
  }

  setQuality(profile: QualityProfile): void {
    if (this.#disposed) return;
    this.#merchantMaterials.setQuality(profile);
    for (const view of this.#views.values()) view.setQuality(profile);
  }

  applyLighting(lighting: LightingConfig): void {
    if (this.#disposed) return;
    this.#lighting = lighting;
    this.#merchantMaterials.applyLighting(lighting);
    for (const view of this.#views.values()) view.applyLighting(lighting);
  }

  /** Applies persistent hull damage scars to struck vessels. */
  notifyImpact(impact: ImpactEvent): void {
    if (this.#disposed) return;
    const view = this.#views.get(impact.targetId);
    view?.addImpactScar(impact.localX, impact.localZ, impact.depthM);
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
          meshName,
        );
        this.#views.set(ship.id, view);
      }
      view.update(ship, timeS, dtS);
    }

    // Dispose views for any ships removed from the simulation.
    for (const [id, view] of this.#views) {
      if (!this.#seenIds.has(id)) {
        view.dispose();
        this.#views.delete(id);
      }
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const view of this.#views.values()) view.dispose();
    this.#views.clear();
    this.#merchantMaterials.dispose();
  }
}
