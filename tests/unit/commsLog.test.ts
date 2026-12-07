// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../src/i18n/index.ts';
import { CommsLog, type CommsLogOptions } from '../../src/ui/commsLog.ts';
import { UiPreferenceStore } from '../../src/ui/uiPreferences.ts';

function createComms(options?: CommsLogOptions) {
  setLocale('es');
  const controller = new AbortController();
  const prefs = new UiPreferenceStore(null);
  const log = new CommsLog(prefs, controller.signal, options);
  document.body.append(log.element);
  return {
    log,
    prefs,
    dispose: () => {
      controller.abort();
      log.element.remove();
    },
  };
}

describe('CommsLog', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('starts hidden by default with a discrete toggle button and no visible toast container', () => {
    const { log, dispose } = createComms();
    const toggle = log.element.querySelector<HTMLButtonElement>('[data-hud="comms-toggle"]')!;
    const panel = log.element.querySelector<HTMLElement>('[data-hud="comms-panel"]')!;
    const toasts = log.element.querySelector<HTMLElement>('[data-hud="comms-toasts"]')!;

    expect(log.open).toBe(false);
    expect(log.expanded).toBe(false);
    expect(log.element.dataset['open']).toBe('false');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.getAttribute('aria-hidden')).toBe('true');
    expect(toasts.hidden).toBe(true);
    dispose();
  });

  it('opens and closes manually via the discrete toggle button and panel close button', () => {
    const { log, dispose } = createComms();
    const toggle = log.element.querySelector<HTMLButtonElement>('[data-hud="comms-toggle"]')!;
    const panel = log.element.querySelector<HTMLElement>('[data-hud="comms-panel"]')!;
    const close = log.element.querySelector<HTMLButtonElement>('[data-hud="comms-close"]')!;

    toggle.click();
    expect(log.open).toBe(true);
    expect(log.element.dataset['open']).toBe('true');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.getAttribute('aria-hidden')).toBe('false');

    close.click();
    expect(log.open).toBe(false);
    expect(log.element.dataset['open']).toBe('false');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.getAttribute('aria-hidden')).toBe('true');

    toggle.click();
    expect(log.open).toBe(true);
    toggle.click();
    expect(log.open).toBe(false);
    dispose();
  });

  it('supports F9 history access from hidden state and closes back on second F9 press', () => {
    const { log, dispose } = createComms();

    // F9 while hidden: opens directly in expanded history mode.
    log.toggleExpanded();
    expect(log.open).toBe(true);
    expect(log.expanded).toBe(true);
    expect(log.element.dataset['open']).toBe('true');
    expect(log.element.dataset['expanded']).toBe('true');

    // Second F9: closes back to hidden.
    log.toggleExpanded();
    expect(log.open).toBe(false);
    expect(log.expanded).toBe(false);
    expect(log.element.dataset['open']).toBe('false');
    expect(log.element.dataset['expanded']).toBe('false');
    dispose();
  });

  it('toggles history without hiding the panel when the panel was opened manually', () => {
    const { log, dispose } = createComms();

    log.setOpen(true);
    expect(log.open).toBe(true);
    expect(log.expanded).toBe(false);

    log.toggleExpanded();
    expect(log.open).toBe(true);
    expect(log.expanded).toBe(true);

    log.toggleExpanded();
    expect(log.open).toBe(true);
    expect(log.expanded).toBe(false);
    dispose();
  });

  it('records communications and notifies listeners while hidden without showing toasts for routine reports', () => {
    const { log, dispose } = createComms();
    const received: string[] = [];
    log.onEntry((entry) => received.push(entry.message));

    log.add({ timeS: 10, source: 'Timonel', message: 'Rumbo 090', category: 'order' });
    log.add({ timeS: 14, source: 'Puente', message: 'Horizonte despejado', category: 'report' });

    expect(log.open).toBe(false);
    expect(log.entries.length).toBe(2);
    expect(received).toEqual(['Rumbo 090', 'Horizonte despejado']);
    expect(log.element.querySelectorAll('.comms-entry').length).toBe(2);
    expect(log.element.querySelector<HTMLElement>('[data-hud="comms-toasts"]')!.hidden).toBe(true);
    dispose();
  });

  it('shows temporary notifications for critical alerts while hidden without auto-opening the panel', () => {
    vi.useFakeTimers();
    const { log, dispose } = createComms({ toastDurationMs: 4000, maxToasts: 2 });
    const toasts = log.element.querySelector<HTMLElement>('[data-hud="comms-toasts"]')!;
    const lampEl = log.element.querySelector<HTMLElement>('.comms-toggle .lamp')!;

    log.add({
      timeS: 20,
      source: 'Jefe de máquinas',
      message: 'Inmersión de emergencia',
      category: 'alert',
    });

    // Panel stays hidden, toast is shown, lamp signals alert.
    expect(log.open).toBe(false);
    expect(toasts.hidden).toBe(false);
    expect(toasts.querySelectorAll('.comms-toast').length).toBe(1);
    expect(toasts.textContent).toContain('Inmersión de emergencia');
    expect(lampEl.dataset['lamp']).toBe('alert');

    // Repeated critical alert folds into the active toast and refreshes its lifetime.
    vi.advanceTimersByTime(3000);
    log.add({
      timeS: 23,
      source: 'Jefe de máquinas',
      message: 'Inmersión de emergencia',
      category: 'alert',
    });
    expect(toasts.querySelectorAll('.comms-toast').length).toBe(1);
    expect(toasts.textContent).toContain('×2');

    // Still visible after 2s (timer was refreshed), dismissed after full 4s.
    vi.advanceTimersByTime(2000);
    expect(toasts.hidden).toBe(false);
    vi.advanceTimersByTime(2100);
    expect(toasts.querySelectorAll('.comms-toast').length).toBe(0);
    expect(toasts.hidden).toBe(true);

    // Cap at maxToasts and clear immediately when opening the panel.
    log.add({ timeS: 40, source: 'Control', message: 'Alerta 1', category: 'alert' });
    log.add({ timeS: 41, source: 'Control', message: 'Alerta 2', category: 'alert' });
    log.add({ timeS: 42, source: 'Control', message: 'Alerta 3', category: 'alert' });
    expect(toasts.querySelectorAll('.comms-toast').length).toBe(2);
    expect(toasts.textContent).not.toContain('Alerta 1');
    expect(toasts.textContent).toContain('Alerta 3');

    log.setOpen(true);
    expect(toasts.hidden).toBe(true);
    expect(toasts.querySelectorAll('.comms-toast').length).toBe(0);
    expect(lampEl.dataset['lamp']).toBe('on');
    dispose();
  });
});
