import type { SubmarineScreenProjection } from '../core/submarineProjection.ts';
import type { StationId } from './stations.ts';

export {
  createSubmarineScreenProjection,
  type SubmarineScreenProjection,
} from '../core/submarineProjection.ts';

/** Tunable thresholds, transition speeds and HUD safe margins for the submarine indicator. */
export interface SubmarineIndicatorConfig {
  /** Depth (m) above which the indicator activates when currently hidden (hysteresis upper bound). */
  readonly activateDepthM: number;
  /** Depth (m) at or below which the indicator deactivates when currently active (hysteresis lower bound). */
  readonly deactivateDepthM: number;
  /** Depth (m) at which depth-based opacity reaches 1.0 (smooth fade ramp from deactivateDepthM). */
  readonly fullOpacityDepthM: number;
  /** Opacity fade-in speed (opacity units per second). */
  readonly fadeInPerS: number;
  /** Opacity fade-out speed (opacity units per second). */
  readonly fadeOutPerS: number;
  /** Minimum opacity considered visible before snapping to hidden. */
  readonly minVisibleOpacity: number;
  /** Safe margin from the left and right viewport edges (CSS px). */
  readonly marginHorizontalPx: number;
  /** Safe margin from the top viewport edge (CSS px). */
  readonly marginTopPx: number;
  /** Additional safe clearance above the bottom HUD command strip (CSS px). */
  readonly marginBottomPx: number;
  /** Inward radial offset of the compact U-BOAT/depth tag from the edge arrow (CSS px). */
  readonly offscreenTagOffsetXPx: number;
  readonly offscreenTagOffsetYPx: number;
}

export const DEFAULT_SUBMARINE_INDICATOR_CONFIG: SubmarineIndicatorConfig = Object.freeze({
  activateDepthM: 30.5,
  deactivateDepthM: 30.0,
  fullOpacityDepthM: 34.0,
  fadeInPerS: 2.5,
  fadeOutPerS: 2.8,
  minVisibleOpacity: 0.004,
  marginHorizontalPx: 44,
  marginTopPx: 50,
  marginBottomPx: 38,
  offscreenTagOffsetXPx: 34,
  offscreenTagOffsetYPx: 24,
});

/**
 * True only when the active camera, station and HUD state represent a compatible external view.
 * Explicitly disabled in periscope, bridge, deck gun, interior station panels, help overlays,
 * hidden-HUD/cinematic views, and implosion cinematics.
 */
export function isIndicatorCameraCompatible(
  cameraMode: string,
  station: StationId,
  hudHidden: boolean,
  helpOpen: boolean,
  cinematic: boolean,
): boolean {
  if (cinematic || helpOpen || hudHidden) return false;
  if (cameraMode !== 'orbit' && cameraMode !== 'chase' && cameraMode !== 'freeRoam') return false;
  return station === 'command' || station === 'external';
}

/** Reused per-frame resolved indicator layout (CSS viewport coordinates). */
export interface SubmarineIndicatorLayout {
  /** True when the DOM element should be shown. */
  visible: boolean;
  /** Final smoothed opacity in [0, 1]. */
  opacity: number;
  /** True when clamped to the safe viewport edge (outside frustum, behind camera, or behind HUD). */
  offscreen: boolean;
  /** Anchor X in CSS px (submarine projected center on-screen, or safe-edge point off-screen). */
  xPx: number;
  /** Anchor Y in CSS px (submarine projected center on-screen, or safe-edge point off-screen). */
  yPx: number;
  /** Arrow rotation in degrees (0° = right, 90° = down, -90° = up, ±180° = left). */
  arrowAngleDeg: number;
  /** Inward X offset for the label badge when off-screen (0 on-screen). */
  tagOffsetXPx: number;
  /** Inward Y offset for the label badge when off-screen (0 on-screen). */
  tagOffsetYPx: number;
  /** Submarine depth in metres for display formatting. */
  depthM: number;
}

export function createSubmarineIndicatorLayout(): SubmarineIndicatorLayout {
  return {
    visible: false,
    opacity: 0,
    offscreen: false,
    xPx: 0,
    yPx: 0,
    arrowAngleDeg: 90,
    tagOffsetXPx: 0,
    tagOffsetYPx: 0,
    depthM: 0,
  };
}

export interface SubmarineIndicatorInput {
  readonly enabled: boolean;
  readonly compatibleCamera: boolean;
  readonly projection: Readonly<SubmarineScreenProjection>;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly stripInsetPx: number;
  readonly frameDtS: number;
}

const RAD_TO_DEG = 180 / Math.PI;
const DIR_EPSILON = 1e-6;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Pure deterministic controller for the Submarine Position Indicator.
 * Owns depth hysteresis (preventing flicker around 30 m), smooth opacity fading,
 * screen-space placement and HUD safe-margin edge clamping (including behind-camera targets).
 * Allocation-free on every `update()` call.
 */
export class SubmarineIndicatorController {
  readonly #config: SubmarineIndicatorConfig;
  #depthActive = false;
  #opacity = 0;

  constructor(config: SubmarineIndicatorConfig = DEFAULT_SUBMARINE_INDICATOR_CONFIG) {
    this.#config = config;
  }

  get config(): SubmarineIndicatorConfig {
    return this.#config;
  }

  /** Whether the depth hysteresis latch is currently active (> activation threshold). */
  get depthActive(): boolean {
    return this.#depthActive;
  }

  /** Current smoothed opacity in [0, 1]. */
  get opacity(): number {
    return this.#opacity;
  }

  reset(): void {
    this.#depthActive = false;
    this.#opacity = 0;
  }

