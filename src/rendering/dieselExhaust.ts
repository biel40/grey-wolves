import { clamp } from '../simulation/math.ts';
import {
  maxRpm,
  shaftPowerFraction,
  type PropulsionConfig,
  type PropulsionMode,
} from '../simulation/propulsion.ts';
import { createRng } from './proceduralTextures.ts';

/**
 * Diesel exhaust emission model (pure, no Babylon): turns the simulated drive mode and shafts
 * into per-outlet smoke levels. Values are provisional and artistic. Particles live in
 * `dieselExhaustSystem.ts`; damage and fire smoke belong to `naval/navalEffects.ts`.
 */
export const DIESEL_EXHAUST_CONFIG = Object.freeze({
  /** Particle pool shared by every outlet (allocated once). */
  maxParticles: 360,
  /** Overall emission multiplier. */
  intensity: 1,
  /** Shaft rpm from which the diesels run and are heard (matches `SUBMARINE_AUDIO.runningRpm`). */
  runningRpm: 2,
  /** Puffs per second and outlet at idle load / full power, high quality. */
  rateIdle: 6,
  rateFull: 15,
  /**
   * Peak puff opacity at idle load / full power, and the cap that keeps smoke translucent
   * (the ragged puff texture averages well under half of it).
   */
  opacityIdle: 0.34,
  opacityFull: 0.6,
  opacityMax: 0.68,
  /** Soot at idle load / full power (0 = pale ash, 1 = dark grey), and what transients add. */
  sootIdle: 0.12,
  sootFull: 0.42,
  sootStart: 0.7,
  sootAcceleration: 0.35,
  /** Start-up: coughing dark puffs that settle over `startDurationS`. */
  startDurationS: 3.8,
  startRateMultiplier: 2.6,
  startOpacityMultiplier: 1.85,
  /** Largest lag between one engine catching and the other, seconds. */
  startMaxLagS: 0.55,
  /** Load increase: extra smoke while the ordered revolutions run ahead of the shafts. */
  accelerationRateMultiplier: 1.5,
  accelerationOpacityMultiplier: 1.6,
  /** Shortfall (share of maximum rpm) ignored / treated as a full-load demand. */
  accelerationDeadband: 0.04,
  accelerationFullShare: 0.3,
  accelerationAttackS: 0.7,
  accelerationReleaseS: 2.6,
  /** Smoothing of the engine load, seconds. */
  loadSmoothingS: 1.1,
  /** Irregular pulsation: share of the emission that comes in puffs, their decay and spacing. */
  pulseDepth: 0.3,
  startPulseDepth: 0.92,
  pulseDecayS: 0.24,
  pulseIntervalS: [0.22, 0.85] as readonly [number, number],
  startPulseIntervalS: [0.3, 0.75] as readonly [number, number],
  /** Puff diameter at the outlet and at the end of its life, metres. */
  sizeStartM: 0.38,
  sizeEndM: 3.3,
  /** Lifetime range, seconds. */
  lifeS: [2.6, 5.6] as readonly [number, number],
  /** Gas speed out of the outlet at idle load / full power, m/s. */
  exitSpeedIdleMps: 1.6,
  exitSpeedFullMps: 4.2,
  /** Rate at which a puff gives up its own way to the air, 1/s. */
  dragPerS: 1.5,
  /** Share of the sea-level wind that carries the smoke. */
  windInfluence: 0.75,
  /** Random eddies, m/s. */
  turbulenceMps: 0.5,
  /** Lift of the hot gas, m/s, and how long the heat lasts, seconds. */
  buoyancyMps: 0.75,
  coolingS: 1.8,
  /** Outlet height above the local sea where smoke starts / is unhindered, metres. */
  clearanceMinM: 0.04,
  clearanceFullM: 0.3,
  /** Distance LOD: full density inside `lodNearM`, `lodMinScale` beyond `lodFarM`. */
  lodNearM: 140,
  lodFarM: 1100,
  lodMinScale: 0.3,
  /** Puffs fade out this close to the camera, metres. */
  cameraFadeM: 5,
});

