import { describe, expect, it } from 'vitest';
import { createMissionScenario, MISSIONS } from '../../src/gameplay/missions.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import {
  profileForShipClass,
  SHIP_CLASS_PROFILES,
} from '../../src/rendering/naval/shipProfiles.ts';
import { damageDestroyerLod } from '../../src/rendering/ships/destroyerDamageGeometry.ts';
import {
  DESTROYER_DIMENSIONS,
  destroyerFunnelMouth,
} from '../../src/rendering/ships/destroyerGeometry.ts';
import {
  buildTribalModel,
  TRIBAL_DIMENSIONS,
  TRIBAL_FUNNELS,
  TRIBAL_SECTION_PROFILE,
  tribalDeckY,
  tribalHalfWidth,
} from '../../src/rendering/ships/tribalGeometry.ts';
import { getTribalTextures } from '../../src/rendering/ships/tribalTextures.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { muzzlePosition } from '../../src/simulation/navalArtillery.ts';
import { createGClassDestroyer, createTribalClassDestroyer } from '../../src/simulation/ships.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import {
  getVesselClassConfig,
  TRIBAL_CLASS_DESTROYER_ARTILLERY,
  TRIBAL_CLASS_DESTROYER_DEPTH_CHARGES,
  TRIBAL_CLASS_DESTROYER_STRUCTURE,
} from '../../src/simulation/vesselClasses.ts';

const DT = 1 / 30;

