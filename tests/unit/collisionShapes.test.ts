import { describe, expect, it } from 'vitest';
import {
  SHIP_COLLISION_PROFILES,
  TYPE_VIIC_COLLISION,
} from '../../src/simulation/collisionConfig.ts';
import { DEFAULT_NAVAL_COLLISION_CONFIG } from '../../src/simulation/collisionConfig.ts';
import {
  CollisionBody,
  resolveContact,
  type ContactResponse,
} from '../../src/simulation/collisionDynamics.ts';
import {
  HullShape,
  POSE_SIZE,
  collideHulls,
  compileHull,
  createHullContact,
} from '../../src/simulation/collisionShapes.ts';
import { FleetIndex } from '../../src/simulation/fleetIndex.ts';
import { TYPE_VIIC } from '../../src/simulation/typeVIIC.ts';
import { VESSEL_CLASS_REGISTRY } from '../../src/simulation/vesselClasses.ts';

const DEG = Math.PI / 180;

function pose(x: number, z: number, headingDeg: number, sinkM = 0, pitchDeg = 0, rollDeg = 0) {
  const p = new Float64Array(POSE_SIZE);
  p.set([x, z, headingDeg * DEG, sinkM, pitchDeg * DEG, rollDeg * DEG]);
  return p;
}

function placed(profile: typeof TYPE_VIIC_COLLISION, at: Float64Array): HullShape {
  const shape = new HullShape(compileHull(profile, null));
  shape.place(at);
  return shape;
}

const MERCHANT = SHIP_COLLISION_PROFILES.merchantCargo;
const contact = createHullContact();

describe('collision hulls', () => {
  it('match the registered dimensions of every class', () => {
    for (const cls of Object.values(VESSEL_CLASS_REGISTRY)) {
      const s = SHIP_COLLISION_PROFILES[cls.id].stations;
      expect(s[s.length - 1]!.z).toBeCloseTo(cls.hull.halfLengthM, 0);
      expect(-s[0]!.z).toBeCloseTo(cls.hull.halfLengthM, 0);
      expect(Math.max(...s.map((o) => Math.max(o.deckHalfM, o.waistHalfM)))).toBeCloseTo(
        cls.hull.halfBeamM,
        1,
      );
      expect(-Math.min(...s.map((o) => o.keelM))).toBeCloseTo(cls.hull.draughtM, 1);
    }
    const boat = TYPE_VIIC_COLLISION.stations;
    expect(-Math.min(...boat.map((o) => o.keelM))).toBeCloseTo(TYPE_VIIC.draughtM, 2);
    expect(2 * Math.max(...boat.map((o) => o.waistHalfM))).toBeCloseTo(TYPE_VIIC.beamOverallM, 0);
  });

  it('leave the space beside a tapered bow free, unlike a bounding box', () => {
    const ship = placed(MERCHANT, pose(0, 0, 0));
    // Alongside the stem: inside the 118 x 16.8 m box, but clear of the hull.
    expect(collideHulls(ship, placed(TYPE_VIIC_COLLISION, pose(6, 88, 0)), contact)).toBe(false);
    expect(collideHulls(ship, placed(TYPE_VIIC_COLLISION, pose(2, 88, 0)), contact)).toBe(true);
  });

  it('use real vertical clearance, not a fixed safe depth', () => {
    const ship = placed(MERCHANT, pose(0, 0, 90));
    const destroyer = placed(SHIP_COLLISION_PROFILES.gClassDestroyer, pose(0, 0, 90));
    const at = (keelDepthM: number) =>
      placed(TYPE_VIIC_COLLISION, pose(0, 0, 0, keelDepthM - TYPE_VIIC.draughtM));
    // Tower top is 9.6 m above the keel: the deeper freighter needs more depth than the destroyer.
    expect(collideHulls(ship, at(17.5), contact)).toBe(false);
    expect(collideHulls(ship, at(15.5), contact)).toBe(true);
    expect(contact.ny).toBeLessThan(-0.9);
    expect(collideHulls(destroyer, at(15.5), contact)).toBe(false);
    expect(collideHulls(destroyer, at(12), contact)).toBe(true);
  });

  it('follow trim and heel', () => {
    const ship = placed(MERCHANT, pose(0, 25, 90));
    // Level at 17 m the boat passes below; bow up, its stem reaches the keel.
    const level = placed(TYPE_VIIC_COLLISION, pose(0, 0, 0, 12.8));
    const rising = placed(TYPE_VIIC_COLLISION, pose(0, 0, 0, 12.8, -18));
    expect(collideHulls(ship, level, contact)).toBe(false);
    expect(collideHulls(ship, rising, contact)).toBe(true);
    // A heeled freighter reaches further down with its bilge.
    const bilge = placed(MERCHANT, pose(0, 0, 0, 0, 0, 25));
    let lowest = 0;
    for (let i = 1; i < bilge.bounds.length; i += 6) lowest = Math.min(lowest, bilge.bounds[i]!);
    expect(lowest).toBeLessThan(-8.5);
  });

  it('split with the hull girder and leave the gap open', () => {
    const cut = 13.5;
    const shape = new HullShape(compileHull(MERCHANT, cut));
    const p = pose(0, 0, 0);
    p[3 + 4] = -12; // stern half drifted aft
    p[3 + 6 + 4] = 12; // bow half drifted forward
    shape.place(p);
    const boat = placed(TYPE_VIIC_COLLISION, pose(0, cut, 90));
    expect(collideHulls(shape, boat, contact)).toBe(false);
    expect(collideHulls(placed(MERCHANT, pose(0, 0, 0)), boat, contact)).toBe(true);
  });
});

