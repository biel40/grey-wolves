import { t, type MessageKey } from '../i18n/index.ts';
import { pictogram, setPressed } from './components.ts';
import { controlKey } from './dom.ts';

const CHAPTERS = {
  helm: { title: 'school.navigation', icon: 'command' },
  diving: { title: 'help.group.diving', icon: 'dive' },
  weapons: { title: 'help.group.weapons', icon: 'weapons' },
  camera: { title: 'help.group.camera', icon: 'binoculars' },
  guide: { title: 'school.guide', icon: 'gauge' },
  time: { title: 'help.group.time', icon: 'chronometer' },
} as const satisfies Record<string, { title: MessageKey; icon: string }>;

const NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI'];

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();
}

export type ControlsChapter = keyof typeof CHAPTERS;

/** `keys` holds space-separated key caps, or a single whole label for `screen` rows. */
export type ControlsReferenceRow = readonly [
  chapter: ControlsChapter,
  keys: string,
  description: string,
  source: 'keys' | 'screen',
];

function controlList(rows: readonly ControlsReferenceRow[]): HTMLElement {
  const list = document.createElement('dl');
  list.className = 'manual-list';
  for (const [, keys, description, source] of rows) {
    const row = document.createElement('div');
    row.dataset['terms'] = normalize(`${keys} ${description}`);
    const dt = document.createElement('dt');
    for (const label of source === 'screen' ? [keys] : keys.split(' ')) {
      const cap = controlKey(label);
      cap.classList.add(source === 'screen' ? 'manual-plate' : 'manual-key');
      dt.append(cap);
    }
    const dd = document.createElement('dd');
    dd.textContent = description;
    row.append(dt, dd);
    list.append(row);
  }
  return list;
}

/** Renders the ship's manual into `host`, keeping the open chapter across re-renders. */
export function renderControlsGuide(
  host: HTMLElement,
  rows: readonly ControlsReferenceRow[],
  signal: AbortSignal,
  close?: () => void,
): void {
  const previous = host.querySelector<HTMLButtonElement>('.manual-tab[aria-pressed="true"]')?.value;
  const chapters = (Object.keys(CHAPTERS) as ControlsChapter[]).filter((id) =>
    rows.some(([chapter]) => chapter === id),
  );
  host.classList.add('manual-host');
  const manual = document.createElement('div');
  manual.className = 'manual';
  const search = document.createElement('input');
  search.className = 'manual-search';
  search.type = 'search';
  search.placeholder = t('training.search');
  search.setAttribute('aria-label', search.placeholder);
  const empty = document.createElement('p');
  empty.className = 'manual-empty';
  empty.setAttribute('role', 'status');
  empty.textContent = t('training.empty');
  empty.hidden = true;
  const index = document.createElement('nav');
  index.className = 'manual-index';
  index.setAttribute('aria-label', t('manual.index'));
  const pages = document.createElement('div');
  pages.className = 'manual-pages';
  const entries: { id: ControlsChapter; tab: HTMLButtonElement; page: HTMLElement }[] = [];
  const open = (selected: string | undefined): void => {
    for (const { id, tab, page } of entries) {
      setPressed(tab, id === selected);
      page.hidden = id !== selected;
    }
  };

  chapters.forEach((id, i) => {
    const { title, icon } = CHAPTERS[id];
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'manual-tab';
    tab.value = id;
    const tabLabel = document.createElement('span');
    tabLabel.textContent = t(title);
    tab.append(pictogram(icon), tabLabel);
    tab.addEventListener(
      'click',
      () => {
        if (search.value) {
          search.value = '';
          filter();
        }
        open(id);
      },
      { signal },
    );
    index.append(tab);

    const page = document.createElement('section');
    page.className = 'manual-page';
    page.dataset['chapter'] = id;
    const head = document.createElement('header');
    const emblem = document.createElement('span');
    emblem.className = 'manual-emblem';
    emblem.append(pictogram(icon));
    const number = document.createElement('small');
    number.textContent = t('manual.chapter', { n: NUMERALS[i]! });
    const heading = document.createElement('h4');
    heading.textContent = t(title);
    const titles = document.createElement('div');
    titles.append(number, heading);
    head.append(emblem, titles);
    page.append(head);

    const own = rows.filter(([chapter]) => chapter === id);
    const sources = (['keys', 'screen'] as const).filter((s) => own.some((row) => row[3] === s));
    for (const source of sources) {
      if (sources.length > 1) {
        const subheading = document.createElement('h5');
        subheading.textContent = t(`manual.${source}`);
        page.append(subheading);
      }
      page.append(controlList(own.filter((row) => row[3] === source)));
    }
    pages.append(page);
    entries.push({ id, tab, page });
  });

  function filter() {
    const query = normalize(search.value);
    let matches = 0;
    for (const { page, tab } of entries) {
      let found = false;
      const chapter = normalize(tab.textContent ?? '');
      for (const list of page.querySelectorAll<HTMLElement>('.manual-list')) {
        let visible = false;
        for (const row of list.querySelectorAll<HTMLElement>('[data-terms]')) {
          row.hidden = !chapter.includes(query) && !row.dataset['terms']!.includes(query);
          if (!row.hidden) visible = true;
        }
        list.hidden = !visible;
        const label = list.previousElementSibling;
        if (label instanceof HTMLHeadingElement) label.hidden = !visible;
        if (visible) found = true;
      }
      if (found) matches++;
      page.hidden = query ? !found : tab.getAttribute('aria-pressed') !== 'true';
    }
    empty.hidden = !query || matches > 0;
    manual.classList.toggle('searching', !!query);
  }
  search.addEventListener('input', filter, { signal });
  search.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || (!search.value && !close)) return;
      event.preventDefault();
      event.stopPropagation();
      if (search.value) {
        search.value = '';
        filter();
      } else close?.();
    },
    { signal },
  );
  open(chapters.find((id) => id === previous) ?? chapters[0]);
  manual.append(index, pages);
  pages.append(empty);
  host.replaceChildren(search, manual);
}
