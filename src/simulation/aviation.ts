import {
  clamp,
  DEG_TO_RAD,
  moveToward,
  normalizeHeadingDeg,
  RAD_TO_DEG,
  shortestHeadingDeltaDeg,
} from './math.ts';
import { computeSubmarineVisualProfile } from './navalDetection.ts';
import type { Vec2 } from './types.ts';
import { AIR, AIRFRAMES, REGION_AIR, type AirMission, type Model } from './aviationConfig.ts';
import type { Airspace, AirWorld, Flight, Phase, AirContact, Fix } from './aviationTypes.ts';
import { airSignal, range, visibility, weather } from './aviationSensors.ts';
import { estimate, recon, relay } from './aviationRadio.ts';
import { TARGET_SUBMARINE_ENTITY_ID } from './targetingSystem.ts';

function random(seed: number) {
  return (Math.imul(seed, 1664525) + 1013904223) >>> 0;
}
const unit = (seed: number) => seed / 4294967296;
const bearing = (a: Vec2, b: Vec2) => Math.atan2(b.x - a.x, b.z - a.z) * RAD_TO_DEG;
const offset = (p: Vec2, a: number, d: number) => ({
  x: p.x + d * Math.sin(a),
  z: p.z + d * Math.cos(a),
});

export function createFlight(
  id: number,
  model: Model,
  position: Vec2,
  headingDeg: number,
  centre: Vec2,
): Flight {
  const spec = AIRFRAMES[model];
  return {
    id,
    model,
    ...position,
    headingDeg,
    centre,
    leg: 0,
    phase: 'PATROL',
    sinceS: 0,
    altitudeM: spec.altitude,
    speedMps: spec.speed,
    bankDeg: 0,
    climb: 0,
    fuelS: spec.fuel,
    ammo: spec.ammo,
    pendingDrops: 0,
    nextDropS: 0,
    health: 1,
    enginesOut: 0,
    nextScanS: 0,
    lastScanS: 0,
    confidence: 0,
    fix: null,
    quarry: TARGET_SUBMARINE_ENTITY_ID,
    uncertaintyM: 0,
    nextRadioS: 0,
    clearRunS: 0,
    spotted: false,
    alarm: false,
  };
}
export function createAirspace(m: AirMission, seed: number): Airspace {
  const flights = m.initialFlights ?? [];
  return {
    flights,
    contacts: [],
    intel: [],
    report: null,
    notices: [],
    drops: [],
    crashes: [],
    seed: random(seed),
    nextId: 1 + Math.max(0, ...flights.map((p) => p.id)),
    nextSpawnS: m.firstS * (1 + unit(random(seed))),
  };
}

function schedule(s: Airspace, w: AirWorld, t: number) {
  const m = w.mission,
    region = REGION_AIR[m.region];
  const seed = random(s.seed),
    r = unit(seed);
  const threat = m.convoy ? 1 + clamp(t / AIR.threatRiseS, 0, 1) + visibility(w) : 1;
  const rate = region.rate * threat * weather(w).visibilityMultiplier;
  const scout = m.convoy && s.nextId === 1 && m.year >= AIRFRAMES.condor.year;
  const interval = scout ? m.firstS * 3 : (m.intervalS * (0.6 + r)) / rate;
  const nextSpawnS = t + interval;
  const models = region.types.filter((k) => AIRFRAMES[k].year <= m.year);
  const model = scout ? 'condor' : models[Math.floor(unit(random(seed)) * models.length)];
  if (
    !model ||
    s.flights.length >= m.maxFlights ||
    (!scout && unit(random(random(seed))) > weather(w).visibilityMultiplier)
  )
    return { seed, nextSpawnS };
  // Convoy protection tracks friendly shipping. The scout flies a planned line from its briefing.
  const boat = w.submarine.positionM;
  const group = w.groups[0];
  const anchor = group && !scout ? group.referenceM : scout ? (m.scoutDatum ?? boat) : boat;
  const centre = offset(
    anchor,
    r * 2 * Math.PI,
    (unit(random(random(seed))) - 0.5) * 2 * AIR.patrolOffsetM,
  );
  const pos = offset(centre, unit(random(seed)) * 2 * Math.PI, AIR.spawnM);
  if (Math.hypot(pos.x - boat.x, pos.z - boat.z) < AIR.spawnM - AIR.patrolOffsetM) {
    pos.x = 2 * centre.x - pos.x;
    pos.z = 2 * centre.z - pos.z;
  }
  return {
    seed,
    nextSpawnS,
    flight: createFlight(s.nextId, model, pos, bearing(pos, centre), centre),
  };
}

