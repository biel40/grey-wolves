import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { t } from '../i18n/index.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import { isTorpedoDepthExceeded } from '../simulation/torpedoes.ts';
import type { SimulationSnapshot, TorpedoDoorState } from '../simulation/types.ts';
import {
  pictogram,
  setDisabled,
  setPressed,
  setTip,
  stopCameraPointerPropagation,
  svg,
} from './components.ts';
import { setText } from './dom.ts';
import {
  formatHeading,
  formatPeriscopeStatus,
  formatSternTorpedoCount,
  formatTorpedoCount,
  formatTorpedoDepthLimitMessage,
  formatTorpedoDoorState,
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

function torpedoSilhouette(direction: 'bow' | 'stern'): SVGSVGElement {
  const icon = svg('svg', {
    viewBox: '0 0 18 7',
    class: 'torpedo-pip',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  // Sleek 533 mm torpedo silhouette: bow points right, stern points left.
  const bodyPath =
    direction === 'bow'
      ? 'M1 2.2h11.6c1.9 0 3.7.55 4.4 1.3-.7.75-2.5 1.3-4.4 1.3H1l1.2-1.3z'
      : 'M17 2.2H5.4C3.5 2.2 1.7 2.75 1 3.5c.7.75 2.5 1.3 4.4 1.3H17l-1.2-1.3z';
  svg('path', { d: bodyPath, class: 'torpedo-pip-body' }, icon);
  return icon;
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
  readonly #totalTorpedoes: number;
  readonly #totalSternTorpedoes: number;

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
  readonly #bowRow: HTMLElement;
  readonly #bowName: HTMLElement;
  readonly #bowCount: HTMLOutputElement;
  readonly #bowPips: readonly SVGSVGElement[];
  readonly #sternRow: HTMLElement;
  readonly #sternName: HTMLElement;
  readonly #sternCount: HTMLOutputElement;
  readonly #sternPips: readonly SVGSVGElement[];

  // Dirty-check caches
  #lastHullKey = '';
  #lastStressKey = '';
  #lastSoundingKey = '';
  #lastPropulsionKey = '';
  #lastBallast = -1;
  #lastTrim = Number.NaN;
  #lastHelm = Number.NaN;
  #lastPeriscopeStatus: PeriscopeStatus | null = null;
  #lastTorpedoDoor: TorpedoDoorState | null = null;
  #lastTorpedoDepthLocked: boolean | null = null;
  #lastTorpedoes = -1;
  #lastSternTorpedoes = -1;

  constructor(options: SubmarineStatusHudOptions) {
    this.#config = options.config;
    this.#zones = options.zones;
    this.#bindings = options.bindings;
    this.#totalTorpedoes = options.totalTorpedoes;
    this.#totalSternTorpedoes = options.totalSternTorpedoes;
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

    // Torpedo reserve indicators (bow & stern clearly distinguished)
    const ordnance = document.createElement('div');
    ordnance.className = 'torpedo-status';

    const bow = this.#createTorpedoRow(
      'torpedoes',
      'bow',
      options.totalTorpedoes,
      t('hud.torpedoes.bowTip'),
    );
    this.#bowRow = bow.row;
    this.#bowName = bow.name;
    this.#bowCount = bow.count;
    this.#bowPips = bow.pips;

    const stern = this.#createTorpedoRow(
      'stern-torpedo',
      'stern',
      options.totalSternTorpedoes,
      t('hud.torpedoes.sternTip'),
    );
    this.#sternRow = stern.row;
    this.#sternName = stern.name;
    this.#sternCount = stern.count;
    this.#sternPips = stern.pips;

    ordnance.append(this.#bowRow, this.#sternRow);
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

    // 6b. Helm mode, from the simulated steering and route state (text rebuilt only on change)
    const route = sub.route?.engaged ? sub.route : null;
    const manual = sub.steering?.mode === 'manual';
    const leg = route ? route.activeIndex + 1 : 0;
    const legs = route ? route.waypoints.length : 0;
    const helmKey = route
      ? 1e6 + 1000 * leg + legs
      : manual
        ? -1
        : Math.round(sub.targetHeadingDeg) % 360;
    if (helmKey !== this.#lastHelm) {
      this.#lastHelm = helmKey;
      this.#helmRow.dataset['mode'] = route ? 'route' : manual ? 'manual' : 'course';
      setText(
        this.#helmOutput,
        route
          ? t('hud.helm.route', { n: leg, total: legs })
          : manual
            ? t('hud.helm.manual')
            : `${t('hud.helm.course')} ${formatHeading(helmKey)}`,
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

    // 9. Bow & stern torpedo availability
    if (sub.torpedoesRemaining !== this.#lastTorpedoes) {
      this.#lastTorpedoes = sub.torpedoesRemaining;
      const [label, count] = splitLabelValue(
        formatTorpedoCount(sub.torpedoesRemaining, this.#totalTorpedoes),
      );
      setText(this.#bowName, label);
      setText(this.#bowCount, count);
      this.#bowRow.dataset['empty'] = String(sub.torpedoesRemaining === 0);
      for (let i = 0; i < this.#bowPips.length; i++) {
        const pip = this.#bowPips[i];
        if (pip) pip.dataset['available'] = String(i < sub.torpedoesRemaining);
      }
    }

    if (sub.sternTorpedoesRemaining !== this.#lastSternTorpedoes) {
      this.#lastSternTorpedoes = sub.sternTorpedoesRemaining;
      const [label, count] = splitLabelValue(
        formatSternTorpedoCount(sub.sternTorpedoesRemaining, this.#totalSternTorpedoes),
      );
      setText(this.#sternName, label);
      setText(this.#sternCount, count);
      this.#sternRow.dataset['empty'] = String(sub.sternTorpedoesRemaining === 0);
      for (let i = 0; i < this.#sternPips.length; i++) {
        const pip = this.#sternPips[i];
        if (pip) pip.dataset['available'] = String(i < sub.sternTorpedoesRemaining);
      }
    }
  }

  #createTorpedoRow(
    hudId: string,
    direction: 'bow' | 'stern',
    total: number,
    tip: string,
  ): {
    row: HTMLElement;
    name: HTMLElement;
    count: HTMLOutputElement;
    pips: readonly SVGSVGElement[];
  } {
    const row = document.createElement('div');
    row.className = `torpedo-row torpedo-row-${direction}`;
    row.dataset['hud'] = hudId;
    row.dataset['empty'] = 'false';
    row.dataset['tipAlign'] = 'end';
    setTip(row, tip);

    const name = document.createElement('span');
    name.className = 'torpedo-name';

    const sep = document.createElement('span');
    sep.className = 'sr-only';
    sep.textContent = ' · ';

    const rack = document.createElement('span');
    rack.className = 'torpedo-rack';
    rack.setAttribute('aria-hidden', 'true');
    const pips: SVGSVGElement[] = [];
    for (let i = 0; i < total; i++) {
      const pip = torpedoSilhouette(direction);
      pip.dataset['available'] = 'true';
      pips.push(pip);
      rack.append(pip);
    }

    const count = document.createElement('output');
    count.className = 'torpedo-count';

    row.append(name, sep, rack, count);
    return { row, name, count, pips };
  }
}
