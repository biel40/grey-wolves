import type { InputAction } from './actions.ts';

/**
 * Keyboard bindings keyed by `KeyboardEvent.code` (physical key position), so WASD
 * stays in the same place on AZERTY/QWERTZ layouts. Reconfigurable: pass a custom
 * map to KeyboardInput. Persistence of custom bindings is future work.
 */
export type KeyBindings = Readonly<Record<string, InputAction>>;

export const DEFAULT_KEY_BINDINGS: KeyBindings = Object.freeze({
  KeyW: 'speedUp',
  KeyS: 'speedDown',
  KeyA: 'turnPort',
  KeyD: 'turnStarboard',
  KeyQ: 'depthUp',
  KeyE: 'depthDown',
  KeyP: 'togglePeriscope',
  KeyG: 'toggleTorpedoDoor',
  KeyT: 'launchTorpedo',
  KeyR: 'launchSternTorpedo',
  KeyX: 'crashDive',
  KeyC: 'toggleFreeRoam',
  KeyV: 'cycleCamera',
  ShiftLeft: 'cameraBoost',
  ShiftRight: 'cameraBoost',
  ControlLeft: 'cameraPrecision',
  ControlRight: 'cameraPrecision',
  Escape: 'togglePause',
  Backquote: 'toggleDebug',
});

/** Human-readable labels for help screens. */
export function describeKeyCode(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code === 'ShiftLeft' || code === 'ShiftRight') return 'Shift';
  if (code === 'ControlLeft' || code === 'ControlRight') return 'Ctrl';
  if (code === 'Escape') return 'Esc';
  if (code === 'Backquote') return '`';
  return code;
}

/** Inverse lookup: first key bound to an action. */
export function keyForAction(bindings: KeyBindings, action: InputAction): string | undefined {
  for (const [code, bound] of Object.entries(bindings)) {
    if (bound === action) return code;
  }
  return undefined;
}
