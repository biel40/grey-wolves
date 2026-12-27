/**
 * Floating `data-tip` tooltips: one note per panel, shown in the browser's top layer (Popover API)
 * so that no ancestor overflow, filter or stacking context can clip or cover it.
 */

const GAP_PX = 8;
const EDGE_PX = 8;
const HIDE_DELAY_MS = 100;
const LONG_PRESS_MS = 500;
const TOUCH_LINGER_MS = 1800;
const TOUCH_SLOP_PX = 10;

export type AnchorBox = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;

export interface BoxSize {
  readonly width: number;
  readonly height: number;
}

/** Below the anchor unless only the space above holds it; always kept inside the viewport. */
export function placeTooltip(
  anchor: AnchorBox,
  size: BoxSize,
  viewport: BoxSize,
): { left: number; top: number } {
  const clamp = (value: number, max: number) => Math.max(EDGE_PX, Math.min(value, max));
  const roomBelow = viewport.height - EDGE_PX - anchor.bottom - GAP_PX;
  const roomAbove = anchor.top - GAP_PX - EDGE_PX;
  const below = size.height <= roomBelow || roomBelow >= roomAbove;
  return {
    left: clamp(
      (anchor.left + anchor.right - size.width) / 2,
      viewport.width - size.width - EDGE_PX,
    ),
    top: clamp(
      below ? anchor.bottom + GAP_PX : anchor.top - GAP_PX - size.height,
      viewport.height - size.height - EDGE_PX,
    ),
  };
}

let layerCount = 0;

const anchorOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null;

/**
 * Hover and keyboard focus show the tooltip; on touch a long press shows it without pressing the
 * button. The note lives inside `root`, so it leaves the screen with the panel.
 */
export function attachTooltips(root: HTMLElement, signal: AbortSignal): void {
  const tip = document.createElement('div');
  tip.className = 'ui-tooltip paper';
  tip.id = `ui-tooltip-${++layerCount}`;
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('popover', 'manual');
  root.append(tip);

  let anchor: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let press: { target: HTMLElement; x: number; y: number } | null = null;
  let longPressed: HTMLElement | null = null;

  const later = (action: () => void, delayMs: number): void => {
    clearTimeout(timer);
    timer = setTimeout(action, delayMs);
  };

  const hide = (): void => {
    clearTimeout(timer);
    anchor?.removeAttribute('aria-describedby');
    anchor = null;
    if (tip.isConnected) tip.togglePopover?.(false);
  };

  const show = (next: HTMLElement): void => {
    clearTimeout(timer);
    if (!next.isConnected) return;
    anchor?.removeAttribute('aria-describedby');
    anchor = next;
    anchor.setAttribute('aria-describedby', tip.id);
    tip.textContent = anchor.dataset['tip'] ?? '';
    // Measure away from the window edges so the previous position cannot squeeze the text.
    tip.style.left = '0px';
    tip.style.top = '0px';
    tip.togglePopover?.(true);
    const { left, top } = placeTooltip(
      anchor.getBoundingClientRect(),
      { width: tip.offsetWidth, height: tip.offsetHeight },
      {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
    );
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  };

  const hideOrReturnToFocus = (): void => {
    const focused = root.querySelector<HTMLElement>('[data-tip]:focus-visible');
    if (focused) show(focused);
    else hide();
  };

  root.addEventListener(
    'pointerover',
    (event) => {
      const next = anchorOf(event.target);
      if (event.pointerType === 'touch' || !next) return;
      if (!next.contains(event.relatedTarget as Node | null)) show(next);
    },
    { signal },
  );
  root.addEventListener(
    'pointerout',
    (event) => {
      const from = anchorOf(event.target);
      if (event.pointerType === 'touch' || !from) return;
      if (!from.contains(event.relatedTarget as Node | null)) {
        later(hideOrReturnToFocus, HIDE_DELAY_MS);
      }
    },
    { signal },
  );
  root.addEventListener(
    'focusin',
    (event) => {
      const next = anchorOf(event.target);
      if (next?.matches(':focus-visible')) show(next);
    },
    { signal },
  );
  root.addEventListener(
    'focusout',
    (event) => {
      if (anchor && anchorOf(event.target) === anchor) later(hide, HIDE_DELAY_MS);
    },
    { signal },
  );

  root.addEventListener(
    'pointerdown',
    (event) => {
      longPressed = null;
      press = null;
      if (event.pointerType !== 'touch') return;
      hide();
      const target = anchorOf(event.target);
      if (!target) return;
      press = { target, x: event.clientX, y: event.clientY };
      later(() => {
        longPressed = target;
        show(target);
      }, LONG_PRESS_MS);
    },
    { signal, capture: true },
  );
  root.addEventListener(
    'pointermove',
    (event) => {
      if (!press || longPressed) return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > TOUCH_SLOP_PX) {
        press = null;
        clearTimeout(timer);
      }
    },
    { signal },
  );
  const release = (): void => {
    if (!press) return;
    press = null;
    if (longPressed) later(hide, TOUCH_LINGER_MS);
    else clearTimeout(timer);
  };
  root.addEventListener('pointerup', release, { signal });
  root.addEventListener('pointercancel', release, { signal });
  root.addEventListener(
    'click',
    (event) => {
      if (longPressed && longPressed === anchorOf(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
      longPressed = null;
    },
    { signal, capture: true },
  );
  root.addEventListener(
    'contextmenu',
    (event) => {
      if (press || longPressed) event.preventDefault();
    },
    { signal },
  );

  // Keys can switch station, open a menu or hide the HUD under a resting pointer.
  window.addEventListener(
    'keydown',
    (event) => {
      longPressed = null;
      if (event.key !== 'Tab' && event.key !== 'Shift') hide();
    },
    { signal, capture: true },
  );
  window.addEventListener('resize', hide, { signal });
  signal.addEventListener('abort', hide, { once: true });
}