export type DieselExhaustConfig = typeof DIESEL_EXHAUST_CONFIG;

/** What the model reads from the simulation. */
export interface DieselDrive {
  readonly mode: PropulsionMode;
  readonly rpm: number;
  readonly targetRpm: number;
}

/** Smoke leaving one outlet. */
export interface ExhaustOutletLevel {
  /** Puffs due since the last `step` (fractional). */
  puffs: number;
  opacity: number;
  /** 0 = pale ash, 1 = dark grey. */
  soot: number;
  /** Gas speed out of the outlet, m/s. */
  exitSpeedMps: number;
}

interface OutletState extends ExhaustOutletLevel {
  /** Seconds since this engine caught; negative while it lags behind the other. */
  startAgeS: number;
  pulse: number;
  nextPulseS: number;
}

/** Fixed model step: results do not depend on the frame rate or on time compression. */
const STEP_S = 1 / 60;
/** Longest frame integrated in full; the rest of a longer stall is dropped. */
const MAX_CATCH_UP_S = 4;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Deterministic, allocation-free emission envelope for any number of diesel outlets. */
export class DieselExhaustModel {
  readonly outlets: readonly ExhaustOutletLevel[];
  readonly #outlets: OutletState[] = [];
  readonly #cfg: DieselExhaustConfig;
  readonly #propulsion: PropulsionConfig;
  readonly #random: () => number;
  #running: boolean | null = null;
  #load = 0;
  #surge = 0;
  #carryS = 0;

