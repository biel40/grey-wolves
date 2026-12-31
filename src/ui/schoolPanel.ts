import { keyLabel, type KeyBindings } from '../core/input/keyBindings.ts';
import { DisposableBag } from '../core/lifecycle.ts';
import { lessons, phases, type School } from '../gameplay/navalSchool.ts';
import { getLocale, t } from '../i18n/index.ts';
import type { SimulationSnapshot } from '../simulation/types.ts';
import { pictogram } from './components.ts';
import { controlKey } from './dom.ts';
import { depthDisplayUnits, formatDepth } from './format.ts';
import { DIVE_BUTTON_SPECS } from './instruments.ts';
import { STATIONS, STATION_IDS } from './stations.ts';
import { touchButtons } from './touchHelm.ts';

const PHASE_ICONS = ['binoculars', 'command', 'dive', 'weapons', 'lifebuoy'];

function textElement(tag: 'p' | 'small' | 'span' | 'strong', text: string, className = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function actionButton(value: string, label: string, icon?: string) {
  const button = document.createElement('button');
  button.type = 'button';
  button.value = value;
  if (icon) button.append(pictogram(icon));
  if (label) button.append(textElement('span', label));
  return button;
}

export class SchoolPanel {
  readonly #bag = new DisposableBag();
  readonly #panel = document.createElement('aside');
  readonly #school: School;
  readonly #bindings: KeyBindings;
  readonly #reload: (phase: number) => void;
  readonly #root: HTMLElement;
  #base: SimulationSnapshot;
  #current: SimulationSnapshot;
  #station = 'command';
  #alpha = NaN;
  #beta = NaN;
  #radius = NaN;
  #menu = false;
  #switching = false;
  #locale = getLocale();
  #lit: Element[] = [];
  #mountedStation = '';
  #reading: HTMLElement | null = null;
  #lastValue = NaN;
  constructor(
    root: HTMLElement,
    school: School,
    bindings: KeyBindings,
    initial: SimulationSnapshot,
    reload: (phase: number) => void,
    focus: () => void,
  ) {
    this.#root = root;
    this.#school = school;
    this.#bindings = bindings;
    this.#base = this.#current = initial;
    this.#reload = reload;
    const panel = this.#panel;
    panel.className = 'school';
    panel.setAttribute('aria-live', 'polite');
    root.append(panel);
    this.#bag.listen(root, 'click', (e) => {
      if ((e.target as Element).closest?.('.instrument .mode-toggle')) this.#check('dial');
    });
    this.#bag.listen(panel, 'click', (e) => {
      const action = (e.target as Element).closest('button')?.value;
      if (!action || this.#switching) return;
      if (action === 'hints') {
        school.toggleHints();
        this.#render();
      } else if (action === 'skip' && school.step?.skippable) this.#advance(false);
      else if (action === 'options') {
        const expanded = panel.classList.toggle('expanded');
        panel.querySelector('[value="options"]')?.setAttribute('aria-expanded', String(expanded));
      } else if (action === 'restart' || action === 'repeat' || action.startsWith('phase')) {
        const phase =
          action === 'restart'
            ? 0
            : action === 'repeat'
              ? school.step!.phase
              : Number(action.slice(5));
        if (action === 'restart') school.restart();
        else school.start(phase);
        this.#switching = true;
        reload(phase);
      }
      focus();
    });
    this.#render();
  }
  update(now: SimulationSnapshot, station: string) {
    this.#current = now;
    this.#station = station;
    if (!now.paused) {
      this.#check();
      if (this.#reading) this.#refreshReading();
    }
  }
  #refreshReading() {
    const sub = this.#current.submarine;
    const id = this.#school.step?.id;
    let value: number;
    if (id === 'reload') {
      value = 0;
      const tubes = sub.torpedoSystem?.bowTubes;
      if (tubes) for (const tube of tubes) value += Math.ceil(tube.reloadRemainingS);
    } else if (id === 'doors' || id === 'scope') {
      value = Math.floor(100 * (id === 'doors' ? sub.torpedoDoorProgress : sub.periscopeExtension));
    } else value = depthDisplayUnits(sub.depthM);
    if (value === this.#lastValue) return;
    this.#lastValue = value;
    this.#reading!.textContent =
      id === 'reload'
        ? t('training.seconds', { n: value })
        : id === 'doors' || id === 'scope'
          ? `${value}%`
          : formatDepth(value);
  }
  afterHud(station: string) {
    if (station !== this.#mountedStation) {
      this.#mountedStation = station;
      this.#highlight();
    }
  }
  #highlight() {
    this.#clear();
    const selector = this.#school.step?.highlight;
    if (!this.#school.hints || !selector) return;
    this.#lit = [...this.#root.querySelectorAll(selector)];
    for (const el of this.#lit) el.classList.add('school-lit');
  }
  view(
    mode: string,
    alpha: number,
    beta: number,
    radius: number,
    menu: boolean,
    binoculars: boolean,
  ) {
    if (this.#locale !== getLocale()) this.#render();
    if (this.#menu && !menu) this.#check('menu');
    this.#menu = menu;
    if (!menu && mode === 'chase') this.#check('chase');
    if (!menu && mode === 'bridge' && binoculars) this.#check('binoculars');
    if (mode === 'orbit' && !menu) {
      if (Number.isFinite(this.#alpha) && (alpha !== this.#alpha || beta !== this.#beta))
        this.#check('orbit');
      if (Number.isFinite(this.#radius) && radius !== this.#radius) this.#check('zoom');
      this.#alpha = alpha;
      this.#beta = beta;
      this.#radius = radius;
    } else this.#alpha = this.#radius = NaN;
  }
  #check(signal?: string) {
    if (
      !this.#switching &&
      this.#school.step?.complete(this.#current, this.#base, this.#station, signal)
    )
      this.#advance(true);
  }
  #advance(success: boolean) {
    const school = this.#school;
    const phase = school.step!.phase;
    school.advance(success);
    this.#base = this.#current;
    this.#render(success);
    if (school.step && school.step.phase !== phase) {
      this.#switching = true;
      this.#reload(school.step.phase);
    }
  }
  #clear() {
    for (const el of this.#lit) el.classList.remove('school-lit');
    this.#lit = [];
  }
  #render(success = false) {
    this.#locale = getLocale();
    this.#clear();
    const school = this.#school;
    const step = school.step;
    const panel = this.#panel;
    panel.replaceChildren();
    this.#reading = null;
    this.#lastValue = NaN;
    panel.classList.remove('expanded');

    const head = document.createElement('header');
    const emblem = document.createElement('span');
    emblem.className = 'school-emblem';
    emblem.append(pictogram(step ? PHASE_ICONS[step.phase]! : 'medal'));
    const heading = document.createElement('div');
    heading.append(
      textElement(
        'small',
        step ? t('school.phaseOf', { n: step.phase + 1, total: phases.length }) : t('school.title'),
      ),
      textElement(
        'strong',
        t(step ? step.title : school.remaining ? 'training.review' : 'school.done'),
      ),
    );
    const toggle = actionButton('hints', '', school.hints ? 'collapse' : 'expand');
    toggle.setAttribute('aria-label', t('school.hints'));
    toggle.setAttribute('aria-pressed', String(school.hints));
    const options = actionButton('options', '', 'log');
    options.setAttribute('aria-label', t('school.syllabus'));
    options.setAttribute('aria-expanded', 'false');
    head.append(emblem, heading, ...(step ? [toggle] : []), options);
    panel.append(head, this.#progress(success));

    if (!step || school.hints) panel.append(this.#order(success));
    this.#highlight();

    const syllabus = document.createElement('nav');
    syllabus.setAttribute('aria-label', t('school.syllabus'));
    phases.forEach((phase, i) => {
      const entry = actionButton(`phase${i}`, t(phase), PHASE_ICONS[i]);
      entry.className = 'school-phase';
      const completed = school.completedIn(i);
      const total = lessons.filter((l) => l.phase === i).length;
      entry.append(textElement('small', `${completed} / ${total}`));
      entry.dataset['state'] =
        completed === total ? 'done' : i === step?.phase ? 'current' : 'pending';
      if (i === step?.phase) entry.setAttribute('aria-current', 'step');
      syllabus.append(entry);
    });
    if (step?.repeatable) syllabus.append(actionButton('repeat', t('school.repeat')));
    syllabus.append(actionButton('restart', t('school.restart')));
    panel.append(syllabus);
  }
  #progress(success: boolean) {
    const { index, step } = this.#school;
    const progress = document.createElement('div');
    progress.className = 'school-progress';
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', t('school.title'));
    progress.setAttribute('aria-valuemin', '0');
    const total = step ? lessons.filter((l) => l.phase === step.phase).length : lessons.length;
    progress.setAttribute('aria-valuemax', String(total));
    progress.setAttribute(
      'aria-valuenow',
      String(step ? this.#school.completedIn(step.phase) : total - this.#school.remaining),
    );
    lessons.forEach((lesson, i) => {
      if (step && lesson.phase !== step.phase) return;
      const tick = document.createElement('i');
      tick.dataset['state'] =
        i === index
          ? 'current'
          : this.#school.hasPassed(lesson.id)
            ? 'done'
            : i < index
              ? 'skipped'
              : 'pending';
      if (success && i === index - 1) tick.className = 'just-done';
      progress.append(tick);
    });
    return progress;
  }
  #order(success: boolean) {
    const step = this.#school.step;
    const order = document.createElement('article');
    order.className = 'school-order';
    if (success) order.append(textElement('span', t('school.passed'), 'school-stamp'));
    if (!step) {
      order.append(
        textElement(
          'p',
          this.#school.remaining
            ? t('training.remaining', { n: this.#school.remaining })
            : t('school.graduated'),
          'school-lead',
        ),
      );
      return order;
    }
    const watch = lessons.filter((l) => l.phase === step.phase);
    const touch = globalThis.matchMedia?.('(pointer: coarse)').matches;
    const text = t(touch && step.id === 'zoom' ? 'school.pinch' : step.description);
    // The first sentence is the order itself; the rest explains it.
    const split = text.indexOf('. ') + 1;
    order.append(
      textElement(
        'small',
        t('school.orderOf', { n: watch.indexOf(step) + 1, total: watch.length }),
      ),
      textElement('p', split ? text.slice(0, split) : text, 'school-lead'),
    );
    if (split) order.append(textElement('p', text.slice(split + 1), 'school-note'));

    const row = document.createElement('footer');
    const metric =
      step.id === 'reload'
        ? 'training.loading'
        : step.id === 'doors'
          ? 'training.doors'
          : step.id === 'scope'
            ? 'training.mast'
            : ['band', 'surface', 'evade', 'trim', 'dive'].includes(step.id)
              ? 'training.depth'
              : null;
    if (metric) {
      const readout = textElement('span', '', 'school-meter');
      readout.setAttribute('aria-live', 'off');
      this.#reading = textElement('span', '', 'school-reading');
      readout.append(textElement('span', t(metric)), this.#reading);
      row.append(readout);
      this.#refreshReading();
    }
    const glyphs = touch ? touchButtons() : null;
    const labels = step.actions.map((action) => {
      if (!glyphs) return keyLabel(this.#bindings, action);
      const preset = DIVE_BUTTON_SPECS.find((p) => p.action === action);
      const station = STATION_IDS.find((id) => STATIONS[id].action === action);
      return (
        glyphs.find(([id]) => id === action)?.[1] ??
        (preset ? t(preset.labelKey) : station ? STATIONS[station].short : undefined)
      );
    });
    if (!touch && ['orbit', 'zoom', 'shot'].includes(step.id))
      labels.unshift(step.id === 'zoom' ? '◉' : '◧');
    for (const label of labels) {
      if (!label) continue;
      const cap = controlKey(label);
      cap.classList.add('manual-key');
      row.append(cap);
      if ((label === '◧' && step.id === 'orbit') || label === '◉')
        row.append(
          textElement(
            'span',
            t(step.id === 'orbit' ? 'training.drag' : 'training.wheel'),
            'school-gesture',
          ),
        );
    }
    if (step.skippable) row.append(actionButton('skip', t('school.skip')));
    order.append(row);
    return order;
  }
  dispose() {
    this.#bag.dispose();
    this.#clear();
    this.#panel.remove();
  }
}