  /** Evaluates visibility, opacity and screen-space layout into `out` (zero allocations). */
  update(input: SubmarineIndicatorInput, out: SubmarineIndicatorLayout): SubmarineIndicatorLayout {
    const cfg = this.#config;
    const proj = input.projection;
    const depthM = Number.isFinite(proj.depthM) ? Math.max(0, proj.depthM) : 0;

    // 1. Update depth hysteresis latch regardless of camera so switching cameras never flickers.
    if (!this.#depthActive) {
      if (depthM > cfg.activateDepthM) this.#depthActive = true;
    } else if (depthM <= cfg.deactivateDepthM) {
      this.#depthActive = false;
    }

    // 2. Immediate hide when disabled, incompatible camera (periscope/interior/cinematic),
    //    or invalid projection / zero viewport.
    const canShow =
      input.enabled &&
      input.compatibleCamera &&
      proj.valid &&
      input.viewportWidth > 1 &&
      input.viewportHeight > 1;

    if (!canShow) {
      this.#opacity = 0;
      out.visible = false;
      out.opacity = 0;
      out.offscreen = false;
      out.depthM = depthM;
      return out;
    }

    // 3. Target opacity combines depth ramp (progressive reveal below 30 m) with time easing.
    const targetOpacity = this.#depthActive
      ? Math.max(0.25, smoothstep(cfg.deactivateDepthM, cfg.fullOpacityDepthM, depthM))
      : 0;

    const dt =
      Number.isFinite(input.frameDtS) && input.frameDtS > 0 ? Math.min(input.frameDtS, 0.25) : 0;
    if (dt > 0) {
      if (targetOpacity > this.#opacity) {
        this.#opacity = Math.min(targetOpacity, this.#opacity + cfg.fadeInPerS * dt);
      } else if (targetOpacity < this.#opacity) {
        this.#opacity = Math.max(targetOpacity, this.#opacity - cfg.fadeOutPerS * dt);
      }
    }

    if (this.#opacity <= cfg.minVisibleOpacity && targetOpacity === 0) {
      this.#opacity = 0;
      out.visible = false;
      out.opacity = 0;
      out.offscreen = false;
      out.depthM = depthM;
      return out;
    }

    out.visible = this.#opacity > cfg.minVisibleOpacity;
    out.opacity = this.#opacity;
    out.depthM = depthM;
    if (!out.visible) return out;

    // 4. Compute safe HUD viewport bounds (respecting bottom command strip and outer margins).
    const w = input.viewportWidth;
    const h = input.viewportHeight;
    const padX = Math.min(cfg.marginHorizontalPx, w * 0.25);
    const minX = padX;
    const maxX = w - padX;
    const minY = Math.min(cfg.marginTopPx, h * 0.25);
    const bottomInset = Math.max(0, input.stripInsetPx) + cfg.marginBottomPx;
    const maxY = Math.max(minY + 1, h - Math.min(bottomInset, h * 0.65));

    const screenX = (proj.ndcX * 0.5 + 0.5) * w;
    const screenY = (0.5 - proj.ndcY * 0.5) * h;

    const onScreen =
      proj.inFront &&
      Number.isFinite(screenX) &&
      Number.isFinite(screenY) &&
      screenX >= minX &&
      screenX <= maxX &&
      screenY >= minY &&
      screenY <= maxY;

    if (onScreen) {
      out.offscreen = false;
      out.xPx = screenX;
      out.yPx = screenY;
      out.arrowAngleDeg = 90; // pointing straight down at submarine world center
      out.tagOffsetXPx = 0;
      out.tagOffsetYPx = 0;
      return out;
    }

    // 5. Off-screen (out of frustum, behind HUD safe area, or behind camera):
    //    cast a continuous ray from safe-area center along the target direction and intersect
    //    the safe viewport boundary.
    const safeCx = (minX + maxX) * 0.5;
    const safeCy = (minY + maxY) * 0.5;
    const halfW = Math.max(1, (maxX - minX) * 0.5);
    const halfH = Math.max(1, (maxY - minY) * 0.5);

    let rawDx: number;
    let rawDy: number;
    if (proj.inFront && Number.isFinite(screenX) && Number.isFinite(screenY)) {
      rawDx = screenX - safeCx;
      rawDy = screenY - safeCy;
    } else {
      // Behind or on the camera plane: pre-divide clip (clipX, -clipY) preserves the exact
      // azimuth/elevation direction without sign inversion or division by zero.
      rawDx = proj.clipX * (w * 0.5);
      rawDy = -proj.clipY * (h * 0.5);
    }

    const len = Math.hypot(rawDx, rawDy);
    let dirX: number;
    let dirY: number;
    if (len > DIR_EPSILON && Number.isFinite(len)) {
      dirX = rawDx / len;
      dirY = rawDy / len;
    } else {
      // Target is dead astern on the camera optical axis: point straight down cleanly.
      dirX = 0;
      dirY = 1;
    }

    // Ray-rectangle intersection from (safeCx, safeCy) to [minX, maxX] x [minY, maxY].
    const tx = Math.abs(dirX) > DIR_EPSILON ? halfW / Math.abs(dirX) : Number.POSITIVE_INFINITY;
    const ty = Math.abs(dirY) > DIR_EPSILON ? halfH / Math.abs(dirY) : Number.POSITIVE_INFINITY;
    const tEdge = Math.min(tx, ty);

    out.offscreen = true;
    out.xPx = clamp(safeCx + dirX * tEdge, minX, maxX);
    out.yPx = clamp(safeCy + dirY * tEdge, minY, maxY);
    out.arrowAngleDeg = Math.atan2(dirY, dirX) * RAD_TO_DEG;
    out.tagOffsetXPx = -dirX * cfg.offscreenTagOffsetXPx;
    out.tagOffsetYPx = -dirY * cfg.offscreenTagOffsetYPx;
    return out;
  }
}
