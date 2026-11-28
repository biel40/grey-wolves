import { describe, expect, it } from 'vitest';
import {
  buildMerchantModel,
  MERCHANT_DIMENSIONS,
  MERCHANT_MATERIAL_SLOTS,
} from '../../src/rendering/ships/merchantGeometry.ts';
import { getMerchantTextures } from '../../src/rendering/ships/merchantTextures.ts';
import { BOW_TORPEDO_DOORS, TYPE_VIIC_DIMENSIONS } from '../../src/rendering/uboat/typeVIIC.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { MERCHANT_CARGO_HULL } from '../../src/simulation/ships.ts';

describe('WWII merchant cargo ship model', () => {
  it('matches configured proportions and historical scale relative to the Type VIIC submarine', () => {
    const model = buildMerchantModel();
    expect(model.meshes.length).toBeLessThanOrEqual(MERCHANT_MATERIAL_SLOTS.length);
    expect(model.triangles).toBeGreaterThan(2_500);

    const hull = model.meshes.find((m) => m.material === 'hull')!;
    const p = hull.data.positions;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i]!;
      const y = p[i + 1]!;
      const z = p[i + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    const lengthM = maxZ - minZ;
    const beamM = maxX - minX;
    const draughtM = -minY;

    // Hull matches MERCHANT_DIMENSIONS and simplified collision hull envelope.
    expect(lengthM).toBeGreaterThanOrEqual(MERCHANT_DIMENSIONS.lengthOverallM - 0.5);
    expect(lengthM).toBeLessThanOrEqual(MERCHANT_DIMENSIONS.lengthOverallM + 3.0);
    expect(beamM).toBeCloseTo(MERCHANT_DIMENSIONS.beamM, 0);
    expect(draughtM).toBeCloseTo(MERCHANT_DIMENSIONS.draughtM, 1);
    expect(MERCHANT_CARGO_HULL.halfBeamM * 2).toBeCloseTo(MERCHANT_DIMENSIONS.beamM, 2);
    expect(MERCHANT_CARGO_HULL.halfLengthM * 2).toBeCloseTo(MERCHANT_DIMENSIONS.lengthOverallM, 2);

    // Merchant freighter is substantially larger than the Type VIIC submarine.
    expect(lengthM).toBeGreaterThan(TYPE_VIIC_DIMENSIONS.lengthOverallM * 1.6);
    expect(beamM).toBeGreaterThan(TYPE_VIIC_DIMENSIONS.beamM * 2.4);

    // Tall superstructure, funnel and masts rise well above the weather deck.
    let overallMaxY = maxY;
    for (const m of model.meshes) {
      const vertCount = m.data.positions.length / 3;
      expect(m.data.normals.length).toBe(m.data.positions.length);
      expect(m.data.uvs.length).toBe(vertCount * 2);
      expect(m.data.colors.length).toBe(vertCount * 4);
      for (let i = 1; i < m.data.positions.length; i += 3) {
        const y = m.data.positions[i]!;
        expect(Number.isFinite(y)).toBe(true);
        if (y > overallMaxY) overallMaxY = y;
      }
    }
    expect(overallMaxY).toBeGreaterThan(25);
  });

  it('generates deterministic offline PBR texture buffers for hull, superstructure and palette', () => {
    const a = getMerchantTextures(64);
    const b = getMerchantTextures(64);
    expect(a).toBe(b);
    expect(a.hull.albedo.length).toBe(64 * 64 * 4);
    expect(a.hull.normal?.length).toBe(64 * 64 * 4);
    expect(a.hull.orm.length).toBe(64 * 64 * 4);
    expect(a.superstructure.albedo.length).toBe(64 * 64 * 4);
    expect(a.palette.albedo.length).toBe(64 * 64 * 4);
  });

  it('keeps U-boat bow torpedo muzzle coordinates aligned between simulation config and 3D model', () => {
    expect(DEFAULT_SUBMARINE_CONFIG.torpedoTubeLateralM).toBe(BOW_TORPEDO_DOORS.muzzleLateralM);
    expect(DEFAULT_SUBMARINE_CONFIG.torpedoTubeForwardM).toBe(BOW_TORPEDO_DOORS.muzzleForwardM);
    expect(DEFAULT_SUBMARINE_CONFIG.torpedoTubeDepthOffsetM).toBe(
      BOW_TORPEDO_DOORS.muzzleDepthOffsetM,
    );
    expect(DEFAULT_SUBMARINE_CONFIG.lowerTorpedoTubeLateralM).toBe(
      BOW_TORPEDO_DOORS.lowerMuzzleLateralM,
    );
    expect(DEFAULT_SUBMARINE_CONFIG.lowerTorpedoTubeForwardM).toBe(
      BOW_TORPEDO_DOORS.lowerMuzzleForwardM,
    );
    expect(DEFAULT_SUBMARINE_CONFIG.lowerTorpedoTubeDepthOffsetM).toBe(
      BOW_TORPEDO_DOORS.lowerMuzzleDepthOffsetM,
    );
  });
});
