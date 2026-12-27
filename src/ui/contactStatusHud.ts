import { t, type MessageKey } from '../i18n/index.ts';
import type { ShipSurvivalState } from '../simulation/structuralDamage.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import {
  lamp,
  setLamp,
  setTip,
  stopCameraPointerPropagation,
  type LampState,
} from './components.ts';
import { setText } from './dom.ts';
import { formatHeading, headingDisplayUnits, speedDisplayUnits } from './format.ts';
import {
  cycleContactSelection,
  resolveObservedContact,
  type NavalContactStatus,
} from './contactStatusModel.ts';
import { periscopeOptics } from './stations.ts';
import type { HudView } from './stationPanels.ts';

const SURVIVAL_KEY: Readonly<Record<ShipSurvivalState, MessageKey>> = Object.freeze({
  OPERATIONAL: 'contact.status.operational',
  DAMAGED: 'contact.status.damaged',
  CRITICAL: 'contact.status.critical',
  DOOMED: 'contact.status.doomed',
  SUNK: 'contact.status.sunk',
});

const SURVIVAL_LAMP: Readonly<Record<ShipSurvivalState, LampState>> = Object.freeze({
  OPERATIONAL: 'ok',
  DAMAGED: 'warn',
  CRITICAL: 'warn',
  DOOMED: 'alert',
  SUNK: 'off',
});

function formatRangeShort(rangeM: number): string {
  if (rangeM >= 1000) return `${(rangeM / 1000).toFixed(1)} km`;
  return `${Math.round(rangeM / 10) * 10} m`;
}

function formatPhysicalCues(status: NavalContactStatus): string {
  if (status.survivalState === 'SUNK') {
    return t('contact.cue.sunk');
  }
  const parts: string[] = [];
  if (status.convoyType === 'flower') parts.push(t('contact.flower'));
  const absList = Math.abs(status.listDeg);
  if (absList >= 3) {
    const side = status.listDeg >= 0 ? t('deckGun.stbd') : t('deckGun.port');
    parts.push(t('contact.cue.list', { deg: Math.round(absList), side }));
  }
  if (status.trimDeg >= 4) {
    parts.push(t('contact.cue.bowDown'));
  } else if (status.trimDeg <= -4) {
    parts.push(t('contact.cue.sternDown'));
  }
  if (status.broken) {
    parts.push(t('contact.cue.broken'));
  } else if (status.floodingActive) {
    parts.push(t('contact.cue.flooding'));
  }
  if (status.onFire) {
    parts.push(t('contact.cue.fire'));
  }
  if (status.immobilized) {
    parts.push(t('contact.cue.noPropulsion'));
  } else {
    const kn = speedDisplayUnits(status.speedMps);
    parts.push(kn > 0 ? t('contact.cue.speed', { kn }) : t('contact.cue.stopped'));
  }
  return parts.slice(0, 3).join(' · ');
}

/**
 * Compact Silent Hunter III/IV style contextual naval contact card.
 * Appears only when observing or selecting a surface contact; displays real simulation
 * survival state (Operativo / Dañado / Daños críticos / Hundimiento irreversible / Hundido)
 * and physical observations without arcade HP bars. DOM writes happen only on value change.
 */
export class NavalContactHud {
  readonly element: HTMLElement;
  readonly #nameEl: HTMLElement;
  readonly #metaEl: HTMLElement;
  readonly #statusWrap: HTMLElement;
  readonly #statusLamp: HTMLSpanElement;
  readonly #statusText: HTMLElement;
  readonly #cuesEl: HTMLElement;
  readonly #cycleBtn: HTMLButtonElement;
  #pinnedShipId: string | null = null;
  #lastSnapshot: SimulationSnapshot | null = null;
  #lastKey = '';
  #lastVisible = false;
  readonly #maxRangeM: number | undefined;

