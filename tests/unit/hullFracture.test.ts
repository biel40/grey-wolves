import { describe, expect, it } from 'vitest';
import {
  DESTROYER_FRACTURE_AMPLITUDE_M,
  buildDestroyerBreakup,
  buildDestroyerModel,
} from '../../src/rendering/ships/destroyerGeometry.ts';
import {
  buildBreachEmberCluster,
  cutMeshOpening,
  raggedCutZ,
  splitMeshAtCut,
} from '../../src/rendering/ships/hullFracture.ts';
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
  it('cuts a shared triangle edge at the same point on both sides of the fracture', () => {
    const b = new MeshBuilder();
    b.vertex(0, -2, -3);
    b.vertex(0, 3, -3);
    b.vertex(0, 3, 3);
    b.vertex(0, -2, 3);
    b.quad(0, 1, 2, 3);
    const { aft, fore } = splitMeshAtCut(b.toMeshData(), 0, 1.4, 3);
    const crossings = (d: MeshData) => {
      const points = [];
      for (let i = 0; i < d.positions.length; i += 3) {
        const y = d.positions[i + 1]!;
        const z = d.positions[i + 2]!;
        if (Math.abs(z) < 2 && Math.abs(y - (0.5 + z * (5 / 6))) < 1e-5) {
          points.push(y.toFixed(5) + ',' + z.toFixed(5));
        }
      }
      return [...new Set(points)];
    };
    expect(crossings(aft!)).toHaveLength(1);
    expect(crossings(aft!)).toEqual(crossings(fore!));
  });

  it('opens the struck plate, keeps the opposite plate and produces inward torn edges', () => {
    const b = new MeshBuilder();
    for (const x of [-4, 4]) {
      const v = b.vertex(x, -4, -7);
      b.vertex(x, 4, -7);
      b.vertex(x, 4, 7);
      b.vertex(x, -4, 7);
      b.quad(v, v + 1, v + 2, v + 3);
    }
    const shell = b.toMeshData();
    const damage = cutMeshOpening(shell, {
      axis: 'x',
      side: 1,
      transverseM: 0,
      zM: 0,
      transverseRadiusM: 1.7,
      longitudinalRadiusM: 3.2,
      depthM: 1.1,
      seed: 3,
    });
    expect(area(damage.shell!)).toBeLessThan(area(shell) - 8);
    expect(area(damage.shell!)).toBeGreaterThan(area(shell) - 24);
    expect(damage.torn!.indices.length).toBeGreaterThan(24);
    for (let i = 0; i < damage.torn!.positions.length; i += 3) {
      expect(damage.torn!.positions[i]).toBeGreaterThanOrEqual(2.8);
      expect(damage.torn!.positions[i]).toBeLessThanOrEqual(4);
    }
    expect(
      Array.from(damage.shell!.positions).filter((x, i) => i % 3 === 0 && x === -4),
    ).toHaveLength(4);
  });

  it('chars and indents surrounding torpedo breach plating and exposes recessed interior ribs', () => {
    const b = new MeshBuilder();
    // Subdivided hull plate at x = 4 so vertices sit inside the deformation & charring rim band.
    const cols = 10;
    const rows = 6;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        b.vertex(4, -4 + (8 * r) / rows, -8 + (16 * c) / cols, c / cols, r / rows, 1);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i0 = r * (cols + 1) + c;
        b.quad(i0, i0 + 1, i0 + cols + 2, i0 + cols + 1);
      }
    }
    const shell = b.toMeshData();
    const torpedo = cutMeshOpening(shell, {
      axis: 'x',
      side: 1,
      transverseM: 0,
      zM: 0,
      transverseRadiusM: 1.8,
      longitudinalRadiusM: 3.2,
      depthM: 1.2,
      seed: 11,
    });
    const crate = cutMeshOpening(shell, {
      axis: 'x',
      side: 1,
      transverseM: 0,
      zM: 0,
      transverseRadiusM: 0.45,
      longitudinalRadiusM: 0.65,
      depthM: 0.2,
      seed: 11,
    });
    // Torpedo breach rim buckles inboard and darkens vertex colors near the tear.
    let indented = 0;
    let charred = 0;
    for (let i = 0; i < torpedo.shell!.positions.length / 3; i++) {
      if (torpedo.shell!.positions[i * 3]! < 3.98) indented++;
      if (torpedo.shell!.colors[i * 4]! < 0.85) charred++;
    }
    expect(indented).toBeGreaterThan(4);
    expect(charred).toBeGreaterThan(4);
    // Torpedo cavities generate far richer interior framing/ribs than a shallow shell hit.
    expect(torpedo.torn!.indices.length).toBeGreaterThan(crate.torn!.indices.length * 2);

    // Irregular recessed ember cluster replaces flat rectangular box placeholders.
    const embers = buildBreachEmberCluster(3.1, 1.9, 1.15, 7);
    expect(embers.indices.length).toBeGreaterThan(24);
    for (let i = 0; i < embers.positions.length; i += 3) {
      expect(embers.positions[i]).toBeLessThanOrEqual(-0.18);
    }
  });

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
