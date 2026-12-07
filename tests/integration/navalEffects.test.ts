// @vitest-environment happy-dom
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameApp } from '../../src/app/gameApp.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { getLightingConfig } from '../../src/rendering/lighting.ts';
import { NavalEffects } from '../../src/rendering/naval/navalEffects.ts';
import type { SinkingPhase } from '../../src/rendering/naval/sinkingController.ts';
import { Ocean } from '../../src/rendering/ocean.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';
import { NavalFleetRenderer } from '../../src/rendering/ships/fleetRenderer.ts';
import { applyShipHit, createMerchantShip } from '../../src/simulation/ships.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const FRAME_MS = 1000 / 60;
// spray, mist, smoke, oil smoke, fire, bubbles, debris + funnel exhaust haze.
const NAVAL_SYSTEMS = 8;

function key(type: 'keydown' | 'keyup', code: string): void {
  document.body.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

function tap(code: string, scheduler: FakeScheduler): void {
  key('keydown', code);
  scheduler.frames(3, FRAME_MS);
  key('keyup', code);
  scheduler.frames(1, FRAME_MS);
}

const button = (name: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`[data-sandbox="${name}"]`)!;

describe('naval explosions and sinking (NullEngine, dev sandbox)', () => {
  let engine: NullEngine;
  let scheduler: FakeScheduler;
  let app: GameApp | null;

  beforeEach(async () => {
    engine = new NullEngine();
    scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      focusTarget: document.querySelector('canvas')!,
      scheduler,
      attachCameraControls: false,
      navalSandbox: true,
      onFatalError: (error) => {
        throw error;
      },
    });
    scheduler.frame(0);
    // The dev panel module is imported lazily.
    await vi.waitFor(() => {
      if (!document.querySelector('.naval-sandbox')) throw new Error('sandbox panel not loaded');
    });
  });

  afterEach(() => {
    app?.dispose();
    engine.dispose();
    document.body.innerHTML = '';
  });

  const navalSystems = (): number =>
    app!.session!.scene.particleSystems.filter((s) => s.name.startsWith('naval')).length;

  it('runs a layered explosion that camera switches neither reset nor duplicate', () => {
    const session = app!.session!;
    expect(navalSystems()).toBe(NAVAL_SYSTEMS);
    expect(session.scene.getMeshByName('navalWaterPlumes')).not.toBeNull();
    button('explode').click();
    scheduler.frames(30, FRAME_MS);
    expect(session.navalExplosions).toBe(1);

    tap('KeyC', scheduler); // Free Roam
    tap('KeyV', scheduler);
    tap('KeyC', scheduler); // back to the follow camera
    expect(session.navalExplosions).toBe(1);
    expect(navalSystems()).toBe(NAVAL_SYSTEMS);

    // Cosmetic only: gameplay damage is untouched.
    expect(session.snapshot.ships[0]!.damageState).toBe('intact');
    scheduler.frames(60 * 18, FRAME_MS);
    expect(session.navalExplosions).toBe(0);
  });

  it('opens a hull breach above the waterline that exposes the interior from the surface', () => {
    const session = app!.session!;
    const { scene } = session;
    const interiorShown = () =>
      scene.meshes.filter((m) => m.name.startsWith('merchantShip_interior_') && m.isEnabled());
    expect(interiorShown()).toHaveLength(0);
    button('highHit').click();
    scheduler.frames(10, FRAME_MS);
    expect(session.navalExplosions).toBe(1);
    expect(interiorShown().length).toBeGreaterThan(0);
    const torn = scene.meshes.find(
      (m) => /^merchantShip_(bow|midships|stern)_damage$/.test(m.name) && m.isEnabled(),
    )!;
    torn.computeWorldMatrix(true);
    torn.refreshBoundingInfo({});
    // Most of the opening sits above the sea surface (y = 0).
    expect(torn.getBoundingInfo().boundingBox.maximumWorld.y).toBeGreaterThan(2);
    button('reset').click();
    scheduler.frame(FRAME_MS);
    expect(interiorShown()).toHaveLength(0);
  });

  it('supports simultaneous salvo impacts, close-up camera inspection and individual VFX layer isolation', () => {
    const session = app!.session!;
    const { scene } = session;
    button('salvo').click();
    scheduler.frames(20, FRAME_MS);
    expect(session.navalExplosions).toBe(3);
    expect(navalSystems()).toBe(NAVAL_SYSTEMS);

    // Close-up camera viewpoint moves Free Roam close to the test vessel.
    button('closeup').click();
    scheduler.frame(FRAME_MS);
    const shipPos = scene.getMeshByName('merchantShip')!.position;
    expect(Vector3.Distance(scene.activeCamera!.position, shipPos)).toBeLessThan(90);

    // Layer isolation toggles suppress individual layers cleanly and Reset restores all layers.
    const plumeMesh = scene.getMeshByName('navalWaterPlumes') as Mesh;
    expect(plumeMesh.thinInstanceCount).toBeGreaterThan(3);
    const plumeCheck = document.querySelector<HTMLInputElement>('[data-sandbox-layer="plume"]')!;
    plumeCheck.checked = false;
    plumeCheck.dispatchEvent(new Event('change'));
    scheduler.frame(FRAME_MS);
    // Idle plume mesh stays at 1 zero-scale prewarm instance (0 active explosion shells).
    expect(plumeMesh.thinInstanceCount).toBe(1);

    button('reset').click();
    scheduler.frame(FRAME_MS);
    expect(plumeCheck.checked).toBe(true);
    expect(session.navalExplosions).toBe(0);
  });

  it('keeps multiple impact decals on their hull sections through listing and sinking', () => {
    const session = app!.session!;
    const { scene } = session;
    const ship = scene.getMeshByName('merchantShip')!;
    const ocean = scene.getMeshByName('ocean')!;
    button('explode').click();
    button('explode').click();
    button('above').click();
    scheduler.frame(FRAME_MS);
    expect(session.shipPhase('merchant-1')).toBe('AFLOAT');
    expect(scene.activeCamera!.position.y).toBeGreaterThan(1);

    // The two seeded sandbox hits land on opposite sides and distinct hull sections.
    const hitSections = [
      ['bow', 1],
      ['midships', -1],
    ] as const;
    const decals = hitSections.map(([part, side], index) => {
      const scorch = scene.getMeshByName(`merchant-1_breachScorch_${index}`)!;
      const breach = scene.getTransformNodeByName(`merchant-1_breach_${index}`)!;
      const section = scene.getTransformNodeByName(`merchantShip_${part}`)!;
      scorch.computeWorldMatrix(true);
      expect(Math.sign(breach.position.x)).toBe(side);
      const bounds = scorch.getBoundingInfo().boundingBox;
      expect(bounds.minimumWorld.y).toBeLessThan(-1);
      expect(bounds.maximumWorld.y).toBeGreaterThan(1);
      return {
        scorch,
        breach,
        section,
        localPosition: breach.position.clone(),
        localRotation: breach.rotation.clone(),
        afloatPosition: scorch.getAbsolutePosition().clone(),
      };
    });
    const expectDecalsAttached = (): void => {
      for (const { scorch, breach, section, localPosition, localRotation } of decals) {
        expect(scorch.isEnabled()).toBe(true);
        expect(scorch.parent).toBe(breach);
        expect(breach.parent).toBe(section);
        expect(breach.position.equals(localPosition)).toBe(true);
        expect(breach.rotation.equals(localRotation)).toBe(true);
        const expected = Vector3.TransformCoordinates(
          localPosition,
          section.computeWorldMatrix(true),
        );
        scorch.computeWorldMatrix(true);
        expect(Vector3.Distance(scorch.getAbsolutePosition(), expected)).toBeLessThan(0.0001);
      }
    };
    expectDecalsAttached();

    const afloatRoll = ship.rotation.z;
    button('damaged').click();
    scheduler.frames(180, FRAME_MS);
    expect(session.shipPhase('merchant-1')).toBe('DAMAGED');
    expect(Math.abs(ship.rotation.z - afloatRoll)).toBeGreaterThan(0.01);
    expectDecalsAttached();
    for (const { scorch, afloatPosition } of decals) {
      expect(Vector3.Distance(scorch.getAbsolutePosition(), afloatPosition)).toBeGreaterThan(0.1);
    }

    const time = document.querySelector<HTMLSelectElement>('[data-sandbox="time"]')!;
    const fast = document.createElement('option');
    fast.value = '50';
    time.append(fast);
    time.value = '50';
    time.dispatchEvent(new Event('change'));
    button('sink').click();

    const phases: SinkingPhase[] = [];
    let lastY = ship.position.y;
    let biggestDrop = 0;
    for (let i = 0; i < 60 * 12 && session.shipPhase('merchant-1') !== 'SUBMERGED'; i++) {
      scheduler.frame(FRAME_MS);
      const phase = session.shipPhase('merchant-1')!;
      if (phases.at(-1) !== phase) phases.push(phase);
      biggestDrop = Math.max(biggestDrop, lastY - ship.position.y);
      lastY = ship.position.y;
    }
    expect(phases).toEqual(['UNSTABLE', 'SINKING', 'SUBMERGED']);
    // Even at 50x the hull moves continuously (no teleport to the sea bed).
    expect(biggestDrop).toBeLessThan(3);
    scheduler.frames(60 * 4, FRAME_MS);
    expect(ship.isEnabled()).toBe(true);
    expect(ship.position.y).toBeLessThan(-20);
    expect(session.snapshot.ships[0]!.damageState).toBe('intact');
    expectDecalsAttached();
    for (const { scorch } of decals) {
      expect(scorch.getBoundingInfo().boundingBox.maximumWorld.y).toBeLessThan(-10);
    }
    button('below').click();
    scheduler.frame(FRAME_MS);
    expect(scene.activeCamera!.position.y).toBeLessThan(-10);
    expectDecalsAttached();
    // Structural breakup occurred: rigging snapped during sinking.
    const rigging = scene.getTransformNodeByName('merchantShip_rigging');
    expect(rigging?.isEnabled()).toBe(false);

    // Reset brings back a fresh vessel at the surface with intact rigging & reattached parts.
    button('reset').click();
    scheduler.frames(60 * 20, FRAME_MS);
    expect(session.shipPhase('merchant-1')).toBe('AFLOAT');
    expect(ship.position.y).toBeGreaterThan(-3);
    expect(rigging?.isEnabled()).toBe(true);
    for (const { scorch } of decals) {
      expect(scorch.isEnabled()).toBe(false);
      expect(scorch.renderingGroupId).toBe(ocean.renderingGroupId);
      expect(scorch.alphaIndex).toBeLessThan(ocean.alphaIndex);
    }
  });

  it('AC-05: restarting releases every naval particle system, texture, mesh and light', () => {
    button('explode').click();
    button('explode').click();
    button('sink').click();
    scheduler.frames(60 * 6, FRAME_MS);
    const oldScene = app!.session!.scene;
    const decals = [0, 1].map((index) =>
      oldScene.getMeshByName(`merchant-1_breachScorch_${index}`)!,
    );
    expect(decals.every((scorch) => scorch.isEnabled())).toBe(true);
    app!.restart();
    scheduler.frame(FRAME_MS);
    expect(oldScene.particleSystems).toHaveLength(0);
    expect(oldScene.textures.some((t) => t.name.startsWith('naval'))).toBe(false);
    expect(oldScene.getMeshByName('navalWaterPlumes')).toBeNull();
    expect(oldScene.getMeshByName('merchantDebrisWood')).toBeNull();
    expect(oldScene.getLightByName('navalFlash')).toBeNull();
    expect(decals.every((scorch) => scorch.isDisposed())).toBe(true);
    expect(oldScene.getTransformNodeByName('merchant-1_breach_0')).toBeNull();
    expect(oldScene.getTransformNodeByName('merchant-1_breach_1')).toBeNull();
    expect(oldScene.getMaterialByName('merchantScorchMat')).toBeNull();
    expect(oldScene.textures.some((t) => t.name === 'merchantScorchTex')).toBe(false);
    expect(engine.scenes).toHaveLength(1);
    expect(navalSystems()).toBe(NAVAL_SYSTEMS);
    expect(app!.session!.navalExplosions).toBe(0);
    expect(document.querySelectorAll('.naval-sandbox').length).toBeLessThanOrEqual(1);
  });
});

