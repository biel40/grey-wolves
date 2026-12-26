import { box, cap, cylinder, loft, tube, vec3, type Vec3 } from '../uboat/meshBuilder.ts';
import {
  paintSwatch,
  rod,
  type BuilderSlots,
  type DestroyerFunnelSpec,
} from './destroyerConstruction.ts';
/** Builds one raked elliptical funnel with sloped black cap, dual bands, open dark flue & pipes. */
export function buildFunnel(
  slots: BuilderSlots,
  f: DestroyerFunnelSpec,
  doubleBand: boolean,
  lod: 0 | 1 | 2,
): void {
  const sup = slots.superstructure;
  const pal = slots.palette;
  const segs = lod === 0 ? 22 : lod === 1 ? 12 : 8;
  const height = f.topY - f.baseY;

  const makeOvalRing = (h: number, scaleX: number, scaleZ: number, capSlope = 0): Vec3[] => {
    const zShift = -Math.sin(f.rakeRad) * h;
    const ring: Vec3[] = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const cosA = Math.cos(a);
      // Slight historical upward slope toward the forward lip of the funnel cowl.
      const slopeY = capSlope * cosA * f.rz;
      ring.push(
        vec3(
          Math.sin(a) * f.rx * scaleX,
          f.baseY + h + slopeY,
          f.z + zShift + cosA * f.rz * scaleZ,
        ),
      );
    }
    return ring;
  };

  // Paint bands directly in the trunk. Overlaid shells can intersect its taper or
  // flicker against the underlying faces with a long camera far plane.
  const bands =
    lod === 2
      ? []
      : doubleBand
        ? ([
            [0.64, 0.71],
            [0.75, 0.81],
          ] as const)
        : ([[0.74, 0.8]] as const);
  const trunkRing = (fraction: number) => {
    const t = (fraction - 0.28) / (0.85 - 0.28);
    const radius = 1 - t * 0.06;
    return makeOvalRing(height * fraction, radius, radius, t * 0.05);
  };
  const trunk = sup.vertexCount;
  const skin = (...rings: Vec3[][]) =>
    loft(sup, rings, {
      closed: true,
      uv: (_row, col, p) => [col / segs, (p.y - f.baseY) / height],
    });
  const shoulder = trunkRing(0.85);
  let rows = [makeOvalRing(-0.2, 1.05, 1.05), trunkRing(0.28)];
  for (const [low, high] of bands) {
    const bottom = trunkRing(low);
    const top = trunkRing(high);
    skin(...rows, bottom);
    paintSwatch(pal, loft(pal, [bottom, top], { closed: true }), 'funnelBand');
    rows = [top];
  }
  skin(...rows, shoulder);
  sup.shade((_x, y) => {
    const t = (y - f.baseY) / height;
    return t > 0.72 ? 0.52 : t < 0.1 ? 0.64 : 1;
  }, trunk);
  if (lod === 0) {
    for (const fraction of [0.25, 0.53, 0.85]) {
      const h = height * fraction,
        k = 1.04 - fraction * 0.1;
      const ring = loft(pal, [makeOvalRing(h, k, k), makeOvalRing(h + 0.076, k, k)], {
        closed: true,
      });
      paintSwatch(pal, ring, 'admiraltyDark');
    }
    for (const sign of [-1, 1]) {
      const at = (scale: number) =>
        vec3(
          sign * f.rx * (1.1 - 0.1 * scale),
          f.baseY + scale * height,
          f.z - Math.sin(f.rakeRad) * scale * height,
        );
      rod(pal, 'mastGrey', 0.066, at(0.02), at(0.91));
      for (const k of [0.25, 0.53, 0.79]) {
        const a = at(k);
        rod(pal, 'admiraltyDark', 0.041, vec3(a.x * 0.83, a.y, a.z), a);
      }
    }
  }

  // Matte-black cowl cap & deep open flue.
  const cowlV = loft(
    pal,
    [
      shoulder,
      makeOvalRing(height * 0.95, 0.94, 0.94, 0.06),
      makeOvalRing(height, 0.9, 0.9, 0.065),
    ],
    { closed: true },
  );
  paintSwatch(pal, cowlV, 'funnelBlack');

  const lipRing = makeOvalRing(height, 0.9, 0.9, 0.065);
  const innerTop = makeOvalRing(height, 0.8, 0.8, 0.055);
  const innerBot = makeOvalRing(height - (lod === 0 ? 1.8 : 0.95), 0.77, 0.77, 0);
  const lipV = loft(pal, [lipRing, innerTop], { closed: true });
  paintSwatch(pal, lipV, 'funnelBlack');
  const wallV = loft(pal, [innerTop, innerBot], { closed: true });
  paintSwatch(pal, wallV, 'flueInterior');
  const flueV = cap(pal, innerBot, vec3(0, 1, 0));
  paintSwatch(pal, flueV, 'flueInterior');

  // External steam waste pipes & siren brackets (LOD0).
  if (lod === 0) {
    const pipeX = f.rx * 0.18;
    const pipeZBase = f.z + f.rz * 1.03;
    const pipeZTop = f.z - Math.sin(f.rakeRad) * (height * 0.9) + f.rz * 0.95;
    for (const sx of [-1, 1] as const) {
      const pV = tube(
        pal,
        [
          vec3(sx * pipeX, f.baseY + 0.15, pipeZBase),
          vec3(sx * pipeX, f.baseY + height * 0.92, pipeZTop),
        ],
        0.085,
        6,
        true,
      );
      paintSwatch(pal, pV, 'admiraltyDark');
    }
    if (doubleBand) {
      // Twin fog siren horn bracket on forward lip of No. 1 funnel.
      const sirenV = box(pal, 0.55, 0.35, 0.45);
      pal.place(
        { x: 0, y: f.baseY + height * 0.82, z: f.z - Math.sin(f.rakeRad) * height * 0.82 + f.rz },
        sirenV,
      );
      paintSwatch(pal, sirenV, 'brass');
    }
  }
}

