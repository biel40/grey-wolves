import { t } from '../i18n/index.ts';
import { formatClock, mechButton } from './components.ts';
import type { Report } from './reports.ts';
import type { UiPreferenceStore } from './uiPreferences.ts';

/** Entries kept for review (the captain's log reads them too). */
export const COMMS_HISTORY_LIMIT = 200;
/** Lines visible in the compact (not expanded) log. */
const COMPACT_LINES = 4;
/** Identical messages within this many simulated seconds are folded into one line. */
const REPEAT_WINDOW_S = 8;

export interface CommsEntry {
  readonly timeS: number;
  readonly source: string;
  readonly message: string;
  readonly category: Report['category'];
  count: number;
  element: HTMLLIElement | null;
}

/**
 * Crew communication log: compact by default, collapsible to one line, expandable to review
 * the history (F9), with adjustable opacity. DOM grows only when a report arrives.
 */
export class CommsLog {
  readonly element: HTMLElement;
  readonly entries: CommsEntry[] = [];
  readonly #list: HTMLOListElement;
  readonly #prefs: UiPreferenceStore;
  readonly #listeners = new Set<(entry: CommsEntry) => void>();
  #expanded = false;

  constructor(prefs: UiPreferenceStore, signal: AbortSignal) {
    this.#prefs = prefs;
    const root = document.createElement('section');
    root.className = 'comms hud-plate';
    root.setAttribute('aria-label', t('comms.label'));
    root.dataset['interactive'] = '';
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
    head.append(title, opacity, history, collapse);
    this.#list = document.createElement('ol');
    this.#list.className = 'comms-list';
    this.#list.setAttribute('role', 'log');
    this.#list.setAttribute('aria-live', 'polite');
    root.append(head, this.#list);
    root.style.setProperty('--comms-opacity', String(prefs.value.logOpacity));
    this.element = root;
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
    signal.addEventListener('abort', unsubscribe, { once: true });
  }

  readonly #opacityInput: HTMLInputElement;
  readonly #collapseButton: HTMLButtonElement;
  readonly #historyButton: HTMLButtonElement;

  get expanded(): boolean {
    return this.#expanded;
  }

  onEntry(listener: (entry: CommsEntry) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  setCollapsed(collapsed: boolean): void {
    this.#applyCollapsed(collapsed);
    this.#prefs.update({ logCollapsed: collapsed });
  }

  #applyCollapsed(collapsed: boolean): void {
    this.element.dataset['collapsed'] = String(collapsed);
    this.#collapseButton.setAttribute('aria-pressed', String(collapsed));
    const label = this.#collapseButton.firstElementChild;
    if (label) label.textContent = collapsed ? '▾' : '▴';
    if (collapsed && this.#expanded) this.toggleExpanded();
    this.#trim();
  }

  toggleExpanded(): void {
    this.#expanded = !this.#expanded;
    this.element.dataset['expanded'] = String(this.#expanded);
    this.#historyButton.setAttribute('aria-pressed', String(this.#expanded));
    if (this.#expanded && this.element.dataset['collapsed'] === 'true') this.setCollapsed(false);
    this.#trim();
    this.#list.scrollTop = this.#list.scrollHeight;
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
      if (last.element) {
        let repeat = last.element.querySelector('.repeat');
        if (!repeat) {
          repeat = document.createElement('span');
          repeat.className = 'repeat';
          last.element.querySelector('.msg')?.append(' ', repeat);
        }
        repeat.textContent = `×${last.count}`;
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
    for (const listener of this.#listeners) listener(entry);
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
    time.textContent = formatClock(entry.timeS);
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