it('disposes a removed ship’s decals and retains the shared resources for the remaining fleet', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const quality = getQualityProfile('low');
  const lighting = getLightingConfig('day');
  const ocean = new Ocean(scene, quality, lighting);
  const naval = new NavalEffects(scene, ocean, quality, lighting);
  const fleet = new NavalFleetRenderer(scene, quality, lighting, true, naval, ocean);
  const removed = createMerchantShip({ id: 'removed', positionM: { x: 260, z: 0 }, headingDeg: 0 });
  const retained = createMerchantShip({
    id: 'retained',
    positionM: { x: 260, z: 150 },
    headingDeg: 0,
  });

  try {
    fleet.update([removed, retained], 0, 0);
    const impacts = [
      { ship: removed, localX: 8, localZ: 25 },
      { ship: removed, localX: -8, localZ: -25 },
      { ship: retained, localX: 8, localZ: 0 },
    ];
    for (const [index, { ship, localX, localZ }] of impacts.entries()) {
      fleet.notifyImpact({
        id: index + 1,
        timeS: 0,
        torpedoId: index + 1,
        targetId: ship.id,
        positionM: { x: ship.positionM.x + localX, z: ship.positionM.z + localZ },
        depthM: 3.2,
        localX,
        localZ,
      });
    }

    const removedShip = scene.getMeshByName('merchantShip')!;
    const removedMarks = [0, 1].map((index) => ({
      root: scene.getTransformNodeByName(`${removed.id}_breach_${index}`)!,
      scorch: scene.getMeshByName(`${removed.id}_breachScorch_${index}`)!,
    }));
    const remainingScorch = scene.getMeshByName(`${retained.id}_breachScorch_0`)!;
    const material = scene.getMaterialByName('merchantScorchMat');
    const texture = scene.textures.find((candidate) => candidate.name === 'merchantScorchTex');
    expect(texture).toBeDefined();
    expect(material).not.toBeNull();
    expect(remainingScorch.material).toBe(material);
    for (const { scorch } of removedMarks) {
      expect(scorch.isEnabled()).toBe(true);
      expect(scorch.material).toBe(material);
    }

    fleet.update([retained], 1 / 60, 1 / 60);
    expect(fleet.count).toBe(1);
    expect(removedShip.isDisposed()).toBe(true);
    for (const { root, scorch } of removedMarks) {
      expect(root.isDisposed()).toBe(true);
      expect(scorch.isDisposed()).toBe(true);
    }
    expect(remainingScorch.isEnabled()).toBe(true);
    expect(remainingScorch.material).toBe(material);
    expect(scene.materials).toContain(material);
    expect(scene.textures).toContain(texture);

    fleet.dispose();
    expect(remainingScorch.isDisposed()).toBe(true);
    expect(scene.materials).not.toContain(material);
    expect(scene.textures).not.toContain(texture);
  } finally {
    fleet.dispose();
    naval.dispose();
    scene.dispose();
    engine.dispose();
  }
});

