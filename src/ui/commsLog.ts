import { t } from '../i18n/index.ts';
import {
  formatClock,
  lamp,
  mechButton,
  pictogram,
  setLamp,
  setTip,
  stopCameraPointerPropagation,
} from './components.ts';
import type { Report } from './reports.ts';
import type { UiPreferenceStore } from './uiPreferences.ts';

/** Entries kept for review (the captain's log reads them too). */
export const COMMS_HISTORY_LIMIT = 200;
/** Default lifetime for temporary critical communication notifications, ms. */
export const CRITICAL_TOAST_DURATION_MS = 4500;
/** Maximum temporary critical notifications displayed simultaneously. */
export const CRITICAL_TOAST_LIMIT = 3;
/** Lines visible in the compact (not expanded) log. */
const COMPACT_LINES = 4;
/** Identical messages within this many simulated seconds are folded into one line. */
const REPEAT_WINDOW_S = 8;

export interface CommsLogOptions {
  readonly startTimeS?: number | undefined;
  readonly toastDurationMs?: number;
  readonly maxToasts?: number;
}

export interface CommsEntry {
  readonly timeS: number;
  readonly source: string;
  readonly message: string;
  readonly category: Report['category'];
  count: number;
  element: HTMLLIElement | null;
}

interface ActiveToast {
  readonly entry: CommsEntry;
  readonly element: HTMLDivElement;
  timer: ReturnType<typeof setTimeout>;
}

let panelIdSeq = 0;

/**
 * Crew communication log: hidden by default behind a discrete naval toggle button,
 * expandable to review the history (F9), with adjustable opacity and temporary
 * notifications for critical alerts while hidden. DOM grows only when a report arrives.
 */
export class CommsLog {
  readonly element: HTMLElement;
  readonly entries: CommsEntry[] = [];
  readonly #panel: HTMLElement;
  readonly #list: HTMLOListElement;
  readonly #toasts: HTMLDivElement;
  readonly #toggleButton: HTMLButtonElement;
  readonly #lamp: HTMLSpanElement;
  readonly #prefs: UiPreferenceStore;
  readonly #listeners = new Set<(entry: CommsEntry) => void>();
  readonly #activeToasts: ActiveToast[] = [];
  readonly #toastDurationMs: number;
  readonly #maxToasts: number;
  readonly #startTimeS: number | undefined;
  #open = false;
  #expanded = false;
  #openedByHistory = false;
  #hasUnreadAlert = false;

  constructor(prefs: UiPreferenceStore, signal: AbortSignal, options: CommsLogOptions = {}) {
    this.#prefs = prefs;
    this.#startTimeS = options.startTimeS;
    this.#toastDurationMs = options.toastDurationMs ?? CRITICAL_TOAST_DURATION_MS;
    this.#maxToasts = options.maxToasts ?? CRITICAL_TOAST_LIMIT;

    const root = document.createElement('div');
    root.className = 'comms';
    root.dataset['open'] = 'false';
    root.dataset['expanded'] = 'false';

    const panelId = `comms-panel-${++panelIdSeq}`;

    // Discrete naval toggle button shown at top-left when panel is hidden (and to close when open).
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'comms-toggle mech';
    toggle.dataset['hud'] = 'comms-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', panelId);
    toggle.setAttribute('aria-label', t('comms.toggleOpenTip'));
    setTip(toggle, t('comms.toggleOpenTip'));
    const statusLamp = lamp('off');
    const icon = pictogram('comms');
    icon.classList.add('comms-toggle-icon');
    const toggleLabel = document.createElement('span');
    toggleLabel.className = 'comms-toggle-label';
    toggleLabel.textContent = t('comms.toggle');
    toggle.append(statusLamp, icon, toggleLabel);
    toggle.addEventListener('click', () => this.toggleOpen(), { signal });
    stopCameraPointerPropagation(toggle, signal);

    // Communications panel (hidden by default; smooth 200ms open/close transition).
    const panel = document.createElement('section');
    panel.id = panelId;
    panel.className = 'comms-panel hud-plate';
    panel.dataset['hud'] = 'comms-panel';
    panel.setAttribute('aria-label', t('comms.label'));
    panel.setAttribute('aria-hidden', 'true');
    panel.dataset['interactive'] = '';
    stopCameraPointerPropagation(panel, signal);