  constructor(
    outletCount: number,
    propulsion: PropulsionConfig,
    cfg: DieselExhaustConfig = DIESEL_EXHAUST_CONFIG,
    seed = 7096,
  ) {
    this.#cfg = cfg;
    this.#propulsion = propulsion;
    this.#random = createRng(seed);
    for (let i = 0; i < outletCount; i++) {
      this.#outlets.push({
        puffs: 0,
        opacity: 0,
        soot: 0,
        exitSpeedMps: 0,
        startAgeS: Infinity,
        pulse: 0,
        nextPulseS: this.#random() * cfg.pulseIntervalS[1],
      });
    }
    this.outlets = this.#outlets;
  }

  /** True while the diesels run. */
  get running(): boolean {
    return this.#running === true;
  }

  /** Extra smoke from a rising load in [0, 1]. */
  get surge(): number {
    return this.#surge;
  }

  /** Advances the envelopes by `dtS` simulated seconds (0 while paused). */
  step(drive: DieselDrive, dtS: number): void {
    const cfg = this.#cfg;
    for (const o of this.#outlets) o.puffs = 0;
    const rpm = Math.abs(drive.rpm);
    const running = drive.mode === 'diesel' && rpm >= cfg.runningRpm;
    const load = running ? shaftPowerFraction(rpm, 'diesel', this.#propulsion) : 0;
    if (this.#running === null) {
      // First look at a boat already under way: her engines were started long ago.
      this.#load = load;
    } else if (running && !this.#running) {
      this.#ignite();
    }
    this.#running = running;
    if (!running) {
      this.#load = 0;
      this.#surge = 0;
      this.#carryS = 0;
      return;
    }
    if (!(dtS > 0)) return;

    // Orders astern while still running ahead first take load off, so they add no smoke.
    const sameWay = drive.targetRpm * drive.rpm >= 0;
    const shortfall = sameWay
      ? (Math.abs(drive.targetRpm) - rpm) / maxRpm('diesel', this.#propulsion)
      : 0;
    const demand = clamp(
      (shortfall - cfg.accelerationDeadband) /
        (cfg.accelerationFullShare - cfg.accelerationDeadband),
      0,
      1,
    );
    this.#carryS += Math.min(dtS, MAX_CATCH_UP_S);
    const loadBlend = 1 - Math.exp(-STEP_S / cfg.loadSmoothingS);
    const surgeBlend =
      1 -
      Math.exp(
        -STEP_S / (demand > this.#surge ? cfg.accelerationAttackS : cfg.accelerationReleaseS),
      );
    const pulseKeep = Math.exp(-STEP_S / cfg.pulseDecayS);
    // The epsilon absorbs the rounding of frame times that are multiples of the step.
    while (this.#carryS >= STEP_S - 1e-9) {
      this.#carryS -= STEP_S;
      this.#load += (load - this.#load) * loadBlend;
      this.#surge += (demand - this.#surge) * surgeBlend;
      for (const o of this.#outlets) this.#stepOutlet(o, pulseKeep);
    }
  }

  #ignite(): void {
    const first = Math.floor(this.#random() * this.#outlets.length);
    for (let i = 0; i < this.#outlets.length; i++) {
      const o = this.#outlets[i]!;
      o.startAgeS = i === first ? 0 : -(0.25 + 0.75 * this.#random()) * this.#cfg.startMaxLagS;
      o.pulse = 0;
      o.nextPulseS = 0;
    }
  }

  #stepOutlet(o: OutletState, pulseKeep: number): void {
    const cfg = this.#cfg;
    o.startAgeS += STEP_S;
    if (o.startAgeS < 0) return;
    const left = clamp(1 - o.startAgeS / cfg.startDurationS, 0, 1);
    const start = left * left * (3 - 2 * left);

    o.pulse *= pulseKeep;
    o.nextPulseS -= STEP_S;
    if (o.nextPulseS <= 0) {
      const [min, max] = start > 0.05 ? cfg.startPulseIntervalS : cfg.pulseIntervalS;
      o.nextPulseS += lerp(min, max, this.#random());
      o.pulse = 0.55 + 0.45 * this.#random();
    }
    const depth = lerp(cfg.pulseDepth, cfg.startPulseDepth, start);
    // A pulse peaks above the mean and decays below it, so the average rate stays put.
    const pulse = 1 - depth + depth * 2.2 * o.pulse;

    const load = this.#load;
    const surge = this.#surge;
    const rate =
      cfg.intensity *
      lerp(cfg.rateIdle, cfg.rateFull, load) *
      lerp(1, cfg.accelerationRateMultiplier, surge) *
      lerp(1, cfg.startRateMultiplier, start);
    o.puffs += rate * pulse * STEP_S;
    o.opacity = Math.min(
      cfg.opacityMax,
      lerp(cfg.opacityIdle, cfg.opacityFull, load) *
        lerp(1, cfg.accelerationOpacityMultiplier, surge) *
        lerp(1, cfg.startOpacityMultiplier, start),
    );
    o.soot = clamp(
      lerp(cfg.sootIdle, cfg.sootFull, load) + cfg.sootAcceleration * surge + cfg.sootStart * start,
      0,
      1,
    );
    o.exitSpeedMps =
      lerp(cfg.exitSpeedIdleMps, cfg.exitSpeedFullMps, clamp(load + 0.4 * start, 0, 1)) *
      (0.8 + 0.4 * o.pulse);
  }
}

/** How freely an outlet blows into the air (0 awash or submerged, 1 clear of the sea). */
export function outletExposure(
  outletY: number,
  seaY: number,
  cfg: DieselExhaustConfig = DIESEL_EXHAUST_CONFIG,
): number {
  return clamp(
    (outletY - seaY - cfg.clearanceMinM) / (cfg.clearanceFullM - cfg.clearanceMinM),
    0,
    1,
  );
}

/** Puff opacity over its life (`t` in [0, 1]): quick bloom, long thinning tail, 0 at both ends. */
export function puffFade(t: number): number {
  const rise = clamp(t / 0.1, 0, 1);
  const age = clamp(t, 0, 1);
  return rise * (1 - age) * (1 + 0.6 * age);
}
