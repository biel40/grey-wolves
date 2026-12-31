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
): void {
  const previous = host.querySelector<HTMLButtonElement>('.manual-tab[aria-pressed="true"]')?.value;
  const chapters = (Object.keys(CHAPTERS) as ControlsChapter[]).filter((id) =>
    rows.some(([chapter]) => chapter === id),
  );
  host.classList.add('manual-host');
  const manual = document.createElement('div');
  manual.className = 'manual';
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
    tab.addEventListener('click', () => open(id), { signal });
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

  open(chapters.find((id) => id === previous) ?? chapters[0]);
  manual.append(index, pages);
  host.replaceChildren(manual);
}
