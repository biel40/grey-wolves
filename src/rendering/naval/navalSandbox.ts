import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { CameraRig } from '../cameraRig.ts';
import type { PreviewDamage } from '../ships/merchantShip.ts';
import type { NavalFleetRenderer } from '../ships/fleetRenderer.ts';
import type { NavalEffects } from './navalEffects.ts';
import type { NavalFxLayer } from './navalFxConfig.ts';
import type { ShipProfileId, SinkingVariant } from './shipProfiles.ts';
import type { SinkingPhase } from './sinkingController.ts';

/** Viewpoints for inspecting effects above, close-up, at and below the waterline. */
export const NAVAL_INSPECT_VIEWS = [
  'above',
  'closeup',
  'waterline',
  'below',
  'justBelow',
  'underClose',
  'underFar',
] as const;
export type NavalInspectView = (typeof NAVAL_INSPECT_VIEWS)[number];

/** Eye offsets from the test vessel: (starboard, up, forward) metres; target height above it. */
const VIEWS: Readonly<Record<NavalInspectView, readonly [number, number, number, number]>> = {
  above: [150, 60, -70, 4],
  closeup: [58, 13, -18, 12],
  waterline: [62, 0.0, -18, 2],
  below: [115, -14, -45, -4],
  justBelow: [52, -1.6, -14, -3],
  underClose: [24, -10, -8, -5],
  underFar: [86, -18, -28, -8],
};

/**
 * Development-only control surface for the naval VFX sandbox (cosmetic previews of the test
 * vessel and inspection viewpoints). Gameplay state is never modified. The UI that drives it
 * is only loaded in development builds.
 */
export class NavalSandbox {
  readonly #fleet: NavalFleetRenderer;
  readonly #cameraRig: CameraRig;
  readonly #naval: NavalEffects;
  readonly #eye = new Vector3();
  readonly #target = new Vector3();

  constructor(fleet: NavalFleetRenderer, cameraRig: CameraRig, naval: NavalEffects) {
    this.#fleet = fleet;
    this.#cameraRig = cameraRig;
    this.#naval = naval;
  }

  get phase(): SinkingPhase | null {
    return this.#fleet.testVessel?.phase ?? null;
  }

  /** Sinking progress of the test vessel in [0, 1]. */
  get progress(): number {
    return this.#fleet.testVessel?.presentation.progress ?? 0;
  }

  get variant(): SinkingVariant | null {
    return this.#fleet.testVessel?.presentation.variant ?? null;
  }

  explode(): void {
    this.#fleet.previewExplosion();
  }

  /** Torpedo hit whose hull opening sits mostly above the waterline. */
  explodeHigh(): void {
    this.#fleet.previewExplosion(true, false);
  }

  /** Magnetic detonation beneath the keel (towering water dome + underwater pressure shell). */
  explodeUnderKeel(): void {
    this.#fleet.previewExplosion(false, true);
  }

  replay(): void {
    this.#fleet.replayExplosion();
  }

  salvo(): void {
    this.#fleet.previewSalvo();
  }

  setLayerEnabled(layer: NavalFxLayer, enabled: boolean): void {
    this.#naval.setLayerEnabled(layer, enabled);
  }

  isLayerEnabled(layer: NavalFxLayer): boolean {
    return this.#naval.isLayerEnabled(layer);
  }

  setProfile(profile: ShipProfileId, variant: SinkingVariant | undefined): void {
    this.#fleet.setPreview({ profile, variant });
  }

  setDamage(damage: PreviewDamage): void {
    this.#fleet.setPreviewDamage(damage);
  }

  setTimeScale(scale: number): void {
    this.#fleet.setPreviewTimeScale(scale);
  }

  reset(): void {
    this.#naval.resetLayers();
    this.#fleet.resetPreview();
  }

  /** Moves Free Roam to a vessel viewpoint. True when Free Roam was entered. */
  inspect(
    view: NavalInspectView,
    section?: { shipId: string; forwardM: number; heightM: number },
  ): boolean {
    const vessel = section ? this.#fleet.viewOf(section.shipId) : this.#fleet.testVessel;
    if (!vessel) return false;
    const m = vessel.root.computeWorldMatrix(true).m;
    const [right, up, fwd, targetUp] = VIEWS[view];
    // Model axes in world XZ (columns of the world matrix), ignoring the sinking attitude.
    const rx = m[0] ?? 0;
    const rz = m[2] ?? 0;
    const len = Math.hypot(rx, rz) || 1;
    const sx = rx / len;
    const sz = rz / len;
    const forwardM = section?.forwardM ?? 0;
    const x = (m[12] ?? 0) - sz * forwardM;
    const z = (m[14] ?? 0) + sx * forwardM;
    const y =
      view === 'below' || view === 'underClose' || view === 'underFar'
        ? Math.min(section?.heightM ?? m[13] ?? 0, 0)
        : 0;
    this.#eye.set(x + sx * right - sz * fwd, y + up, z + sz * right + sx * fwd);
    this.#target.set(x, y + targetUp, z);
    return this.#cameraRig.inspectFrom(this.#eye, this.#target);
  }
}