describe('gameplay foundering drives the sinking (NullEngine)', () => {
  it('a mortally hit ship founders in gameplay and goes under on screen at the same time', () => {
    const founderS = 24;
    const mortal = applyShipHit(
      applyShipHit(
        createMerchantShip({ id: 'merchant-1', positionM: { x: 260, z: 0 }, maxHits: 2, founderS }),
        4,
      ),
      4,
    );
    const engine = new NullEngine();
    const scheduler = new FakeScheduler();
    document.body.innerHTML = '<canvas id="scene" tabindex="0"></canvas><div id="ui"></div>';
    const app = new GameApp({
      engine,
      uiRoot: document.getElementById('ui')!,
      scheduler,
      attachCameraControls: false,
      scenario: { ...TRAINING_SCENARIO, initialShips: [mortal] },
      onFatalError: (error) => {
        throw error;
      },
    });
    try {
      scheduler.frame(0);
      const session = app.session!;
      let sunkAtS = -1;
      let submergedAtS = -1;
      for (let i = 0; i < 60 * (founderS + 40); i++) {
        scheduler.frame(FRAME_MS);
        const t = session.snapshot.timeS;
        if (sunkAtS < 0 && session.snapshot.ships[0]!.damageState === 'sunk') sunkAtS = t;
        if (submergedAtS < 0 && session.shipPhase('merchant-1') === 'SUBMERGED') submergedAtS = t;
      }
      expect(sunkAtS).toBeGreaterThan(5);
      // Physical hull submersion and gameplay sunk status stay locked together (no snapping).
      expect(submergedAtS).toBeGreaterThan(0);
      expect(Math.abs(submergedAtS - sunkAtS)).toBeLessThan(2);
      expect(session.scene.getMeshByName('merchantShip')!.isEnabled()).toBe(true);
    } finally {
      app.dispose();
      engine.dispose();
      document.body.innerHTML = '';
    }
  });
});
