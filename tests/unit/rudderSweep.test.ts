import { describe, expect, it } from 'vitest';
import { buildUboatModel } from '../../src/rendering/uboat/uboatModel.ts';
import { hullHalfWidth } from '../../src/rendering/uboat/typeVIIC.ts';
import { DEFAULT_STEERING_CONFIG } from '../../src/simulation/config.ts';

/** Smallest lateral gap between a rudder part, turned by `deg` about its stock, and the hull. */
function hullClearanceM(name: string, deg: number): number {
  const part = buildUboatModel().lods[0]!.animated.find((a) => a.name === name)!;
  // The renderer sets rotation.y = -rudder angle; Babylon's RotationY maps (x, z) to
  // (x cos a + z sin a, -x sin a + z cos a).
  const a = (-deg * Math.PI) / 180;
  let min = Infinity;
  for (const m of part.meshes) {
    const p = m.data.positions;
    for (let i = 0; i < p.length; i += 3) {
      const lx = p[i]!;
      const lz = p[i + 2]!;
      const x = part.pivot.x + lx * Math.cos(a) + lz * Math.sin(a);
      const z = part.pivot.z - lx * Math.sin(a) + lz * Math.cos(a);
      min = Math.min(min, Math.abs(x) - hullHalfWidth(z, part.pivot.y + p[i + 1]!));
    }
  }
  return min;
}

describe('rudder sweep', () => {
  const max = DEFAULT_STEERING_CONFIG.maxRudderDeg;
  it.each([-max, -max / 2, 0, max / 2, max])('both rudders clear the stern hull at %f°', (deg) => {
    expect(hullClearanceM('rudderStarboard', deg)).toBeGreaterThan(0.1);
    expect(hullClearanceM('rudderPort', deg)).toBeGreaterThan(0.1);
  });
});
