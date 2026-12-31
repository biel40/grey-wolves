import type { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import { clamp } from '../../simulation/math.ts';
import type { SubmarineState } from '../../simulation/types.ts';
import type { PackBoatId } from '../../simulation/packConfig.ts';
import type { PackBoatState } from '../../simulation/packTypes.ts';
import { createPose, interpolatePose } from '../coordinates.ts';
import type { LightingConfig } from '../lighting.ts';
import type { NavalEffects, ShipEffectsEmitter } from '../naval/navalEffects.ts';
import { SHIP_CLASS_PROFILES, type ShipClassProfile } from '../naval/shipProfiles.ts';
import type { QualityProfile } from '../quality.ts';
import type { OceanOpticsUniforms } from '../underwaterOpticsPlugin.ts';
import { DEFAULT_UBOAT_WAKE_CONFIG, SurfaceWake } from '../wake.ts';
import { BoatTubes } from './boatTubes.ts';
import { EXHAUST_Z, TYPE_VIIC_DIMENSIONS } from './typeVIIC.ts';
import { Uboat } from './uboat.ts';

/** Presentation limits of the allied boats, in metres before quality and zoom scaling. */
export const PACK_VIEW = {
  drawM: 3200,
  releaseFactor: 1.15,
  /** Deepest keel a camera above the water can still make out. */
  surfaceViewDepthM: 15,
  underwaterM: 420,
  wakeM: 1500,
  /** Beyond this range the hull is posed at a reduced rate. */
  farM: 1200,
  farIntervalS: 1 / 15,
  maxFires: 3,
  exhaustRpm: 480,
} as const;

/** A boat's fires, smoke and bubbles go through the pooled ship effects. */
const BOAT_FX: ShipClassProfile = {
  ...SHIP_CLASS_PROFILES.patrolBoat,
  label: 'Type VIIC',
  hull: {
    lengthM: TYPE_VIIC_DIMENSIONS.lengthOverallM,
    beamM: TYPE_VIIC_DIMENSIONS.beamM,
    draughtM: TYPE_VIIC_DIMENSIONS.draughtM,
    airDraftM: 5,
    deckM: 1.2,
  },
  smoke: { ...SHIP_CLASS_PROFILES.patrolBoat.smoke, oily: true },
};

interface BoatView {
  readonly boat: Uboat;
  readonly tubes: BoatTubes;
  readonly wake: SurfaceWake;
  readonly emitter: ShipEffectsEmitter;
  elapsedS: number;
  shown: boolean;
  lost: boolean;
}

/**
 * Draws the allied boats with the player's own hull model: shared vertex buffers and textures,
 * one livery material each. Views are built one per frame when a boat comes into range and
 * released when it leaves the scene.
 */
export class PackRenderer {
  readonly #scene: Scene;
  readonly #host: Uboat;
  readonly #naval: NavalEffects;
  readonly #isHeadless: boolean;
  readonly #optics: OceanOpticsUniforms;
  readonly #views = new Map<PackBoatId, BoatView>();
  readonly #pose = createPose();
  #profile: QualityProfile;
  #lighting: LightingConfig;

  constructor(
    scene: Scene,
    host: Uboat,
    naval: NavalEffects,
    profile: QualityProfile,
    lighting: LightingConfig,
    isHeadless: boolean,
    optics: OceanOpticsUniforms,
  ) {
    this.#scene = scene;
    this.#host = host;
    this.#naval = naval;
    this.#profile = profile;
    this.#lighting = lighting;
    this.#isHeadless = isHeadless;
    this.#optics = optics;
  }

  /** The drawn hull of an allied boat, or null while it is out of range. */
  hullOf(id: string): Uboat | null {
    const view = this.#views.get(id as PackBoatId);
    return view?.shown ? view.boat : null;
  }

  tubesOf(id: string): BoatTubes | null {
    return this.#views.get(id as PackBoatId)?.tubes ?? null;
  }

  forEachHull(sink: (id: string, boat: Uboat) => void): void {
    for (const [id, view] of this.#views) if (view.shown) sink(id, view.boat);
  }

  update(
    previous: readonly PackBoatState[],
    current: readonly PackBoatState[],
    alpha: number,
    fixedDtS: number,
    timeS: number,
    simDtS: number,
    camera: Vector3,
    cameraUnderwater: boolean,
    zoom: number,
  ): void {
    const reach = this.#profile.lodDistanceScale * Math.sqrt(Math.max(1, zoom));
    let built = false;
    for (let i = 0; i < current.length; i++) {
      const state = current[i]!;
      const now = state.submarine;
      const rangeM = Math.hypot(camera.x - now.positionM.x, camera.z - now.positionM.z);
      let view = this.#views.get(state.id);
      const drawM = cameraUnderwater
        ? PACK_VIEW.underwaterM
        : now.depthM > PACK_VIEW.surfaceViewDepthM
          ? 0
          : PACK_VIEW.drawM * reach * (view?.shown ? PACK_VIEW.releaseFactor : 1);
      const show = rangeM < drawM;
      if (!view) {
        if (!show || built) continue;
        view = this.#build(state.id);
        built = true;
      }
      view.tubes.sync(now, simDtS <= 0);
      if (simDtS > 0) view.tubes.controller.step(simDtS);
      view.tubes.controller.drainEvents(ignoreEvent);
      if (show !== view.shown) {
        view.shown = show;
        view.boat.mesh.setEnabled(show);
        if (!show) this.#hide(view);
      }
      if (!show) continue;
      view.elapsedS += simDtS;
      if (rangeM > PACK_VIEW.farM * reach && view.elapsedS < PACK_VIEW.farIntervalS && simDtS > 0)
        continue;
      const stepS = view.elapsedS;
      view.elapsedS = 0;
      const before = previous.find((b) => b.id === state.id)?.submarine ?? now;
      const pose = interpolatePose(before, now, alpha, fixedDtS, this.#pose);
      view.boat.update(pose, timeS, stepS, camera, view.tubes.controller.tubes);
      this.#presentLoss(view, now);
      if (rangeM < PACK_VIEW.wakeM * reach) {
        view.wake.update(pose, view.boat.surfaceFactor, timeS, stepS);
      }
      this.#emit(view, now);
    }
    for (const [id, view] of this.#views) {
      if (current.some((state) => state.id === id)) continue;
      this.#release(view);
      this.#views.delete(id);
    }
  }

  setQuality(profile: QualityProfile): void {
    this.#profile = profile;
    for (const { boat, wake } of this.#views.values()) {
      boat.setQuality(profile, this.#isHeadless);
      wake.setQuality(profile);
    }
  }

  applyLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    for (const { wake } of this.#views.values()) wake.applyLighting(lighting);
  }

  dispose(): void {
    for (const view of this.#views.values()) this.#release(view);
    this.#views.clear();
  }

  #build(id: PackBoatId): BoatView {
    const boat = new Uboat(
      this.#scene,
      this.#profile,
      this.#lighting,
      this.#isHeadless,
      undefined,
      undefined,
      this.#optics,
      { id, host: this.#host },
    );
    const emitter = this.#naval.createShipEmitter(BOAT_FX);
    emitter.setFunnels(
      [
        [1.7, 0.95, EXHAUST_Z],
        [-1.7, 0.95, EXHAUST_Z],
      ],
      0.3,
    );
    const view: BoatView = {
      boat,
      tubes: new BoatTubes(),
      wake: new SurfaceWake(this.#scene, this.#profile, this.#lighting, undefined, {
        ...DEFAULT_UBOAT_WAKE_CONFIG,
        namePrefix: id,
      }),
      emitter,
      elapsedS: Infinity,
      shown: true,
      lost: false,
    };
    view.elapsedS = 0;
    this.#views.set(id, view);
    return view;
  }

  #hide(view: BoatView): void {
    const { emitter: e, wake } = view;
    e.smoke = e.fire = e.bubbles = e.foam = 0;
    e.funnelExhaust.fill(0);
    wake.bowMesh.setEnabled(false);
    wake.sternMesh.setEnabled(false);
  }

  #release(view: BoatView): void {
    view.wake.dispose();
    this.#naval.releaseShipEmitter(view.emitter);
    view.boat.dispose();
  }

  /** A crushed hull implodes. One lost to gunfire or ramming simply goes down. */
  #presentLoss(view: BoatView, { pressure, depthM, positionM }: SubmarineState): void {
    if (!pressure?.imploded || view.lost) return;
    view.lost = true;
    const cause = pressure.implosion?.cause;
    if (cause === 'gunfire' || cause === 'collision') return;
    view.boat.setImplosionDeformation(1);
    this.#naval.spawnUnderwaterExplosion({
      x: positionM.x,
      z: positionM.z,
      depthM,
      scale: 0.8,
      seed: Math.round(pressure.implosion?.timeS ?? 1),
    });
  }

  #emit({ boat, emitter: e }: BoatView, state: SubmarineState): void {
    const { damage, pressure, propulsion } = state;
    const surfaced = state.depthM < 6;
    const flooding = pressure?.flooding ?? 0;
    e.world.copyFrom(boat.visualRoot.computeWorldMatrix(true));
    e.beginPoints();
    const scars = damage?.scars;
    if (scars) {
      for (let i = scars.length - 1, n = 0; i >= 0 && n < PACK_VIEW.maxFires; i--) {
        const scar = scars[i]!;
        if (!scar.burning && n > 0) continue;
        const height = Math.max(1.3, scar.localY);
        e.addDamagePoint(scar.localX * 0.6, height, scar.localZ, 0.5 + 0.5 * scar.severity);
        n++;
      }
    }
    e.fire = surfaced ? clamp(damage?.fireIntensity ?? 0, 0, 1) : 0;
    e.smoke = surfaced ? clamp(damage?.smokeIntensity ?? 0, 0, 1) : 0;
    const sinking = pressure?.imploded ? 1 : 0;
    e.bubbles = state.depthM > 4 ? Math.max(sinking * 0.9, clamp(flooding * 1.2, 0, 0.7)) : 0;
    e.foam = sinking && state.depthM < 14 ? 0.8 : 0;
    e.foamX = state.positionM.x;
    e.foamZ = state.positionM.z;
    e.headingRad = boat.mesh.rotation.y;
    e.velX = Math.sin(e.headingRad) * state.speedMps;
    e.velZ = Math.cos(e.headingRad) * state.speedMps;
    const diesels =
      state.dive.phase === 'surfaced' && !sinking
        ? clamp(Math.abs(propulsion?.rpm ?? 0) / PACK_VIEW.exhaustRpm, 0, 1) * 0.3
        : 0;
    e.funnelExhaust[0] = e.funnelExhaust[1] = diesels;
    e.funnelSoot[0] = e.funnelSoot[1] = 0.3;
  }
}

/** Door noises of other boats are not heard: only the player's tubes have sounds. */
const ignoreEvent = (): void => {};
