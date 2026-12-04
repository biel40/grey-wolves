import { describe, expect, it } from 'vitest';
import {
  buildDestroyerModel,
  DESTROYER_DIMENSIONS,
  destroyerDeckY,
  destroyerHalfWidth,
} from '../../src/rendering/ships/destroyerGeometry.ts';
import { getDestroyerTextures } from '../../src/rendering/ships/destroyerTextures.ts';
import { damageDestroyerLod } from '../../src/rendering/ships/destroyerDamageGeometry.ts';
import {
  profileForShipClass,
  SHIP_CLASS_PROFILES,
} from '../../src/rendering/naval/shipProfiles.ts';

describe('G-class destroyer procedural geometry & LOD budgets', () => {
  it('carries real aft hull and deck damage through all LODs, with localized torn metal', () => {
    const site = { kind: 'torpedo', localX: 3, localY: -1.5, localZ: -42, power: 1.15 } as const;
    for (const intact of buildDestroyerModel().lods) {
      const damaged = damageDestroyerLod(intact, [{ site, severity: 3 }]);
      for (const slot of ['hull', 'deck'] as const) {
        expect(damaged.meshes.find((m) => m.material === slot)?.data).not.toBe(
          intact.meshes.find((m) => m.material === slot)?.data,
        );
      }
      const metal = damaged.meshes.find((m) => m.material === 'damage')!.data;
      const z = metal.positions.filter((_value, index) => index % 3 === 2);
      expect(Math.min(...z)).toBeGreaterThan(-49.25);
      expect(Math.max(...z)).toBeLessThan(-33);
      expect(damaged.triangles).toBeLessThan(intact.triangles + 800);
    }
  });

  it('matches historical Royal Navy G-class proportions (98.5 m LOA x 10.1 m beam x 3.8 m draught)', () => {
    const model = buildDestroyerModel();
    expect(buildDestroyerModel()).toBe(model); // cached across sessions
    expect(profileForShipClass('gClassDestroyer')).toBe(SHIP_CLASS_PROFILES.destroyer);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let hullMinZ = Infinity;
    let hullMaxZ = -Infinity;
    for (const sub of model.lods[0].meshes) {
      const p = sub.data.positions;
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i]!;
        const y = p[i + 1]!;
        const z = p[i + 2]!;
        expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
        if (sub.material === 'hull') {
          if (z < hullMinZ) hullMinZ = z;
          if (z > hullMaxZ) hullMaxZ = z;
        }
      }
    }

    expect(hullMaxZ - hullMinZ).toBeCloseTo(DESTROYER_DIMENSIONS.lengthOverallM, 1);
    expect(maxZ - minZ).toBeLessThan(DESTROYER_DIMENSIONS.lengthOverallM + 1.2);
    expect(maxX - minX).toBeCloseTo(DESTROYER_DIMENSIONS.beamM, 0);
    expect(minY).toBeCloseTo(-DESTROYER_DIMENSIONS.draughtM, 0);
    expect(maxY).toBeGreaterThan(21);
    expect(maxY).toBeLessThan(24);
  });

  it('has a raised forecastle step-down and fine destroyer bow entry', () => {
    const brk = DESTROYER_DIMENSIONS.forecastleBreakZ;
    expect(destroyerDeckY(brk + 0.1) - destroyerDeckY(brk - 0.1)).toBeGreaterThan(1.4);
    expect(destroyerDeckY(48)).toBeGreaterThan(destroyerDeckY(brk + 1));
    expect(destroyerHalfWidth(0, 0)).toBeCloseTo(5.05, 1);
    expect(destroyerHalfWidth(46, 0)).toBeLessThan(1.2);
  });

  it('produces strictly decreasing triangle budgets across LOD0 -> LOD1 -> LOD2 and valid animated parts', () => {
    const model = buildDestroyerModel();
    const [lod0, lod1, lod2] = model.lods;
    expect(lod0.triangles).toBeGreaterThan(2500);
    expect(lod0.triangles).toBeLessThan(18000);
    expect(lod1.triangles).toBeLessThan(lod0.triangles);
    expect(lod2.triangles).toBeLessThan(lod1.triangles);
    expect(lod2.triangles).toBeLessThan(2500);

    const partIds = model.animatedParts.map((p) => p.id);
    expect(partIds).toEqual(['propellerStbd', 'propellerPort', 'rudder']);
    expect(model.breachMesh.indices.length).toBeGreaterThan(30);
    expect(model.scorchQuadMesh.indices.length).toBeGreaterThan(20);
  });

  it('generates cached Admiralty grey PBR textures with bow pennant and valid RGBA buffers', () => {
    const tex = getDestroyerTextures(64);
    expect(getDestroyerTextures(64)).toBe(tex);
    expect(tex.hull.albedo.length).toBe(64 * 64 * 4);
    expect(tex.hull.orm.length).toBe(64 * 64 * 4);
    expect(tex.hull.normal?.length).toBe(64 * 64 * 4);
    expect(tex.deck.albedo.length).toBe(64 * 64 * 4);
    expect(tex.superstructure.albedo.length).toBe(64 * 64 * 4);
    expect(tex.palette.albedo.length).toBe(64 * 64 * 4);
  });
});
