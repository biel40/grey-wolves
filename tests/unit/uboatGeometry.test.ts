import { describe, expect, it } from 'vitest';
import { ATLAS } from '../../src/rendering/uboat/atlas.ts';
import {
  DECK_GUN_TRAVERSE_PIVOT,
  PERISCOPE_TRAVEL_M,
} from '../../src/rendering/uboat/fittingsGeometry.ts';
import {
  box,
  cylinder,
  extrude,
  MeshBuilder,
  tube,
  vec3,
  type MeshData,
} from '../../src/rendering/uboat/meshBuilder.ts';
import {
  BULWARK_LEVELS,
  buildTower,
  planHalfWidthAt,
  TOWER_LODS,
} from '../../src/rendering/uboat/towerGeometry.ts';
import {
  BOW_TORPEDO_DOORS,
  DECK_GUN_Z,
  deckYAt,
  HULL_BOW_STATION_Z,
  hullHalfWidth,
  hullStation,
  KEEL_Y,
  rakeShift,
  PROPELLERS,
  RUDDERS,
  SADDLE_TANK,
  STERN_PLANES,
  STERN_TORPEDO_SHUTTER,
  STERN_TORPEDO_SHUTTER_TRAVEL_RAD,
  TORPEDO_SHUTTER_TRAVEL_RAD,
  TOWER,
  torpedoShutterAngle,
  TYPE_VIIC_DIMENSIONS,
  vents,
} from '../../src/rendering/uboat/typeVIIC.ts';
import { DEFAULT_DECK_GUN_CONFIG } from '../../src/simulation/artilleryMount.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { buildUboatModel, MATERIAL_SLOTS } from '../../src/rendering/uboat/uboatModel.ts';
import { generateUboatTextures } from '../../src/rendering/uboat/uboatTextures.ts';

/**
 * For a convex closed shape centred at `center`: counts triangles whose Babylon
 * winding (-cross(b - a, c - a)) points inward and vertex normals pointing inward.
 */
function countInward(
  data: MeshData,
  center = vec3(0, 0, 0),
): { badFaces: number; badNormals: number } {
  const p = data.positions;
  const idx = data.indices;
  let badFaces = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]! * 3;
    const b = idx[t + 1]! * 3;
    const c = idx[t + 2]! * 3;
    const e1 = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
    const e2 = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const n = [
      -(e1[1]! * e2[2]! - e1[2]! * e2[1]!),
      -(e1[2]! * e2[0]! - e1[0]! * e2[2]!),
      -(e1[0]! * e2[1]! - e1[1]! * e2[0]!),
    ];
    const area = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (area < 1e-9) continue;
    const cx = (p[a]! + p[b]! + p[c]!) / 3 - center.x;
    const cy = (p[a + 1]! + p[b + 1]! + p[c + 1]!) / 3 - center.y;
    const cz = (p[a + 2]! + p[b + 2]! + p[c + 2]!) / 3 - center.z;
    if (n[0]! * cx + n[1]! * cy + n[2]! * cz <= 0) badFaces++;
  }
  let badNormals = 0;
  for (let v = 0; v < p.length; v += 3) {
    const d =
      data.normals[v]! * (p[v]! - center.x) +
      data.normals[v + 1]! * (p[v + 1]! - center.y) +
      data.normals[v + 2]! * (p[v + 2]! - center.z);
    if (d <= 0) badNormals++;
  }
  return { badFaces, badNormals };
}