  constructor(signal: AbortSignal, maxRangeM?: number) {
    this.#maxRangeM = maxRangeM;
    const root = document.createElement('aside');
    root.className = 'contact-status hud-plate';
    root.dataset['hud'] = 'contact-status';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.setAttribute('aria-label', t('contact.region'));
    root.hidden = true;
    stopCameraPointerPropagation(root, signal);

    const head = document.createElement('div');
    head.className = 'contact-status-head';

    const ident = document.createElement('div');
    ident.className = 'contact-status-ident';
    this.#nameEl = document.createElement('span');
    this.#nameEl.className = 'contact-status-name';
    this.#nameEl.dataset['contact'] = 'name';
    this.#metaEl = document.createElement('span');
    this.#metaEl.className = 'contact-status-meta';
    this.#metaEl.dataset['contact'] = 'meta';
    ident.append(this.#nameEl, this.#metaEl);

    const cycleBtn = document.createElement('button');
    cycleBtn.type = 'button';
    cycleBtn.className = 'contact-status-cycle';
    cycleBtn.dataset['contact'] = 'cycle';
    cycleBtn.textContent = '▸';
    cycleBtn.setAttribute('aria-label', t('contact.cycleTip'));
    setTip(cycleBtn, t('contact.cycleTip'));
    cycleBtn.hidden = true;
    cycleBtn.addEventListener(
      'click',
      () => {
        if (!this.#lastSnapshot) return;
        this.#pinnedShipId = cycleContactSelection(
          this.#lastSnapshot.ships,
          this.#lastSnapshot.submarine,
          this.#pinnedShipId,
          this.#maxRangeM,
        );
      },
      { signal },
    );
    this.#cycleBtn = cycleBtn;
    head.append(ident, cycleBtn);

    const statusWrap = document.createElement('div');
    statusWrap.className = 'contact-status-state';
    statusWrap.dataset['contact'] = 'state-wrap';
    this.#statusLamp = lamp('off');
    this.#statusText = document.createElement('span');
    this.#statusText.className = 'contact-status-label';
    this.#statusText.dataset['contact'] = 'status';
    statusWrap.append(this.#statusLamp, this.#statusText);
    this.#statusWrap = statusWrap;

    this.#cuesEl = document.createElement('div');
    this.#cuesEl.className = 'contact-status-cues';
    this.#cuesEl.dataset['contact'] = 'cues';

    root.append(head, statusWrap, this.#cuesEl);
    this.element = root;
  }

  /** Selects a specific contact by id (or null to return to automatic sightline observation). */
  selectContact(shipId: string | null): void {
    this.#pinnedShipId = shipId;
  }

  update(snapshot: SimulationSnapshot, view: HudView, overlayOpen: boolean): void {
    this.#lastSnapshot = snapshot;
    const submerged =
      this.#maxRangeM !== undefined &&
      snapshot.diveState !== 'surfaced' &&
      periscopeOptics(snapshot) !== 'up';
    if (overlayOpen || view.cinematic || submerged) {
      this.#setVisible(false);
      return;
    }

    const opticsUp = view.station !== 'periscope' || periscopeOptics(snapshot) === 'up';
    const status = resolveObservedContact({
      ships: snapshot.ships,
      submarine: snapshot.submarine,
      cameraPose: view.cameraPose,
      station: view.station,
      opticsUp,
      magnification:
        view.station === 'deckGun' ? (view.deckGunMagnification ?? 1) : view.magnification,
      pinnedShipId: this.#pinnedShipId,
      maxRangeM: this.#maxRangeM,
    });

    if (!status) {
      this.#setVisible(false);
      return;
    }

    this.#setVisible(true);
    const bearingText = formatHeading(headingDisplayUnits(status.bearingDeg));
    const rangeText = formatRangeShort(status.rangeM);
    const cuesText = formatPhysicalCues(status);
    const multi = status.visibleContacts > 1;
    const key = `${status.shipId}|${status.survivalState}|${bearingText}|${rangeText}|${cuesText}|${multi}`;
    if (key === this.#lastKey) return;
    this.#lastKey = key;

    this.element.dataset['survival'] = status.survivalState;
    this.#statusWrap.dataset['survival'] = status.survivalState;
    setText(this.#nameEl, status.name);
    setText(this.#metaEl, `${bearingText} · ${rangeText}`);
    setLamp(this.#statusLamp, SURVIVAL_LAMP[status.survivalState]);
    setText(this.#statusText, t(SURVIVAL_KEY[status.survivalState]));
    setText(this.#cuesEl, cuesText);
    this.#cycleBtn.hidden = !multi;
  }

  #setVisible(visible: boolean): void {
    if (visible === this.#lastVisible) return;
    this.#lastVisible = visible;
    this.element.hidden = !visible;
    if (!visible) this.#lastKey = '';
  }
}
