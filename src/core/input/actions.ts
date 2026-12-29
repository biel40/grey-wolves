/**
 * Semantic input actions. Devices (keyboard, touch buttons, on-screen HUD controls, later
 * gamepad) are translated into these; game code never looks at raw key codes.
 */
export const HELM_ACTIONS = [
  'speedUp',
  'speedDown',
  'turnPort',
  'turnStarboard',
  'rudderPort',
  'rudderStarboard',
  'depthUp',
  'depthDown',
] as const;

export const BOAT_ACTIONS = [
  'togglePeriscope',
  'toggleTorpedoDoor',
  'launchTorpedo',
  'launchSternTorpedo',
  'crashDive',
  'rudderAmidships',
] as const;

/** Engine-telegraph positions, astern full to ahead flank (see `ENGINE_ORDERS`). */
export const ENGINE_ORDER_ACTIONS = [
  'engineAsternFull',
  'engineAsternStandard',
  'engineAsternHalf',
  'engineAsternSlow',
  'engineStop',
  'engineAheadSlow',
  'engineAheadHalf',
  'engineAheadStandard',
  'engineAheadFull',
  'engineAheadFlank',
] as const;

/** One-shot depth orders (surface, dive, periscope depth, hold the current depth). */
export const DEPTH_ORDER_ACTIONS = [
  'orderSurface',
  'orderDive',
  'orderPeriscopeDepth',
  'orderHoldDepth',
] as const;

/** Station selection (F-keys and letter alternatives). */
export const STATION_ACTIONS = [
  'stationCommand',
  'stationBridge',
  'stationDeckGun',
  'stationFlak',
  'stationPeriscope',
  'stationChart',
  'stationHydrophone',
  'stationWeapons',
  'stationCrew',
  'stationOrders',
  'stationLog',
  'stationComms',
] as const;

/** Optics & deck gun: train/elevate sight, change magnification and fire deck gun. */
export const VIEW_ACTIONS = [
  'trainLeft',
  'trainRight',
  'elevateUp',
  'elevateDown',
  'opticZoom',
  'binoculars',
  'fireDeckGun',
] as const;

export const CAMERA_ACTIONS = ['cameraBoost', 'cameraPrecision'] as const;

export const SYSTEM_ACTIONS = [
  'toggleFreeRoam',
  'cycleCamera',
  'togglePause',
  'tacticalPause',
  'timeFaster',
  'timeSlower',
  'toggleHud',
  'toggleIllumination',
  'help',
  'toggleDebug',
] as const;

export type HelmAction = (typeof HELM_ACTIONS)[number];
export type BoatAction = (typeof BOAT_ACTIONS)[number];
export type EngineOrderAction = (typeof ENGINE_ORDER_ACTIONS)[number];
export type DepthOrderAction = (typeof DEPTH_ORDER_ACTIONS)[number];
export type StationAction = (typeof STATION_ACTIONS)[number];
export type ViewAction = (typeof VIEW_ACTIONS)[number];
export type CameraAction = (typeof CAMERA_ACTIONS)[number];
export type SystemAction = (typeof SYSTEM_ACTIONS)[number];
export type InputAction =
  | HelmAction
  | BoatAction
  | EngineOrderAction
  | DepthOrderAction
  | StationAction
  | ViewAction
  | CameraAction
  | SystemAction;

export const ALL_ACTIONS: readonly InputAction[] = [
  ...HELM_ACTIONS,
  ...BOAT_ACTIONS,
  ...ENGINE_ORDER_ACTIONS,
  ...DEPTH_ORDER_ACTIONS,
  ...STATION_ACTIONS,
  ...VIEW_ACTIONS,
  ...CAMERA_ACTIONS,
  ...SYSTEM_ACTIONS,
];

/** Read side of the input state, consumed once per tick/frame. */
export interface ActionSource {
  /** True while the action is held by any device. */
  isHeld(action: InputAction): boolean;
  /** Number of presses since the last call for this action; resets the counter. */
  consumePresses(action: InputAction): number;
}

/**
 * Device-agnostic action state. Each device registers presses/releases under its
 * own source id so that two devices holding the same action do not interfere.
 */
export class ActionState implements ActionSource {
  readonly #holders = new Map<InputAction, Set<string>>();
  readonly #presses = new Map<InputAction, number>();

  press(action: InputAction, sourceId: string): void {
    let holders = this.#holders.get(action);
    if (!holders) {
      holders = new Set();
      this.#holders.set(action, holders);
    }
    if (holders.has(sourceId)) return; // auto-repeat or duplicate press
    holders.add(sourceId);
    this.#presses.set(action, (this.#presses.get(action) ?? 0) + 1);
  }

  release(action: InputAction, sourceId: string): void {
    this.#holders.get(action)?.delete(sourceId);
  }

  /** One press immediately followed by a release (on-screen buttons). */
  trigger(action: InputAction, sourceId = 'ui'): void {
    this.press(action, sourceId);
    this.release(action, sourceId);
  }

  /** Releases everything held (e.g. window lost focus). Pending presses are kept. */
  releaseAll(): void {
    for (const holders of this.#holders.values()) holders.clear();
  }

  /** Drops held state and pending presses. */
  reset(): void {
    this.releaseAll();
    this.#presses.clear();
  }

  isHeld(action: InputAction): boolean {
    const holders = this.#holders.get(action);
    return holders !== undefined && holders.size > 0;
  }

  consumePresses(action: InputAction): number {
    const count = this.#presses.get(action) ?? 0;
    if (count !== 0) this.#presses.set(action, 0);
    return count;
  }
}