export function hitAircraft(p: Flight, power: number): Flight {
  const health = Math.max(0, p.health - AIR.damage * Math.max(0, power));
  const engines = AIRFRAMES[p.model].engines;
  const enginesOut =
    health === 0 ? engines : Math.min(engines, Math.floor((1 - health) / AIR.engineLoss));
  return { ...p, health, enginesOut, phase: 'RETURN_TO_BASE' };
}

function fly(p: Flight, goal: Vec2, dt: number): Flight {
  const spec = AIRFRAMES[p.model],
    crash = p.health <= 0;
  const attacking = p.phase === 'ATTACK';
  const error = shortestHeadingDeltaDeg(p.headingDeg, bearing(p, goal));
  const requested = crash
    ? AIR.crashBank
    : clamp(error * AIR.turnGain, -AIR.maxBankDeg, AIR.maxBankDeg);
  const bankDeg = moveToward(p.bankDeg, requested, AIR.rollRate * dt);
  const speedMps = moveToward(
    p.speedMps,
    spec.speed *
      (attacking ? AIR.attackBoost : 1) *
      (1 - (AIR.enginePenalty * p.enginesOut) / spec.engines),
    AIR.acceleration * dt,
  );
  const headingDeg = normalizeHeadingDeg(
    p.headingDeg + (9.81 * Math.tan(bankDeg * DEG_TO_RAD) * RAD_TO_DEG * dt) / speedMps,
  );
  const height = attacking
    ? AIR.attackHeight
    : p.phase === 'PATROL' || p.phase === 'RETURN_TO_BASE'
      ? spec.altitude
      : spec.altitude * AIR.searchHeightFactor;
  const climb = moveToward(
    p.climb,
    crash
      ? -AIR.crashDescent
      : clamp((height - p.altitudeM) * AIR.climbGain, -AIR.climbMps, AIR.climbMps),
    dt * (crash ? 9.81 : AIR.verticalAcceleration),
  );
  return {
    ...p,
    ...offset(p, headingDeg * DEG_TO_RAD, speedMps * dt),
    speedMps,
    headingDeg,
    bankDeg,
    climb,
    altitudeM: p.altitudeM + climb * dt,
    fuelS: p.fuelS - dt,
  };
}

function transition(p: Flight, phase: Phase, t: number): Flight {
  return p.phase === phase ? p : { ...p, phase, sinceS: t };
}

function observe(p: Flight, w: AirWorld, t: number, dt: number): Flight {
  let quarry = TARGET_SUBMARINE_ENTITY_ID;
  let boat = w.submarine;
  let signal = 0;
  if (t >= p.clearRunS) {
    const committed = p.phase === 'ATTACK' || p.phase === 'CONTACT_CONFIRMED';
    if (!committed || p.quarry === quarry) signal = airSignal(p, w);
    for (const ally of w.allies ?? []) {
      if (committed && p.quarry !== ally.id) continue;
      const smoke = ally.submarine.damage?.smokeIntensity ?? 0;
      const seen = airSignal(p, w, ally.submarine, smoke);
      if (seen <= signal) continue;
      signal = seen;
      quarry = ally.id;
      boat = ally.submarine;
    }
  }
  const elapsed = p.lastScanS ? t - p.lastScanS : dt;
  const confidence = clamp(
    p.confidence + elapsed * (signal > 0 ? AIR.gain * signal : -AIR.decay),
    0,
    1,
  );
  const fix =
    signal > 0
      ? estimate(
          boat.positionM,
          t,
          AIR.aimErrorM + (1 - confidence) * AIR.observationErrorM,
          p.id + t / AIR.searchLegS,
        )
      : p.fix;
  let next = { ...p, confidence, fix, ...(signal > 0 ? { quarry } : {}) };
  if (!signal && p.phase !== 'ATTACK') {
    if (p.phase !== 'PATROL' && p.phase !== 'SEARCH') next = transition(next, 'SEARCH', t);
  } else if (p.phase === 'CONTACT_CONFIRMED' && t - p.sinceS >= AIR.commitS)
    next = transition(next, 'ATTACK', t);
  else if ((p.phase === 'PATROL' || p.phase === 'SEARCH') && confidence >= AIR.investigate)
    next = transition(next, 'INVESTIGATE', t);
  else if (p.phase === 'INVESTIGATE' && confidence >= AIR.confirm)
    next = transition(next, 'CONTACT_CONFIRMED', t);
  return next;
}

