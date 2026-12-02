import { describe, expect, it } from 'vitest';
import {
  applyMountDamage,
  canManArtilleryMount,
  computeMountMuzzleWorld,
  createArtilleryMount,
  DEFAULT_DECK_GUN_CONFIG,
  isMountObstructed,
  setMountAim,
  setMountManned,
  stepArtilleryMount,
  type MountOperationalEnv,
} from '../../src/simulation/artilleryMount.ts';
import { DEG_TO_RAD } from '../../src/simulation/math.ts';

const SURFACED: MountOperationalEnv = { isSurfaced: true, isDiving: false, keelDepthM: 4.74 };
const DIVING: MountOperationalEnv = { isSurfaced: false, isDiving: true, keelDepthM: 6.2 };
const SUBMERGED: MountOperationalEnv = { isSurfaced: false, isDiving: false, keelDepthM: 25 };
const DT = 1 / 30;

function deployToReady(startMount = createArtilleryMount(DEFAULT_DECK_GUN_CONFIG)) {
  let mount = setMountManned(startMount, true);
  let t = 0;
  for (let i = 0; i < 90 && mount.state !== 'READY' && mount.state !== 'DAMAGED'; i++) {
    t += DT;
    mount = stepArtilleryMount({
      mount,
      env: SURFACED,
      dtS: DT,
      timeS: t,
      fireRequested: false,
    }).mount;
  }
  return { mount, timeS: t };
}

