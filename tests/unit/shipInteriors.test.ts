import { describe, expect, it } from 'vitest';
import { DESTROYER_INTERIOR_SPEC } from '../../src/rendering/ships/destroyerGeometry.ts';
import { TRIBAL_INTERIOR_SPEC } from '../../src/rendering/ships/tribalGeometry.ts';
import {
  MERCHANT_BREAK_Z,
  MERCHANT_INTERIOR_SPEC,
} from '../../src/rendering/ships/merchantGeometry.ts';
import {
  buildShipInterior,
  compartmentIndexAt,
  exposedCompartments,
  type ShipInteriorSpec,
} from '../../src/rendering/ships/shipInteriors.ts';
import type { MeshData } from '../../src/rendering/uboat/meshBuilder.ts';

/** Share of vertices lying outside the hull envelope (with a small tolerance). */
function outsideShare(spec: ShipInteriorSpec, data: MeshData): number {
  const p = spec.profile;
  let outside = 0;
  const n = data.positions.length / 3;
  for (let i = 0; i < n; i++) {
    const x = data.positions[i * 3]!;
    const y = data.positions[i * 3 + 1]!;
    const z = data.positions[i * 3 + 2]!;
    const deck = p.deckY(z);
    const keel = p.keelY(z);
    const w = p.halfWidth(z, Math.min(deck - 0.05, Math.max(keel + 0.05, y)));
    if (Math.abs(x) > w + 0.05 || y > deck + 0.05 || y < keel - 0.05) outside++;
  }
  return outside / n;
}

describe('ship interiors', () => {
  for (const spec of [MERCHANT_INTERIOR_SPEC, DESTROYER_INTERIOR_SPEC, TRIBAL_INTERIOR_SPEC]) {
    it(`${spec.id}: builds closed, non-empty compartments inside the hull`, () => {
      const interior = buildShipInterior(spec);
      expect(interior).toHaveLength(spec.compartments.length);
      expect(buildShipInterior(spec)).toBe(interior);
      for (const c of interior) {
        for (const data of [c.structure, c.fittings]) {
          expect(data.indices.length).toBeGreaterThan(0);
          expect(data.normals.length).toBe(data.positions.length);
          expect(data.colors.length / 4).toBe(data.positions.length / 3);
          for (const v of data.positions) expect(Number.isFinite(v)).toBe(true);
          expect(outsideShare(spec, data)).toBeLessThan(0.002);
        }
      }
    });

    it(`${spec.id}: the shell liner faces inboard (culled when seen through an opening)`, () => {
      for (const c of buildShipInterior(spec)) {
        const { positions: p, normals: n } = c.structure;
        let checked = 0;
        let inboard = 0;
        for (let i = 0; i < p.length / 3; i++) {
          const x = p[i * 3]!;
          const nx = n[i * 3]!;
          const w = spec.profile.halfWidth(p[i * 3 + 2]!, p[i * 3 + 1]!);
          // Liner vertices sit on the inset shell with a mostly transverse normal. A few
          // stiffener ends fitted flush against it face the shell and are hidden anyway.
          if (Math.abs(nx) < 0.8 || Math.abs(Math.abs(x) - (w - 0.24)) > 0.02) continue;
          checked++;
          if (Math.sign(nx) === -Math.sign(x)) inboard++;
        }
        expect(checked).toBeGreaterThan(8);
        expect(inboard / checked).toBeGreaterThan(0.9);
      }
    });
  }

  it('gives cargo holds and machinery spaces different contents', () => {
    const merchant = buildShipInterior(MERCHANT_INTERIOR_SPEC);
    const kinds = new Set(merchant.map((c) => c.kind));
    expect(kinds).toEqual(new Set(['stores', 'cargoHold', 'boilerRoom', 'engineRoom', 'steering']));
    const destroyerKinds = new Set(buildShipInterior(DESTROYER_INTERIOR_SPEC).map((c) => c.kind));
    expect(destroyerKinds.has('accommodation')).toBe(true);
    expect(destroyerKinds.has('engineRoom')).toBe(true);
    expect(destroyerKinds.has('cargoHold')).toBe(false);
  });

  it('keeps each merchant compartment inside one breakable hull part', () => {
    for (const c of MERCHANT_INTERIOR_SPEC.compartments) {
      for (const brk of [MERCHANT_BREAK_Z.fore, MERCHANT_BREAK_Z.aft]) {
        expect(c.zMinM < brk && c.zMaxM > brk).toBe(false);
      }
    }
  });

  it('exposes only the compartments an opening reaches', () => {
    const compartments = MERCHANT_INTERIOR_SPEC.compartments;
    const hold2 = compartmentIndexAt(compartments, 20);
    expect(compartments[hold2]!.id).toBe('hold2');
    const out: boolean[] = [];
    exposedCompartments(compartments, [{ zM: 20, radiusM: 3 }], out);
    expect(out.filter(Boolean)).toHaveLength(1);
    expect(out[hold2]).toBe(true);
    // An opening on a bulkhead opens both neighbours.
    exposedCompartments(compartments, [{ zM: 27.4, radiusM: 2 }], out);
    expect(out.filter(Boolean)).toHaveLength(2);
    expect(exposedCompartments(compartments, [], out).some(Boolean)).toBe(false);
  });
});
