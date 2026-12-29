import { describeKeyCode, keyForAction, type KeyBindings } from '../core/input/keyBindings.ts';
import type { InputAction } from '../core/input/actions.ts';
import { t } from '../i18n/index.ts';

function keys(bindings: KeyBindings, ...actions: InputAction[]): string {
  return actions.map((action) => describeKeyCode(keyForAction(bindings, action) ?? '?')).join(' ');
}

function key(bindings: KeyBindings, action: InputAction): string {
  return describeKeyCode(keyForAction(bindings, action) ?? '?');
}

/** Help rows [group, keys, description], derived from the active bindings and language. */
export function helpReference(
  bindings: KeyBindings,
): ReadonlyArray<readonly [string, string, string]> {
  const k = (...actions: InputAction[]): string => keys(bindings, ...actions);
  const helm = t('help.group.helm');
  const diving = t('help.group.diving');
  const weapons = t('help.group.weapons');
  const stations = t('help.group.stations');
  const optics = t('help.group.optics');
  const camera = t('help.group.camera');
  const time = t('help.group.time');
  return [
    [helm, k('speedUp', 'speedDown'), t('help.speed')],
    [helm, k('turnPort', 'turnStarboard'), t('help.course')],
    [helm, k('rudderPort', 'rudderStarboard', 'rudderAmidships'), t('help.rudder')],
    [helm, k('depthUp', 'depthDown'), t('help.depth')],
    [
      helm,
      k(
        'engineStop',
        'engineAheadSlow',
        'engineAheadHalf',
        'engineAheadStandard',
        'engineAheadFull',
        'engineAheadFlank',
      ),
      t('help.telegraphAhead'),
    ],
    [
      helm,
      k('engineAsternSlow', 'engineAsternHalf', 'engineAsternStandard', 'engineAsternFull'),
      t('help.telegraphAstern'),
    ],
    [diving, k('orderSurface'), t('order.surface')],
    [diving, k('orderDive'), t('order.dive')],
    [diving, k('orderPeriscopeDepth'), t('order.periscopeDepth')],
    [diving, k('orderHoldDepth'), t('order.hold')],
    [diving, k('crashDive'), t('order.crashDive')],
    [weapons, k('togglePeriscope'), t('help.periscope')],
    [weapons, k('toggleTorpedoDoor'), t('help.doors')],
    [weapons, k('launchTorpedo'), t('help.fireBow')],
    [weapons, k('launchSternTorpedo'), t('help.fireStern')],
    [weapons, k('fireDeckGun'), t('flak.help')],
    [weapons, k('fireDeckGun'), t('help.fireDeckGun')],
    [stations, k('help'), t('help.title')],
    [stations, k('stationCommand'), t('station.command.label')],
    [stations, k('stationPeriscope'), t('station.periscope.label')],
    [stations, k('stationBridge'), t('help.bridge')],
    [stations, `${key(bindings, 'stationDeckGun')} U`, t('station.deckGun.label')],
    [stations, k('stationFlak'), t('station.flak.label')],
    [stations, `${key(bindings, 'stationChart')} M`, t('station.chart.label')],
    [stations, k('stationWeapons'), t('weapons.title')],
    [stations, k('stationCrew'), t('crew.title')],
    [stations, k('stationOrders'), t('log.missionOrders')],
    [stations, k('stationLog'), t('station.log.label')],
    [stations, k('stationHydrophone'), t('station.hydrophone.label')],
    [stations, k('stationComms'), t('help.comms')],
    [stations, k('toggleFreeRoam'), t('help.freeCamera')],
    [optics, k('binoculars'), t('help.binoculars')],
    [optics, k('opticZoom'), t('help.magnification')],
    [optics, k('trainLeft', 'trainRight'), t('help.train')],
    [camera, k('cycleCamera'), t('help.cycleCamera')],
    [
      camera,
      `${k('speedUp', 'turnPort', 'speedDown', 'turnStarboard')} ${k('depthUp', 'depthDown')}`,
      t('help.freeMove'),
    ],
    [camera, k('cameraBoost', 'cameraPrecision'), t('help.freeSpeed')],
    [time, k('tacticalPause'), t('help.tacticalPause')],
    [time, k('timeSlower', 'timeFaster'), t('help.timeCompression')],
    [time, k('togglePause'), t('help.escape')],
    [time, k('toggleHud'), t('help.toggleHud')],
    [time, k('toggleIllumination'), t('help.nightLights')],
    [time, k('toggleDebug'), t('help.debug')],
  ];
}

/** Compact hints for the HUD footer while controlling the submarine. */
export function keyHints(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  const pair = (a: InputAction, b: InputAction): string =>
    `${key(bindings, a)}/${key(bindings, b)}`;
  return [
    [pair('speedUp', 'speedDown'), t('hint.speed')],
    [pair('turnPort', 'turnStarboard'), t('hint.course')],
    [pair('depthUp', 'depthDown'), t('hint.depth')],
    ['0–9', t('hint.telegraph')],
    [key(bindings, 'help'), t('help.short')],
  ];
}

/** Compact contextual hints for the HUD footer while Free Roam camera is active. */
export function freeRoamKeyHints(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  const wasd = `${key(bindings, 'speedUp')}${key(bindings, 'turnPort')}${key(bindings, 'speedDown')}${key(bindings, 'turnStarboard')}`;
  const qe = `${key(bindings, 'depthUp')}/${key(bindings, 'depthDown')}`;
  const speedMod = `${key(bindings, 'cameraBoost')}/${key(bindings, 'cameraPrecision')}`;
  return [
    [wasd, t('hint.move')],
    [qe, t('hint.altitude')],
    [t('hint.mouse'), t('hint.look')],
    [speedMod, t('hint.cameraSpeed')],
  ];
}