/** Builds a quadruple 21-inch (533 mm) Mk VIII torpedo tube bank on centerline. */
export function buildQuadTorpedoMount(
  slots: BuilderSlots,
  z: number,
  deckY: number,
  lod: 0 | 1 | 2,
): void {
  const pal = slots.palette;
  // Training base ring.
  const baseV = cylinder(pal, 1.35, deckY, deckY + 0.45, lod === 0 ? 12 : 8, true);
  pal.place({ z }, baseV);
  paintSwatch(pal, baseV, 'admiraltyDark');

  if (lod === 2) {
    const blkV = box(pal, 2.3, 0.9, 6.2);
    pal.place({ x: 0, y: deckY + 0.95, z }, blkV);
    paintSwatch(pal, blkV, 'admiraltyGrey');
    return;
  }

  // Four parallel 533 mm torpedo tubes (6.7 m long).
  const offsets = [-0.96, -0.32, 0.32, 0.96];
  const segs = lod === 0 ? 10 : 6;
  for (const ox of offsets) {
    const tubeV = cylinder(pal, 0.29, -3.35, 3.35, segs, true);
    pal.place({ x: ox, y: deckY + 0.88, z, rx: Math.PI / 2 }, tubeV);
    paintSwatch(pal, tubeV, 'admiraltyGrey');
  }

  // Transverse tie-bar & control hood atop the mount.
  const barV = box(pal, 2.5, 0.22, 1.2);
  pal.place({ x: 0, y: deckY + 0.65, z }, barV);
  paintSwatch(pal, barV, 'admiraltyDark');

  const hoodV = box(pal, 0.85, 0.82, 1.15);
  pal.place({ x: 0, y: deckY + 1.48, z: z - 0.35 }, hoodV);
  paintSwatch(pal, hoodV, 'admiraltyGrey');
}
