import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { describe, expect, it } from 'vitest';
import { ActionState } from '../../src/core/input/actions.ts';
import { MISSIONS, createMissionScenario } from '../../src/gameplay/missions.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { CameraCollisionDebugViz } from '../../src/rendering/debug/cameraCollisionDebugViz.ts';
import { GameRenderer } from '../../src/rendering/gameRenderer.ts';
import { DEFAULT_FIXED_DT_S, DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { createGClassDestroyer, createMerchantShip } from '../../src/simulation/ships.ts';
import type { SimulationSnapshot } from '../../src/simulation/types.ts';

function createRenderer(engine: NullEngine): GameRenderer {
  return new GameRenderer(engine, {
    fixedDtS: DEFAULT_FIXED_DT_S,
    attachCameraControls: false,
    quality: 'medium',
    lighting: 'overcast',
  });
}

describe('Camera Collision System integration (sandbox & Happy Times)', () => {
  it('keeps external orbit/chase cameras outside the Type VIIC hull at close zoom both on surface and submerged', () => {
    const engine = new NullEngine();
    const renderer = createRenderer(engine);
    const sim = new Simulation(
      TRAINING_SCENARIO.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );
    const snap = sim.snapshot;
    renderer.render(snap, snap, 1, 1 / 60);

    const orbitCam = renderer.scene.activeCamera!;
    // Sweep 360 degrees around the submarine at minimum zoom (radius = 14 m, inside bow/stern length!).
    const arcCam = orbitCam as unknown as { alpha: number; beta: number; radius: number };
    const radius = renderer.cameraCollision.config.cameraRadiusM;

    for (const beta of [0.4, 1.25, 1.55, 1.85]) {
      for (let step = 0; step < 12; step++) {
        arcCam.alpha = (step / 12) * Math.PI * 2;
        arcCam.beta = beta;
        arcCam.radius = 14;
        renderer.render(snap, snap, 1, 1 / 60);
        const pos = renderer.listenerPose;
        expect(
          renderer.cameraCollision.isPointInsideAnyVessel(pos.x, pos.y, pos.z, radius - 0.02),
        ).toBe(false);
      }
    }

    // Chase mode behind the stern at close range also stays outside the stern.
    renderer.setCameraMode('chase');
    arcCam.radius = 14;
    for (let i = 0; i < 40; i++) {
      renderer.render(snap, snap, 1, 1 / 30);
      const pos = renderer.listenerPose;
      expect(
        renderer.cameraCollision.isPointInsideAnyVessel(pos.x, pos.y, pos.z, radius - 0.02),
      ).toBe(false);
    }

    // Submerge to 45 m depth and verify underwater orbit collision works identically (water is not a barrier!).
    const subSim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, depthM: 45, targetDepthM: 45 },
      DEFAULT_SUBMARINE_CONFIG,
      TRAINING_SCENARIO.initialShips,
    );
    const curr: SimulationSnapshot = subSim.snapshot;
    expect(curr.submarine.depthM).toBeGreaterThan(30);
    renderer.setCameraMode('orbit');
    arcCam.alpha = Math.PI / 2; // bow
    arcCam.beta = 1.57;
    arcCam.radius = 14;
    renderer.render(curr, curr, 1, 1 / 60);
    expect(renderer.cameraUnderwater).toBe(true);
    expect(
      renderer.cameraCollision.isPointInsideAnyVessel(
        renderer.listenerPose.x,
        renderer.listenerPose.y,
        renderer.listenerPose.z,
        radius - 0.02,
      ),
    ).toBe(false);

    renderer.dispose();
    engine.dispose();
  });

  it('prevents Free Roam from entering submarine, destroyer, merchant or tanker and lets it cross water freely', () => {
    const engine = new NullEngine();
    const renderer = createRenderer(engine);

    const ships = [
      {
        ...createMerchantShip({
          id: 'merch-1',
          name: 'SS Northwood',
          positionM: { x: 120, z: 0 },
          headingDeg: 0,
          speedMps: 0,
        }),
        variant: 'freighter' as const,
      },
      {
        ...createMerchantShip({
          id: 'tanker-1',
          name: 'SS Tanker',
          positionM: { x: 240, z: 0 },
          headingDeg: 90,
          speedMps: 0,
        }),
        variant: 'tanker' as const,
      },
      createGClassDestroyer({
        id: 'dest-1',
        name: 'HMS Griffin',
        positionM: { x: -120, z: 0 },
        headingDeg: 0,
        speedMps: 0,
      }),
    ];
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG, ships);
    const snap = sim.snapshot;
    renderer.render(snap, snap, 1, 1 / 60);

    const actions = new ActionState();
    const radius = renderer.cameraCollision.config.cameraRadiusM;

    // 1. Fly Free Roam with Shift boost straight into each vessel's hull & superstructure!
    const targets: Array<{ name: string; eye: Vector3; look: Vector3 }> = [
      { name: 'submarine', eye: new Vector3(14, 2.5, 2), look: new Vector3(0, 2.5, 2) },
      { name: 'merchant', eye: new Vector3(120 + 22, 5, 0), look: new Vector3(120, 5, 0) },
      { name: 'tanker', eye: new Vector3(240, 6, 22), look: new Vector3(240, 6, 0) },
      { name: 'destroyer', eye: new Vector3(-120 + 18, 6, 18), look: new Vector3(-120, 6, 18) },
    ];

    for (const t of targets) {
      renderer.inspectFrom(t.eye, t.look);
      actions.press('speedUp', 'test');
      actions.press('cameraBoost', 'test');
      for (let i = 0; i < 45; i++) {
        renderer.render(snap, snap, 1, 1 / 30, actions);
        const pos = renderer.listenerPose;
        expect(
          renderer.cameraCollision.isPointInsideAnyVessel(pos.x, pos.y, pos.z, radius - 0.02),
          `${t.name} penetrated on frame ${i}`,
        ).toBe(false);
      }
      actions.reset();
    }

    // 2. Water surface must NOT act as a barrier in Free Roam.
    renderer.inspectFrom(new Vector3(50, 6, 50), new Vector3(50, -10, 50));
    actions.press('depthUp', 'test'); // Q = descend in Free Roam
    for (let i = 0; i < 30; i++) {
      renderer.render(snap, snap, 1, 1 / 30, actions);
    }
    expect(renderer.listenerPose.y).toBeLessThan(-4);
    expect(renderer.cameraUnderwater).toBe(true);
    actions.reset();

    // 3. Camera switch / inspectFrom aimed directly inside a hull spawns at a valid safe position!
    renderer.inspectFrom(new Vector3(120, 2, 0), new Vector3(120, 2, 40));
    renderer.render(snap, snap, 1, 1 / 60);
    expect(
      renderer.cameraCollision.isPointInsideAnyVessel(
        renderer.listenerPose.x,
        renderer.listenerPose.y,
        renderer.listenerPose.z,
        radius - 0.02,
      ),
    ).toBe(false);

    renderer.dispose();
    engine.dispose();
  });

  it('keeps special station views (bridge, periscope, deckGun) anchored with policy none', () => {
    const engine = new NullEngine();
    const renderer = createRenderer(engine);
    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, DEFAULT_SUBMARINE_CONFIG);
    const snap = sim.snapshot;

    for (const mode of ['bridge', 'periscope', 'deckGun'] as const) {
      renderer.setCameraMode(mode);
      renderer.render(snap, snap, 1, 1 / 60);
      expect(renderer.cameraCollisionDiagnostics.policy).toBe('none');
      expect(renderer.cameraCollisionDiagnostics.collided).toBe(false);
    }

    renderer.dispose();
    engine.dispose();
  });

  it('tracks moving, sinking and fractured vessels under x8 time compression without trapping cameras', () => {
    const engine = new NullEngine();
    const renderer = createRenderer(engine);

    const destroyer = createGClassDestroyer({
      id: 'dest-sinking',
      name: 'HMS Griffin',
      positionM: { x: 0, z: -120 },
      headingDeg: 0,
      speedMps: 14,
    });
    const sim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, positionM: { x: 250, z: 0 } },
      DEFAULT_SUBMARINE_CONFIG,
      [destroyer],
    );

    let prev = sim.snapshot;
    let curr = prev;
    renderer.render(prev, curr, 1, 1 / 60, undefined, 8);

    // Park Free Roam stationary directly ahead of the fast-moving destroyer at x8 time compression!
    renderer.inspectFrom(new Vector3(0, 2, -20), new Vector3(0, 2, -120));
    const radius = renderer.cameraCollision.config.cameraRadiusM;

    for (let frame = 0; frame < 40; frame++) {
      prev = curr;
      // 8 fixed ticks per frame (x8 time compression)
      for (let t = 0; t < 8; t++) curr = sim.step(DEFAULT_FIXED_DT_S, []);
      renderer.render(prev, curr, 1, 1 / 30, undefined, 8);
      const pos = renderer.listenerPose;
      expect(
        renderer.cameraCollision.isPointInsideAnyVessel(pos.x, pos.y, pos.z, radius - 0.02),
      ).toBe(false);
    }

    // Trigger sinking preview on a merchant vessel and verify colliders stay synced through tilt/sink.
    const merchant = createMerchantShip({
      id: 'merch-sink',
      name: 'SS Northwood',
      positionM: { x: -160, z: 0 },
      headingDeg: 0,
      speedMps: 0,
    });
    const sinkSim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, positionM: { x: 250, z: 0 } },
      DEFAULT_SUBMARINE_CONFIG,
      [merchant],
    );
    const sSnap = sinkSim.snapshot;
    renderer.render(sSnap, sSnap, 1, 1 / 60);
    renderer.navalSandbox.setDamage('sunk');
    renderer.inspectFrom(new Vector3(-160 + 18, 4, 0), new Vector3(-160, 4, 0));
    const actions = new ActionState();
    actions.press('speedUp', 'test');
    for (let i = 0; i < 45; i++) {
      renderer.render(sSnap, sSnap, 1, 1 / 20, actions, 4);
      const pos = renderer.listenerPose;
      expect(
        renderer.cameraCollision.isPointInsideAnyVessel(pos.x, pos.y, pos.z, radius - 0.02),
      ).toBe(false);
    }

    // Verify collider resources are released when a vessel is removed from the fleet.
    const emptySim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, positionM: { x: 250, z: 0 } },
      DEFAULT_SUBMARINE_CONFIG,
      [],
    );
    renderer.render(emptySim.snapshot, emptySim.snapshot, 1, 1 / 60);
    expect(renderer.cameraCollision.groups.length).toBe(1);
    expect(renderer.cameraCollision.groups[0]?.id).toBe('submarine');

    renderer.dispose();
    engine.dispose();
  });

  it('tracks a fractured two-body destroyer split and keeps camera outside both tilting halves', () => {
    const engine = new NullEngine();
    const renderer = createRenderer(engine);

    const destroyer = createGClassDestroyer({
      id: 'dest-split',
      name: 'HMS Split',
      positionM: { x: 0, z: 0 },
      headingDeg: 0,
      speedMps: 0,
    });
    const sim = new Simulation(
      { ...TRAINING_SCENARIO.initialSubmarine, positionM: { x: 220, z: 0 } },
      DEFAULT_SUBMARINE_CONFIG,
      [destroyer],
    );

    // Trigger real structural hull break via repeated amidships hits (simulation two-body breakup!).
    const hit = {
      type: 'debugDamageVessel' as const,
      shipId: 'dest-split',
      localX: 5,
      localZ: 0,
    };
    let curr = sim.step(DEFAULT_FIXED_DT_S, [hit]);
    curr = sim.step(DEFAULT_FIXED_DT_S, [hit]);
    curr = sim.step(DEFAULT_FIXED_DT_S, [hit]);
    let prev = curr;
    for (let i = 0; i < 180 && !curr.ships[0]?.hullMotion?.fore; i++) {
      prev = curr;
      curr = sim.step(DEFAULT_FIXED_DT_S, []);
    }
    expect(curr.ships[0]?.hullMotion?.fore).toBeDefined();

    renderer.render(prev, curr, 1, 1 / 30);
    const destGroup = renderer.cameraCollision.groups.find((g) => g.id === 'dest-split');
    expect(destGroup).toBeDefined();
    // Both aft and fore split shapes should be active!
    const enabledShapes = destGroup!.shapes.filter((s) => s.enabled).length;
    expect(enabledShapes).toBeGreaterThan(10);

    // Attempt to fly Free Roam into both separated halves; camera must never penetrate either half.
    const actions = new ActionState();
    const radius = renderer.cameraCollision.config.cameraRadiusM;
    for (const targetZ of [-22, 22]) {
      renderer.inspectFrom(new Vector3(16, 1, targetZ), new Vector3(0, 1, targetZ));
      actions.press('speedUp', 'test');
      for (let i = 0; i < 30; i++) {
        prev = curr;
        curr = sim.step(DEFAULT_FIXED_DT_S, []);
        renderer.render(prev, curr, 1, 1 / 30, actions);
        const pos = renderer.listenerPose;
        expect(
          renderer.cameraCollision.isPointInsideAnyVessel(pos.x, pos.y, pos.z, radius - 0.02),
        ).toBe(false);
      }
      actions.reset();
    }

    renderer.dispose();
    engine.dispose();
  });

  it('works cleanly in the Happy Times convoy mission and supports dev debug visualization', () => {
    const engine = new NullEngine();
    const renderer = createRenderer(engine);
    const happyTimes = createMissionScenario(MISSIONS[0]!);
    const sim = new Simulation(
      happyTimes.initialSubmarine,
      DEFAULT_SUBMARINE_CONFIG,
      happyTimes.initialShips,
      {
        groups: happyTimes.initialGroups!,
        encounters: happyTimes.encounters!,
        perception: happyTimes.perception!,
      },
    );

    const viz = new CameraCollisionDebugViz(renderer.scene, true);
    renderer.setCameraCollisionDebugHook((solver) => viz.update(solver));

    let prev = sim.snapshot;
    let curr = sim.step(DEFAULT_FIXED_DT_S, []);
    renderer.render(prev, curr, 1, 1 / 60);

    // Every convoy vessel + player submarine is registered, and broadphase culls distant vessels!
    expect(renderer.cameraCollisionDiagnostics.activeVesselCount).toBe(curr.ships.length + 1);
    expect(renderer.cameraCollisionDiagnostics.testedVesselCount).toBeLessThan(
      renderer.cameraCollisionDiagnostics.activeVesselCount,
    );
    expect(viz.mesh).not.toBeNull();

    // Inspect right beside a Happy Times convoy ship and try to fly through it.
    const convoyShip = curr.ships[0]!;
    const actions = new ActionState();
    const radius = renderer.cameraCollision.config.cameraRadiusM;
    renderer.inspectFrom(
      new Vector3(convoyShip.positionM.x + 25, 4, convoyShip.positionM.z),
      new Vector3(convoyShip.positionM.x, 4, convoyShip.positionM.z),
    );
    actions.press('speedUp', 'test');
    for (let i = 0; i < 35; i++) {
      prev = curr;
      curr = sim.step(DEFAULT_FIXED_DT_S, []);
      renderer.render(prev, curr, 1, 1 / 30, actions, 2);
      const pos = renderer.listenerPose;
      expect(
        renderer.cameraCollision.isPointInsideAnyVessel(pos.x, pos.y, pos.z, radius - 0.02),
      ).toBe(false);
    }

    // Type VIIC interior access points are synced to live submarine world position.
    const subPos = curr.submarine.positionM;
    const ap = renderer.cameraCollision.findNearestAccessPoint(subPos.x, 5, subPos.z + 3, 6);
    expect(ap).not.toBeNull();
    expect(ap?.spec.id).toBe('uboat_conning_tower_hatch');

    viz.dispose();
    renderer.dispose();
    engine.dispose();
  });
});