describe('mesh builder primitives', () => {
  it('builds outward-facing sharp and rounded boxes', () => {
    const sharp = new MeshBuilder();
    box(sharp, 2, 1, 3);
    expect(countInward(sharp.toMeshData())).toEqual({ badFaces: 0, badNormals: 0 });
    const rounded = new MeshBuilder();
    box(rounded, 2, 1, 3, 0.2, 3);
    expect(countInward(rounded.toMeshData())).toEqual({ badFaces: 0, badNormals: 0 });
  });

  it('builds outward-facing capped cylinders and lathes', () => {
    const b = new MeshBuilder();
    cylinder(b, 0.5, -1, 1, 16);
    expect(countInward(b.toMeshData())).toEqual({ badFaces: 0, badNormals: 0 });
  });

  it('builds outward-facing tubes with caps', () => {
    const b = new MeshBuilder();
    tube(b, [vec3(0, 0, -2), vec3(0, 0, 0), vec3(0, 0, 2)], 0.3, 12, true);
    expect(countInward(b.toMeshData())).toEqual({ badFaces: 0, badNormals: 0 });
  });

  it('builds outward-facing extrusions for either outline orientation', () => {
    const square: Array<[number, number]> = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    for (const outline of [square, square.toReversed()]) {
      const b = new MeshBuilder();
      extrude(b, outline, 1);
      expect(countInward(b.toMeshData())).toEqual({ badFaces: 0, badNormals: 0 });
    }
  });

  it('places geometry with Babylon-compatible rotations', () => {
    const b = new MeshBuilder();
    b.vertex(0, 0, 1);
    b.setNormal(0, 0, 0, 1);
    b.place({ ry: Math.PI / 2 });
    expect(b.positions[0]).toBeCloseTo(1, 9); // +Z turns toward +X (heading)
    const pitch = new MeshBuilder();
    pitch.vertex(0, 0, 1);
    pitch.place({ rx: 0.3 });
    expect(pitch.positions[1]).toBeLessThan(0); // positive pitch puts the bow down
  });
});

