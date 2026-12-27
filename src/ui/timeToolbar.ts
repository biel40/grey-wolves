import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { t } from '../i18n/index.ts';
import {
  formatClock,
  pictogram,
  setDisabled,
  setPressed,
  setTip,
  stopCameraPointerPropagation,
} from './components.ts';
import { setText } from './dom.ts';

export interface TimeToolbarOptions {
  readonly startTimeS?: number | undefined;
  readonly bindings: KeyBindings;
  readonly onTogglePause: () => void;
  readonly onStepTimeScale: (direction: 1 | -1) => void;
  readonly signal: AbortSignal;
}

/**
 * Independent compact toolbar for global simulation time controls (pause/resume,
 * time compression step controls + multiplier, and elapsed patrol clock).
 * Visually detached from submarine telemetry; updates DOM only on displayed changes.
 */
export class TimeToolbar {
  readonly element: HTMLElement;
  readonly #stateLabel: HTMLElement;
  readonly #pauseButton: HTMLButtonElement;
  readonly #pauseIcon: SVGSVGElement;
  readonly #playIcon: SVGSVGElement;
  readonly #slowerButton: HTMLButtonElement;
  readonly #fasterButton: HTMLButtonElement;
  readonly #timeScaleOutput: HTMLOutputElement;
  readonly #clockOutput: HTMLOutputElement;

  #lastPaused: boolean | null = null;
  #lastTimeScale = -1;
  #lastClock = -1;
  readonly #startTimeS: number | undefined;