function guide(p: Flight, w: AirWorld, t: number, drops: Flight[]): Flight {
  if (p.pendingDrops && p.phase !== 'RETURN_TO_BASE' && t >= p.nextDropS) {
    drops.push(p);
    p = {
      ...p,
      ammo: p.ammo - 1,
      pendingDrops: p.pendingDrops - 1,
      nextDropS: t + AIR.spreadM / p.speedMps,
    };
  }
  if (p.fuelS <= 0 || (!p.ammo && p.model !== 'condor')) p = transition(p, 'RETURN_TO_BASE', t);
  if (p.phase === 'ATTACK' && p.fix) {
    const dx = p.fix.positionM.x - p.x,
      dz = p.fix.positionM.z - p.z;
    const h = p.headingDeg * DEG_TO_RAD;
    const along = dx * Math.sin(h) + dz * Math.cos(h);
    const across = Math.abs(dx * Math.cos(h) - dz * Math.sin(h));
    const fall = (p.climb + Math.sqrt(p.climb * p.climb + 2 * 9.81 * p.altitudeM)) / 9.81;
    const reach =
      p.speedMps * fall +
      AIR.releaseMarginM +
      AIR.spreadM * (Math.min(AIR.chargesPerPass, p.ammo) - 1) * 0.5;
    if (t - p.fix.timeS > AIR.blindRunS || along <= reach) {
      if (
        t - p.fix.timeS <= AIR.blindRunS &&
        along > reach - AIR.missLimitM &&
        across < AIR.missLimitM
      ) {
        drops.push(p);
        p = {
          ...p,
          ammo: p.ammo - 1,
          pendingDrops: Math.min(AIR.chargesPerPass, p.ammo) - 1,
          nextDropS: t + AIR.spreadM / p.speedMps,
        };
      }
      p = transition({ ...p, confidence: 0, clearRunS: t + AIR.egressS }, 'SEARCH', t);
    }
  }
  if (p.phase === 'SEARCH' && t - p.sinceS > AIR.searchS)
    p = transition({ ...p, fix: null, confidence: 0 }, 'PATROL', t);
  const uncertaintyM = p.fix ? p.fix.errorM + (t - p.fix.timeS) * AIR.driftMps : 0;
  const centre =
    w.mission.convoy && p.model !== 'condor' ? (w.groups[0]?.referenceM ?? p.centre) : p.centre;
  return { ...p, centre, uncertaintyM };
}

function navigate(p: Flight, t: number, dt: number) {
  if (p.phase === 'RETURN_TO_BASE' || t < p.clearRunS)
    return fly(p, offset(p, p.headingDeg * DEG_TO_RAD, AIR.spawnM), dt);
  if (p.phase === 'SEARCH' && p.fix) {
    const angle = (Math.floor((t - p.sinceS) / AIR.searchLegS) * Math.PI) / 2 + p.id;
    return fly(p, offset(p.fix.positionM, angle, AIR.searchRadiusM + p.uncertaintyM), dt);
  }
  if (p.fix && p.phase !== 'PATROL') return fly(p, p.fix.positionM, dt);
  const waypoint = (leg: number) =>
    leg === 0 ? p.centre : offset(p.centre, p.id + (leg * Math.PI) / 2, AIR.legM);
  const leg = range(p, waypoint(p.leg)) < AIR.waypointM ? p.leg + 1 : p.leg;
  return fly({ ...p, leg }, waypoint(leg), dt);
}

