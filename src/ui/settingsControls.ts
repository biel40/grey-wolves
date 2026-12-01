import { setText } from './dom.ts';

export interface SliderControlOptions {
  readonly id: string;
  readonly label: () => string;
  readonly description?: () => string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly initial: number;
  readonly formatValue?: (value: number) => string;
  readonly dataAttr?: string;
  readonly valueDataAttr?: string;
  readonly onInput: (value: number) => void;
  readonly onCommit?: (value: number) => void;
}

export interface SliderControlHandle {
  readonly element: HTMLElement;
  readonly input: HTMLInputElement;
  readonly readout: HTMLSpanElement;
  setValue(value: number): void;
  setDisabled(disabled: boolean): void;
  setDimmed(dimmed: boolean): void;
  refreshLabels(): void;
}

export interface ToggleControlOptions {
  readonly id: string;
  readonly label: () => string;
  readonly description?: () => string;
  readonly initial: boolean;
  readonly dataAttr?: string;
  readonly onChange: (checked: boolean) => void;
}

export interface ToggleControlHandle {
  readonly element: HTMLElement;
  readonly button: HTMLButtonElement;
  setChecked(checked: boolean): void;
  setDisabled(disabled: boolean): void;
  refreshLabels(): void;
}

export interface SegmentedControlOptions<T extends string> {
  readonly id: string;
  readonly label: () => string;
  readonly description?: (value: T) => string;
  readonly values: readonly T[];
  readonly optionLabel: (value: T) => string;
  readonly initial: T;
  readonly dataAttr?: string;
  readonly onChange: (value: T) => void;
}

export interface SegmentedControlHandle<T extends string> {
  readonly element: HTMLElement;
  readonly group: HTMLDivElement;
  readonly buttons: readonly HTMLButtonElement[];
  setValue(value: T): void;
  setDisabled(disabled: boolean): void;
  refreshLabels(): void;
}

function defaultPercent(value: number): string {
  return `${Math.round(value)}%`;
}

function updateSliderFill(input: HTMLInputElement, min: number, max: number, value: number): void {
  const span = max - min;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0;
  input.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
}

/**
 * Reusable range slider row with synchronized tabular readout, dynamic brass track fill
 * and ARIA valuetext. Shared by the Settings panel and Pause menu.
 */
export function createSliderControl(
  options: SliderControlOptions,
  signal: AbortSignal,
): SliderControlHandle {
  const format = options.formatValue ?? defaultPercent;
  const row = document.createElement('div');
  row.className = 'gw-setting gw-setting-slider';

  const header = document.createElement('div');
  header.className = 'gw-setting-head';

  const label = document.createElement('label');
  label.className = 'gw-setting-label';
  label.htmlFor = options.id;
  label.textContent = options.label();

  const readout = document.createElement('span');
  readout.className = 'gw-slider-value';
  readout.setAttribute('aria-hidden', 'true');
  if (options.valueDataAttr) readout.dataset['settingValue'] = options.valueDataAttr;

  header.append(label, readout);
  row.append(header);

  let descEl: HTMLParagraphElement | null = null;
  if (options.description) {
    descEl = document.createElement('p');
    descEl.className = 'gw-setting-desc';
    descEl.id = `${options.id}-desc`;
    descEl.textContent = options.description();
    row.append(descEl);
  }

  const input = document.createElement('input');
  input.type = 'range';
  input.id = options.id;
  input.className = 'gw-slider';
  input.min = String(options.min);
  input.max = String(options.max);
  input.step = String(options.step);
  if (options.dataAttr) input.dataset['setting'] = options.dataAttr;
  if (descEl) input.setAttribute('aria-describedby', descEl.id);

  const syncDisplay = (raw: number): void => {
    const clamped = Math.min(options.max, Math.max(options.min, raw));
    const text = format(clamped);
    setText(readout, text);
    input.setAttribute('aria-valuetext', text);
    updateSliderFill(input, options.min, options.max, clamped);
  };

  input.value = String(options.initial);
  syncDisplay(options.initial);

  input.addEventListener(
    'input',
    () => {
      const value = input.valueAsNumber;
      syncDisplay(value);
      options.onInput(value);
    },
    { signal },
  );

  if (options.onCommit) {
    const onCommit = options.onCommit;
    input.addEventListener(
      'change',
      () => {
        onCommit(input.valueAsNumber);
      },
      { signal },
    );
  }

  row.append(input);

  return {
    element: row,
    input,
    readout,
    setValue(value: number) {
      const clamped = Math.min(options.max, Math.max(options.min, value));
      input.value = String(clamped);
      syncDisplay(clamped);
    },
    setDisabled(disabled: boolean) {
      input.disabled = disabled;
      row.dataset['disabled'] = String(disabled);
    },
    setDimmed(dimmed: boolean) {
      row.dataset['dimmed'] = String(dimmed);
    },
    refreshLabels() {
      setText(label, options.label());
      if (descEl && options.description) setText(descEl, options.description());
      syncDisplay(input.valueAsNumber);
    },
  };
}

/**
 * Compact tactile toggle switch (`role="switch"`) with visible focus and description.
 * Replaces oversized toggle buttons across settings screens.
 */