describe('Type VIIC (U 96) model assembly', () => {
  it('matches historical dimensions (length 67.10 m, beam 6.20 m, draught 4.74 m)', () => {
    const model = buildUboatModel();
    const lod0 = model.lods[0]!;
    // Measure hull + tower static meshes (excluding protruding hydroplanes/antennas).
    const paint = lod0.meshes.find((m) => m.material === 'paint')!;
    const p = paint.data.positions;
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
    // Allow 5 cm tolerance on hull envelope; maxY includes tower wind deflector / fitting.
    expect(lengthM).toBeCloseTo(TYPE_VIIC_DIMENSIONS.lengthOverallM, 1);
    expect(beamM).toBeGreaterThanOrEqual(TYPE_VIIC_DIMENSIONS.beamM - 0.05);
    expect(draughtM).toBeCloseTo(TYPE_VIIC_DIMENSIONS.draughtM, 2);
    expect(maxY - minY).toBeGreaterThanOrEqual(TYPE_VIIC_DIMENSIONS.heightM);
  });

  it('produces four monotonically simpler LODs with at most 3 draw calls each and finite geometry', () => {
    const model = buildUboatModel();
    expect(model.lods.length).toBe(4);
    for (const lod of model.lods) {
      expect(lod.meshes.length).toBeLessThanOrEqual(MATERIAL_SLOTS.length);
      expect(lod.triangles).toBeGreaterThan(0);
      for (const m of lod.meshes) {
        const vertCount = m.data.positions.length / 3;
        expect(m.data.normals.length).toBe(m.data.positions.length);
        expect(m.data.uvs.length).toBe(vertCount * 2);
        expect(m.data.colors.length).toBe(vertCount * 4);
        for (let k = 0; k < m.data.positions.length; k += 19) {
          expect(Number.isFinite(m.data.positions[k])).toBe(true);
        }
        for (let k = 0; k < m.data.indices.length; k += 37) {
          expect(m.data.indices[k]!).toBeLessThan(vertCount);
        }
      }
    }
    for (let i = 1; i < model.lods.length; i++) {
      expect(model.lods[i]!.triangles).toBeLessThan(model.lods[i - 1]!.triangles);
      expect(model.lods[i]!.maxDistanceM).toBeGreaterThan(model.lods[i - 1]!.maxDistanceM);
    }
    expect(model.lod0Triangles).toBeGreaterThan(50_000);
    expect(model.lods[3]!.triangles).toBeLessThan(4_000);
  });

  it('exposes all pivoted animated fittings and the U 96 vent count', () => {
    const model = buildUboatModel();
    const { animated } = model.lods[0]!;
    const names = animated.map((a) => a.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'deckGunTraverse',
        'deckGunElevation',
        'flakTraverse',
        'flakElevation',
        'skyPeriscope',
        'attackPeriscope',
        'bowPlanes',
        'sternPlanes',
        'propellerPort',
        'propellerStarboard',
        'rudderPort',
        'rudderStarboard',
        'torpedoDoorStarboard',
        'torpedoDoorPort',
        'torpedoDoorLowerStarboard',
        'torpedoDoorLowerPort',
        'torpedoDoorStern',
        'torpedoInnerDoorStarboard',
        'torpedoInnerDoorPort',
        'torpedoInnerDoorLowerStarboard',
        'torpedoInnerDoorLowerPort',
      ]),
    );
    const gunElev = animated.find((a) => a.name === 'deckGunElevation')!;
    expect(gunElev.parent).toBe('deckGunTraverse');
    const flakElev = animated.find((a) => a.name === 'flakElevation')!;
    expect(flakElev.parent).toBe('flakTraverse');
    expect(flakElev.restRotationX).toBeLessThan(-0.5);
    const flakTrav = animated.find((a) => a.name === 'flakTraverse')!;
    expect(flakTrav.restRotationY).toBeCloseTo(Math.PI, 6);
    const allVents = vents();
    expect(allVents.filter((v) => v.side === 'port').length).toBe(193);
    expect(allVents.filter((v) => v.side === 'starboard').length).toBe(193);
    expect(allVents.length).toBe(386);
    // Every oval hull casing flood vent (except the rearmost near-circular tail vent) is a
    // genuinely elongated horizontal slot rather than a chunky square.
    const ovalCasingVents = allVents.filter((v) => v.shape === 'oval' && v.z > -29.0);
    for (const v of ovalCasingVents) {
      expect(v.length / v.height).toBeGreaterThanOrEqual(2.5);
    }
    // Midship casing vents above the central drainage area form a uniform horizontal row.
    const portMidVents = allVents
      .filter((v) => v.side === 'port' && v.shape === 'oval' && v.z <= 5 && v.z >= -12)
      .sort((a, b) => b.z - a.z);
    expect(portMidVents.length).toBe(27);
    for (let i = 1; i < portMidVents.length; i++) {
      expect(portMidVents[i - 1]!.z - portMidVents[i]!.z).toBeCloseTo(0.62, 5);
    }
  });

  it('keeps Turm 0 bridge wooden wall slats strictly inside the outer bulwark skin', () => {
    const tower = buildTower(TOWER_LODS[0]!);
    const wp = tower.wood.positions;
    const outerTop = BULWARK_LEVELS[2]!;
    let protruding = 0;
    for (let i = 0; i < wp.length; i += 3) {
      const x = wp[i]!;
      const y = wp[i + 1]!;
      const z = wp[i + 2]!;
      if (y > 3.4) {
        const limitX = planHalfWidthAt(outerTop, z);
        if (Math.abs(x) >= limitX - 0.01 || z >= outerTop.front - 0.01) protruding++;
      }
    }
    expect(protruding).toBe(0);
  });

  it('keeps both periscope shafts seated inside their tower standards across full travel', () => {
    const { animated } = buildUboatModel().lods[0]!;
    const specs = [
      { name: 'attackPeriscope', standardTopY: 5.06, travelM: PERISCOPE_TRAVEL_M.attack },
      { name: 'skyPeriscope', standardTopY: 4.46, travelM: PERISCOPE_TRAVEL_M.sky },
    ] as const;
    for (const spec of specs) {
      const part = animated.find((a) => a.name === spec.name)!;
      let minLocalY = Infinity;
      let maxLocalY = -Infinity;
      for (const m of part.meshes) {
        for (let i = 1; i < m.data.positions.length; i += 3) {
          const y = m.data.positions[i]!;
          if (y < minLocalY) minLocalY = y;
          if (y > maxLocalY) maxLocalY = y;
        }
      }
      // At full raise, the shaft base must remain well below the armored standard top (no floating gap).
      const raisedBottomY = part.pivot.y + spec.travelM + minLocalY;
      expect(raisedBottomY).toBeLessThan(spec.standardTopY - 0.3);
      // At rest (retracted), the shaft must stay safely inside the hull above the keel.
      const retractedBottomY = part.pivot.y + minLocalY;
      expect(retractedBottomY).toBeGreaterThan(KEEL_Y + 2);
      // At full raise, the optical head must rise clearly above the standard top.
      expect(part.pivot.y + spec.travelM + maxLocalY).toBeGreaterThan(spec.standardTopY + 2);
    }
  });

  it('seats cantilevered twin rudders cleanly beneath the broad cruiser stern with no lower crossbar', () => {
    // Broad cruiser stern belly overhangs both cylindrical rudder stock glands directly.
    expect(hullHalfWidth(RUDDERS.z, -0.7)).toBeGreaterThan(RUDDERS.x);
    // Authentic longitudinal Type VIIC order: screws forward of aft hydroplanes, rudders aftmost.
    expect(PROPELLERS.z).toBeGreaterThan(STERN_PLANES.z);
    expect(STERN_PLANES.z).toBeGreaterThan(RUDDERS.z);

    const model = buildUboatModel();
    const lod0 = model.lods[0]!;
    const paint = lod0.meshes.find((m) => m.material === 'paint')!;
    const p = paint.data.positions;
    // Free-hanging twin rudders: no static lower cross-tie bar or box scaffold between/beneath them.
    let lowerCrossbarVerts = 0;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i]!;
      const y = p[i + 1]!;
      const z = p[i + 2]!;
      if (z < -31.6 && y < -3.25 && Math.abs(x) < RUDDERS.x - 0.15) lowerCrossbarVerts++;
    }
    expect(lowerCrossbarVerts).toBe(0);

    // Tapered spade rudder: bottom chord is clearly narrower than upper blade chord.
    const rudderPart = lod0.animated.find((a) => a.name === 'rudderStarboard')!;
    const rp = rudderPart.meshes.find((m) => m.material === 'paint')!.data.positions;
    let upperMinZ = Infinity;
    let upperMaxZ = -Infinity;
    let lowerMinZ = Infinity;
    let lowerMaxZ = -Infinity;
    for (let i = 0; i < rp.length; i += 3) {
      const y = rp[i + 1]!;
      const z = rp[i + 2]!;
      if (y > RUDDERS.topY - 0.45 && y < RUDDERS.topY - 0.15) {
        if (z < upperMinZ) upperMinZ = z;
        if (z > upperMaxZ) upperMaxZ = z;
      }
      if (y < RUDDERS.bottomY + 0.1) {
        if (z < lowerMinZ) lowerMinZ = z;
        if (z > lowerMaxZ) lowerMaxZ = z;
      }
    }
    expect(upperMaxZ - upperMinZ).toBeGreaterThan((lowerMaxZ - lowerMinZ) * 1.3);
  });

  it('generates deterministic procedural PBR texture buffers with darker lower-hull paint', () => {
    const a = generateUboatTextures(64, false);
    const b = generateUboatTextures(64, false);
    expect(a.paint.size).toBe(64);
    expect(a.paint.albedo.length).toBe(64 * 64 * 4);
    expect(a.paint.normal.length).toBe(64 * 64 * 4);
    expect(a.paint.orm.length).toBe(64 * 64 * 4);
    expect(a.wood.size).toBe(256);
    expect(a.palette.size).toBe(128);
    expect(a.detail.size).toBe(256);
    expect(a.paint.albedo[100]).toBe(b.paint.albedo[100]);
    expect(a.paint.orm[101]).toBe(b.paint.orm[101]);

    // Underwater appendages region (lowerHullPaint) uses dark Schiffsbodenfarbe, darker than upper grey.
    const sampleLuma = (u: number, v: number): number => {
      const x = Math.floor(u * a.paint.size);
      const y = Math.floor(v * a.paint.size);
      const idx = (y * a.paint.size + x) * 4;
      return a.paint.albedo[idx]! + a.paint.albedo[idx + 1]! + a.paint.albedo[idx + 2]!;
    };
    const [gu, gv] = ATLAS.genericPaint.uv(0.5, 0.5);
    const [lu, lv] = ATLAS.lowerHullPaint.uv(0.5, 0.5);
    expect(sampleLuma(lu, lv)).toBeLessThan(sampleLuma(gu, gv) * 0.7);
    // Upper paint and weathered deck wood stay clearly legible under overcast PBR lighting.
    expect(sampleLuma(gu, gv) / 3).toBeGreaterThan(135);
    let woodLumaSum = 0;
    const woodPixels = a.wood.size * a.wood.size;
    for (let i = 0; i < woodPixels; i++) {
      const o = i * 4;
      woodLumaSum += (a.wood.albedo[o]! + a.wood.albedo[o + 1]! + a.wood.albedo[o + 2]!) / 3;
    }
    expect(woodLumaSum / woodPixels).toBeGreaterThan(60);

    // U 96 in 1941 wore plain grey (no splinter camouflage): the lower tower skin is one tone.
    let towerMin = Infinity;
    let towerMax = -Infinity;
    for (let k = 0; k < 20; k++) {
      const [tu, tv] = ATLAS.tower.uv(0.05 + (k / 19) * 0.9, 0.3);
      const l = sampleLuma(tu, tv) / 3;
      if (l < towerMin) towerMin = l;
      if (l > towerMax) towerMax = l;
    }
    expect(towerMax - towerMin).toBeLessThan(30);
  });

  it('keeps the conning tower exterior plain Dunkelgrau 51 without any green sawfish emblem', () => {
    const tex = generateUboatTextures(256, false);
    const { size, albedo } = tex.paint;
    const x0 = Math.floor(ATLAS.tower.u0 * size);
    const x1 = Math.ceil(ATLAS.tower.u1 * size);
    const y0 = Math.floor(ATLAS.tower.v0 * size);
    const y1 = Math.ceil(ATLAS.tower.v1 * size);
    // No saturated green emblem pixels anywhere on the upper tower skin.
    let greenPixels = 0;
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const o = (py * size + px) * 4;
        const r = albedo[o]!;
        const g = albedo[o + 1]!;
        const b = albedo[o + 2]!;
        if (g - r > 20 && g - b > 15) greenPixels++;
      }
    }
    expect(greenPixels).toBe(0);
  });

  it('staggers hydraulic torpedo shutters through unlatch, sweep and seated endpoints', () => {
    const names = [
      'torpedoDoorStarboard',
      'torpedoDoorPort',
      'torpedoDoorLowerStarboard',
      'torpedoDoorLowerPort',
      'torpedoDoorStern',
    ];
    for (const name of names) {
      expect(torpedoShutterAngle(0, name)).toBe(0);
      expect(torpedoShutterAngle(1, name)).toBe(TORPEDO_SHUTTER_TRAVEL_RAD);
      // Break-seal unlatch creep is slower than mid-travel hydraulic swing.
      const early = torpedoShutterAngle(0.16, name);
      const mid = torpedoShutterAngle(0.55, name);
      expect(early).toBeGreaterThanOrEqual(0);
      expect(mid).toBeGreaterThan(early);
      expect(mid).toBeLessThan(TORPEDO_SHUTTER_TRAVEL_RAD);
    }
    // Upper starboard door leads the lower port door during opening.
    expect(torpedoShutterAngle(0.35, 'torpedoDoorStarboard')).toBeGreaterThan(
      torpedoShutterAngle(0.35, 'torpedoDoorLowerPort'),
    );
  });

  it('aligns model torpedo muzzles with simulation config and keeps open stern door clear of the port rudder', () => {
    expect(DEFAULT_SUBMARINE_CONFIG.torpedoTubeLateralM).toBe(BOW_TORPEDO_DOORS.muzzleLateralM);
    expect(DEFAULT_SUBMARINE_CONFIG.torpedoTubeForwardM).toBe(BOW_TORPEDO_DOORS.muzzleForwardM);
    expect(DEFAULT_SUBMARINE_CONFIG.lowerTorpedoTubeLateralM).toBe(
      BOW_TORPEDO_DOORS.lowerMuzzleLateralM,
    );
    expect(DEFAULT_SUBMARINE_CONFIG.lowerTorpedoTubeForwardM).toBe(
      BOW_TORPEDO_DOORS.lowerMuzzleForwardM,
    );
    expect(DEFAULT_SUBMARINE_CONFIG.sternTorpedoTubeForwardM).toBe(STERN_TORPEDO_SHUTTER.z);

    // Verify stern Tube V shutter stays strictly clear of the port rudder even at max 0.48 rad deflection.
    const model = buildUboatModel();
    const sternDoor = model.lods[0]!.animated.find((a) => a.name === STERN_TORPEDO_SHUTTER.name)!;
    const cosT = Math.cos(STERN_TORPEDO_SHUTTER_TRAVEL_RAD);
    const sinT = Math.sin(STERN_TORPEDO_SHUTTER_TRAVEL_RAD);
    let minWorldX = Infinity;
    for (const m of sternDoor.meshes) {
      const pos = m.data.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const lx = pos[i]!;
        const lz = pos[i + 2]!;
        const wx = sternDoor.pivot.x + lx * cosT + lz * sinT;
        if (wx < minWorldX) minWorldX = wx;
      }
    }
    const maxRudderInboardX = -RUDDERS.x + RUDDERS.chordM * 0.5 * Math.sin(0.48);
    expect(minWorldX).toBeGreaterThan(maxRudderInboardX + 0.12);

    // Closed bow outer shutters match surrounding bow hull vertex shading (1.0), properly cover
    // their openings (~1.15-1.45 m long, ~0.58-0.78 m tall) without wing-like excess, and stay
    // clear of the hull skin throughout retraction.
    for (const doorName of [
      'torpedoDoorStarboard',
      'torpedoDoorPort',
      'torpedoDoorLowerStarboard',
      'torpedoDoorLowerPort',
    ]) {
      const part = model.lods[0]!.animated.find((a) => a.name === doorName)!;
      const paint = part.meshes.find((m) => m.material === 'paint')!;
      expect(paint.data.colors[0]).toBeCloseTo(1, 5);
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < paint.data.positions.length; i += 3) {
        const y = paint.data.positions[i + 1]!;
        const z = paint.data.positions[i + 2]!;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      // Believable Type VIIC raked bow shutter envelope (~1.15-1.35 m horizontal, <= 1.62 m raked Z span).
      expect(maxZ - minZ).toBeGreaterThan(1.1);
      expect(maxZ - minZ).toBeLessThan(1.62);
      expect(maxY - minY).toBeGreaterThan(0.58);
      expect(maxY - minY).toBeLessThan(0.82);
    }
  });
});

