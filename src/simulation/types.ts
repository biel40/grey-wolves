/**
 * Simulation contracts (brief section 04).
 *
 * Conventions:
 * - Internal units are SI: metres, seconds, metres per second.
 * - Depth is positive DOWNWARD (0 = surface). Rendering maps it to visual -Y.
 * - Heading 0deg points to +Z, 90deg points to +X (clockwise, compass-like), normalized to [0, 360).
 * - Knots exist only in the UI layer.
 */

export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

export interface SubmarineState {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps: number;
  readonly depthM: number;
  readonly targetHeadingDeg: number;
  readonly targetSpeedMps: number;
  readonly targetDepthM: number;
}

export type Command =
  | { readonly type: 'setHeading'; readonly headingDeg: number }
  | { readonly type: 'setSpeed'; readonly speedMps: number }
  | { readonly type: 'setDepth'; readonly depthM: number }
  | { readonly type: 'pause'; readonly paused: boolean };

export type CommandType = Command['type'];

/** Coarse diving status derived from depth and ordered depth. */
export type DiveState = 'surfaced' | 'diving' | 'surfacing' | 'periscope' | 'submerged';

/** Immutable result of a simulation step. A new object is produced on every step. */
export interface SimulationSnapshot {
  /** Number of `step()` calls processed (including paused steps). */
  readonly tick: number;
  /** Simulated time in seconds; does not advance while paused. */
  readonly timeS: number;
  readonly paused: boolean;
  readonly submarine: SubmarineState;
  readonly diveState: DiveState;
}
