// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachTooltips, placeTooltip } from '../../src/ui/tooltipLayer.ts';

const viewport = { width: 800, height: 600 };
const size = { width: 200, height: 60 };
const box = (left: number, top: number) => ({ left, top, right: left + 40, bottom: top + 30 });

describe('tooltip placement', () => {
  it('prefers below the button and flips above only when there is no room', () => {
    expect(placeTooltip(box(300, 100), size, viewport)).toEqual({ left: 220, top: 138 });
    expect(placeTooltip(box(300, 550), size, viewport)).toEqual({ left: 220, top: 482 });
  });

  it('stays inside the window at its edges and when neither side fits', () => {
    expect(placeTooltip(box(4, 100), size, viewport).left).toBe(8);
    expect(placeTooltip(box(760, 100), size, viewport).left).toBe(592);
    const short = placeTooltip(box(300, 20), size, { width: 800, height: 90 });
    expect(short.top).toBe(22);
  });
});

describe('tooltip layer', () => {
  let abort: AbortController;
  let root: HTMLElement;
  let first: HTMLButtonElement;
  let second: HTMLButtonElement;
  let presses: number;

  const tip = () => root.querySelector<HTMLElement>('[role="tooltip"]')!;
  const shownFor = (button: HTMLButtonElement) =>
    button.getAttribute('aria-describedby') === tip().id;
  const pointer = (target: Element, type: string, pointerType = 'mouse', related?: Element) =>
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerType, relatedTarget: related ?? null }),
    );

  beforeEach(() => {
    vi.useFakeTimers();
    abort = new AbortController();
    presses = 0;
    root = document.createElement('section');
    const button = (text: string) => {
      const element = document.createElement('button');
      element.dataset['tip'] = text;
      element.addEventListener('click', () => presses++);
      root.append(element);
      return element;
    };
    first = button('Move the chart');
    second = button('Clear the marks');
    document.body.append(root);
    attachTooltips(root, abort.signal);
  });

  afterEach(() => {
    abort.abort();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('keeps one note while the pointer travels between buttons, then hides it', () => {
    pointer(first, 'pointerover');
    expect(tip().textContent).toBe('Move the chart');
    pointer(first, 'pointerout');
    vi.advanceTimersByTime(50);
    expect(shownFor(first)).toBe(true);
    pointer(second, 'pointerover');
    vi.advanceTimersByTime(500);
    expect(tip().textContent).toBe('Clear the marks');
    expect(shownFor(first)).toBe(false);
    pointer(second, 'pointerout');
    vi.advanceTimersByTime(500);
    expect(shownFor(second)).toBe(false);
  });

  it('dismisses on a key press that may change the view, but not on Tab', () => {
    pointer(first, 'pointerover');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(shownFor(first)).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(shownFor(first)).toBe(false);
  });

  it('on touch, a tap presses the button and a long press only explains it', () => {
    pointer(first, 'pointerdown', 'touch');
    pointer(first, 'pointerup', 'touch');
    first.click();
    expect(presses).toBe(1);
    expect(shownFor(first)).toBe(false);

    pointer(second, 'pointerdown', 'touch');
    vi.advanceTimersByTime(600);
    expect(shownFor(second)).toBe(true);
    pointer(second, 'pointerup', 'touch');
    second.click();
    expect(presses).toBe(1);
    vi.advanceTimersByTime(3000);
    expect(shownFor(second)).toBe(false);

    second.click();
    expect(presses).toBe(2);
  });
});
