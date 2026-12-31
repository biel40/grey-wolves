import { describeKeyCode, keyForAction, type KeyBindings } from '../core/input/keyBindings.ts';
import type { InputAction } from '../core/input/actions.ts';
import { touchButtons } from '../ui/touchHelm.ts';
import { STATIONS, STATION_IDS } from '../ui/stations.ts';
import { DIVE_BUTTON_SPECS } from '../ui/instruments.ts';
import type { ControlsChapter, ControlsReferenceRow } from '../ui/controlsGuide.ts';
import { t } from '../i18n/index.ts';

function keys(bindings: KeyBindings, ...actions: InputAction[]): string {
  return actions
    .flatMap((action) => [
      ...new Set(
        Object.keys(bindings)
          .filter((code) => bindings[code] === action)
          .map(describeKeyCode),
      ),
    ])
    .join(' ');
}

function key(bindings: KeyBindings, action: InputAction): string {
  return describeKeyCode(keyForAction(bindings, action) ?? '?');
}

/** Help rows [chapter, keys, description, source], derived from the active bindings and language. */
export function helpReference(
  bindings: KeyBindings,
  touch = globalThis.matchMedia?.('(pointer: coarse)').matches ?? false,
): ReadonlyArray<ControlsReferenceRow> {
  const k = (...actions: InputAction[]): string => keys(bindings, ...actions);
  const screen: ControlsReferenceRow[] = [
    ['guide', '◎', t('school.panels'), 'screen'],
    ['guide', '☰', t('hud.stationsHeading'), 'screen'],
    ['camera', t('hud.ctx.cycleCamera'), t('hud.ctx.cycleCameraTip'), 'screen'],
    ['camera', t('hud.ctx.binoculars'), t('hud.ctx.binocularsTip'), 'screen'],
    ['camera', t('hud.ctx.zoom'), t('hud.ctx.zoomTip'), 'screen'],
    ['camera', t('hud.ctx.ahead'), t('hud.ctx.aheadTip'), 'screen'],
    ['camera', t('hud.ctx.beam'), t('hud.ctx.beamTip'), 'screen'],
    ['camera', t('hud.ctx.astern'), t('hud.ctx.asternTip'), 'screen'],
    ['time', t('hud.ctx.nightLights'), t('hud.ctx.nightLightsTip'), 'screen'],
    ['time', t('hud.ctx.hideHud'), t('hud.ctx.hideHudTip'), 'screen'],
    ['time', 'Ⅱ', t('school.general'), 'screen'],
    ...DIVE_BUTTON_SPECS.map(({ labelKey, tipKey }): ControlsReferenceRow => [
      'diving',
      t(labelKey),
      t(tipKey),
      'screen',
    ]),
  ];
  if (touch)
    return [
      ...screen,
      ['camera', '↔', t('school.pinch'), 'screen'],
      ['weapons', '◎', t('school.touch'), 'screen'],
      ...touchButtons().map(([action, glyph, label]): ControlsReferenceRow => [
        action === 'toggleFreeRoam'
          ? 'camera'
          : action === 'togglePeriscope' || action === 'crashDive' || action.startsWith('depth')
            ? 'diving'
            : action.includes('Torpedo')
              ? 'weapons'
              : 'helm',
        glyph,
        label,
        'screen',
      ]),
      ...STATION_IDS.map((id): ControlsReferenceRow => [
        'guide',
        STATIONS[id].short,
        STATIONS[id].label,
        'screen',
      ]),
    ];
  const keyboard: [ControlsChapter, string, string][] = [
    ['camera', '◧', t('school.left')],
    ['camera', '◨', t('school.right')],
    ['camera', '◉', t('school.wheel')],
    ...DIVE_BUTTON_SPECS.map(({ action, tipKey }): [ControlsChapter, string, string] => [
      'diving',
      k(action),
      t(tipKey),
    ]),
    ['guide', '← ↑ ↓ → Shift Home End PageUp PageDown 0', t('school.dialKeys')],
    ['weapons', k('trainLeft', 'trainRight', 'elevateUp', 'elevateDown'), t('school.aim')],
    ['helm', k('speedUp', 'speedDown'), t('help.speed')],
    ['helm', k('turnPort', 'turnStarboard'), t('help.course')],
    ['helm', k('rudderPort', 'rudderStarboard', 'rudderAmidships'), t('help.rudder')],
    ['diving', k('depthUp', 'depthDown'), t('help.depth')],
    [
      'helm',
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
      'helm',
      k('engineAsternSlow', 'engineAsternHalf', 'engineAsternStandard', 'engineAsternFull'),
      t('help.telegraphAstern'),
    ],
    ['diving', k('togglePeriscope'), t('help.periscope')],
    ['weapons', k('toggleTorpedoDoor'), t('help.doors')],
    ['weapons', k('launchTorpedo'), t('help.fireBow')],
    ['weapons', k('launchSternTorpedo'), t('help.fireStern')],
    ['weapons', k('fireDeckGun'), t('flak.help')],
    ['weapons', k('fireDeckGun'), t('help.fireDeckGun')],
    ['guide', k('help'), t('help.title')],
    ['guide', k('stationCommand'), t('station.command.label')],
    ['guide', k('stationPeriscope'), t('station.periscope.label')],
    ['guide', k('stationBridge'), t('help.bridge')],
    ['guide', k('stationDeckGun'), t('station.deckGun.label')],
    ['guide', k('stationFlak'), t('station.flak.label')],
    ['guide', k('stationChart'), t('station.chart.label')],
    ['guide', k('stationWeapons'), t('weapons.title')],
    ['guide', k('stationCrew'), t('crew.title')],
    ['guide', k('stationOrders'), t('log.missionOrders')],
    ['guide', k('stationLog'), t('station.log.label')],
    ['guide', k('stationHydrophone'), t('station.hydrophone.label')],
    ['guide', k('stationComms'), t('help.comms')],
    ['guide', k('toggleFreeRoam'), t('help.freeCamera')],
    ['camera', k('binoculars'), t('help.binoculars')],
    ['camera', k('opticZoom'), t('help.magnification')],
    ['camera', k('trainLeft', 'trainRight'), t('help.train')],
    ['camera', k('cycleCamera'), t('help.cycleCamera')],
    [
      'camera',
      `${k('speedUp', 'turnPort', 'speedDown', 'turnStarboard')} ${k('depthUp', 'depthDown')}`,
      t('help.freeMove'),
    ],
    ['camera', k('cameraBoost', 'cameraPrecision'), t('help.freeSpeed')],
    ['time', k('tacticalPause'), t('help.tacticalPause')],
    ['time', k('timeSlower', 'timeFaster'), t('help.timeCompression')],
    ['time', k('togglePause'), t('help.escape')],
    ['time', k('toggleHud'), t('help.toggleHud')],
    ['time', k('toggleIllumination'), t('help.nightLights')],
    ['time', k('toggleDebug'), t('help.debug')],
  ];
  return [...keyboard.map((row): ControlsReferenceRow => [...row, 'keys']), ...screen];
}

/** Compact hints for the HUD footer while controlling the submarine. */
export function keyHints(bindings: KeyBindings): ReadonlyArray<readonly [string, string]> {
  const pair = (a: InputAction, b: InputAction): string =>
    `${key(bindings, a)}/${key(bindings, b)}`;
  return [
    [pair('speedUp', 'speedDown'), t('hint.speed')],
    [pair('turnPort', 'turnStarboard'), t('hint.course')],
    [pair('depthUp', 'depthDown'), t('hint.depth')],
    [`${key(bindings, 'engineStop')}–${key(bindings, 'engineAsternFull')}`, t('hint.telegraph')],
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
