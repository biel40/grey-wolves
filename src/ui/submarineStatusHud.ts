import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { t } from '../i18n/index.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import { isTorpedoDepthExceeded } from '../simulation/torpedoes.ts';
import {
  createTorpedoArmamentState,
  isBowAmmoCompletelyDepleted,
  tubeReloadProgress,
  type TorpedoTubeStatus,
} from '../simulation/torpedoSystem.ts';
import type { SimulationSnapshot, TorpedoDoorState } from '../simulation/types.ts';
import {
  pictogram,
  setDisabled,
  setPressed,
  setTip,
  stopCameraPointerPropagation,
} from './components.ts';
import { setText } from './dom.ts';
import {
  formatHeading,
  formatPeriscopeStatus,
  formatTorpedoDepthLimitMessage,
  formatTorpedoDoorState,
  formatTorpedoTubeStatus,
  getPeriscopeStatus,
  type PeriscopeStatus,
} from './format.ts';
import type { DepthGaugeZones } from './instruments.ts';

export type StatusTone = 'normal' | 'ok' | 'warn' | 'alert';
export type PropulsionMode = 'stopped' | 'diesel' | 'electric' | 'offline';

export interface SubmarineStatusHudOptions {
  readonly config: SubmarineConfig;
  readonly zones: DepthGaugeZones;
  readonly totalTorpedoes: number;
  readonly totalSternTorpedoes: number;
  readonly bindings: KeyBindings;
  readonly onTogglePeriscope: () => void;
  readonly onToggleTorpedoDoor: () => void;
  readonly signal: AbortSignal;
}

/** Splits localized `"Label · Value"` strings into distinct label and value parts. */
export function splitLabelValue(formatted: string): readonly [label: string, value: string] {
  const index = formatted.indexOf(' · ');
  if (index === -1) return [formatted, ''];
  return [formatted.slice(0, index), formatted.slice(index + 3)];
}

const BOW_TUBE_ROMAN = ['I', 'II', 'III', 'IV'] as const;

interface TubeIndicatorDom {
  readonly root: HTMLElement;
  readonly timer: HTMLOutputElement;
  readonly progressFill: HTMLElement;
  readonly roman: string;
  lastKey: string;
}

/**
 * Compact, content-driven submarine operational status HUD anchored bottom-right:
 * 1. Structural integrity & navigation safety (hull bar, stress badge, seabed & UKC).
 * 2. Operational systems (diesel/electric propulsion, ballast bar, signed trim).
 * 3. Equipment controls (periscope, torpedo tube doors with depth-lock state) & torpedo reserve.
 */
export class SubmarineStatusHud {
  readonly element: HTMLElement;
  readonly #config: SubmarineConfig;
  readonly #zones: DepthGaugeZones;
  readonly #bindings: KeyBindings;

  // Module 1: Structural & navigation safety
  readonly #structuralModule: HTMLElement;
  readonly #hullBlock: HTMLElement;
  readonly #hullOutput: HTMLOutputElement;
  readonly #hullBarFill: HTMLElement;
  readonly #stressBadge: HTMLElement;
  readonly #stressWarnIcon: SVGSVGElement;
  readonly #stressOutput: HTMLOutputElement;
  readonly #soundingBlock: HTMLElement;
  readonly #seabedDepthOutput: HTMLOutputElement;
  readonly #ukcOutput: HTMLOutputElement;
  readonly #ukcWarnIcon: SVGSVGElement;

  // Module 2: Operational systems
  readonly #propulsionRow: HTMLElement;
  readonly #propulsionOutput: HTMLOutputElement;
  readonly #propulsionIcons: Readonly<Record<PropulsionMode, SVGSVGElement>>;
  readonly #ballastRow: HTMLElement;
  readonly #ballastBarFill: HTMLElement;
  readonly #ballastOutput: HTMLOutputElement;
  readonly #trimRow: HTMLElement;
  readonly #trimIcon: SVGSVGElement;
  readonly #trimOutput: HTMLOutputElement;
  readonly #helmRow: HTMLElement;
  readonly #helmOutput: HTMLOutputElement;

  // Module 3: Equipment & torpedo status
  readonly #periscopeButton: HTMLButtonElement;
  readonly #periscopeName: HTMLElement;
  readonly #periscopeState: HTMLElement;
  readonly #torpedoDoorButton: HTMLButtonElement;
  readonly #torpedoDoorName: HTMLElement;
  readonly #torpedoDoorState: HTMLElement;
  readonly #torpedoDoorIcon: SVGSVGElement;
  readonly #torpedoDoorLockIcon: SVGSVGElement;
  readonly #ordnanceBlock: HTMLElement;
  readonly #tubeIndicators: readonly TubeIndicatorDom[];
  readonly #reserveRow: HTMLElement;
  readonly #reserveCount: HTMLOutputElement;