  constructor(options: TimeToolbarOptions) {
    this.#startTimeS = options.startTimeS;
    const local = options.startTimeS !== undefined;
    const { bindings, onTogglePause, onStepTimeScale, signal } = options;

    const root = document.createElement('section');
    root.className = 'time-toolbar';
    root.dataset['hud'] = 'time-toolbar';
    root.dataset['paused'] = 'false';
    root.dataset['compressed'] = 'false';
    root.setAttribute('role', 'toolbar');
    root.setAttribute('aria-label', t('hud.timeControls'));
    this.element = root;

    // Header row: simulation time title + running/paused status
    const head = document.createElement('div');
    head.className = 'time-toolbar-head';

    const title = document.createElement('span');
    title.className = 'time-toolbar-title';
    title.textContent = t('hud.time.title');

    this.#stateLabel = document.createElement('span');
    this.#stateLabel.className = 'time-toolbar-state';
    this.#stateLabel.dataset['timeState'] = 'running';
    this.#stateLabel.textContent = t('hud.time.running');

    head.append(title, this.#stateLabel);

    // Controls row
    const body = document.createElement('div');
    body.className = 'time-toolbar-body';

    this.#pauseButton = document.createElement('button');
    this.#pauseButton.type = 'button';
    this.#pauseButton.className = 'time-btn time-btn-pause';
    this.#pauseButton.dataset['timeAction'] = 'pause';
    this.#pauseButton.dataset['tipAlign'] = 'end';
    this.#pauseButton.setAttribute('aria-pressed', 'false');
    this.#pauseButton.setAttribute('aria-label', t('hud.pauseAria'));
    setTip(this.#pauseButton, t('hud.pauseTip'), keyLabel(bindings, 'tacticalPause') || undefined);
    this.#pauseIcon = pictogram('pauseCircle');
    this.#pauseIcon.classList.add('time-btn-icon');
    this.#playIcon = pictogram('playCircle');
    this.#playIcon.classList.add('time-btn-icon');
    this.#playIcon.style.display = 'none';
    this.#pauseButton.append(this.#pauseIcon, this.#playIcon);
    this.#pauseButton.addEventListener('click', onTogglePause, { signal });

    const dividerA = document.createElement('span');
    dividerA.className = 'time-divider';
    dividerA.setAttribute('aria-hidden', 'true');

    const compression = document.createElement('div');
    compression.className = 'time-compression';

    this.#slowerButton = document.createElement('button');
    this.#slowerButton.type = 'button';
    this.#slowerButton.className = 'time-btn time-btn-step';
    this.#slowerButton.dataset['timeAction'] = 'slower';
    this.#slowerButton.textContent = '−';
    this.#slowerButton.setAttribute('aria-label', t('hud.slowerAria'));
    setTip(this.#slowerButton, t('hud.slowerTip'), keyLabel(bindings, 'timeSlower') || undefined);
    this.#slowerButton.addEventListener('click', () => onStepTimeScale(-1), { signal });

    const scaleGroup = document.createElement('div');
    scaleGroup.className = 'time-metric';
    this.#timeScaleOutput = document.createElement('output');
    this.#timeScaleOutput.className = 'time-scale-value';
    this.#timeScaleOutput.dataset['hud'] = 'time-scale';
    this.#timeScaleOutput.setAttribute('aria-label', t('hud.timeScaleAria'));
    this.#timeScaleOutput.textContent = '×1';
    const scaleCaption = document.createElement('span');
    scaleCaption.className = 'time-caption';
    scaleCaption.textContent = t('hud.time.compression');
    scaleGroup.append(this.#timeScaleOutput, scaleCaption);

    this.#fasterButton = document.createElement('button');
    this.#fasterButton.type = 'button';
    this.#fasterButton.className = 'time-btn time-btn-step';
    this.#fasterButton.dataset['timeAction'] = 'faster';
    this.#fasterButton.textContent = '+';
    this.#fasterButton.setAttribute('aria-label', t('hud.fasterAria'));
    setTip(this.#fasterButton, t('hud.fasterTip'), keyLabel(bindings, 'timeFaster') || undefined);
    this.#fasterButton.addEventListener('click', () => onStepTimeScale(1), { signal });

    compression.append(this.#slowerButton, scaleGroup, this.#fasterButton);

    const dividerB = document.createElement('span');
    dividerB.className = 'time-divider';
    dividerB.setAttribute('aria-hidden', 'true');

    const elapsedGroup = document.createElement('div');
    elapsedGroup.className = 'time-metric time-elapsed';
    elapsedGroup.dataset['tipAlign'] = 'end';
    setTip(elapsedGroup, t(local ? 'mission.localTime' : 'hud.clockTip'));
    this.#clockOutput = document.createElement('output');
    this.#clockOutput.className = 'time-clock-value';
    this.#clockOutput.dataset['hud'] = 'clock';
    this.#clockOutput.setAttribute('aria-label', t(local ? 'mission.localTime' : 'hud.clockAria'));
    this.#clockOutput.textContent = '00:00:00';
    const elapsedCaption = document.createElement('span');
    elapsedCaption.className = 'time-caption';
    elapsedCaption.textContent = t(local ? 'mission.localTime' : 'hud.time.elapsed');
    elapsedGroup.append(this.#clockOutput, elapsedCaption);

    body.append(this.#pauseButton, dividerA, compression, dividerB, elapsedGroup);
    root.append(head, body);
    stopCameraPointerPropagation(root, signal);
  }

  /** Updates pause state, time compression readout and elapsed clock only when changed. */
  update(paused: boolean, timeScale: number, elapsedS: number): void {
    if (paused !== this.#lastPaused) {
      this.#lastPaused = paused;
      this.element.dataset['paused'] = String(paused);
      setPressed(this.#pauseButton, paused);
      this.#pauseIcon.style.display = paused ? 'none' : '';
      this.#playIcon.style.display = paused ? '' : 'none';
      this.#stateLabel.dataset['timeState'] = paused ? 'paused' : 'running';
      setText(this.#stateLabel, paused ? t('hud.paused') : t('hud.time.running'));
    }

    if (timeScale !== this.#lastTimeScale) {
      this.#lastTimeScale = timeScale;
      this.element.dataset['compressed'] = String(timeScale > 1);
      setText(this.#timeScaleOutput, `×${timeScale}`);
    }

    const wholeSeconds = Math.floor(elapsedS);
    if (wholeSeconds !== this.#lastClock) {
      this.#lastClock = wholeSeconds;
      setText(this.#clockOutput, formatClock(wholeSeconds, this.#startTimeS));
    }
  }

  /** Updates availability of slower/faster compression buttons. */
  setLimits(canSlower: boolean, canFaster: boolean): void {
    setDisabled(this.#slowerButton, !canSlower);
    setDisabled(this.#fasterButton, !canFaster);
  }
}
