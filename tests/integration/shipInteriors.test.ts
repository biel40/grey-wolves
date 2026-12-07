// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { profileForShipClass } from '../../src/rendering/naval/shipProfiles.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { DestroyerMaterialSet, DestroyerShip } from '../../src/rendering/ships/destroyerShip.ts';
import { MERCHANT_INTERIOR_SPEC } from '../../src/rendering/ships/merchantGeometry.ts';
import { MerchantMaterialSet, MerchantShip } from '../../src/rendering/ships/merchantShip.ts';
import { createGClassDestroyer, createMerchantShip } from '../../src/simulation/ships.ts';

describe('torn hull openings expose ship interiors', () => {
  const engines: NullEngine[] = [];
  afterEach(() => {
    while (engines.length > 0) engines.pop()?.dispose();
  });

  function setup() {
    const engine = new NullEngine();
    engines.push(engine);
    const scene = new Scene(engine);
    const profile = getQualityProfile('high');
    const lighting = getLightingConfig('overcast');
    const ocean = new Ocean(scene, profile, lighting);
    return { scene, profile, lighting, ocean };
  }

  const enabledInterior = (scene: Scene, prefix: string) =>
    scene.meshes.filter((m) => m.name.startsWith(`${prefix}_interior_`) && m.isEnabled());

  it('merchant: a torpedo cuts the struck hull section and opens only the hold behind it', () => {
    const { scene, profile, lighting, ocean } = setup();
    const materials = new MerchantMaterialSet(scene, profile, true, ocean);
    const state = createMerchantShip({ id: 'm', positionM: { x: 0, z: 0 } });
    const ship = new MerchantShip(
      scene,
      state,
      materials,
      lighting,
      null,
      profileForShipClass('merchantCargo'),
    );
    ship.update(state, 0, 0);
    const hull = scene.getMeshByName('merchantShip_bow_hull')!;
    const intact = hull.getTotalIndices();
    const meshCount = scene.meshes.length;
    expect(enabledInterior(scene, 'merchantShip')).toHaveLength(0);

    ship.registerImpact(7, 20, 3, 1);
    expect(ship.hullOpeningCount).toBe(1);
    expect(hull.getTotalIndices()).not.toBe(intact);
    expect(scene.getMeshByName('merchantShip_bow_damage')?.getTotalIndices()).toBeGreaterThan(0);
    expect(ship.exposedInteriorCount).toBe(1);
    const shown = enabledInterior(scene, 'merchantShip').map((m) => m.name);
    expect(shown).toContain('merchantShip_interior_hold2_structure');
    expect(shown).toContain('merchantShip_interior_hold2_fittings');
    // The hold rides the bow section, so it follows it when the hull breaks up.
    const holdMesh = scene.getMeshByName('merchantShip_interior_hold2_structure')!;
    expect(holdMesh.parent?.name).toBe('merchantShip_bow');
    // Untouched sections keep their intact plating.
    const stern = scene.getMeshByName('merchantShip_stern_hull')!;
    const sternIntact = stern.getTotalIndices();

    // A shell hit on the engine room adds a small opening there.
    ship.registerShellImpact(-7, 1, -6, 'waterline', false, 1);
    expect(ship.hullOpeningCount).toBe(2);
    expect(ship.exposedInteriorCount).toBe(2);
    expect(stern.getTotalIndices()).toBe(sternIntact);

    ship.resetPresentation();
    expect(ship.hullOpeningCount).toBe(0);
    expect(ship.exposedInteriorCount).toBe(0);
    expect(hull.getTotalIndices()).toBe(intact);
    // At most one torn-steel mesh per hull section is added, and kept for reuse.
    expect(scene.meshes.length).toBeLessThanOrEqual(meshCount + 3);
    ship.registerImpact(7, 20, 3, 1);
    expect(scene.getMeshByName('merchantShip_bow_damage')?.isEnabled()).toBe(true);
    ship.resetPresentation();
    expect(MERCHANT_INTERIOR_SPEC.compartments).toHaveLength(8);
    ship.dispose();
    materials.dispose();
  });

  it('merchant: openings are bounded per ship', () => {
    const { scene, profile, lighting, ocean } = setup();
    const materials = new MerchantMaterialSet(scene, profile, true, ocean);
    const state = createMerchantShip({ id: 'm', positionM: { x: 0, z: 0 } });
    const ship = new MerchantShip(
      scene,
      state,
      materials,
      lighting,
      null,
      profileForShipClass('merchantCargo'),
    );
    for (let i = 0; i < 30; i++) ship.registerImpact(i % 2 ? 7 : -7, -40 + i * 3, 3, 1);
    expect(ship.hullOpeningCount).toBe(10);
    ship.dispose();
    materials.dispose();
  });

  it('destroyer: structural breaches expose their compartment, and reset hides it again', () => {
    const { scene, profile, lighting, ocean } = setup();
    const materials = new DestroyerMaterialSet(scene, profile, true, ocean);
    const dd = createGClassDestroyer({ id: 'dd', positionM: { x: 0, z: 0 }, speedMps: 0 });
    const ship = new DestroyerShip(
      scene,
      dd,
      materials,
      profile,
      lighting,
      null,
      profileForShipClass('gClassDestroyer'),
    );
    expect(ship.exposedInteriorCount).toBe(0);
    const structure = dd.structure!;
    const sections = structure.sections.map((sec, i) =>
      i === 2
        ? {
            ...sec,
            visualDamage: 0.7,
            breaches: 1,
            breachSites: [
              { kind: 'torpedo' as const, localX: 4, localY: -1, localZ: -9, power: 1 },
            ],
          }
        : sec,
    );
    const damaged = { ...dd, structure: { ...structure, sections } };
    ship.update(damaged, 0, 1 / 30);
    expect(ship.exposedInteriorCount).toBe(1);
    expect(scene.getMeshByName('destroyer_dd_interior_engineRoom_structure')?.isEnabled()).toBe(
      true,
    );
    expect(scene.getMeshByName('destroyer_dd_interior_bow_structure')?.isEnabled()).toBe(false);

    ship.update(dd, 1 / 30, 1 / 30);
    expect(ship.exposedInteriorCount).toBe(0);
    ship.dispose();
    materials.dispose();
  });
});
