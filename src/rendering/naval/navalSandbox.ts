import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { CameraRig } from '../cameraRig.ts';
import type { PreviewDamage } from '../ships/merchantShip.ts';
import type { NavalFleetRenderer } from '../ships/fleetRenderer.ts';
import type { ShipProfileId, SinkingVariant } from './shipProfiles.ts';
import type { SinkingPhase } from './sinkingController.ts';

/** Viewpoints for inspecting effects above, at and below the waterline. */
export const NAVAL_INSPECT_VIEWS = ['above', 'waterline', 'below'] as const;
export type NavalInspectView = (typeof NAVAL_INSPECT_VIEWS)[number];

/** Eye offsets from the test vessel: (starboard, up, forward) metres; target height above it. */
const VIEWS: Readonly<Record<NavalInspectView, readonly [number, number, number, number]>> = {
  above: [150, 60, -70, 4],
  waterline: [105, 2.2, -25, 7],
  below: [115, -14, -45, -4],
};

/**
 * Development-only control surface for the naval VFX sandbox (cosmetic previews of the test
 * vessel and inspection viewpoints). Gameplay state is never modified. The UI that drives it
 * is only loaded in development builds.
 */
export class NavalSandbox {
  readonly #fleet: NavalFleetRenderer;
  readonly #cameraRig: CameraRig;
  readonly #eye = new Vector3();
  readonly #target = new Vector3();

  constructor(fleet: NavalFleetRenderer, cameraRig: CameraRig) {
    this.#fleet = fleet;
    this.#cameraRig = cameraRig;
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

  replay(): void {
    this.#fleet.replayExplosion();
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
    this.#fleet.resetPreview();
  }

  /** Moves Free Roam to a viewpoint on the test vessel. True when Free Roam was entered. */
  inspect(view: NavalInspectView): boolean {
    const vessel = this.#fleet.testVessel;
    if (!vessel) return false;
    const m = vessel.root.getWorldMatrix().m;
    const [right, up, fwd, targetUp] = VIEWS[view];
    // Model axes in world XZ (columns of the world matrix), ignoring the sinking attitude.
    const rx = m[0] ?? 0;
    const rz = m[2] ?? 0;
    const len = Math.hypot(rx, rz) || 1;
    const sx = rx / len;
    const sz = rz / len;
    const x = m[12] ?? 0;
    const z = m[14] ?? 0;
    const y = view === 'below' ? Math.min(m[13] ?? 0, 0) : 0;
    this.#eye.set(x + sx * right - sz * fwd, y + up, z + sz * right + sx * fwd);
    this.#target.set(x, y + targetUp, z);
    return this.#cameraRig.inspectFrom(this.#eye, this.#target);
  }
}
