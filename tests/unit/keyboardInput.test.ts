// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { ActionState } from '../../src/core/input/actions.ts';
import {
  KeyboardInput,
  isUiControlTarget,
  resolveCode,
} from '../../src/core/input/keyboardInput.ts';

function key(
  type: 'keydown' | 'keyup',
  code: string,
  init: KeyboardEventInit = {},
  target: EventTarget = document.body,
) {
  const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('KeyboardInput', () => {
  let input: KeyboardInput | null = null;
  afterEach(() => {
    input?.dispose();
    input = null;
    document.body.innerHTML = '';
  });

  it('maps physical keys to semantic actions and prevents default only for bound keys', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window);
    const bound = key('keydown', 'KeyW');
    expect(bound.defaultPrevented).toBe(true);
    expect(actions.isHeld('speedUp')).toBe(true);
    expect(actions.consumePresses('speedUp')).toBe(1);
    key('keyup', 'KeyW');
    expect(actions.isHeld('speedUp')).toBe(false);

    const unbound = key('keydown', 'KeyJ');
    expect(unbound.defaultPrevented).toBe(false);
  });

  it('ignores OS auto-repeat and modifier shortcuts', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window);
    key('keydown', 'KeyD');
    key('keydown', 'KeyD', { repeat: true });
    key('keydown', 'KeyD', { repeat: true });
    expect(actions.consumePresses('turnStarboard')).toBe(1);
    const ctrlS = key('keydown', 'KeyS', { ctrlKey: true });
    expect(ctrlS.defaultPrevented).toBe(false);
    expect(actions.consumePresses('speedDown')).toBe(0);
  });

  it('does not capture keys while a UI control has focus', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window);
    document.body.innerHTML = '<button id="b">Resume</button><input id="i" />';
    const button = document.getElementById('b')!;
    const field = document.getElementById('i')!;
    key('keydown', 'KeyW', {}, button);
    key('keydown', 'KeyE', {}, field);
    expect(actions.consumePresses('speedUp')).toBe(0);
    expect(actions.consumePresses('depthDown')).toBe(0);
    expect(isUiControlTarget(button)).toBe(true);
    expect(isUiControlTarget(document.body)).toBe(false);
  });

  it('releases held keys when the window loses focus', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window);
    key('keydown', 'KeyA');
    expect(actions.isHeld('turnPort')).toBe(true);
    window.dispatchEvent(new Event('blur'));
    expect(actions.isHeld('turnPort')).toBe(false);
  });

  it('stops listening after dispose (AC-05)', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window);
    input.dispose();
    input = null;
    key('keydown', 'KeyW');
    expect(actions.consumePresses('speedUp')).toBe(0);
  });

  it('supports custom bindings', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window, { ArrowUp: 'speedUp' });
    key('keydown', 'KeyW');
    key('keydown', 'ArrowUp');
    expect(actions.consumePresses('speedUp')).toBe(1);
  });

  it('falls back to `key` when a device sends an empty `code`', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window);
    key('keydown', '', { key: '`' });
    key('keydown', '', { key: 'w' });
    key('keyup', '', { key: 'w' });
    expect(actions.consumePresses('toggleDebug')).toBe(1);
    expect(actions.consumePresses('speedUp')).toBe(1);
    expect(actions.isHeld('speedUp')).toBe(false);
    expect(resolveCode({ code: '', key: 'Esc' })).toBe('Escape');
    expect(resolveCode({ code: 'KeyQ', key: 'a' })).toBe('KeyQ');
  });

  it('captures Shift/Ctrl camera modifiers and Ctrl+WASD only while Free Roam capture is active', () => {
    const actions = new ActionState();
    input = new KeyboardInput(actions, window);

    key('keydown', 'ShiftLeft');
    key('keydown', 'ControlLeft', { ctrlKey: true });
    expect(actions.isHeld('cameraBoost')).toBe(true);
    expect(actions.isHeld('cameraPrecision')).toBe(true);

    // Outside Free Roam, Ctrl+W is ignored so browser shortcuts stay intact.
    const normalCtrlW = key('keydown', 'KeyW', { ctrlKey: true });
    expect(normalCtrlW.defaultPrevented).toBe(false);
    expect(actions.isHeld('speedUp')).toBe(false);

    // Inside Free Roam, Ctrl+W is captured for precision movement.
    input.setFreeCameraCapture(true);
    const freeCtrlW = key('keydown', 'KeyW', { ctrlKey: true });
    expect(freeCtrlW.defaultPrevented).toBe(true);
    expect(actions.isHeld('speedUp')).toBe(true);
  });
});
