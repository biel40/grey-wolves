import type { ArtilleryLayout, GunMountLayout } from '../../simulation/vesselClasses.ts';
import { box, cylinder, extrude, lathe, MeshBuilder } from '../uboat/meshBuilder.ts';
import {
  block,
  paintSwatch,
  sides,
  type DestroyerGunPart,
  type Plan,
} from './destroyerConstruction.ts';

/** Share the immutable buffers on identical mountings without coupling their pivots. */
export function buildBattery(layout: ArtilleryLayout): DestroyerGunPart[] {
  const parts: DestroyerGunPart[] = [];
  for (const mount of layout.mounts) {
    const match = parts.find(
      ({ mount: m }) =>
        m.barrels === mount.barrels &&
        m.barrelSpacingM === mount.barrelSpacingM &&
        m.caliberMm === mount.caliberMm &&
        m.barrelLengthM === mount.barrelLengthM,
    );
    parts.push(match ? { ...match, id: mount.id, mount } : buildGunMountPart(layout, mount));
  }
  return parts;
}

/** Open CP XVII, broad twin CP XIX, and the narrower high-angle twin at X. Each face
 * is folded around real gun ports. Barrel and flash share the simulation's trunnion. */
function buildGunMountPart(layout: ArtilleryLayout, mount: GunMountLayout): DestroyerGunPart {
  const twin = mount.barrels === 2;
  const high = (mount.caliberMm ?? 120) < 110;
  const half = twin ? (high ? 1.39 : 1.75) : 1.16;
  const roof = high ? 2.36 : twin ? 2.25 : 1.96;
  const aft = twin ? (high ? -1.35 : -1.95) : -1.12;
  const nose = twin ? 1.62 : 1.19;
  const gap = (mount.barrelSpacingM ?? 0) / 2;
  const sleeve = high ? 0.185 : 0.21;
  const length = mount.barrelLengthM ?? layout.barrelLengthM;
  const shield = new MeshBuilder();
  const plate = (x: number, width: number, section: Plan) => {
    const first = extrude(
      shield,
      section.map(([z, y]) => [-z, y]),
      width,
    );
    shield.place({ x, ry: Math.PI / 2 }, first);
    shield.shade((_x, y, z) => (y < 0.56 ? 0.61 : z < -0.5 ? 0.83 : 1), first);
  };
  const crown = nose - (high ? 0.32 : 0.54);
  const side: Plan = [
    [aft + 0.26, 0.3],
    [nose - 0.15, 0.3],
    [nose - 0.15, roof - 0.58],
    [crown, roof],
    [aft, roof - 0.12],
    [aft, 0.8],
  ];
  for (const sign of sides) {
    plate(sign * (half - 0.06), 0.12, side);
    const outer = gap + sleeve;
    const width = half - outer;
    plate(sign * (outer + width / 2), width, [
      [nose - 0.26, 0.29],
      [nose, 0.29],
      [nose - 0.15, roof - 0.55],
      [crown, roof],
      [crown - 0.14, roof - 0.12],
      [nose - 0.33, roof - 0.64],
    ]);
    const first = box(shield, 0.28, 0.41, 0.69);
    shield.place({ x: sign * half, y: roof - 0.51, z: 0.18 }, first);
    const slit = box(shield, 0.21, 0.115, 0.035);
    shield.place({ x: sign * half, y: roof - 0.48, z: 0.535 }, slit);
    shield.shade(() => 0.1, slit);
    const bearing = cylinder(shield, 0.27, 0, 0.19, 8, true);
    shield.place(
      { x: sign * (gap + 0.32), y: layout.trunnionHeightM, rz: (-sign * Math.PI) / 2 },
      bearing,
    );
    plate(sign * (gap + 0.37), 0.125, [
      [-0.86, 0.19],
      [0.59, 0.19],
      [0.27, layout.trunnionHeightM + 0.09],
      [-0.42, layout.trunnionHeightM + 0.09],
    ]);
  }
  if (twin)
    plate(0, 2 * (gap - sleeve), [
      [nose - 0.25, 0.29],
      [nose, 0.29],
      [nose - 0.15, roof - 0.55],
      [crown, roof],
      [crown - 0.18, roof - 0.11],
    ]);
  plate(0, half * 2, [
    [aft - 0.07, roof - 0.21],
    [crown, roof - 0.11],
    [crown, roof],
    [aft - 0.07, roof - 0.095],
  ]);
  if (twin)
    plate(0, half * 1.94, [
      [aft, 0.55],
      [aft + 0.14, 0.55],
      [aft + 0.14, roof - 0.15],
      [aft, roof - 0.13],
    ]);
  const ring = cylinder(shield, half * 0.84, 0.03, 0.35, 12, true);
  shield.shade(() => 0.58, ring);
  shield.mapUvs((x, y, z, _nx, ny) => [(x + z) / 7, (Math.abs(ny) > 0.6 ? z : y) / 7]);
  const barrel = new MeshBuilder();
  const radius = high ? 0.084 : 0.098;
  block(barrel, 'darkSteel', 0, -0.04, -0.43, high ? 0.32 : 0.37, 0.45, 1.1);
  const bore = lathe(
    barrel,
    [
      [0.17, 0],
      [0.16, 1.55],
      [0.14, 1.65],
      [radius, length - 0.13],
      [radius * 1.14, length],
      [radius * 0.6, length],
      [radius * 0.6, length - 0.31],
    ],
    8,
  );
  barrel.place({ rx: Math.PI / 2 }, bore);
  paintSwatch(barrel, bore, 'gunSteel');
  barrel.shade(
    (x, y, z) => (z > length - 0.35 && Math.hypot(x, y) < radius * 0.8 ? 0.15 : 1),
    bore,
  );
  const rec = cylinder(barrel, 0.08, 0.08, 1.97, 6, true);
  barrel.place({ y: -0.21, rx: Math.PI / 2 }, rec);
  paintSwatch(barrel, rec, 'admiraltyDark');
  const collar = cylinder(barrel, 0.182, 1.57, 1.78, 8, false);
  barrel.place({ rx: Math.PI / 2 }, collar);
  paintSwatch(barrel, collar, 'admiraltyGrey');
  return {
    id: mount.id,
    mount,
    shield: shield.toMeshData(),
    barrel: barrel.toMeshData(),
    trunnion: [0, layout.trunnionHeightM, 0],
    muzzleZ: length,
    ...(twin ? { barrelOffsetsX: [-gap, gap] } : {}),
  };
}