  // Dirty-check caches
  #lastHullKey = '';
  #lastStressKey = '';
  #lastSoundingKey = '';
  #lastPropulsionKey = '';
  #lastBallast = -1;
  #lastTrim = Number.NaN;
  #lastHelm = '';
  #lastPeriscopeStatus: PeriscopeStatus | null = null;
  #lastTorpedoDoor: TorpedoDoorState | null = null;
  #lastTorpedoDepthLocked: boolean | null = null;
  #lastReserveKey = '';

  constructor(options: SubmarineStatusHudOptions) {
    this.#config = options.config;
    this.#zones = options.zones;
    this.#bindings = options.bindings;
    const { signal } = options;

    const root = document.createElement('div');
    root.className = 'status-hud';
    root.dataset['hud'] = 'submarine-status';
    root.setAttribute('aria-label', t('hud.boatStatus'));
    this.element = root;

    const topGrid = document.createElement('div');
    topGrid.className = 'status-hud-top';

    // --- Module 1: Structural integrity & navigation safety ---
    const structural = document.createElement('section');
    structural.className = 'status-module status-module-structural';
    structural.dataset['hudModule'] = 'structural';
    structural.dataset['tone'] = 'normal';
    this.#structuralModule = structural;

    const structHead = document.createElement('div');
    structHead.className = 'status-module-head';
    const structTitle = document.createElement('span');
    structTitle.className = 'status-module-title';
    structTitle.textContent = t('hud.section.integrity');

    this.#stressBadge = document.createElement('span');
    this.#stressBadge.className = 'stress-badge';
    this.#stressBadge.dataset['tone'] = 'normal';
    this.#stressBadge.dataset['tipAlign'] = 'end';
    setTip(this.#stressBadge, t('hud.status.stressTip'));
    this.#stressWarnIcon = pictogram('warn');
    this.#stressWarnIcon.classList.add('status-inline-icon');
    this.#stressWarnIcon.style.display = 'none';
    this.#stressOutput = document.createElement('output');
    this.#stressOutput.className = 'stress-value';
    this.#stressOutput.dataset['hud'] = 'hull-stress';
    this.#stressBadge.append(this.#stressWarnIcon, this.#stressOutput);
    structHead.append(structTitle, this.#stressBadge);

    this.#hullBlock = document.createElement('div');
    this.#hullBlock.className = 'hull-block';
    this.#hullBlock.dataset['tone'] = 'ok';
    setTip(this.#hullBlock, t('hud.status.hullTip'));

    const hullRow = document.createElement('div');
    hullRow.className = 'metric-row';
    const hullLabel = document.createElement('span');
    hullLabel.className = 'metric-label';
    hullLabel.textContent = t('hud.status.hull');
    this.#hullOutput = document.createElement('output');
    this.#hullOutput.className = 'metric-value hull-value';
    this.#hullOutput.dataset['hud'] = 'hull-integrity';
    hullRow.append(hullLabel, this.#hullOutput);

    const hullBar = document.createElement('div');
    hullBar.className = 'status-bar hull-bar';
    hullBar.setAttribute('aria-hidden', 'true');
    this.#hullBarFill = document.createElement('span');
    this.#hullBarFill.className = 'status-bar-fill';
    hullBar.append(this.#hullBarFill);
    this.#hullBlock.append(hullRow, hullBar);

    this.#soundingBlock = document.createElement('div');
    this.#soundingBlock.className = 'seabed-grid';
    this.#soundingBlock.dataset['hud'] = 'seabed-sounding';
    this.#soundingBlock.dataset['tone'] = 'normal';

    const seabedCell = document.createElement('div');
    seabedCell.className = 'seabed-cell';
    setTip(seabedCell, t('hud.status.seabedTip'));
    const seabedLabel = document.createElement('span');
    seabedLabel.className = 'metric-label';
    seabedLabel.textContent = t('hud.status.seabed');
    this.#seabedDepthOutput = document.createElement('output');
    this.#seabedDepthOutput.className = 'metric-value seabed-value';
    this.#seabedDepthOutput.dataset['hud'] = 'seabed-depth';
    seabedCell.append(seabedLabel, this.#seabedDepthOutput);

    const ukcCell = document.createElement('div');
    ukcCell.className = 'seabed-cell seabed-cell-ukc';
    ukcCell.dataset['tipAlign'] = 'end';
    setTip(ukcCell, t('hud.status.ukcTip'));
    const ukcLabel = document.createElement('span');
    ukcLabel.className = 'metric-label';
    ukcLabel.textContent = t('hud.status.ukc');
    const ukcWrap = document.createElement('span');
    ukcWrap.className = 'ukc-value-wrap';
    this.#ukcWarnIcon = pictogram('warn');
    this.#ukcWarnIcon.classList.add('status-inline-icon');
    this.#ukcWarnIcon.style.display = 'none';
    this.#ukcOutput = document.createElement('output');
    this.#ukcOutput.className = 'metric-value ukc-value';
    this.#ukcOutput.dataset['hud'] = 'under-keel-clearance';
    ukcWrap.append(this.#ukcWarnIcon, this.#ukcOutput);
    ukcCell.append(ukcLabel, ukcWrap);

    this.#soundingBlock.append(seabedCell, ukcCell);
    structural.append(structHead, this.#hullBlock, this.#soundingBlock);

    // --- Module 2: Operational systems ---
    const systems = document.createElement('section');
    systems.className = 'status-module status-module-systems';
    systems.dataset['hudModule'] = 'systems';

    const sysHead = document.createElement('div');
    sysHead.className = 'status-module-head';
    const sysTitle = document.createElement('span');
    sysTitle.className = 'status-module-title';
    sysTitle.textContent = t('hud.section.systems');
    sysHead.append(sysTitle);

    const sysList = document.createElement('div');
    sysList.className = 'systems-list';

    // Propulsion
    this.#propulsionRow = document.createElement('div');
    this.#propulsionRow.className = 'sys-row sys-drive';
    this.#propulsionRow.dataset['hud'] = 'propulsion';
    this.#propulsionRow.dataset['mode'] = 'stopped';
    this.#propulsionRow.dataset['tipAlign'] = 'end';
    setTip(this.#propulsionRow, t('hud.status.driveTip'));
    const driveLabel = document.createElement('span');
    driveLabel.className = 'metric-label';
    driveLabel.textContent = t('hud.status.drive');
    const driveBadge = document.createElement('span');
    driveBadge.className = 'drive-badge';
    this.#propulsionIcons = {
      diesel: pictogram('diesel'),
      electric: pictogram('electric'),
      stopped: pictogram('stopped'),
      offline: pictogram('offline'),
    };
    for (const [mode, icon] of Object.entries(this.#propulsionIcons)) {
      icon.classList.add('drive-icon');
      icon.style.display = mode === 'stopped' ? '' : 'none';
      driveBadge.append(icon);
    }
    this.#propulsionOutput = document.createElement('output');
    this.#propulsionOutput.className = 'drive-value';
    driveBadge.append(this.#propulsionOutput);
    this.#propulsionRow.append(driveLabel, driveBadge);

    // Ballast
    this.#ballastRow = document.createElement('div');
    this.#ballastRow.className = 'sys-row sys-ballast';
    this.#ballastRow.dataset['hud'] = 'ballast';
    this.#ballastRow.dataset['flooded'] = 'false';
    this.#ballastRow.dataset['tipAlign'] = 'end';
    setTip(this.#ballastRow, t('hud.status.ballastTip'));
    const ballastLabel = document.createElement('span');
    ballastLabel.className = 'metric-label';
    ballastLabel.textContent = t('hud.status.ballast');
    const ballastMeter = document.createElement('span');
    ballastMeter.className = 'ballast-meter';
    const ballastBar = document.createElement('span');
    ballastBar.className = 'status-bar ballast-bar';
    ballastBar.setAttribute('aria-hidden', 'true');
    this.#ballastBarFill = document.createElement('span');
    this.#ballastBarFill.className = 'status-bar-fill';
    ballastBar.append(this.#ballastBarFill);
    this.#ballastOutput = document.createElement('output');
    this.#ballastOutput.className = 'metric-value ballast-value';
    ballastMeter.append(ballastBar, this.#ballastOutput);
    this.#ballastRow.append(ballastLabel, ballastMeter);

    // Trim
    this.#trimRow = document.createElement('div');
    this.#trimRow.className = 'sys-row sys-trim';
    this.#trimRow.dataset['hud'] = 'trim';
    this.#trimRow.dataset['steep'] = 'false';
    this.#trimRow.dataset['tipAlign'] = 'end';
    setTip(this.#trimRow, t('hud.status.trimTip'));
    const trimLabel = document.createElement('span');
    trimLabel.className = 'metric-label';
    trimLabel.textContent = t('hud.status.trim');
    const trimReadout = document.createElement('span');
    trimReadout.className = 'trim-readout';
    const trimGauge = document.createElement('span');
    trimGauge.className = 'trim-gauge';
    trimGauge.setAttribute('aria-hidden', 'true');
    this.#trimIcon = pictogram('trimSub');
    this.#trimIcon.classList.add('trim-icon');
    trimGauge.append(this.#trimIcon);
    this.#trimOutput = document.createElement('output');
    this.#trimOutput.className = 'metric-value trim-value';
    trimReadout.append(trimGauge, this.#trimOutput);
    this.#trimRow.append(trimLabel, trimReadout);

    // Helm: who steers (helmsman on the ordered course, direct rudder, or the route navigator)
    this.#helmRow = document.createElement('div');
    this.#helmRow.className = 'sys-row sys-helm';
    this.#helmRow.dataset['hud'] = 'helm';
    this.#helmRow.dataset['tipAlign'] = 'end';
    setTip(this.#helmRow, t('hud.status.helmTip'));
    const helmLabel = document.createElement('span');
    helmLabel.className = 'metric-label';
    helmLabel.textContent = t('hud.status.helm');
    this.#helmOutput = document.createElement('output');
    this.#helmOutput.className = 'metric-value helm-value';
    this.#helmRow.append(helmLabel, this.#helmOutput);

    sysList.append(this.#propulsionRow, this.#ballastRow, this.#trimRow, this.#helmRow);
    systems.append(sysHead, sysList);

    topGrid.append(structural, systems);

    // --- Module 3: Equipment & torpedo status ---
    const equipment = document.createElement('section');
    equipment.className = 'status-module status-module-equipment';
    equipment.dataset['hudModule'] = 'equipment';
    equipment.setAttribute('aria-label', t('hud.section.equipment'));

    const equipControls = document.createElement('div');
    equipControls.className = 'equip-controls';

    // Periscope toggle control
    this.#periscopeButton = document.createElement('button');
    this.#periscopeButton.type = 'button';
    this.#periscopeButton.className = 'equip-btn';
    this.#periscopeButton.dataset['hud'] = 'periscope';
    this.#periscopeButton.setAttribute('aria-pressed', 'false');
    this.#periscopeButton.setAttribute('aria-label', t('hud.periscopeAria'));
    setTip(
      this.#periscopeButton,
      t('optics.raiseTip'),
      keyLabel(options.bindings, 'togglePeriscope') || undefined,
    );
    const scopeIconBox = document.createElement('span');
    scopeIconBox.className = 'equip-icon-box';
    scopeIconBox.setAttribute('aria-hidden', 'true');
    const scopeIcon = pictogram('periscope');
    scopeIcon.classList.add('equip-icon');
    scopeIconBox.append(scopeIcon);
    const scopeCopy = document.createElement('span');
    scopeCopy.className = 'equip-copy';
    this.#periscopeName = document.createElement('span');
    this.#periscopeName.className = 'equip-name';
    const scopeSep = document.createElement('span');
    scopeSep.className = 'sr-only';
    scopeSep.textContent = ' · ';
    this.#periscopeState = document.createElement('span');
    this.#periscopeState.className = 'equip-state';
    scopeCopy.append(this.#periscopeName, scopeSep, this.#periscopeState);
    this.#periscopeButton.append(scopeIconBox, scopeCopy);
    this.#periscopeButton.addEventListener('click', options.onTogglePeriscope, { signal });

    // Torpedo tube door control (with depth-lock state & icon)
    this.#torpedoDoorButton = document.createElement('button');
    this.#torpedoDoorButton.type = 'button';
    this.#torpedoDoorButton.className = 'equip-btn';
    this.#torpedoDoorButton.dataset['hud'] = 'torpedo-door';
    this.#torpedoDoorButton.dataset['locked'] = 'false';
    this.#torpedoDoorButton.dataset['tipAlign'] = 'end';
    this.#torpedoDoorButton.setAttribute('aria-pressed', 'false');
    this.#torpedoDoorButton.setAttribute('aria-label', t('hud.doorsAria'));
    setTip(
      this.#torpedoDoorButton,
      t('doors.tip'),
      keyLabel(options.bindings, 'toggleTorpedoDoor') || undefined,
    );
    const doorIconBox = document.createElement('span');
    doorIconBox.className = 'equip-icon-box';
    doorIconBox.setAttribute('aria-hidden', 'true');
    this.#torpedoDoorIcon = pictogram('torpedoDoors');
    this.#torpedoDoorIcon.classList.add('equip-icon');
    this.#torpedoDoorLockIcon = pictogram('lock');
    this.#torpedoDoorLockIcon.classList.add('equip-icon', 'equip-lock-icon');
    this.#torpedoDoorLockIcon.style.display = 'none';
    doorIconBox.append(this.#torpedoDoorIcon, this.#torpedoDoorLockIcon);
    const doorCopy = document.createElement('span');
    doorCopy.className = 'equip-copy';
    this.#torpedoDoorName = document.createElement('span');
    this.#torpedoDoorName.className = 'equip-name';
    const doorSep = document.createElement('span');
    doorSep.className = 'sr-only';
    doorSep.textContent = ' · ';
    this.#torpedoDoorState = document.createElement('span');
    this.#torpedoDoorState.className = 'equip-state';
    doorCopy.append(this.#torpedoDoorName, doorSep, this.#torpedoDoorState);
    this.#torpedoDoorButton.append(doorIconBox, doorCopy);
    this.#torpedoDoorButton.addEventListener('click', options.onToggleTorpedoDoor, { signal });

    equipControls.append(this.#periscopeButton, this.#torpedoDoorButton);

    const equipDivider = document.createElement('span');
    equipDivider.className = 'equip-divider';
    equipDivider.setAttribute('aria-hidden', 'true');

    // Compact WWII naval torpedo rack: 4 individual bow tubes (T I–T IV) + reserve counter
    const ordnance = document.createElement('div');
    ordnance.className = 'torpedo-status';
    ordnance.dataset['hud'] = 'torpedoes';
    ordnance.dataset['depleted'] = 'false';
    ordnance.setAttribute('aria-label', t('hud.torpedoes.rackAria'));
    this.#ordnanceBlock = ordnance;

    const tubesRack = document.createElement('div');
    tubesRack.className = 'torpedo-tubes-rack';
    tubesRack.dataset['hud'] = 'torpedo-tubes';
    const indicators: TubeIndicatorDom[] = [];
    for (let i = 0; i < BOW_TUBE_ROMAN.length; i++) {
      const roman = BOW_TUBE_ROMAN[i]!;
      const cell = document.createElement('div');
      cell.className = 'torpedo-tube-badge';
      cell.dataset['hud'] = `torpedo-tube-${i + 1}`;
      cell.dataset['state'] = 'ready';
      cell.dataset['tipAlign'] = i >= 2 ? 'end' : 'center';

      const head = document.createElement('span');
      head.className = 'tube-badge-head';

      const lamp = document.createElement('span');
      lamp.className = 'tube-badge-lamp';
      lamp.setAttribute('aria-hidden', 'true');

      const label = document.createElement('span');
      label.className = 'tube-badge-label';
      label.textContent = t('hud.torpedoes.tubeLabel', { tube: roman });

      const timer = document.createElement('output');
      timer.className = 'tube-badge-timer';
      timer.hidden = true;

      head.append(lamp, label, timer);

      const progressBar = document.createElement('span');
      progressBar.className = 'tube-badge-progress';
      progressBar.setAttribute('aria-hidden', 'true');
      const progressFill = document.createElement('span');
      progressFill.className = 'tube-badge-progress-fill';
      progressBar.append(progressFill);

      cell.append(head, progressBar);
      tubesRack.append(cell);
      indicators.push({ root: cell, timer, progressFill, roman, lastKey: '' });
    }
    this.#tubeIndicators = indicators;

    this.#reserveRow = document.createElement('div');
    this.#reserveRow.className = 'torpedo-reserve-row';
    this.#reserveRow.dataset['hud'] = 'torpedo-reserve';
    this.#reserveRow.dataset['empty'] = 'false';
    this.#reserveRow.dataset['tipAlign'] = 'end';
    setTip(this.#reserveRow, t('hud.torpedoes.reserveTip'));

    const reserveLabel = document.createElement('span');
    reserveLabel.className = 'torpedo-reserve-label';
    reserveLabel.textContent = `${t('hud.torpedoes.reserve')}:`;
    this.#reserveCount = document.createElement('output');
    this.#reserveCount.className = 'torpedo-reserve-value';
    this.#reserveCount.dataset['hud'] = 'torpedo-reserve-count';
    this.#reserveRow.append(reserveLabel, this.#reserveCount);

    ordnance.append(tubesRack, this.#reserveRow);
    equipment.append(equipControls, equipDivider, ordnance);

    root.append(topGrid, equipment);
    stopCameraPointerPropagation(root, signal);
  }

  update(snapshot: SimulationSnapshot): void {
    const sub = snapshot.submarine;
    const pressure = sub.pressure;
    const seabed = sub.seabedContact;

    // 1. Hull integrity
    const hullPct = pressure ? Math.round(pressure.hullIntegrity * 100) : 100;
    const hullTone: StatusTone = hullPct <= 45 ? 'alert' : hullPct < 80 ? 'warn' : 'ok';
    const hullKey = `${hullPct}|${hullTone}`;
    if (hullKey !== this.#lastHullKey) {
      this.#lastHullKey = hullKey;
      this.#hullBlock.dataset['tone'] = hullTone;
      setText(this.#hullOutput, `${hullPct}%`);
      this.#hullBarFill.style.setProperty('--fill', `${Math.max(0, Math.min(100, hullPct))}%`);
    }

    // 2. Hull stress
    const stressLevel = pressure?.stressLevel ?? 'none';
    const ratio = sub.depthM / this.#config.maxDepthM;
    const baseStressTone: StatusTone = pressure
      ? stressLevel === 'critical' || stressLevel === 'imploded' || stressLevel === 'dangerous'
        ? 'alert'
        : stressLevel === 'warning'
          ? 'warn'
          : 'normal'
      : ratio >= this.#zones.alertFrom
        ? 'alert'
        : ratio >= this.#zones.warnFrom
          ? 'warn'
          : 'normal';
    const stressTone: StatusTone =
      sub.dive.emergency && baseStressTone === 'normal' ? 'alert' : baseStressTone;
    const stressText = t(
      pressure
        ? stressLevel === 'none'
          ? sub.dive.emergency
            ? 'hud.stress.alarm'
            : 'hud.stress.normal'
          : stressLevel === 'warning'
            ? 'hud.stress.strain'
            : stressLevel === 'dangerous'
              ? 'hud.stress.danger'
              : stressLevel === 'critical'
                ? 'hud.stress.critical'
                : 'hud.stress.lost'
        : baseStressTone === 'normal'
          ? 'hud.stress.normal'
          : baseStressTone === 'warn'
            ? 'hud.stress.deep'
            : 'hud.stress.criticalDepth',
    );
    const stressKey = `${stressText}|${stressTone}`;
    if (stressKey !== this.#lastStressKey) {
      this.#lastStressKey = stressKey;
      this.#stressBadge.dataset['tone'] = stressTone;
      this.#stressWarnIcon.style.display = stressTone === 'normal' ? 'none' : '';
      setText(this.#stressOutput, stressText);
    }

    // 3. Seabed depth & under-keel clearance (distinct values)
    const waterDepth = seabed ? Math.round(seabed.waterDepthM) : -1;
    const ukc = seabed ? Math.round(seabed.underKeelClearanceM) : -1;
    const grounded = Boolean(seabed?.grounded);
    const soundingTone: StatusTone = grounded ? 'alert' : seabed && ukc <= 12 ? 'warn' : 'normal';
    const soundingKey = `${waterDepth}|${ukc}|${grounded}|${soundingTone}`;
    if (soundingKey !== this.#lastSoundingKey) {
      this.#lastSoundingKey = soundingKey;
      this.#soundingBlock.dataset['tone'] = soundingTone;
      this.#ukcWarnIcon.style.display = soundingTone === 'normal' ? 'none' : '';
      setText(this.#seabedDepthOutput, seabed ? `${waterDepth}m` : '—');
      setText(this.#ukcOutput, seabed ? (grounded ? t('hud.grounded') : `${ukc}m`) : '—');
    }

    // Escalate outer structural module tone only on warning/alert conditions
    const moduleTone: StatusTone =
      hullTone === 'alert' || stressTone === 'alert' || soundingTone === 'alert'
        ? 'alert'
        : hullTone === 'warn' || stressTone === 'warn' || soundingTone === 'warn'
          ? 'warn'
          : 'normal';
    if (this.#structuralModule.dataset['tone'] !== moduleTone) {
      this.#structuralModule.dataset['tone'] = moduleTone;
    }

    // 4. Propulsion (clearly distinguished diesel vs electric vs stopped vs offline)
    // The drive in use while the shafts turn (the simulated state, not the speed made good).
    const drive = sub.propulsion;
    const driving = drive ? drive.rpm !== 0 : Math.abs(sub.speedMps) > 0.05;
    const electric = drive ? drive.mode === 'electric' : isSubmergedPhase(snapshot.diveState);
    const propulsionMode: PropulsionMode = pressure?.imploded
      ? 'offline'
      : driving
        ? electric
          ? 'electric'
          : 'diesel'
        : 'stopped';
    const propulsionText = t(
      propulsionMode === 'offline'
        ? 'hud.drive.offline'
        : propulsionMode === 'electric'
          ? 'hud.drive.emotors'
          : propulsionMode === 'diesel'
            ? 'hud.drive.diesels'
            : 'hud.drive.stopped',
    );
    const propulsionKey = `${propulsionMode}|${propulsionText}`;
    if (propulsionKey !== this.#lastPropulsionKey) {
      this.#lastPropulsionKey = propulsionKey;
      this.#propulsionRow.dataset['mode'] = propulsionMode;
      setText(this.#propulsionOutput, propulsionText);
      for (const [mode, icon] of Object.entries(this.#propulsionIcons)) {
        icon.style.display = mode === propulsionMode ? '' : 'none';
      }
    }

    // 5. Ballast (fill bar + percentage bound directly to sub.dive.ballast)
    const ballastPct = Math.max(0, Math.min(100, Math.round(sub.dive.ballast * 100)));
    if (ballastPct !== this.#lastBallast) {
      this.#lastBallast = ballastPct;
      this.#ballastRow.dataset['flooded'] = String(ballastPct > 2);
      setText(this.#ballastOutput, `${ballastPct}%`);
      this.#ballastBarFill.style.setProperty('--fill', `${ballastPct}%`);
    }

    // 6. Trim (signed angle + unit, preserving + bow down convention)
    const rawTrim = Math.round(sub.dive.pitchDeg * 10) / 10;
    const trim = rawTrim === 0 ? 0 : rawTrim;
    if (trim !== this.#lastTrim) {
      this.#lastTrim = trim;
      this.#trimRow.dataset['steep'] = String(Math.abs(trim) >= 5);
      setText(this.#trimOutput, `${trim > 0 ? '+' : ''}${trim.toFixed(1)}°`);
      const clampedDeg = Math.max(-28, Math.min(28, trim));
      this.#trimIcon.style.transform = `rotate(${clampedDeg.toFixed(1)}deg)`;
    }

    // 6b. Helm mode, from the simulated steering, convoy autopilot and route state (text rebuilt only on change)
    const convoyAuto = sub.convoyAutopilot?.status === 'active' ? sub.convoyAutopilot : null;
    const route = !convoyAuto && sub.route?.engaged ? sub.route : null;
    const manual = !convoyAuto && sub.steering?.mode === 'manual';
    const leg = route ? route.activeIndex + 1 : 0;
    const legs = route ? route.waypoints.length : 0;
    const courseDeg = Math.round(sub.targetHeadingDeg) % 360;
    const helmKey = convoyAuto
      ? `auto|${convoyAuto.targetName}`
      : route
        ? `route|${leg}|${legs}`
        : manual
          ? 'manual'
          : `course|${courseDeg}`;
    if (helmKey !== this.#lastHelm) {
      this.#lastHelm = helmKey;
      this.#helmRow.dataset['mode'] = convoyAuto
        ? 'autopilot'
        : route
          ? 'route'
          : manual
            ? 'manual'
            : 'course';
      setText(
        this.#helmOutput,
        convoyAuto
          ? t('hud.helm.autopilot', { name: convoyAuto.targetName })
          : route
            ? t('hud.helm.route', { n: leg, total: legs })
            : manual
              ? t('hud.helm.manual')
              : `${t('hud.helm.course')} ${formatHeading(courseDeg)}`,
      );
    }

    // 7. Periscope equipment control
    const scopeStatus = getPeriscopeStatus(sub.periscopeRaised, sub.periscopeExtension);
    if (scopeStatus !== this.#lastPeriscopeStatus) {
      this.#lastPeriscopeStatus = scopeStatus;
      const [label, state] = splitLabelValue(formatPeriscopeStatus(scopeStatus));
      setText(this.#periscopeName, label);
      setText(this.#periscopeState, state);
      this.#periscopeButton.dataset['state'] = scopeStatus;
      setPressed(this.#periscopeButton, sub.periscopeRaised);
    }

    // 8. Torpedo tube door control + depth lock restriction
    const torpedoDepthLocked = isTorpedoDepthExceeded(sub.depthM, this.#config);
    if (
      sub.torpedoDoorState !== this.#lastTorpedoDoor ||
      torpedoDepthLocked !== this.#lastTorpedoDepthLocked
    ) {
      this.#lastTorpedoDoor = sub.torpedoDoorState;
      this.#lastTorpedoDepthLocked = torpedoDepthLocked;
      const lockedClosed = torpedoDepthLocked && sub.torpedoDoorState === 'CLOSED';
      const formattedDoor = lockedClosed
        ? t('doors.locked')
        : formatTorpedoDoorState(sub.torpedoDoorState);
      const [label, state] = splitLabelValue(formattedDoor);
      setText(this.#torpedoDoorName, label);
      setText(this.#torpedoDoorState, state);
      this.#torpedoDoorButton.dataset['state'] = lockedClosed
        ? 'locked'
        : sub.torpedoDoorState.toLowerCase();
      this.#torpedoDoorButton.dataset['locked'] = String(torpedoDepthLocked);
      this.#torpedoDoorIcon.style.display = torpedoDepthLocked ? 'none' : '';
      this.#torpedoDoorLockIcon.style.display = torpedoDepthLocked ? '' : 'none';
      setDisabled(this.#torpedoDoorButton, torpedoDepthLocked);
      setPressed(
        this.#torpedoDoorButton,
        sub.torpedoDoorState === 'OPEN' || sub.torpedoDoorState === 'OPENING',
      );
      setTip(
        this.#torpedoDoorButton,
        torpedoDepthLocked
          ? formatTorpedoDepthLimitMessage(this.#config.maxTorpedoOperationalDepth)
          : t('doors.tip'),
        torpedoDepthLocked ? undefined : keyLabel(this.#bindings, 'toggleTorpedoDoor') || undefined,
      );
    }

    // 9. Independent bow torpedo tubes (T I–T IV) and finite reserve counter
    const armament =
      sub.torpedoSystem ??
      createTorpedoArmamentState(this.#config, sub.torpedoesRemaining, sub.damage);
    for (let i = 0; i < this.#tubeIndicators.length; i++) {
      const ui = this.#tubeIndicators[i]!;
      const slot = armament.bowTubes[i];
      const status: TorpedoTubeStatus = slot ? slot.state : 'EMPTY';
      const stateAttr = status.toLowerCase();
      const reloading = status === 'RELOADING';
      const secs = reloading && slot ? Math.max(1, Math.ceil(slot.reloadRemainingS)) : 0;
      const pct = reloading && slot ? Math.round(tubeReloadProgress(slot) * 100) : 0;
      const key = `${stateAttr}|${secs}|${pct}`;
      if (key === ui.lastKey) continue;
      ui.lastKey = key;
      ui.root.dataset['state'] = stateAttr;
      ui.timer.hidden = !reloading;
      if (reloading) {
        setText(ui.timer, `${secs}s`);
        ui.progressFill.style.setProperty('--progress', `${pct}%`);
      } else {
        setText(ui.timer, '');
        ui.progressFill.style.setProperty('--progress', '0%');
      }
      const statusText = formatTorpedoTubeStatus(status);
      ui.root.setAttribute(
        'aria-label',
        reloading
          ? t('hud.torpedoes.tubeReloadingTip', { tube: ui.roman, seconds: secs })
          : t('hud.torpedoes.tubeAria', { tube: ui.roman, state: statusText }),
      );
      setTip(
        ui.root,
        reloading
          ? t('hud.torpedoes.tubeReloadingTip', { tube: ui.roman, seconds: secs })
          : t('hud.torpedoes.tubeStateTip', { tube: ui.roman, state: statusText }),
      );
    }

    const reserve = armament.reserveAmmo;
    const depleted = isBowAmmoCompletelyDepleted(armament);
    const reserveKey = `${reserve}|${depleted}`;
    if (reserveKey !== this.#lastReserveKey) {
      this.#lastReserveKey = reserveKey;
      setText(this.#reserveCount, String(reserve));
      this.#reserveRow.dataset['empty'] = String(reserve === 0);
      this.#ordnanceBlock.dataset['depleted'] = String(depleted);
    }
  }
}