export function createToggleControl(
  options: ToggleControlOptions,
  signal: AbortSignal,
): ToggleControlHandle {
  const row = document.createElement('div');
  row.className = 'gw-setting gw-setting-toggle';

  const copy = document.createElement('div');
  copy.className = 'gw-setting-copy';

  const label = document.createElement('span');
  label.className = 'gw-setting-label';
  label.id = `${options.id}-label`;
  label.textContent = options.label();
  copy.append(label);

  let descEl: HTMLParagraphElement | null = null;
  if (options.description) {
    descEl = document.createElement('p');
    descEl.className = 'gw-setting-desc';
    descEl.id = `${options.id}-desc`;
    descEl.textContent = options.description();
    copy.append(descEl);
  }

  const button = document.createElement('button');
  button.type = 'button';
  button.id = options.id;
  button.className = 'gw-switch';
  button.setAttribute('role', 'switch');
  button.setAttribute('aria-labelledby', label.id);
  if (descEl) button.setAttribute('aria-describedby', descEl.id);
  if (options.dataAttr) button.dataset['setting'] = options.dataAttr;

  const track = document.createElement('span');
  track.className = 'gw-switch-track';
  track.setAttribute('aria-hidden', 'true');
  const thumb = document.createElement('span');
  thumb.className = 'gw-switch-thumb';
  track.append(thumb);
  button.append(track);

  let checked = options.initial;
  const applyChecked = (value: boolean): void => {
    checked = value;
    button.setAttribute('aria-checked', String(checked));
    button.setAttribute('aria-pressed', String(checked));
  };
  applyChecked(options.initial);

  button.addEventListener(
    'click',
    () => {
      if (button.disabled) return;
      applyChecked(!checked);
      options.onChange(checked);
    },
    { signal },
  );

  // Clicking the text block also toggles the switch for comfortable pointer/touch targeting.
  copy.addEventListener(
    'click',
    () => {
      if (button.disabled) return;
      button.focus({ preventScroll: true });
      button.click();
    },
    { signal },
  );

  row.append(copy, button);

  return {
    element: row,
    button,
    setChecked(value: boolean) {
      applyChecked(value);
    },
    setDisabled(disabled: boolean) {
      button.disabled = disabled;
      row.dataset['disabled'] = String(disabled);
    },
    refreshLabels() {
      setText(label, options.label());
      if (descEl && options.description) setText(descEl, options.description());
    },
  };
}

/**
 * Multi-option segmented selector supporting pointer, touch and arrow-key navigation.
 */
export function createSegmentedControl<T extends string>(
  options: SegmentedControlOptions<T>,
  signal: AbortSignal,
): SegmentedControlHandle<T> {
  const row = document.createElement('div');
  row.className = 'gw-setting gw-setting-segmented';

  const copy = document.createElement('div');
  copy.className = 'gw-setting-copy';

  const label = document.createElement('span');
  label.className = 'gw-setting-label';
  label.id = `${options.id}-label`;
  label.textContent = options.label();
  copy.append(label);

  let descEl: HTMLParagraphElement | null = null;
  if (options.description) {
    descEl = document.createElement('p');
    descEl.className = 'gw-setting-desc';
    descEl.id = `${options.id}-desc`;
    copy.append(descEl);
  }

  const group = document.createElement('div');
  group.className = 'gw-segmented';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', label.id);
  if (descEl) group.setAttribute('aria-describedby', descEl.id);
  if (options.dataAttr) group.dataset['setting'] = options.dataAttr;

  let active: T = options.initial;
  const buttons: HTMLButtonElement[] = options.values.map((value) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gw-segmented-option';
    btn.dataset['value'] = value;
    btn.textContent = options.optionLabel(value);
    btn.setAttribute('aria-pressed', String(value === active));
    group.append(btn);
    return btn;
  });

  const syncSelection = (value: T): void => {
    active = value;
    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i]!;
      btn.setAttribute('aria-pressed', String(options.values[i] === active));
    }
    if (descEl && options.description) setText(descEl, options.description(active));
  };
  syncSelection(active);

  const select = (value: T): void => {
    if (value === active) return;
    syncSelection(value);
    options.onChange(value);
  };

  group.addEventListener(
    'click',
    (event) => {
      const btn = event.target instanceof Element ? event.target.closest('button') : null;
      if (!btn || btn.disabled) return;
      const value = btn.dataset['value'] as T | undefined;
      if (value) select(value);
    },
    { signal },
  );

  group.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const focusedIndex = buttons.indexOf(group.ownerDocument.activeElement as HTMLButtonElement);
      if (focusedIndex < 0) return;
      event.preventDefault();
      const delta = event.key === 'ArrowRight' ? 1 : -1;
      const nextIndex = (focusedIndex + delta + buttons.length) % buttons.length;
      const nextBtn = buttons[nextIndex];
      const nextValue = options.values[nextIndex];
      if (nextBtn && nextValue && !nextBtn.disabled) {
        nextBtn.focus({ preventScroll: true });
        select(nextValue);
      }
    },
    { signal },
  );

  row.append(copy, group);

  return {
    element: row,
    group,
    buttons,
    setValue(value: T) {
      syncSelection(value);
    },
    setDisabled(disabled: boolean) {
      for (const btn of buttons) btn.disabled = disabled;
      row.dataset['disabled'] = String(disabled);
    },
    refreshLabels() {
      setText(label, options.label());
      for (let i = 0; i < buttons.length; i++) {
        const btn = buttons[i]!;
        const val = options.values[i]!;
        setText(btn, options.optionLabel(val));
      }
      if (descEl && options.description) setText(descEl, options.description(active));
    },
  };
}