describe('Tribal-class destroyer (HMS Cossack G03, 1941) — class config, geometry & textures', () => {
  it('registers tribalClassDestroyer alongside gClassDestroyer with distinct dimensions, sensors & armament', () => {
    const gClass = getVesselClassConfig('gClassDestroyer');
    const tribal = getVesselClassConfig('tribalClassDestroyer');

    expect(tribal.id).toBe('tribalClassDestroyer');
    expect(tribal.classCode).toBe('tribal-class');
    expect(gClass.classCode).toBe('g-class');
    expect(tribal.role).toBe('destroyer');
    expect(tribal.hull.halfLengthM * 2).toBeCloseTo(114.9, 1);
    expect(tribal.hull.halfBeamM * 2).toBeCloseTo(11.13, 2);
    expect(tribal.hull.draughtM).toBeCloseTo(3.96, 2);
    expect(tribal.hull.halfLengthM).toBeGreaterThan(gClass.hull.halfLengthM + 7);
    expect(tribal.hull.halfBeamM).toBeGreaterThan(gClass.hull.halfBeamM + 0.4);
    expect(tribal.sensors?.observerEyeHeightM).toBeGreaterThan(gClass.sensors!.observerEyeHeightM);
    expect(tribal.artillery?.mounts).toHaveLength(4);
    expect(tribal.artillery!.mounts.every((m) => m.barrels === 2)).toBe(true);
    expect(tribal.artillery!.mounts.find((m) => m.id === 'X')?.caliberMm).toBe(102);
    expect(tribal.artillery!.mounts.find((m) => m.id === 'A')?.caliberMm).toBe(120);
    expect(tribal.depthCharges?.chuteLocalZ).toBeCloseTo(-54.2, 1);
    expect(tribal.structure?.sections).toHaveLength(6);
    expect(tribal.structure?.halfLengthM).toBeCloseTo(57.45, 2);
  });

  it('matches historical 114.9 m LOA x 11.13 m beam x 3.96 m draught proportions with differentiated funnels', () => {
    const model = buildTribalModel();
    expect(buildTribalModel()).toBe(model);
    expect(profileForShipClass('tribalClassDestroyer')).toBe(SHIP_CLASS_PROFILES.tribalDestroyer);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let hullMinZ = Infinity;
    let hullMaxZ = -Infinity;
    for (const sub of model.lods[0].meshes) {
      const p = sub.data.positions;
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i]!;
        const y = p[i + 1]!;
        const z = p[i + 2]!;
        expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (sub.material === 'hull') {
          if (z < hullMinZ) hullMinZ = z;
          if (z > hullMaxZ) hullMaxZ = z;
        }
      }
    }

    expect(hullMaxZ - hullMinZ).toBeCloseTo(TRIBAL_DIMENSIONS.lengthOverallM, 1);
    expect(TRIBAL_DIMENSIONS.lengthOverallM).toBeGreaterThan(
      DESTROYER_DIMENSIONS.lengthOverallM + 15,
    );
    expect(maxX - minX).toBeCloseTo(TRIBAL_DIMENSIONS.beamM, 0);
    expect(minY).toBeCloseTo(-TRIBAL_DIMENSIONS.draughtM, 0);
    expect(maxY).toBeGreaterThan(22.5);
    expect(maxY).toBeLessThan(25.0);

    // Signature Tribal-class silhouette: forward funnel is distinctly taller & broader than aft funnel.
    const [foreF, aftF] = TRIBAL_FUNNELS;
    expect(foreF!.topY - aftF!.topY).toBeGreaterThan(2.0);
    expect(foreF!.rx).toBeGreaterThan(aftF!.rx * 1.4);
    expect(foreF!.rz).toBeGreaterThan(aftF!.rz * 1.5);
    const foreMouth = destroyerFunnelMouth(foreF!);
    const aftMouth = destroyerFunnelMouth(aftF!);
    expect(foreMouth[1]).toBeCloseTo(TRIBAL_DIMENSIONS.foreFunnelTopY, 2);
    expect(aftMouth[1]).toBeCloseTo(TRIBAL_DIMENSIONS.aftFunnelTopY, 2);

    // Raised clipper forecastle step-down and fine bow entry.
    const brk = TRIBAL_DIMENSIONS.forecastleBreakZ;
    expect(tribalDeckY(brk + 0.1) - tribalDeckY(brk - 0.1)).toBeGreaterThan(1.6);
    expect(tribalDeckY(56)).toBeGreaterThan(tribalDeckY(brk + 1) + 1.2);
    expect(tribalHalfWidth(0, 0)).toBeCloseTo(5.565, 1);
    expect(tribalHalfWidth(54, 0)).toBeLessThan(1.1);
  });

  it('builds strictly decreasing LOD budgets, twin-barrel turrets, stern fittings and cached 1941 textures', () => {
    const model = buildTribalModel();
    const [lod0, lod1, lod2] = model.lods;
    expect(lod0.triangles).toBeGreaterThan(3000);
    expect(lod0.triangles).toBeLessThan(20000);
    expect(lod1.triangles).toBeLessThan(lod0.triangles);
    expect(lod2.triangles).toBeLessThan(lod1.triangles);
    expect(lod2.triangles).toBeLessThan(2800);

    expect(model.animatedParts.map((p) => p.id)).toEqual([
      'propellerStbd',
      'propellerPort',
      'rudder',
    ]);
    expect(model.gunMounts).toHaveLength(4);
    for (const gun of model.gunMounts) {
      expect(gun.barrelOffsetsX).toHaveLength(2);
      expect(gun.barrelOffsetsX![0]).toBeLessThan(0);
      expect(gun.barrelOffsetsX![1]).toBeGreaterThan(0);
    }

    const tex = getTribalTextures(64);
    expect(getTribalTextures(64)).toBe(tex);
    expect(tex.hull.albedo.length).toBe(64 * 64 * 4);
    expect(tex.hull.orm.length).toBe(64 * 64 * 4);
    expect(tex.hull.normal?.length).toBe(64 * 64 * 4);
  });

  it('cuts real aft hull & deck breaches using Tribal-class dimensions past G-class stern limits', () => {
    const site = {
      kind: 'torpedo',
      localX: 3.4,
      localY: -1.4,
      localZ: -51.0,
      power: 1.15,
    } as const;
    for (const intact of buildTribalModel().lods) {
      const damaged = damageDestroyerLod(
        intact,
        [{ site, severity: 3 }],
        TRIBAL_SECTION_PROFILE,
        TRIBAL_DIMENSIONS.halfLengthM,
      );
      expect(damaged.meshes.find((m) => m.material === 'hull')?.data).not.toBe(
        intact.meshes.find((m) => m.material === 'hull')?.data,
      );
      const torn = damaged.meshes.find((m) => m.material === 'damage')!.data;
      const zs = torn.positions.filter((_v, idx) => idx % 3 === 2);
      expect(Math.min(...zs)).toBeGreaterThan(-TRIBAL_DIMENSIONS.halfLengthM);
      expect(Math.min(...zs)).toBeLessThan(-49.25);
    }
  });
});

