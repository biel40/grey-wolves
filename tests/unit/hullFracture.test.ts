import { describe, expect, it } from 'vitest';
import {
  DESTROYER_FRACTURE_AMPLITUDE_M,
  buildDestroyerBreakup,
  buildDestroyerModel,
} from '../../src/rendering/ships/destroyerGeometry.ts';
import { raggedCutZ, splitMeshAtCut } from '../../src/rendering/ships/hullFracture.ts';
import { MeshBuilder, loft, vec3, type MeshData } from '../../src/rendering/uboat/meshBuilder.ts';
import { G_CLASS_DESTROYER_STRUCTURE } from '../../src/simulation/vesselClasses.ts';
import { jointZ } from '../../src/simulation/structuralDamage.ts';

function tube(): MeshData {
  const b = new MeshBuilder();
  const rings = [];
  for (let z = -20; z <= 20; z += 5) {
    const ring = [];
    for (let s = 0; s < 12; s++) {
      const a = (s / 12) * Math.PI * 2;
      ring.push(vec3(Math.cos(a) * 3, Math.sin(a) * 3, z));
    }
    rings.push(ring);
  }
  loft(b, rings, { closed: true });
  return b.toMeshData();
}

function area(d: MeshData): number {
  let sum = 0;
  const p = d.positions;
  for (let t = 0; t < d.indices.length; t += 3) {
    const a = d.indices[t]! * 3;
    const b = d.indices[t + 1]! * 3;
    const c = d.indices[t + 2]! * 3;
    const e1 = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
    const e2 = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const cx = e1[1]! * e2[2]! - e1[2]! * e2[1]!;
    const cy = e1[2]! * e2[0]! - e1[0]! * e2[2]!;
    const cz = e1[0]! * e2[1]! - e1[1]! * e2[0]!;
    sum += Math.hypot(cx, cy, cz) / 2;
  }
  return sum;
}

function zRange(d: MeshData): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 2; i < d.positions.length; i += 3) {
    lo = Math.min(lo, d.positions[i]!);
    hi = Math.max(hi, d.positions[i]!);
  }
  return [lo, hi];
}

describe('hull fracture split', () => {
  it('clips a hull into two halves along a ragged cut, conserving surface area', () => {
    const mesh = tube();
    const { aft, fore } = splitMeshAtCut(mesh, 2, 1.2, 3);
    expect(aft).not.toBeNull();
    expect(fore).not.toBeNull();
    expect(area(aft!) + area(fore!)).toBeCloseTo(area(mesh), 3);
    // Every piece stays on its side of the ragged band around the break.
    expect(zRange(aft!)[1]).toBeLessThanOrEqual(2 + 1.2 * 1.11);
    expect(zRange(fore!)[0]).toBeGreaterThanOrEqual(2 - 1.2 * 1.11);
    expect(zRange(aft!)[0]).toBeCloseTo(-20);
    expect(zRange(fore!)[1]).toBeCloseTo(20);
  });

  it('tears irregularly rather than along a straight plane', () => {
    const cuts = new Set<string>();
    for (let y = -3; y <= 5; y += 0.5) cuts.add(raggedCutZ(0, 2, y, 1.4, 2).toFixed(2));
    expect(cuts.size).toBeGreaterThan(8);
  });

  it('is deterministic', () => {
    const a = splitMeshAtCut(tube(), 0, 1, 5);
    const b = splitMeshAtCut(tube(), 0, 1, 5);
    expect(Array.from(a.aft!.positions)).toEqual(Array.from(b.aft!.positions));
  });

  it('splits every destroyer LOD at each girder joint and closes both halves', () => {
    const whole = buildDestroyerModel();
    for (let j = 0; j < G_CLASS_DESTROYER_STRUCTURE.jointStrength.length; j++) {
      const breakZ = jointZ(G_CLASS_DESTROYER_STRUCTURE, j);
      const model = buildDestroyerBreakup(breakZ, j + 1);
      expect(buildDestroyerBreakup(breakZ, j + 1)).toBe(model);
      for (let lod = 0; lod < 3; lod++) {
        const halves = model.lods[lod]!;
        expect(halves.aft.triangles).toBeGreaterThan(0);
        expect(halves.fore.triangles).toBeGreaterThan(0);
        expect(halves.aft.triangles + halves.fore.triangles).toBeGreaterThanOrEqual(
          whole.lods[lod]!.triangles,
        );
        for (const sub of halves.aft.meshes) {
          expect(zRange(sub.data)[1]).toBeLessThanOrEqual(
            breakZ + DESTROYER_FRACTURE_AMPLITUDE_M * 1.11,
          );
        }
      }
      // Fracture faces: a closed interior bulkhead and torn plating on each half.
      for (const face of [model.aftFace, model.foreFace]) {
        expect(face.interior.indices.length).toBeGreaterThan(30);
        expect(face.plating.indices.length).toBeGreaterThan(12);
      }
      // The aft face is recessed into the aft half, the fore face into the fore half.
      expect(zRange(model.aftFace.interior)[0]).toBeLessThan(breakZ - 1);
      expect(zRange(model.foreFace.interior)[1]).toBeGreaterThan(breakZ + 1);
    }
  });
});
