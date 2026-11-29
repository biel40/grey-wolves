import { describeKeyCode, keyForAction, type KeyBindings } from '../core/input/keyBindings.ts';
import type { InputAction } from '../core/input/actions.ts';

function keys(bindings: KeyBindings, ...actions: InputAction[]): string {
  return actions.map((action) => describeKeyCode(keyForAction(bindings, action) ?? '?')).join(' ');
}

function key(bindings: KeyBindings, action: InputAction): string {
  return describeKeyCode(keyForAction(bindings, action) ?? '?');
}

/** Help rows [group, keys, description], derived from the active bindings. */
export function helpReference(
  bindings: KeyBindings,
): ReadonlyArray<readonly [string, string, string]> {
  const k = (...actions: InputAction[]): string => keys(bindings, ...actions);
  return [
    ['Helm', k('speedUp', 'speedDown'), 'Ordered speed up / down (1 kn steps)'],
    ['Helm', k('turnPort', 'turnStarboard'), 'Ordered course port / starboard (5° steps)'],
    ['Helm', k('depthUp', 'depthDown'), 'Ordered depth shallower / deeper'],
    [
      'Helm',
      k(
        'engineStop',
        'engineAheadSlow',
        'engineAheadHalf',
        'engineAheadStandard',
        'engineAheadFull',
        'engineAheadFlank',
      ),
      'Telegraph: stop, ahead slow … flank',
    ],
    [
      'Helm',
      k('engineAsternSlow', 'engineAsternHalf', 'engineAsternStandard', 'engineAsternFull'),
      'Telegraph: astern slow … full',
    ],
    ['Diving', k('orderSurface'), 'Surface'],
    ['Diving', k('orderDive'), 'Dive (ordinary)'],
    ['Diving', k('orderPeriscopeDepth'), 'Periscope depth'],
    ['Diving', k('orderHoldDepth'), 'Hold the current depth'],
    ['Diving', k('crashDive'), 'Alarm (crash) dive'],
    ['Weapons', k('togglePeriscope'), 'Raise / lower the attack periscope'],
    ['Weapons', k('toggleTorpedoDoor'), 'Open / close the outer torpedo doors'],
    ['Weapons', k('launchTorpedo'), 'Fire the next bow tube (doors open)'],
    ['Weapons', k('launchSternTorpedo'), 'Fire stern tube V (doors open)'],
    ['Stations', k('help'), 'Controls reference'],
    ['Stations', k('stationCommand'), 'Command room'],
    ['Stations', k('stationPeriscope'), 'Attack periscope'],
    ['Stations', k('stationBridge'), 'Bridge (surfaced only)'],
    ['Stations', `${key(bindings, 'stationChart')} M`, 'Navigation chart'],
    ['Stations', k('stationWeapons'), 'Torpedo management'],
    ['Stations', k('stationCrew'), 'Crew & damage control'],
    ['Stations', k('stationOrders'), 'Mission orders'],
    ['Stations', k('stationLog'), "Captain's log"],
    ['Stations', k('stationHydrophone'), 'Hydrophone'],
    ['Stations', k('stationComms'), 'Communications history'],
    ['Stations', k('toggleFreeRoam'), 'Free camera (press again to exit)'],
    ['Optics', k('binoculars'), 'Binoculars (bridge)'],
    ['Optics', k('opticZoom'), 'Magnification (bridge / periscope)'],
    ['Optics', k('trainLeft', 'trainRight'), 'Train the optic (or drag; wheel zooms)'],
    ['Camera', k('cycleCamera'), 'External follow camera: orbit / chase'],
    [
      'Camera',
      `${k('speedUp', 'turnPort', 'speedDown', 'turnStarboard')} ${k('depthUp', 'depthDown')}`,
      'Free camera: move / down / up',
    ],
    ['Camera', k('cameraBoost', 'cameraPrecision'), 'Free camera: fast / precise (wheel = speed)'],
    ['Time & interface', k('tacticalPause'), 'Pause / resume (no menu)'],
    ['Time & interface', k('timeSlower', 'timeFaster'), 'Time compression down / up'],
    ['Time & interface', k('togglePause'), 'Close station, or pause menu'],
    ['Time & interface', k('toggleHud'), 'Hide / show interface (F12 stays with the browser)'],
    ['Time & interface', k('toggleIllumination'), 'Red night illumination'],
    ['Time & interface', k('toggleDebug'), 'Performance overlay'],
  ];
}

/** Rows for the pause-menu controls reference, derived from the active bindings. */
export function controlsReference(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  return helpReference(bindings).map(([, keyText, text]) => [keyText, text] as const);
}

/** Compact hints for the HUD footer while controlling the submarine. */
export function keyHints(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  const pair = (a: InputAction, b: InputAction): string =>
    `${key(bindings, a)}/${key(bindings, b)}`;
  return [
    [pair('speedUp', 'speedDown'), 'Speed'],
    [pair('turnPort', 'turnStarboard'), 'Course'],
    [pair('depthUp', 'depthDown'), 'Depth'],
    ['0–9', 'Telegraph'],
    [key(bindings, 'help'), 'Help'],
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
    [key(bindings, 'toggleHud'), 'Cinematic'],
    [key(bindings, 'toggleFreeRoam'), 'Exit Free Roam'],
  ];
}
