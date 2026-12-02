import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { t } from '../i18n/index.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import {
  pictogram,
  setDisabled,
  setPressed,
  setTip,
  stopCameraPointerPropagation,
} from './components.ts';
import { STATION_IDS, STATIONS, stationAvailability, type StationId } from './stations.ts';

export interface StationNavOptions {
  readonly bindings: KeyBindings;
  readonly onSelect: (id: StationId) => void;
  readonly signal: AbortSignal;
}

function formatStationTooltip(label: string, description: string): string {
  return description.toLocaleLowerCase().startsWith(label.toLocaleLowerCase())
    ? description
    : `${label} — ${description}`;
}

/**
 * Submarine station navigation bar: compact responsive grid of all ten stations with
 * standardized stroke icons, short readable names, discreet upper-right keycaps, restrained
 * aged-brass active highlight and localized tooltips.
 */
export class StationNav {
  readonly element: HTMLElement;
  readonly #bindings: KeyBindings;
  readonly #buttons = new Map<StationId, HTMLButtonElement>();
  #active: StationId | null = null;

  constructor(options: StationNavOptions) {
    this.#bindings = options.bindings;
    const { signal, onSelect } = options;

    const root = document.createElement('section');
    root.className = 'station-nav';
    root.dataset['hud'] = 'station-nav';
    root.dataset['collapsed'] = 'true';
    root.setAttribute('aria-label', t('hud.stationsHeading'));
    this.element = root;

    const head = document.createElement('div');
    head.className = 'station-nav-head';
    const heading = document.createElement('span');
    heading.className = 'station-nav-title';
    heading.textContent = t('hud.stationsHeading');

    const collapse = document.createElement('button');
    collapse.type = 'button';
    collapse.className = 'station-nav-collapse';
    collapse.textContent = '☰';
    collapse.setAttribute('aria-label', t('hud.showStations'));
    collapse.setAttribute('aria-pressed', 'false');
    setTip(collapse, t('hud.showStationsTip'));
    collapse.addEventListener(
      'click',
      () => {
        const collapsed = root.dataset['collapsed'] !== 'true';
        root.dataset['collapsed'] = String(collapsed);
        setPressed(collapse, !collapsed);
      },
      { signal },
    );
    head.append(heading, collapse);

    const selector = document.createElement('nav');
    selector.className = 'station-selector';
    selector.setAttribute('aria-label', t('hud.stations'));

    STATION_IDS.forEach((id, index) => {
      const info = STATIONS[id];
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'station-button';
      button.dataset['station'] = id;
      if (index === 0 || index === 6) button.dataset['tipAlign'] = 'start';
      button.setAttribute('aria-label', info.label);

      const keyText = info.action ? keyLabel(options.bindings, info.action) : '';
      setTip(button, formatStationTooltip(info.label, info.tooltip), keyText || undefined);

      if (keyText) {
        const keyBadge = document.createElement('span');
        keyBadge.className = 'station-key';
        keyBadge.setAttribute('aria-hidden', 'true');
        keyBadge.textContent = keyText;
        button.append(keyBadge);
      }

      const icon = pictogram(id);
      icon.classList.add('station-icon');

      const name = document.createElement('span');
      name.className = 'station-name';
      name.textContent = info.short;

      button.append(icon, name);
      button.addEventListener('click', () => onSelect(id), { signal });
      selector.append(button);
      this.#buttons.set(id, button);
    });

    root.append(head, selector);
    stopCameraPointerPropagation(root, signal);
  }

  /** Highlights the active station; skips redundant attribute writes. */
  setActive(id: StationId): void {
    if (this.#active === id) return;
    this.#active = id;
    for (const [sid, button] of this.#buttons) {
      const selected = sid === id;
      const value = String(selected);
      if (button.getAttribute('aria-current') !== value) {
        button.setAttribute('aria-current', value);
      }
    }
  }

  /** Synchronizes station availability (e.g. Bridge closed when submerged) and tooltips. */
  syncAvailability(snapshot: SimulationSnapshot): void {
    for (const [id, button] of this.#buttons) {
      const availability = stationAvailability(id, snapshot);
      setDisabled(button, !availability.available);
      const info = STATIONS[id];
      const keyText = info.action ? keyLabel(this.#bindings, info.action) : '';
      const tipText = availability.available
        ? formatStationTooltip(info.label, info.tooltip)
        : formatStationTooltip(info.label, availability.reason);
      setTip(button, tipText, keyText || undefined);
    }
  }
}
