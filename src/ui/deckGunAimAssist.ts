import type { ArtilleryMountConfig, Vec3Point } from '../simulation/artilleryMount.ts';
import {
  DEFAULT_GUN_SIGHTING_CONFIG,
  estimateSightRange,
  predictDeckGunImpact,
  vesselSightLimitM,
  type GunSightingConfig,
  type SightRangeEstimate,
  type SightReference,
} from '../simulation/gunSighting.ts';
import { SUBMARINE_TARGET_ID } from '../simulation/navalArtillery.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import type { NavalAimAssist } from './uiPreferences.ts';

/** Feel of the sight's readings (presentation only). */
export interface DeckGunAimAssistConfig {
  /** Real time between shell predictions, s. The marker glides between them. */
  readonly predictIntervalS: number;
  /** Time constants of the marker, the ranged distance and the line-of-sight slope, s. */
  readonly markerSmoothS: number;
  readonly rangeSmoothS: number;
  readonly slopeSmoothS: number;
  /** A new reference (sea, vessel, horizon) must last this long before it is shown, s. */
  readonly referenceHoldS: number;
  /**
   * Reading steps, m: fine below `coarseFromM`, coarse beyond. Open water turns coarse sooner,
   * since the swell alone moves the line of sight across it by hundreds of metres.
   */
  readonly fineStepM: number;
  readonly coarseStepM: number;
  readonly coarseFromM: number;
  readonly seaCoarseFromM: number;
  /** How long the last fall of shot stays on display, s. */
  readonly fallOfShotS: number;
  /** Time after a shell lands during which the marker steps back to leave the splash clear, s. */
  readonly spottingS: number;
}

export const DEFAULT_DECK_GUN_AIM_ASSIST_CONFIG: DeckGunAimAssistConfig = Object.freeze({
  predictIntervalS: 0.06,
  markerSmoothS: 0.09,
  rangeSmoothS: 0.18,
  slopeSmoothS: 0.3,
  referenceHoldS: 0.3,
  fineStepM: 10,
  coarseStepM: 50,
  coarseFromM: 1000,
  seaCoarseFromM: 200,
  fallOfShotS: 5,
  spottingS: 2.2,
});

export type FallOfShot = 'none' | 'water' | 'ship';

/** What the gun HUD draws (reused object; the renderer fills in the screen position). */
export interface DeckGunAimView {
  assist: NavalAimAssist;
  reference: SightReference;
  /** Rounded, steady distance to the reference, m (NaN when there is none). */
  rangeM: number;
  /** Predicted fall of shot in world space; only meaningful while `impactValid`. */
  impactValid: boolean;
  readonly impactM: { x: number; y: number; z: number };
  impactOnShip: boolean;
  impactRangeM: number;
  /** Screen position of the predicted fall of shot in NDC (NaN when off-view). */
  impactNdcX: number;
  impactNdcY: number;
  /** Result of the last shell that landed. */
  fallOfShot: FallOfShot;
  fallOfShotRangeM: number;
  /** True just after a shell lands, while the gunner looks for the splash. */
  spotting: boolean;
}

export function createDeckGunAimView(): DeckGunAimView {
  return {
    assist: 'standard',
    reference: 'none',
    rangeM: Number.NaN,
    impactValid: false,
    impactM: { x: 0, y: 0, z: 0 },
    impactOnShip: false,
    impactRangeM: Number.NaN,
    impactNdcX: Number.NaN,
    impactNdcY: Number.NaN,
    fallOfShot: 'none',
    fallOfShotRangeM: Number.NaN,
    spotting: false,
  };
}

function follow(current: number, target: number, dtS: number, timeConstantS: number): number {
  return target + (current - target) * Math.exp(-dtS / timeConstantS);
}

/**
 * Turns the raw sighting maths into readings a gunner can use: the shell prediction runs at a
 * fixed low rate, and everything shown is smoothed so swell never makes it flicker.
 */