describe('contact response', () => {
  const cfg = DEFAULT_NAVAL_COLLISION_CONFIG.physics;
  const body = (profile: typeof TYPE_VIIC_COLLISION, at: Float64Array): CollisionBody => {
    const hull = compileHull(profile, null);
    const b = new CollisionBody(profile, hull);
    b.begin('x', profile, hull, profile.displacementT * 1000);
    b.to.set(at);
    b.placeAt(1);
    return b;
  };
  const out: ContactResponse = { closingMps: 0, slipMps: 0, energyJ: 0 };

  it('conserves momentum, never bounces and moves the light hull most', () => {
    const boat = body(TYPE_VIIC_COLLISION, pose(0, 0, 0));
    const ship = body(MERCHANT, pose(0, 40.5, 90));
    boat.vz = 5;
    expect(collideHulls(boat.shape, ship.shape, contact)).toBe(true);
    const mb = 1 / boat.invSurge;
    const ms = 1 / ship.invSway;
    resolveContact(boat, ship, contact, false, 1 / 30, cfg, out);
    expect(mb * boat.vz + ms * ship.vz).toBeCloseTo(mb * 5, -1);
    expect(boat.vz).toBeCloseTo(ship.vz, 2);
    expect(boat.vz).toBeGreaterThan(0);
    expect(5 - boat.vz).toBeGreaterThan(10 * ship.vz);
    expect(out.closingMps).toBeCloseTo(5, 3);
    expect(out.energyJ / 1e6).toBeCloseTo((0.5 * 25 * ((mb * ms) / (mb + ms))) / 1e6, 1);
  });

  it('turns a hull struck away from its centre', () => {
    const boat = body(TYPE_VIIC_COLLISION, pose(0, 0, 0));
    const ram = body(TYPE_VIIC_COLLISION, pose(-34.5, 20, 90));
    ram.vx = 3;
    expect(collideHulls(ram.shape, boat.shape, contact)).toBe(true);
    resolveContact(ram, boat, contact, false, 1 / 30, cfg, out);
    // Struck to port near the bow: pushed and swung to starboard.
    expect(boat.vx).toBeGreaterThan(0.2);
    expect(boat.yawRate).toBeGreaterThan(0.005);
  });
});

describe('fleet index', () => {
  it('finds the same pairs and neighbours as an exhaustive search', () => {
    const index = new FleetIndex();
    const n = 60;
    const x = Array.from({ length: n }, (_, i) => Math.sin(i * 12.9) * 900);
    const z = Array.from({ length: n }, (_, i) => Math.cos(i * 78.2) * 900);
    const r = Array.from({ length: n }, (_, i) => 30 + (i % 5) * 20);
    index.begin(n);
    for (let i = 0; i < n; i++) index.set(i, x[i]!, z[i]!, r[i]!);
    index.sort();
    const near = (i: number, j: number) =>
      Math.hypot(x[i]! - x[j]!, z[i]! - z[j]!) <= r[i]! + r[j]!;
    const expected: string[] = [];
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) if (near(i, j)) expected.push(`${i},${j}`);
    const pairs: number[] = [];
    const count = index.pairs(pairs);
    const got = Array.from({ length: count }, (_, k) => `${pairs[k * 2]},${pairs[k * 2 + 1]}`);
    expect(got.sort()).toEqual(expected.sort());
    const found: number[] = [];
    index.query(x[7]!, z[7]!, r[7]!, found);
    expect(found).toEqual(Array.from({ length: n }, (_, j) => j).filter((j) => near(7, j)));
  });
});