export function stepAviation(s: Airspace, w: AirWorld, t: number, dt: number): Airspace {
  const due = t >= s.nextSpawnS ? schedule(s, w, t) : null;
  if (
    !due &&
    !s.flights.length &&
    !s.contacts.length &&
    !s.report &&
    !s.drops.length &&
    !s.notices.length &&
    !s.intel.length &&
    !s.crashes.length
  )
    return s;
  const flights: Flight[] = [],
    drops: Flight[] = [],
    crashes = s.crashes.filter((c) => t - c.timeS < AIR.crashRetentionS);
  const intel: { shipId: string; fix: Fix }[] = [],
    notices: Airspace['notices'][number][] = [];
  const contacts: AirContact[] = s.contacts.filter((c) => t - c.timeS < AIR.contactExpiryS);
  let report = s.report && t - s.report.timeS < AIR.reportExpiryS ? s.report : null;
  for (let p of due?.flight ? [...s.flights, due.flight] : s.flights) {
    const distance = range(p, w.submarine.positionM);
    const scout = p.model === 'condor';
    if (t >= p.nextScanS) {
      let transmitted = false;
      if (p.phase !== 'RETURN_TO_BASE') {
        if (scout && t >= p.nextRadioS) {
          const message = recon(p, w, t);
          if (message) {
            report = message;
            transmitted = true;
            notices.push('recon');
            p = { ...p, nextRadioS: t + AIR.reportIntervalS };
          }
        } else if (!scout) {
          p = observe(p, w, t, dt);
          if (p.fix?.timeS === t && p.confidence >= AIR.confirm && t >= p.nextRadioS) {
            relay(p, w, t, intel);
            p = { ...p, nextRadioS: t + AIR.radioIntervalS };
          }
        }
      }
      const visible =
        distance < AIR.lookoutM * visibility(w) &&
        computeSubmarineVisualProfile(w.submarine).exposedPart !== 'none';
      if (visible || transmitted) {
        const i = contacts.findIndex((c) => c.id === p.id);
        const fix = estimate(p, t, transmitted ? AIR.radioErrorM : AIR.observationErrorM, p.id);
        contacts[i < 0 ? contacts.length : i] = {
          ...fix,
          id: p.id,
          model: p.model,
          headingDeg: p.headingDeg,
        };
        if (visible && !p.spotted) notices.push(scout ? 'spotted' : 'enemy');
      }
      const alarm =
        visible &&
        !scout &&
        p.phase === 'ATTACK' &&
        p.quarry === TARGET_SUBMARINE_ENTITY_ID &&
        distance < AIR.alarmM;
      if (alarm && !p.alarm) notices.push('dive');
      const interval =
        distance > AIR.lookoutM && p.phase === 'PATROL' && !scout ? AIR.farScanS : AIR.scanS;
      p = {
        ...p,
        alarm,
        spotted: visible,
        lastScanS: t,
        nextScanS: t + (p.phase === 'RETURN_TO_BASE' ? AIR.departingScanS : interval),
      };
    }
    const next = navigate(guide(p, w, t, drops), t, dt);
    if (next.altitudeM <= 0) crashes.push({ x: next.x, z: next.z, timeS: t });
    else if (next.phase !== 'RETURN_TO_BASE' || distance < AIR.retireM) flights.push(next);
  }
  return {
    flights,
    drops,
    crashes,
    intel,
    notices,
    contacts,
    report,
    nextId: s.nextId + (due?.flight ? 1 : 0),
    seed: due?.seed ?? s.seed,
    nextSpawnS: due?.nextSpawnS ?? s.nextSpawnS,
  };
}