export class DeckGunAimAssist {
  readonly view = createDeckGunAimView();
  readonly #gunConfig: ArtilleryMountConfig;
  readonly #surfacedDraughtM: number;
  readonly #config: DeckGunAimAssistConfig;
  readonly #sighting: GunSightingConfig;
  readonly #sightingLimitM: number;
  readonly #estimate: SightRangeEstimate = {
    reference: 'none',
    rangeM: Number.NaN,
    targetId: null,
  };
  readonly #target = { x: 0, y: 0, z: 0 };
  #sincePredictS = Number.POSITIVE_INFINITY;
  #slope = Number.NaN;
  #rangeM = Number.NaN;
  #targetId: string | null = null;
  #pendingS = 0;
  #lastEventId = -1;
  #fallOfShotLeftS = 0;

  constructor(
    gunConfig: ArtilleryMountConfig,
    surfacedDraughtM: number,
    /** Extra cap on how far a vessel can be ranged, m (night missions sight much less). */
    sightingLimitM = Number.POSITIVE_INFINITY,
    config: DeckGunAimAssistConfig = DEFAULT_DECK_GUN_AIM_ASSIST_CONFIG,
    sighting: GunSightingConfig = DEFAULT_GUN_SIGHTING_CONFIG,
  ) {
    this.#gunConfig = gunConfig;
    this.#surfacedDraughtM = surfacedDraughtM;
    this.#sightingLimitM = sightingLimitM;
    this.#config = config;
    this.#sighting = sighting;
  }

  /** Forgets every reading (leaving the gun, or switching the aids off). */
  reset(): void {
    const v = this.view;
    v.reference = 'none';
    v.rangeM = Number.NaN;
    v.impactValid = false;
    v.impactNdcX = Number.NaN;
    v.impactNdcY = Number.NaN;
    v.fallOfShot = 'none';
    v.spotting = false;
    this.#sincePredictS = Number.POSITIVE_INFINITY;
    this.#slope = Number.NaN;
    this.#rangeM = Number.NaN;
    this.#targetId = null;
    this.#pendingS = 0;
    this.#lastEventId = -1;
    this.#fallOfShotLeftS = 0;
  }

  /** Per-frame update from the gunner's eye and line of sight. `dtS` is 0 while paused. */
  update(
    snapshot: SimulationSnapshot,
    assist: NavalAimAssist,
    eye: Vec3Point,
    sight: Vec3Point,
    dtS: number,
  ): void {
    if (assist !== this.view.assist) {
      this.reset();
      this.view.assist = assist;
    }
    if (assist === 'simulation') return;
    this.#updateRange(snapshot, eye, sight, dtS);
    this.#updateImpact(snapshot, dtS);
    this.#updateFallOfShot(snapshot, dtS);
  }

  #updateRange(snapshot: SimulationSnapshot, eye: Vec3Point, sight: Vec3Point, dtS: number): void {
    const cfg = this.#config;
    const v = this.view;
    const slope = sight.y / Math.max(1e-6, Math.hypot(sight.x, sight.z));
    this.#slope = Number.isNaN(this.#slope)
      ? slope
      : follow(this.#slope, slope, dtS, cfg.slopeSmoothS);
    const est = this.#estimate;
    estimateSightRange(
      eye,
      sight.x,
      sight.z,
      this.#slope,
      snapshot.ships,
      Math.min(
        this.#sightingLimitM,
        vesselSightLimitM(snapshot.perception?.fogDensityAir ?? 0, this.#sighting),
      ),
      est,
      this.#sighting,
    );

    const changed = est.reference !== v.reference || est.targetId !== this.#targetId;
    if (changed) {
      this.#pendingS += dtS;
      if (this.#pendingS < cfg.referenceHoldS) return;
      v.reference = est.reference;
      this.#targetId = est.targetId;
      this.#rangeM = Number.NaN;
      v.rangeM = Number.NaN;
    }
    this.#pendingS = 0;
    if (Number.isNaN(est.rangeM)) return;
    this.#rangeM = Number.isNaN(this.#rangeM)
      ? est.rangeM
      : follow(this.#rangeM, est.rangeM, dtS, cfg.rangeSmoothS);
    v.rangeM = this.#steady(
      this.#rangeM,
      v.rangeM,
      est.reference === 'sea' ? cfg.seaCoarseFromM : cfg.coarseFromM,
    );
  }

  /** Rounds a distance, keeping the shown value until the real one has clearly moved on. */
  #steady(rangeM: number, shownM: number, coarseFromM = this.#config.coarseFromM): number {
    const cfg = this.#config;
    const step = rangeM < coarseFromM ? cfg.fineStepM : cfg.coarseStepM;
    if (Math.abs(rangeM - shownM) <= step * 0.75) return shownM;
    return Math.round(rangeM / step) * step;
  }

  #updateImpact(snapshot: SimulationSnapshot, dtS: number): void {
    const cfg = this.#config;
    const v = this.view;
    const sub = snapshot.submarine;
    const gun = sub.deckGun;
    const ready =
      gun !== undefined &&
      gun.ammoRemaining > 0 &&
      !gun.obstructed &&
      (gun.state === 'READY' ||
        gun.state === 'DAMAGED' ||
        gun.state === 'FIRING' ||
        gun.state === 'RELOADING');
    if (!ready) {
      v.impactValid = false;
      this.#sincePredictS = Number.POSITIVE_INFINITY;
      return;
    }
    this.#sincePredictS += dtS;
    if (this.#sincePredictS >= cfg.predictIntervalS) {
      this.#sincePredictS = 0;
      const impact = predictDeckGunImpact(
        sub,
        snapshot.ships,
        snapshot.timeS,
        this.#surfacedDraughtM,
        this.#gunConfig,
      );
      if (!impact) {
        v.impactValid = false;
        return;
      }
      this.#target.x = impact.positionM.x;
      this.#target.y = impact.positionM.y;
      this.#target.z = impact.positionM.z;
      v.impactOnShip = impact.kind === 'ship';
      if (!v.impactValid) {
        v.impactValid = true;
        v.impactM.x = impact.positionM.x;
        v.impactM.y = impact.positionM.y;
        v.impactM.z = impact.positionM.z;
        v.impactRangeM = Number.NaN;
      }
    }
    if (!v.impactValid) return;
    const p = v.impactM;
    p.x = follow(p.x, this.#target.x, dtS, cfg.markerSmoothS);
    p.y = follow(p.y, this.#target.y, dtS, cfg.markerSmoothS);
    p.z = follow(p.z, this.#target.z, dtS, cfg.markerSmoothS);
    v.impactRangeM = this.#steady(
      Math.hypot(p.x - sub.positionM.x, p.z - sub.positionM.z),
      v.impactRangeM,
      v.impactOnShip ? cfg.coarseFromM : cfg.seaCoarseFromM,
    );
  }

  #updateFallOfShot(snapshot: SimulationSnapshot, dtS: number): void {
    const v = this.view;
    const events = snapshot.artilleryEvents ?? [];
    const newest = events[events.length - 1]?.id ?? 0;
    // Shots that landed before the gun was manned are old news.
    if (this.#lastEventId < 0) this.#lastEventId = newest;
    if (newest > this.#lastEventId) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!ev || ev.id <= this.#lastEventId || ev.shipId !== SUBMARINE_TARGET_ID) continue;
        if (ev.kind !== 'waterImpact' && ev.kind !== 'shipHit') continue;
        v.fallOfShot = ev.kind === 'shipHit' ? 'ship' : 'water';
        const sub = snapshot.submarine.positionM;
        v.fallOfShotRangeM = this.#steady(
          Math.hypot(ev.positionM.x - sub.x, ev.positionM.z - sub.z),
          Number.NaN,
        );
        this.#fallOfShotLeftS = this.#config.fallOfShotS;
      }
      this.#lastEventId = newest;
    }
    if (v.fallOfShot !== 'none') {
      this.#fallOfShotLeftS -= dtS;
      if (this.#fallOfShotLeftS <= 0) v.fallOfShot = 'none';
    }
    v.spotting = this.#fallOfShotLeftS > this.#config.fallOfShotS - this.#config.spottingS;
  }
}