describe('ArtilleryMount state machine and operational restrictions', () => {
  it('transitions cleanly through INACTIVE -> DEPLOYING -> READY -> FIRING -> RELOADING -> READY -> STOWING -> INACTIVE', () => {
    let mount = createArtilleryMount(DEFAULT_DECK_GUN_CONFIG);
    expect(mount.state).toBe('INACTIVE');
    expect(mount.ammoRemaining).toBe(DEFAULT_DECK_GUN_CONFIG.maxAmmo);

    // Man the gun: enters DEPLOYING, cannot fire yet.
    mount = setMountManned(mount, true);
    mount = setMountAim(mount, 45, 5);
    const dep = stepArtilleryMount({
      mount,
      env: SURFACED,
      dtS: DT,
      timeS: DT,
      fireRequested: true,
    });
    expect(dep.mount.state).toBe('DEPLOYING');
    expect(dep.deployStarted).toBe(true);
    expect(dep.fired).toBe(false);
    expect(dep.fireRejected).toBe(true);

    // Finish deploying and aim clear of bow obstruction.
    const ready = deployToReady(dep.mount);
    mount = ready.mount;
    let timeS = ready.timeS;
    expect(mount.state).toBe('READY');
    expect(mount.deployProgress).toBe(1);

    // Fire a round: consumes ammo, enters FIRING.
    timeS += DT;
    const shot = stepArtilleryMount({
      mount,
      env: SURFACED,
      dtS: DT,
      timeS,
      fireRequested: true,
    });
    expect(shot.fired).toBe(true);
    expect(shot.mount.state).toBe('FIRING');
    expect(shot.mount.ammoRemaining).toBe(DEFAULT_DECK_GUN_CONFIG.maxAmmo - 1);
    expect(shot.mount.shotsFired).toBe(1);
    mount = shot.mount;

    // Advance past FIRING into RELOADING; firing during reload is rejected.
    let sawReloadStart = false;
    for (let i = 0; i < 20 && mount.state !== 'RELOADING'; i++) {
      timeS += DT;
      const r = stepArtilleryMount({ mount, env: SURFACED, dtS: DT, timeS, fireRequested: false });
      mount = r.mount;
      if (r.reloadStarted) sawReloadStart = true;
    }
    expect(mount.state).toBe('RELOADING');
    expect(sawReloadStart).toBe(true);

    timeS += DT;
    const blockedReload = stepArtilleryMount({
      mount,
      env: SURFACED,
      dtS: DT,
      timeS,
      fireRequested: true,
    });
    expect(blockedReload.fired).toBe(false);
    expect(blockedReload.fireRejected).toBe(true);
    expect(blockedReload.mount.blockReason).toBe('reloading');
    mount = blockedReload.mount;

    // Complete reload -> returns to READY with reloadCompleted cue.
    let sawReloadComplete = false;
    for (let i = 0; i < 180 && mount.state === 'RELOADING'; i++) {
      timeS += DT;
      const r = stepArtilleryMount({ mount, env: SURFACED, dtS: DT, timeS, fireRequested: false });
      mount = r.mount;
      if (r.reloadCompleted) sawReloadComplete = true;
    }
    expect(mount.state).toBe('READY');
    expect(sawReloadComplete).toBe(true);
    expect(mount.reloadProgress).toBe(1);

    // Unman -> STOWING -> INACTIVE at centerline rest.
    mount = setMountManned(mount, false);
    timeS += DT;
    mount = stepArtilleryMount({
      mount,
      env: SURFACED,
      dtS: DT,
      timeS,
      fireRequested: false,
    }).mount;
    expect(mount.state).toBe('STOWING');
    for (let i = 0; i < 300 && mount.state !== 'INACTIVE'; i++) {
      timeS += DT;
      mount = stepArtilleryMount({
        mount,
        env: SURFACED,
        dtS: DT,
        timeS,
        fireRequested: false,
      }).mount;
    }
    expect(mount.state).toBe('INACTIVE');
    expect(mount.azimuthDeg).toBe(0);
    expect(mount.elevationDeg).toBe(0);
  });

  it('blocks firing when out of ammunition and when aiming into own structure', () => {
    const empty = createArtilleryMount(DEFAULT_DECK_GUN_CONFIG, { ammoRemaining: 0 });
    const readyEmpty = deployToReady(setMountAim(empty, 45, 4));
    const res = stepArtilleryMount({
      mount: readyEmpty.mount,
      env: SURFACED,
      dtS: DT,
      timeS: readyEmpty.timeS + DT,
      fireRequested: true,
    });
    expect(res.fired).toBe(false);
    expect(res.fireRejected).toBe(true);
    expect(res.mount.blockReason).toBe('outOfAmmo');

    // Structural self-obstruction checks: conning tower aft & bow deck depression dead ahead.
    expect(isMountObstructed(149, 10)).toBe(true);
    expect(isMountObstructed(-150, 20)).toBe(true);
    expect(isMountObstructed(0, -3)).toBe(true);
    expect(isMountObstructed(0, 1)).toBe(false);
    expect(isMountObstructed(90, -5)).toBe(false);

    // Attempting to fire while aimed into own tower aft is blocked in simulation.
    let m = setMountAim(createArtilleryMount(DEFAULT_DECK_GUN_CONFIG), 150, 5);
    const deployed = deployToReady(m);
    m = deployed.mount;
    let t = deployed.timeS;
    for (let i = 0; i < 240; i++) {
      t += DT;
      m = stepArtilleryMount({
        mount: m,
        env: SURFACED,
        dtS: DT,
        timeS: t,
        fireRequested: false,
      }).mount;
    }
    expect(m.obstructed).toBe(true);
    const blocked = stepArtilleryMount({
      mount: m,
      env: SURFACED,
      dtS: DT,
      timeS: t + DT,
      fireRequested: true,
    });
    expect(blocked.fired).toBe(false);
    expect(blocked.mount.blockReason).toBe('obstructed');
  });

  it('enforces surface-only restrictions and handles DAMAGED and DESTROYED states', () => {
    const ready = deployToReady(setMountAim(createArtilleryMount(DEFAULT_DECK_GUN_CONFIG), 40, 5));
    expect(canManArtilleryMount(ready.mount, SURFACED)).toBe(true);
    expect(canManArtilleryMount(ready.mount, DIVING)).toBe(false);
    expect(canManArtilleryMount(ready.mount, SUBMERGED)).toBe(false);

    // Ordering a dive immediately unmans, blocks firing, and transitions to STOWING -> UNAVAILABLE.
    const onDive = stepArtilleryMount({
      mount: ready.mount,
      env: DIVING,
      dtS: DT,
      timeS: ready.timeS + DT,
      fireRequested: true,
    });
    expect(onDive.fired).toBe(false);
    expect(onDive.mount.manned).toBe(false);
    expect(onDive.mount.state).toBe('STOWING');
    expect(onDive.mount.blockReason).toBe('diving');

    // Submerged settles in UNAVAILABLE.
    let subMount = onDive.mount;
    let t = ready.timeS + DT;
    for (let i = 0; i < 120; i++) {
      t += DT;
      subMount = stepArtilleryMount({
        mount: subMount,
        env: SUBMERGED,
        dtS: DT,
        timeS: t,
        fireRequested: true,
      }).mount;
    }
    expect(subMount.state).toBe('UNAVAILABLE');
    expect(subMount.blockReason).toBe('submerged');

    // DAMAGED slows reload but still allows firing; DESTROYED blocks all use permanently.
    const damaged = applyMountDamage(ready.mount, 0.55);
    expect(damaged.state).toBe('DAMAGED');
    const dmgShot = stepArtilleryMount({
      mount: damaged,
      env: SURFACED,
      dtS: DT,
      timeS: 10,
      fireRequested: true,
    });
    expect(dmgShot.fired).toBe(true);
    expect(dmgShot.mount.reloadDurationS).toBeGreaterThan(DEFAULT_DECK_GUN_CONFIG.reloadDurationS);

    const destroyed = applyMountDamage(damaged, 0.8);
    expect(destroyed.state).toBe('DESTROYED');
    expect(canManArtilleryMount(destroyed, SURFACED)).toBe(false);
    const deadShot = stepArtilleryMount({
      mount: destroyed,
      env: SURFACED,
      dtS: DT,
      timeS: 11,
      fireRequested: true,
    });
    expect(deadShot.fired).toBe(false);
    expect(deadShot.mount.blockReason).toBe('destroyed');
  });

  it('computes 3D world muzzle pose faithfully including hull heading, pitch, roll and wave heave', () => {
    // Boat heading due East (90 deg -> +X), pitched nose-down 5 deg, rolled starboard-up 4 deg, heave +0.4 m.
    const level = computeMountMuzzleWorld(
      { x: 0, y: 0, z: 0, headingRad: 90 * DEG_TO_RAD, pitchRad: 0, rollRad: 0 },
      0,
      0,
    );
    expect(level.direction.x).toBeCloseTo(1, 5);
    expect(level.direction.y).toBeCloseTo(0, 5);
    expect(level.position.x).toBeCloseTo(
      DEFAULT_DECK_GUN_CONFIG.localZ + DEFAULT_DECK_GUN_CONFIG.barrelLengthM,
      4,
    );

    const pitched = computeMountMuzzleWorld(
      {
        x: 10,
        y: 0.4,
        z: -5,
        headingRad: 90 * DEG_TO_RAD,
        pitchRad: 5 * DEG_TO_RAD,
        rollRad: 0,
      },
      0,
      0,
    );
    // Positive pitchRad tilts bow down, so dead-ahead bore dips below horizontal.
    expect(pitched.direction.y).toBeLessThan(-0.08);
    expect(pitched.worldElevationDeg).toBeCloseTo(-5, 2);

    // Rolled starboard-up +6 deg while trained 90 deg starboard raises the bore by +6 deg.
    const rolled = computeMountMuzzleWorld(
      {
        x: 0,
        y: 0,
        z: 0,
        headingRad: 0,
        pitchRad: 0,
        rollRad: 6 * DEG_TO_RAD,
      },
      90,
      0,
    );
    expect(rolled.direction.y).toBeGreaterThan(0.1);
    expect(rolled.worldElevationDeg).toBeCloseTo(6, 2);
  });
});