describe('Type VIIC bow lines', () => {
  const stemZ = (y: number): number => HULL_BOW_STATION_Z + rakeShift(HULL_BOW_STATION_Z, y);

  it('rakes the stem forward with a convex nose that rounds into the sheer', () => {
    const topY = deckYAt(HULL_BOW_STATION_Z);
    const waterline = stemZ(0);
    const tip = stemZ(topY);
    expect(tip).toBeCloseTo(TYPE_VIIC_DIMENSIONS.lengthOverallM / 2, 1);
    // US Navy schematic: the deck tip overhangs the waterline stem by about 0.9 m.
    expect(tip - waterline).toBeGreaterThan(0.8);
    // Convex profile: mid-height stem bulges forward of the straight waterline -> tip chord.
    expect(stemZ(topY / 2) - (waterline + tip) / 2).toBeGreaterThan(0.08);
    // The stem leans back as it rounds into the deck (no sharp wedge corner at the top).
    const slope = (y: number): number => (stemZ(y + 0.05) - stemZ(y - 0.05)) / 0.1;
    expect(slope(topY - 0.1)).toBeLessThan(slope(0.2) * 0.6);
  });

  it('gives the forward casing full rounded shoulders instead of a tumblehome wedge', () => {
    for (const z of [28, 30, 31.5]) {
      const st = hullStation(z);
      let maxW = 0;
      let maxWY = st.keelY;
      for (let y = st.keelY; y <= st.deckY; y += 0.02) {
        const w = hullHalfWidth(z, y);
        if (w > maxW) {
          maxW = w;
          maxWY = y;
        }
      }
      // The widest breadth sits high on the bow and the deck edge carries most of it.
      expect(maxWY).toBeGreaterThan(st.keelY + 0.55 * (st.deckY - st.keelY));
      expect(st.deckHalfWidth / maxW).toBeGreaterThan(0.72);
    }
    // A rounded stem bar, not a knife edge.
    expect(hullStation(HULL_BOW_STATION_Z).bodyHalfWidth).toBeGreaterThanOrEqual(0.08);
  });

  it('fairs the forward waterline and sheer monotonically to the stem', () => {
    let prevW = Infinity;
    let prevDeck = -Infinity;
    for (let z = 12; z <= HULL_BOW_STATION_Z; z += 0.25) {
      const w = hullHalfWidth(z, 0);
      const deck = deckYAt(z);
      expect(w).toBeLessThanOrEqual(prevW + 1e-9);
      expect(deck).toBeGreaterThanOrEqual(prevDeck - 1e-9);
      prevW = w;
      prevDeck = deck;
    }
  });
});