    const head = document.createElement('div');
    head.className = 'comms-head';
    const title = document.createElement('span');
    title.className = 'engraved';
    title.textContent = t('comms.title');
    const opacity = document.createElement('input');
    opacity.type = 'range';
    opacity.min = '30';
    opacity.max = '100';
    opacity.value = String(Math.round(prefs.value.logOpacity * 100));
    opacity.setAttribute('aria-label', t('comms.opacity'));
    opacity.addEventListener(
      'input',
      () => {
        const value = opacity.valueAsNumber / 100;
        root.style.setProperty('--comms-opacity', String(value));
        prefs.update({ logOpacity: value });
      },
      { signal },
    );
    const collapse = mechButton(
      {
        label: prefs.value.logCollapsed ? '▾' : '▴',
        ariaLabel: t('comms.collapseAria'),
        tip: t('comms.collapseTip'),
        toggle: true,
        onPress: () => this.setCollapsed(!(root.dataset['collapsed'] === 'true')),
      },
      signal,
    );
    const history = mechButton(
      {
        label: t('comms.history'),
        ariaLabel: t('comms.historyTip'),
        tip: t('comms.historyTip'),
        keyHint: 'F9',
        toggle: true,
        onPress: () => this.toggleExpanded(),
      },
      signal,
    );
    const close = mechButton(
      {
        label: '×',
        ariaLabel: t('comms.closeAria'),
        tip: t('comms.toggleCloseTip'),
        onPress: () => this.setOpen(false),
      },
      signal,
    );
    close.dataset['hud'] = 'comms-close';
    head.append(title, opacity, history, collapse, close);