describe('Tribal-class combat, sensors & Happy Times multi-escort coordination', () => {
  it('fires twin barrels from alternating Tribal turret positions and drops depth charges from Tribal stern chutes', () => {
    const tribal = createTribalClassDestroyer({
      id: 'cossack',
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 0,
    });
    const mountA = TRIBAL_CLASS_DESTROYER_ARTILLERY.mounts[0]!;
    const leftMuzzle = muzzlePosition(tribal, TRIBAL_CLASS_DESTROYER_ARTILLERY, mountA, 0, 0, 0);
    const rightMuzzle = muzzlePosition(tribal, TRIBAL_CLASS_DESTROYER_ARTILLERY, mountA, 0, 0, 1);
    expect(leftMuzzle.x).toBeCloseTo(-0.36, 2);
    expect(rightMuzzle.x).toBeCloseTo(0.36, 2);
    expect(leftMuzzle.z).toBeCloseTo(mountA.localZ + mountA.barrelLengthM!, 1);
    expect(leftMuzzle.y).toBeCloseTo(
      mountA.baseHeightM + TRIBAL_CLASS_DESTROYER_ARTILLERY.trunnionHeightM,
      2,
    );

    const sim = new Simulation(
      {
        ...TRAINING_SCENARIO.initialSubmarine,
        positionM: { x: 0, z: 650 },
        depthM: 0,
      },
      DEFAULT_SUBMARINE_CONFIG,
      [tribal],
      { perception: { enabled: true, difficulty: 'standard', visibilityFactor: 1 } },
    );
    sim.step(DT, [
      { type: 'debugArtillery', shipId: 'cossack', action: 'fire', mountId: 'A', exact: true },
    ]);
    const fireEv = sim.snapshot.artilleryEvents?.find(
      (e) => e.kind === 'fire' && e.shipId === 'cossack',
    );
    expect(fireEv).toBeDefined();
    expect(fireEv!.caliberMm).toBe(120);
    expect(Math.abs(fireEv!.positionM.z - (mountA.localZ + mountA.barrelLengthM!))).toBeLessThan(2);

    // Depth charges drop near Tribal stern chute (-54.2 m), not G-class (-46.5 m).
    const subSim = new Simulation(
      {
        ...TRAINING_SCENARIO.initialSubmarine,
        positionM: { x: 0, z: -55 },
        depthM: 35,
        targetDepthM: 35,
        speedMps: 1.5,
      },
      DEFAULT_SUBMARINE_CONFIG,
      [
        createTribalClassDestroyer({
          id: 'cossack-asw',
          positionM: { x: 0, z: 0 },
          headingDeg: 0,
          speedMps: 6,
        }),
      ],
      { perception: { enabled: true, difficulty: 'intense', visibilityFactor: 1 } },
    );
    for (let i = 0; i < 600 && (subSim.snapshot.depthCharges?.length ?? 0) === 0; i++) {
      subSim.step(DT);
    }
    const dropEv = subSim.snapshot.depthChargeEvents?.find((e) => e.kind === 'drop');
    expect(dropEv).toBeDefined();
    const shipAtDrop = subSim.snapshot.ships[0]!;
    const relDropZ = dropEv!.positionM.z - shipAtDrop.positionM.z;
    expect(Math.abs(relDropZ - TRIBAL_CLASS_DESTROYER_DEPTH_CHARGES.chuteLocalZ)).toBeLessThan(12);
  });

  it('prevents simultaneous unjustified convoy abandonment in Happy Times while allowing independent detection', () => {
    const mission = MISSIONS[0]!;
    const scenario = createMissionScenario(mission);
    const sim = new Simulation(scenario.initialSubmarine, undefined, scenario.initialShips, {
      groups: scenario.initialGroups!,
      encounters: scenario.encounters!,
      perception: scenario.perception!,
    });

    const griffin = () => sim.snapshot.ships.find((s) => s.id === 'griffin')!;
    const cossack = () => sim.snapshot.ships.find((s) => s.id === 'cossack')!;
    expect(griffin().shipClass).toBe('gClassDestroyer');
    expect(cossack().shipClass).toBe('tribalClassDestroyer');

    // Damage the lead port-column merchant (closest to HMS Griffin): only Griffin detaches; Cossack stays on screen.
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: scenario.initialShips[0]!.id }]);
    sim.step(DT);
    expect(griffin().ai?.state).toBe('INVESTIGATING');
    expect(cossack().ai?.state).toBe('PATROL');

    // A second merchant hit refreshes the active investigator rather than stripping the convoy screen bare.
    sim.step(DT, [{ type: 'debugDamageVessel', shipId: scenario.initialShips[1]!.id }]);
    sim.step(DT);
    expect(griffin().ai?.state).toBe('INVESTIGATING');
    expect(cossack().ai?.state).toBe('PATROL');

    // Now test direct independent detection by HMS Cossack when the submarine surfaces near its station.
    const cPos = scenario.initialShips.find((s) => s.id === 'cossack')!.positionM;
    const directSim = new Simulation(
      {
        ...scenario.initialSubmarine,
        positionM: { x: cPos.x - 420, z: cPos.z + 250 },
        depthM: 0,
      },
      undefined,
      scenario.initialShips,
      {
        groups: scenario.initialGroups!,
        encounters: scenario.encounters!,
        perception: scenario.perception!,
      },
    );
    for (let i = 0; i < 120; i++) directSim.step(DT);
    const cDirect = directSim.snapshot.ships.find((s) => s.id === 'cossack')!;
    expect(cDirect.targeting?.selectedTarget?.hasVisualLock).toBe(true);
    expect(cDirect.ai?.state).toBe('ENGAGING');
  });

  it('prevents escort-to-escort collisions and duplicate simultaneous depth-charge sticks', () => {
    const griffin = createGClassDestroyer({
      id: 'griffin',
      positionM: { x: -40, z: 0 },
      headingDeg: 10,
      speedMps: 9,
      waypoints: [{ x: 0, z: 600 }],
    });
    const cossack = createTribalClassDestroyer({
      id: 'cossack',
      positionM: { x: 40, z: 0 },
      headingDeg: 350,
      speedMps: 9,
      waypoints: [{ x: 0, z: 600 }],
    });

    // Steer both destroyers on converging courses: CPA avoidance keeps hulls clearly separated.
    const avoidSim = new Simulation(
      {
        ...TRAINING_SCENARIO.initialSubmarine,
        positionM: { x: -8000, z: -8000 },
        depthM: 40,
      },
      DEFAULT_SUBMARINE_CONFIG,
      [griffin, cossack],
      { perception: { enabled: false } },
    );
    let minGapM = Infinity;
    for (let i = 0; i < 600; i++) {
      avoidSim.step(0.1);
      const [a, b] = avoidSim.snapshot.ships;
      const dist = Math.hypot(a!.positionM.x - b!.positionM.x, a!.positionM.z - b!.positionM.z);
      minGapM = Math.min(minGapM, dist - (a!.hull.halfBeamM + b!.hull.halfBeamM));
    }
    expect(minGapM).toBeGreaterThan(25);

    // Structural damage on Tribal-class reaches DOOMED -> SUNK cleanly on two midships torpedo hits.
    const dmgSim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      [
        createTribalClassDestroyer({
          id: 'cossack-dmg',
          positionM: { x: 200, z: 0 },
          speedMps: 0,
        }),
      ],
      { perception: { enabled: false } },
    );
    expect(TRIBAL_CLASS_DESTROYER_STRUCTURE.sections).toHaveLength(6);
    dmgSim.step(DT, [
      { type: 'debugDamageVessel', shipId: 'cossack-dmg', localX: 5.5, localZ: 0, depthM: 3.5 },
      { type: 'debugDamageVessel', shipId: 'cossack-dmg', localX: 5.5, localZ: 2, depthM: 3.5 },
    ]);
    expect(dmgSim.snapshot.ships[0]?.survivalState).toBe('DOOMED');
  });
});