describe('Type VIIC lines against the US Navy schematic', () => {
  it('carries high bean-shaped saddle tanks with a long plan-view taper', () => {
    // Full 6.2 m beam amidships, reached high on the side (saddle centre near -1 m).
    let maxW = 0;
    let maxWY = 0;
    for (let y = -4.7; y <= 1; y += 0.02) {
      const w = hullHalfWidth(0, y);
      if (w > maxW) {
        maxW = w;
        maxWY = y;
      }
    }
    expect(maxW * 2).toBeCloseTo(TYPE_VIIC_DIMENSIONS.beamM, 1);
    expect(maxWY).toBeGreaterThan(-1.6);
    expect(maxWY).toBeLessThan(-0.4);
    // The tank curls back onto the round pressure hull: a seam below it, not a slab side.
    expect(hullHalfWidth(0, -2.6)).toBeLessThan(maxW - 0.7);
    // Plan view: gradual taper (no step) from amidships to the tank ends.
    let prev = hullHalfWidth(0, SADDLE_TANK.centreY);
    for (let z = 0.5; z <= SADDLE_TANK.foreZ + 1; z += 0.5) {
      const w = hullHalfWidth(z, SADDLE_TANK.centreY);
      expect(prev - w).toBeLessThan(0.16);
      prev = w;
    }
    expect(hullHalfWidth(-11, SADDLE_TANK.centreY)).toBeGreaterThan(2.55);
    expect(hullHalfWidth(-20.8, -2)).toBeLessThan(1.85);
  });

  it('places the deck gun about 3 m ahead of the bridge and matches the artillery config', () => {
    expect(DECK_GUN_Z - TOWER.topFrontZ).toBeGreaterThan(2.4);
    expect(DECK_GUN_Z - TOWER.topFrontZ).toBeLessThan(3.6);
    const pivot = DECK_GUN_TRAVERSE_PIVOT();
    expect(DEFAULT_DECK_GUN_CONFIG.localZ).toBeCloseTo(pivot.z, 2);
    expect(DEFAULT_DECK_GUN_CONFIG.localY).toBeCloseTo(pivot.y, 1);
    // Round 2 cm platform behind the bridge, its aft edge on the fairing end.
    expect(TOWER.platformCentreZ - TOWER.platformRadius).toBeCloseTo(TOWER.baseAftZ, 0);
  });
});
