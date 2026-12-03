/**
 * Reused per-frame World -> Clip/NDC projection of the submarine's 3D center,
 * computed by the renderer using the active camera. Shared across rendering and UI
 * without introducing any Babylon dependency in the UI layer.
 */
export interface SubmarineScreenProjection {
  /** True once a valid camera projection has been computed for the current frame. */
  valid: boolean;
  /** True when the submarine center lies strictly in front of the active camera plane. */
  inFront: boolean;
  /** Normalized device X in [-1, 1] when `inFront` is true (-1 = left, +1 = right). */
  ndcX: number;
  /** Normalized device Y in [-1, 1] when `inFront` is true (-1 = bottom, +1 = top). */
  ndcY: number;
  /** Pre-divide clip-space X (preserves horizontal direction even when behind camera). */
  clipX: number;
  /** Pre-divide clip-space Y (preserves vertical direction even when behind camera). */
  clipY: number;
  /** Interpolated submarine keel depth in metres (positive down). */
  depthM: number;
}

export function createSubmarineScreenProjection(): SubmarineScreenProjection {
  return {
    valid: false,
    inFront: false,
    ndcX: 0,
    ndcY: 0,
    clipX: 0,
    clipY: 0,
    depthM: 0,
  };
}
