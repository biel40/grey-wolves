import { describeKeyCode, keyForAction, type KeyBindings } from '../core/input/keyBindings.ts';
import type { InputAction } from '../core/input/actions.ts';

function keys(bindings: KeyBindings, ...actions: InputAction[]): string {
  return actions.map((action) => describeKeyCode(keyForAction(bindings, action) ?? '?')).join(' ');
}

function key(bindings: KeyBindings, action: InputAction): string {
  return describeKeyCode(keyForAction(bindings, action) ?? '?');
}

/** Rows for the pause-menu controls reference, derived from the active bindings. */
export function controlsReference(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  return [
    [
      keys(bindings, 'speedUp', 'speedDown'),
      'Ordered speed up / down (or Free Roam forward / back)',
    ],
    [
      keys(bindings, 'turnPort', 'turnStarboard'),
      'Ordered heading port / starboard (or Free Roam strafe)',
    ],
    [
      keys(bindings, 'depthUp', 'depthDown'),
      'Ordered depth shallower / deeper (or Free Roam descend / ascend)',
    ],
    [keys(bindings, 'crashDive'), 'Alarm (crash) dive'],
    [keys(bindings, 'togglePeriscope'), 'Raise / lower periscope'],
    [keys(bindings, 'toggleTorpedoDoor'), 'Open / close outer bow and stern torpedo doors'],
    [keys(bindings, 'launchTorpedo'), 'Launch bow test torpedo (requires open doors)'],
    [keys(bindings, 'launchSternTorpedo'), 'Launch stern Tube V torpedo (requires open doors)'],
    [keys(bindings, 'toggleFreeRoam'), 'Toggle Free Roam observation camera'],
    [keys(bindings, 'cycleCamera'), 'Switch external follow camera (orbit / chase)'],
    [
      keys(bindings, 'cameraBoost', 'cameraPrecision'),
      'Free Roam accelerated / precision movement (wheel adjusts base speed)',
    ],
    [keys(bindings, 'togglePause'), 'Pause / resume'],
    [keys(bindings, 'toggleDebug'), 'Performance overlay'],
  ];
}

/** Compact hints for the HUD footer while controlling the submarine. */
export function keyHints(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  const pair = (a: InputAction, b: InputAction): string =>
    `${key(bindings, a)}/${key(bindings, b)}`;
  return [
    [pair('speedUp', 'speedDown'), 'Speed'],
    [pair('turnPort', 'turnStarboard'), 'Heading'],
    [pair('depthUp', 'depthDown'), 'Depth'],
    [key(bindings, 'crashDive'), 'Alarm dive'],
    [key(bindings, 'togglePeriscope'), 'Periscope'],
    [key(bindings, 'toggleTorpedoDoor'), 'Tube Doors'],
    [key(bindings, 'launchTorpedo'), 'Bow Torp'],
    [key(bindings, 'launchSternTorpedo'), 'Stern Torp'],
    [key(bindings, 'toggleFreeRoam'), 'Free Roam'],
    [key(bindings, 'cycleCamera'), 'Orbit/Chase'],
  ];
}

/** Compact contextual hints for the HUD footer while Free Roam camera is active. */
export function freeRoamKeyHints(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  const wasd = `${key(bindings, 'speedUp')}${key(bindings, 'turnPort')}${key(bindings, 'speedDown')}${key(bindings, 'turnStarboard')}`;
  const qe = `${key(bindings, 'depthUp')}/${key(bindings, 'depthDown')}`;
  const speedMod = `${key(bindings, 'cameraBoost')}/${key(bindings, 'cameraPrecision')}`;
  return [
    [wasd, 'Move'],
    [qe, 'Down/Up'],
    ['Mouse', 'Look'],
    [speedMod, 'Fast/Slow'],
    ['Wheel', 'Speed'],
    [key(bindings, 'toggleTorpedoDoor'), 'Tube Doors'],
    [key(bindings, 'launchTorpedo'), 'Bow Torp'],
    [key(bindings, 'launchSternTorpedo'), 'Stern Torp'],
    [key(bindings, 'toggleFreeRoam'), 'Exit Free Roam'],
  ];
}
