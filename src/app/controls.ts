import { describeKeyCode, keyForAction, type KeyBindings } from '../core/input/keyBindings.ts';
import type { InputAction } from '../core/input/actions.ts';

function keys(bindings: KeyBindings, ...actions: InputAction[]): string {
  return actions.map((action) => describeKeyCode(keyForAction(bindings, action) ?? '?')).join(' ');
}

/** Rows for the pause-menu controls reference, derived from the active bindings. */
export function controlsReference(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  return [
    [
      keys(bindings, 'speedUp', 'speedDown'),
      'Ordered speed up / down (1 kn steps, hold to repeat)',
    ],
    [keys(bindings, 'turnPort', 'turnStarboard'), 'Ordered heading to port / starboard (5° steps)'],
    [keys(bindings, 'depthUp', 'depthDown'), 'Ordered depth shallower / deeper (5 m steps)'],
    [keys(bindings, 'cycleCamera'), 'Change camera (orbit / chase)'],
    [keys(bindings, 'togglePause'), 'Pause / resume'],
    [keys(bindings, 'toggleDebug'), 'Performance overlay'],
  ];
}

/** Compact hints for the HUD footer. */
export function keyHints(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  const pair = (a: InputAction, b: InputAction): string =>
    `${describeKeyCode(keyForAction(bindings, a) ?? '?')}/${describeKeyCode(keyForAction(bindings, b) ?? '?')}`;
  return [
    [pair('speedUp', 'speedDown'), 'Speed'],
    [pair('turnPort', 'turnStarboard'), 'Heading'],
    [pair('depthUp', 'depthDown'), 'Depth'],
    [describeKeyCode(keyForAction(bindings, 'cycleCamera') ?? '?'), 'Camera'],
  ];
}
