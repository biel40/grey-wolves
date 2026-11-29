import { describe, expect, it } from 'vitest';
import {
  buildMerchantModel,
  MERCHANT_BREAK_Z,
  MERCHANT_DIMENSIONS,
  MERCHANT_HATCH_Z,
  MERCHANT_MATERIAL_SLOTS,
  MERCHANT_PART_IDS,
  type MerchantPartData,
} from '../../src/rendering/ships/merchantGeometry.ts';
import { getMerchantTextures } from '../../src/rendering/ships/merchantTextures.ts';
import { BOW_TORPEDO_DOORS, TYPE_VIIC_DIMENSIONS } from '../../src/rendering/uboat/typeVIIC.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { MERCHANT_CARGO_HULL } from '../../src/simulation/ships.ts';

function shipSpaceBounds(part: MerchantPartData, allParts: readonly MerchantPartData[]) {
  const byId = new Map(allParts.map((p) => [p.id, p]));
  // Accumulate pivot chain to ship space.
  let ox = part.pivot[0];
  let oy = part.pivot[1];
  let oz = part.pivot[2];
  let parent = part.parent;
  while (parent !== 'root') {
    const p = byId.get(parent);
    if (!p) break;
    ox += p.pivot[0];
    oy += p.pivot[1];
    oz += p.pivot[2];
    parent = p.parent;
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const m of part.meshes) {
    const p = m.data.positions;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i]! + ox;
      const y = p[i + 1]! + oy;
      const z = p[i + 2]! + oz;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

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

    // Tall superstructure, funnel and masts rise well above the weather deck, with zero stray vertices.
    let overallMaxY = maxY;
    for (const m of model.meshes) {
      const vertCount = m.data.positions.length / 3;
      expect(m.data.normals.length).toBe(m.data.positions.length);
      expect(m.data.uvs.length).toBe(vertCount * 2);
      expect(m.data.colors.length).toBe(vertCount * 4);
      for (let i = 0; i < m.data.positions.length; i += 3) {
        const vx = m.data.positions[i]!;
        const vy = m.data.positions[i + 1]!;
        const vz = m.data.positions[i + 2]!;
        expect(Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)).toBe(true);
        // Tight ship envelope check: catches floating/misplaced geometry immediately!
        expect(Math.abs(vx)).toBeLessThanOrEqual(9.5);
        expect(vy).toBeGreaterThanOrEqual(-7.5);
        expect(vy).toBeLessThanOrEqual(28.0);
        expect(vz).toBeGreaterThanOrEqual(-61.0);
        expect(vz).toBeLessThanOrEqual(61.0);
        if (vy > overallMaxY) overallMaxY = vy;
      }
    }
    expect(overallMaxY).toBeGreaterThan(25);
  });

  it('splits the ship into coherent modular sections with every sub-part seated properly on deck', () => {
    const model = buildMerchantModel();
    const partIds = model.parts.map((p) => p.id);
    for (const id of MERCHANT_PART_IDS) {
      expect(partIds).toContain(id);
    }

    // Verify bow, midships, and stern align cleanly along the fracture planes.
    const byId = new Map(model.parts.map((p) => [p.id, p]));
    const bowB = shipSpaceBounds(byId.get('bow')!, model.parts);
    const midB = shipSpaceBounds(byId.get('midships')!, model.parts);
    const sternB = shipSpaceBounds(byId.get('stern')!, model.parts);
    expect(bowB.minZ).toBeCloseTo(MERCHANT_BREAK_Z.fore, 1);
    expect(midB.maxZ).toBeGreaterThanOrEqual(MERCHANT_BREAK_Z.fore - 0.1);
    expect(midB.minZ).toBeLessThanOrEqual(MERCHANT_BREAK_Z.aft + 0.1);
    expect(sternB.maxZ).toBeCloseTo(MERCHANT_BREAK_Z.aft, 1);

    // Every cargo hatch cover sits directly atop its cargo hold (never floating in the sky!).
    const hatchIds = ['hatch1', 'hatch2', 'hatch3', 'hatch4'] as const;
    for (let i = 0; i < hatchIds.length; i++) {
      const hb = shipSpaceBounds(byId.get(hatchIds[i]!)!, model.parts);
      expect((hb.minZ + hb.maxZ) * 0.5).toBeCloseTo(MERCHANT_HATCH_Z[i]!, 1);
      expect(hb.minY).toBeGreaterThan(5.0);
      expect(hb.maxY).toBeLessThan(8.2);
      expect(Math.abs(hb.maxX)).toBeLessThan(4.5);
    }

    // Funnel sits atop the fidley casing and rises to funnelTopY.
    const funnelB = shipSpaceBounds(byId.get('funnel')!, model.parts);
    expect(funnelB.minY).toBeGreaterThan(9.5);
    expect(funnelB.maxY).toBeCloseTo(MERCHANT_DIMENSIONS.funnelTopY, 0);

    // Lifeboats sit on the boat deck (y ~ 7.5..10.5), port & starboard.
    for (const lbId of [
      'lifeboatStbdFore',
      'lifeboatStbdAft',
      'lifeboatPortFore',
      'lifeboatPortAft',
    ] as const) {
      const lb = shipSpaceBounds(byId.get(lbId)!, model.parts);
      expect(lb.minY).toBeGreaterThan(7.0);
      expect(lb.maxY).toBeLessThan(10.8);
    }

    // Torpedo breach, scorch decal and 3D debris meshes are valid non-empty geometry.
    for (const mesh of [
      model.breachMesh,
      model.scorchQuadMesh,
      model.woodDebrisMesh,
      model.crateDebrisMesh,
      model.steelDebrisMesh,
    ]) {
      expect(mesh.indices.length).toBeGreaterThan(0);
      expect(mesh.positions.length).toBeGreaterThan(0);
      expect(mesh.normals.length).toBe(mesh.positions.length);
    }
  });

  it('generates deterministic offline PBR texture buffers for hull, superstructure, deck, palette, damage and decals', () => {
    const a = getMerchantTextures(64);
    const b = getMerchantTextures(64);
    expect(a).toBe(b);
    expect(a.hull.albedo.length).toBe(64 * 64 * 4);
    expect(a.hull.normal?.length).toBe(64 * 64 * 4);
    expect(a.hull.orm.length).toBe(64 * 64 * 4);
    expect(a.superstructure.albedo.length).toBe(64 * 64 * 4);
    expect(a.deck.albedo.length).toBe(64 * 64 * 4);
    expect(a.deck.normal?.length).toBe(64 * 64 * 4);
    expect(a.palette.albedo.length).toBe(64 * 64 * 4);
    expect(a.palette.normal?.length).toBe(64 * 64 * 4);
    expect(a.damage.albedo.length).toBe(64 * 64 * 4);
    expect(a.damage.normal?.length).toBe(64 * 64 * 4);
    expect(a.detail.data.length).toBe(a.detail.size * a.detail.size * 4);
    expect(a.scorch.data.length).toBe(a.scorch.size * a.scorch.size * 4);

    // Hull anti-fouling bottom is distinctly redder than topsides grey.
    const bottomRow = Math.floor(64 * 0.2) * 64;
    const topRow = Math.floor(64 * 0.78) * 64;
    const bottomR = a.hull.albedo[(bottomRow + 32) * 4]!;
    const bottomB = a.hull.albedo[(bottomRow + 32) * 4 + 2]!;
    const topR = a.hull.albedo[(topRow + 32) * 4]!;
    const topB = a.hull.albedo[(topRow + 32) * 4 + 2]!;
    expect(bottomR - bottomB).toBeGreaterThan(30);
    expect(topB).toBeGreaterThanOrEqual(topR);

    // Scorch decal fades cleanly to transparent at its border (no box edges!).
    expect(a.scorch.data[3]).toBeLessThan(10);
    const centerO =
      (Math.floor(a.scorch.size / 2) * a.scorch.size + Math.floor(a.scorch.size / 2)) * 4;
    expect(a.scorch.data[centerO + 3]).toBeGreaterThan(180);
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
