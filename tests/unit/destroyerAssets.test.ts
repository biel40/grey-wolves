import { describe, expect, it } from 'vitest';
import { createMissionScenario, MISSIONS } from '../../src/gameplay/missions.ts';
import { hullPaintStrip } from '../../src/rendering/ships/destroyerTextures.ts';
import { DESTROYER_VISUAL_ARCHETYPES } from '../../src/rendering/ships/destroyerArchetypes.ts';
import {
  DESTROYER_SWATCHES,
  DESTROYER_PALETTE_COLS,
  DESTROYER_PALETTE_ROWS,
  destroyerFunnelMouth,
} from '../../src/rendering/ships/destroyerGeometry.ts';
import { getVesselClassConfig } from '../../src/simulation/vesselClasses.ts';

for (const arch of Object.values(DESTROYER_VISUAL_ARCHETYPES)) {
  describe(arch.shipClass + ' scale, fittings and paint', () => {
    const dim = arch.dimensions;
    const profile = arch.sectionProfile;
    const strips = arch.shipClass === 'gClassDestroyer' ? 3 : 1;
    const config = getVesselClassConfig(arch.shipClass);
    it('joins every edge of the identification bands to the funnel skin', () => {
      for (const { meshes } of arch.buildModel().lods.slice(0, 2)) {
        const skin = meshes.find((m) => m.material === 'superstructure')!.data.positions;
        const { positions, uvs } = meshes.find((m) => m.material === 'palette')!.data;
        const seams = new Set<string>();
        for (let i = 0; i < skin.length; i += 3) seams.add(skin.subarray(i, i + 3).join());
        let matched = 0,
          count = 0;
        for (let i = 0; i < uvs.length; i += 2) {
          const cell =
            Math.floor(uvs[i]! * DESTROYER_PALETTE_COLS) +
            Math.floor(uvs[i + 1]! * DESTROYER_PALETTE_ROWS) * DESTROYER_PALETTE_COLS;
          if (cell !== DESTROYER_SWATCHES.funnelBand.cell) continue;
          count++;
          const start = (i / 2) * 3;
          if (seams.has(positions.subarray(start, start + 3).join())) matched++;
        }
        expect(count).toBeGreaterThan(0);
        expect(matched).toBe(count);
      }
    });
    it('seats the muzzle on the simulated bore and keeps the flue clear at its emitter', () => {
      const model = arch.buildModel();
      for (const mount of config.artillery!.mounts) {
        const shape = arch.colliders.find(({ spec }) => spec.label.endsWith('_mount' + mount.id));
        expect(shape?.zMin).toBeLessThan(mount.localZ);
        expect(shape?.zMax).toBeGreaterThan(mount.localZ);
      }
      for (const gun of model.gunMounts) {
        const length = gun.mount.barrelLengthM ?? config.artillery!.barrelLengthM;
        expect(gun.trunnion).toEqual([0, config.artillery!.trunnionHeightM, 0]);
        expect(gun.muzzleZ).toBe(length);
        expect(Math.max(...gun.barrel.positions.filter((_, i) => i % 3 === 2))).toBeCloseTo(
          length,
          4,
        );
      }
      for (const { meshes } of model.lods) {
        const p = meshes.find((m) => m.material === 'palette')!.data.positions;
        for (const funnel of arch.funnels) {
          const [, y, z] = destroyerFunnelMouth(funnel);
          const lip: number[] = [];
          for (let i = 0; i < p.length; i += 3) {
            const r = Math.hypot(p[i]! / funnel.rx, (p[i + 2]! - z) / funnel.rz);
            if (Math.abs(p[i + 1]! - y) < 0.2 && r < 1) {
              lip.push(r);
            }
          }
          expect(lip.length).toBeGreaterThanOrEqual(8);
          expect(Math.min(...lip)).toBeGreaterThan(0.65);
        }
      }
    });
    it('rounds the counter above the screws and keeps a fine entry without a waterline ledge', () => {
      expect(profile.halfWidth(-dim.halfLengthM, 1)).toBeLessThan(0.6);
      expect(profile.halfWidth(-dim.halfLengthM + 3, 1)).toBeGreaterThan(2);
      for (let z = dim.halfLengthM - 6; z < dim.halfLengthM; z += 0.1) {
        expect(Math.abs(profile.halfWidth(z, 0.001) - profile.halfWidth(z, -0.001))).toBeLessThan(
          0.05,
        );
      }
    });
    it('joins both hull sections at the forecastle break and carries a tapered screw on both shafts', () => {
      const model = arch.buildModel();
      for (const lod of model.lods) {
        const p = lod.meshes.find((m) => m.material === 'hull')!.data.positions;
        const counts = new Map<string, number>();
        for (let i = 0; i < p.length; i += 3) {
          if (
            Math.abs(p[i + 2]! - dim.forecastleBreakZ) > 0.001 ||
            p[i + 1]! > profile.deckY(dim.forecastleBreakZ - 0.001) + 0.001
          )
            continue;
          const key = [p[i], p[i + 1]].join(',');
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        expect(counts.size).toBeGreaterThan(5);
        expect([...counts.values()].every((count) => count >= 2)).toBe(true);
      }
      const [a, b] = model.animatedParts;
      expect(a!.data).toBe(b!.data);
      const pts = a!.data.positions;
      const bladeSections = new Set<number>();
      for (let i = 0; i < pts.length; i += 3) {
        if (pts[i + 1]! > 0.31) bladeSections.add(Math.round(pts[i + 1]! * 100));
      }
      expect(bladeSections.size).toBeGreaterThanOrEqual(4);
    });
    it('batches deck equipment, preserves hull UV islands per side and shades recessed steel', () => {
      for (const { meshes } of arch.buildModel().lods) {
        expect(meshes.map((m) => m.material)).toEqual([
          'hull',
          'superstructure',
          'deck',
          'palette',
        ]);
        const hull = meshes[0]!.data;
        for (let i = 0; i < hull.positions.length; i += 3) {
          const x = hull.positions[i]!,
            z = hull.positions[i + 2]!;
          if (Math.abs(x) < 1 || z < 20 || z > 32) continue;
          const v = hull.uvs[(i / 3) * 2 + 1]!;
          expect(v * strips >= 0.5).toBe(x < 0);
        }
        const house = meshes[1]!.data;
        expect(Math.min(...house.colors)).toBeLessThan(0.75);
      }
    });
    it('paints correctly handed pale pennants on both sides, with a damp boot topping', () => {
      const { hull } = arch.getTextures(512);
      const centre = arch.shipClass === 'tribalClassDestroyer' ? 26 : 22;
      const pixel = (z: number, y: number, port = false) =>
        4 *
        (Math.floor((z / dim.lengthOverallM + 0.5) * 512) +
          512 *
            Math.floor(
              ((+port +
                (y + dim.draughtM) / (profile.deckY(dim.halfLengthM) + dim.draughtM + 0.2)) *
                256) /
                strips,
            ));
      let white = 0,
        matched = 0;
      for (let z = -2; z < 2; z += 0.08)
        for (let y = 1.6; y < 3.2; y += 0.08) {
          if (hull.albedo[pixel(centre + z, y)]! < 169) continue;
          white++;
          if (hull.albedo[pixel(centre - z, y, true)]! > 158) matched++;
        }
      expect(white).toBeGreaterThan(90);
      expect(matched / white).toBeGreaterThan(0.68);
      expect(hull.orm[pixel(0, 0) + 1]!).toBeLessThan(hull.orm[pixel(0, 1.9) + 1]!);
    });
  });
}

it('selects separate strips of the shared G paint atlas for the three Happy Times ships', () => {
  const mission = createMissionScenario(MISSIONS[0]!);
  const escorts = mission.initialShips!.filter((s) => s.shipClass === 'gClassDestroyer');
  expect(escorts.map((s) => [s.name, hullPaintStrip(s)])).toEqual([
    ['HMS Griffin', 0],
    ['HMS Greyhound', 1],
    ['HMS Garland', 2],
  ]);
});
