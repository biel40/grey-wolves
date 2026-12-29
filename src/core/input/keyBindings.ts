import type { InputAction } from './actions.ts';

/**
 * Keyboard bindings keyed by `KeyboardEvent.code` (physical key position), so WASD stays in
 * the same place on AZERTY/QWERTZ layouts. A `Shift+` prefix binds a chord; it wins over the
 * plain key while Shift is held and the chord's action is enabled in the current input
 * context (see `inputContext.ts`). Reconfigurable: pass a custom map to KeyboardInput.
 *
 * Conflict resolution (documented in docs/GAME_SYSTEMS.md#controls):
 * - WASD/QE stay the helm (and Free Roam movement). The suggested single-letter S/D/A/P
 *   depth orders become Shift chords, so the helm keeps its keys.
 * - P keeps raising/lowering the periscope; Shift+P orders periscope depth.
 * - F12 stays with the browser developer tools; the HUD toggle is I.
 * - M is a browser-safe alternative to F5 (reload) for the chart.
 */
export type KeyBindings = Readonly<Record<string, InputAction>>;

export const SHIFT_CHORD_PREFIX = 'Shift+';

export const DEFAULT_KEY_BINDINGS: KeyBindings = Object.freeze({
  // Helm (also Free Roam movement)
  KeyW: 'speedUp',
  KeyS: 'speedDown',
  KeyA: 'turnPort',
  KeyD: 'turnStarboard',
  KeyQ: 'depthUp',
  KeyE: 'depthDown',
  // Depth orders
  'Shift+KeyS': 'orderSurface',
  'Shift+KeyD': 'orderDive',
  'Shift+KeyP': 'orderPeriscopeDepth',
  'Shift+KeyA': 'orderHoldDepth',
  KeyX: 'crashDive',
  Comma: 'rudderPort',
  Period: 'rudderStarboard',
  KeyZ: 'rudderAmidships',
  // Engine telegraph
  Digit0: 'engineStop',
  Digit1: 'engineAheadSlow',
  Digit2: 'engineAheadHalf',
  Digit3: 'engineAheadStandard',
  Digit4: 'engineAheadFull',
  Digit5: 'engineAheadFlank',
  Digit6: 'engineAsternSlow',
  Digit7: 'engineAsternHalf',
  Digit8: 'engineAsternStandard',
  Digit9: 'engineAsternFull',
  Numpad0: 'engineStop',
  Numpad1: 'engineAheadSlow',
  Numpad2: 'engineAheadHalf',
  Numpad3: 'engineAheadStandard',
  Numpad4: 'engineAheadFull',
  Numpad5: 'engineAheadFlank',
  Numpad6: 'engineAsternSlow',
  Numpad7: 'engineAsternHalf',
  Numpad8: 'engineAsternStandard',
  Numpad9: 'engineAsternFull',
  // Boat
  KeyP: 'togglePeriscope',
  KeyG: 'toggleTorpedoDoor',
  KeyT: 'launchTorpedo',
  KeyR: 'launchSternTorpedo',
  // Stations
  F1: 'help',
  'Shift+Slash': 'help',
  F2: 'stationCommand',
  F3: 'stationPeriscope',
  F4: 'stationBridge',
  F5: 'stationChart',
  KeyM: 'stationChart',
  F6: 'stationWeapons',
  F7: 'stationCrew',
  F8: 'stationOrders',
  F9: 'stationComms',
  F10: 'stationDeckGun',
  KeyU: 'stationDeckGun',
  KeyF: 'stationFlak',
  KeyH: 'stationHydrophone',
  KeyK: 'stationLog',
  KeyC: 'toggleFreeRoam',
  KeyV: 'cycleCamera',
  // Optics & deck gun
  KeyB: 'binoculars',
  Tab: 'opticZoom',
  Space: 'fireDeckGun',
  ArrowLeft: 'trainLeft',
  ArrowRight: 'trainRight',
  ArrowUp: 'elevateUp',
  ArrowDown: 'elevateDown',
  // Camera modifiers (Free Roam)
  ShiftLeft: 'cameraBoost',
  ShiftRight: 'cameraBoost',
  ControlLeft: 'cameraPrecision',
  ControlRight: 'cameraPrecision',
  // Time and interface
  Equal: 'timeFaster',
  NumpadAdd: 'timeFaster',
  Minus: 'timeSlower',
  NumpadSubtract: 'timeSlower',
  Backspace: 'tacticalPause',
  KeyI: 'toggleHud',
  KeyL: 'toggleIllumination',
  Escape: 'togglePause',
  Backquote: 'toggleDebug',
});

const KEY_LABELS: Readonly<Record<string, string>> = {
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  Escape: 'Esc',
  Backquote: '`',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'Space',
  Equal: '+',
  Minus: '−',
  NumpadAdd: 'Num+',
  NumpadSubtract: 'Num−',
  Slash: '?',
  Comma: ',',
  Period: '.',
};

/** Human-readable labels for help screens. */
export function describeKeyCode(code: string): string {
  if (code.startsWith(SHIFT_CHORD_PREFIX)) {
    const base = code.slice(SHIFT_CHORD_PREFIX.length);
    return base === 'Slash' ? '?' : `⇧${describeKeyCode(base)}`;
  }
  const label = KEY_LABELS[code];
  if (label !== undefined) return label;
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num${code.slice(6)}`;
  return code;
}

/** Inverse lookup: first key bound to an action. */
export function keyForAction(bindings: KeyBindings, action: InputAction): string | undefined {
  for (const [code, bound] of Object.entries(bindings)) {
    if (bound === action) return code;
  }
  return undefined;
}

/** Display label of the first key bound to `action` ('' when unbound). */
export function keyLabel(bindings: KeyBindings, action: InputAction): string {
  const code = keyForAction(bindings, action);
  return code === undefined ? '' : describeKeyCode(code);
}
