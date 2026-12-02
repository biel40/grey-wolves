import { DEPTH_ORDER_ACTIONS, VIEW_ACTIONS, type InputAction } from './actions.ts';

/**
 * Contextual input layers. The active station decides which actions a key may trigger, so
 * one physical key can mean different things without conflicts:
 * - `command`: instruments and full-screen stations (chart, weapons, log...).
 * - `optics`: bridge or periscope view; arrows train the optic and Tab changes magnification.
 * - `freeRoam`: WASD/QE, Shift and Ctrl drive the observation camera; Shift chords are off so
 *   camera movement can never issue a depth order.
 */
export type InputContext = 'command' | 'optics' | 'freeRoam';

const OPTICS_ONLY: ReadonlySet<InputAction> = new Set<InputAction>([
  'trainLeft',
  'trainRight',
  'elevateUp',
  'elevateDown',
  'opticZoom',
  'fireDeckGun',
]);
const FREE_ROAM_BLOCKED: ReadonlySet<InputAction> = new Set<InputAction>([
  ...DEPTH_ORDER_ACTIONS,
  ...VIEW_ACTIONS,
]);

/** True when `action` may fire in `context`; otherwise the key keeps its browser default. */
export function isActionEnabled(context: InputContext, action: InputAction): boolean {
  if (context === 'freeRoam') return !FREE_ROAM_BLOCKED.has(action);
  if (context === 'command') return !OPTICS_ONLY.has(action);
  return true;
}