    this.#list = document.createElement('ol');
    this.#list.className = 'comms-list';
    this.#list.setAttribute('role', 'log');
    this.#list.setAttribute('aria-live', 'polite');
    panel.append(head, this.#list);

    // Temporary notifications for critical communications while the panel is hidden.
    const toasts = document.createElement('div');
    toasts.className = 'comms-toasts';
    toasts.dataset['hud'] = 'comms-toasts';
    toasts.setAttribute('role', 'status');
    toasts.setAttribute('aria-live', 'assertive');
    toasts.setAttribute('aria-label', t('comms.toastsRegion'));
    toasts.hidden = true;

    root.append(toggle, panel, toasts);
    root.style.setProperty('--comms-opacity', String(prefs.value.logOpacity));

    this.element = root;
    this.#panel = panel;
    this.#toasts = toasts;
    this.#toggleButton = toggle;
    this.#lamp = statusLamp;
    this.#opacityInput = opacity;
    this.#collapseButton = collapse;
    this.#historyButton = history;
    this.#applyCollapsed(prefs.value.logCollapsed);

    const unsubscribe = prefs.subscribe((next) => {
      const pct = String(Math.round(next.logOpacity * 100));
      if (this.#opacityInput.value !== pct) this.#opacityInput.value = pct;
      root.style.setProperty('--comms-opacity', String(next.logOpacity));
      if ((root.dataset['collapsed'] === 'true') !== next.logCollapsed) {
        this.#applyCollapsed(next.logCollapsed);
      }
    });
    signal.addEventListener(
      'abort',
      () => {
        unsubscribe();
        this.#clearToasts();
      },
      { once: true },
    );
  }

  readonly #opacityInput: HTMLInputElement;
  readonly #collapseButton: HTMLButtonElement;
  readonly #historyButton: HTMLButtonElement;

  get open(): boolean {
    return this.#open;
  }

  get expanded(): boolean {
    return this.#expanded;
  }

  onEntry(listener: (entry: CommsEntry) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  setOpen(open: boolean): void {
    if (open === this.#open) return;
    this.#openedByHistory = false;
    this.#setOpenState(open);
    if (!open && this.#expanded) this.#setExpandedState(false);
  }

  toggleOpen(): void {
    this.setOpen(!this.#open);
  }

  setCollapsed(collapsed: boolean): void {
    this.#applyCollapsed(collapsed);
    this.#prefs.update({ logCollapsed: collapsed });
  }

  #setOpenState(open: boolean): void {
    this.#open = open;
    this.element.dataset['open'] = String(open);
    this.#toggleButton.setAttribute('aria-expanded', String(open));
    const tip = open ? t('comms.toggleCloseTip') : t('comms.toggleOpenTip');
    this.#toggleButton.setAttribute('aria-label', tip);
    setTip(this.#toggleButton, tip);
    this.#panel.setAttribute('aria-hidden', String(!open));
    if (open) {
      this.#hasUnreadAlert = false;
      this.#clearToasts();
      setLamp(this.#lamp, 'on');
    } else {
      setLamp(this.#lamp, this.#hasUnreadAlert ? 'alert' : 'off');
    }
  }

  #setExpandedState(expanded: boolean): void {
    this.#expanded = expanded;
    this.element.dataset['expanded'] = String(expanded);
    this.#historyButton.setAttribute('aria-pressed', String(expanded));
    if (expanded && this.element.dataset['collapsed'] === 'true') this.setCollapsed(false);
    this.#trim();
    if (expanded) this.#list.scrollTop = this.#list.scrollHeight;
  }

  #applyCollapsed(collapsed: boolean): void {
    this.element.dataset['collapsed'] = String(collapsed);
    this.#collapseButton.setAttribute('aria-pressed', String(collapsed));
    const label = this.#collapseButton.firstElementChild;
    if (label) label.textContent = collapsed ? '▾' : '▴';
    if (collapsed && this.#expanded) {
      this.#openedByHistory = false;
      this.#setExpandedState(false);
    }
    this.#trim();
  }

  toggleExpanded(): void {
    if (!this.#open) {
      this.#openedByHistory = true;
      this.#setOpenState(true);
      this.#setExpandedState(true);
      return;
    }
    if (this.#expanded && this.#openedByHistory) {
      this.#openedByHistory = false;
      this.#setExpandedState(false);
      this.#setOpenState(false);
      return;
    }
    this.#openedByHistory = false;
    this.#setExpandedState(!this.#expanded);
  }

  add(report: Report): void {
    const last = this.entries.at(-1);
    if (
      last &&
      last.message === report.message &&
      last.source === report.source &&
      report.timeS - last.timeS <= REPEAT_WINDOW_S
    ) {
      last.count++;
      if (last.element) this.#updateRepeatBadge(last.element, last.count);
      if (!this.#open && (report.category === 'alert' || report.category === 'event')) {
        this.#showCriticalToast(last);
        if (report.category === 'alert') {
          this.#hasUnreadAlert = true;
          setLamp(this.#lamp, 'alert');
        }
      }
      return;
    }
    const entry: CommsEntry = { ...report, count: 1, element: null };
    this.entries.push(entry);
    if (this.entries.length > COMMS_HISTORY_LIMIT) this.entries.shift()?.element?.remove();
    entry.element = this.#render(entry);
    this.#list.append(entry.element);
    this.#trim();
    if (this.#expanded) this.#list.scrollTop = this.#list.scrollHeight;
    if (!this.#open && (report.category === 'alert' || report.category === 'event')) {
      this.#showCriticalToast(entry);
      if (report.category === 'alert') {
        this.#hasUnreadAlert = true;
        setLamp(this.#lamp, 'alert');
      }
    }
    for (const listener of this.#listeners) listener(entry);
  }

  #showCriticalToast(entry: CommsEntry): void {
    const existing = this.#activeToasts.find((toast) => toast.entry === entry);
    if (existing) {
      clearTimeout(existing.timer);
      this.#updateRepeatBadge(existing.element, entry.count);
      existing.timer = setTimeout(() => this.#removeToast(existing), this.#toastDurationMs);
      return;
    }
    while (this.#activeToasts.length >= this.#maxToasts) {
      const oldest = this.#activeToasts.shift();
      if (oldest) {
        clearTimeout(oldest.timer);
        oldest.element.remove();
      }
    }
    const item = document.createElement('div');
    item.className = 'comms-toast';
    item.dataset['category'] = entry.category;
    const time = document.createElement('time');
    time.textContent = formatClock(entry.timeS, this.#startTimeS);
    const source = document.createElement('span');
    source.className = 'src';
    source.textContent = entry.source;
    const message = document.createElement('span');
    message.className = 'msg';
    message.textContent = entry.message;
    item.append(time, source, message);
    if (entry.count > 1) this.#updateRepeatBadge(item, entry.count);
    this.#toasts.append(item);
    this.#toasts.hidden = false;
    const record: ActiveToast = {
      entry,
      element: item,
      timer: setTimeout(() => this.#removeToast(record), this.#toastDurationMs),
    };
    this.#activeToasts.push(record);
  }

  #removeToast(target: ActiveToast): void {
    const idx = this.#activeToasts.indexOf(target);
    if (idx >= 0) this.#activeToasts.splice(idx, 1);
    clearTimeout(target.timer);
    target.element.remove();
    if (this.#activeToasts.length === 0) this.#toasts.hidden = true;
  }

  #clearToasts(): void {
    for (const toast of this.#activeToasts) {
      clearTimeout(toast.timer);
      toast.element.remove();
    }
    this.#activeToasts.length = 0;
    this.#toasts.hidden = true;
  }

  #updateRepeatBadge(container: HTMLElement, count: number): void {
    let repeat = container.querySelector('.repeat');
    if (!repeat) {
      repeat = document.createElement('span');
      repeat.className = 'repeat';
      container.querySelector('.msg')?.append(' ', repeat);
    }
    repeat.textContent = `×${count}`;
  }

  /** Compact mode keeps only the latest lines in the DOM-visible area. */
  #trim(): void {
    const visible = this.#expanded
      ? COMMS_HISTORY_LIMIT
      : this.element.dataset['collapsed'] === 'true'
        ? 1
        : COMPACT_LINES;
    const first = Math.max(0, this.entries.length - visible);
    this.entries.forEach((entry, index) => {
      if (entry.element) entry.element.hidden = index < first;
    });
  }

  #render(entry: CommsEntry): HTMLLIElement {
    const item = document.createElement('li');
    item.className = 'comms-entry';
    item.dataset['category'] = entry.category;
    const time = document.createElement('time');
    time.textContent = formatClock(entry.timeS, this.#startTimeS);
    const source = document.createElement('span');
    source.className = 'src';
    source.textContent = entry.source;
    const message = document.createElement('span');
    message.className = 'msg';
    message.textContent = entry.message;
    item.append(time, source, message);
    return item;
  }
}
