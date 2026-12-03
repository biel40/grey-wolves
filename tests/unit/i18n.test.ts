// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  CATALOGS,
  DEFAULT_LOCALE,
  formatInteger,
  LOCALE_STORAGE_KEY,
  LOCALES,
  readStoredLocale,
  setLocale,
  storeLocale,
  t,
  type Locale,
  type MessageKey,
} from '../../src/i18n/index.ts';
import { formatDiveState, formatTorpedoDepthLimitMessage } from '../../src/ui/format.ts';
import { PauseMenu } from '../../src/ui/pauseMenu.ts';
import { STATIONS } from '../../src/ui/stations.ts';

const SOURCES = import.meta.glob<string>(['../../src/**/*.ts', '../../index.html'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const sources = (): Array<[string, string]> =>
  Object.entries(SOURCES).map(([key, text]) => [key.replace('../../', ''), text]);

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  };
}

afterEach(() => setLocale('en'));

describe('catalogs', () => {
  const spanishKeys = Object.keys(CATALOGS.es).sort();

  it('Spanish is the default language', () => {
    expect(DEFAULT_LOCALE).toBe('es');
    expect(LOCALES).toEqual(['es', 'en', 'ca']);
  });

  it.each(LOCALES)('%s has exactly the Spanish keys, none empty', (locale) => {
    const catalog = CATALOGS[locale];
    expect(Object.keys(catalog).sort()).toEqual(spanishKeys);
    const empty = Object.entries(catalog).filter(([, text]) => text.trim() === '');
    expect(empty).toEqual([]);
  });

  it.each(LOCALES)('%s keeps every {placeholder} of the Spanish text', (locale) => {
    const mismatched = (spanishKeys as MessageKey[]).filter(
      (key) => placeholders(CATALOGS[locale][key]).join() !== placeholders(CATALOGS.es[key]).join(),
    );
    expect(mismatched).toEqual([]);
  });
});

describe('t()', () => {
  it('reads the active language and fills placeholders', () => {
    setLocale('es');
    expect(t('torpedo.count', { remaining: 3, total: 4 })).toBe('Torpedos · 3/4');
    setLocale('ca');
    expect(t('report.bowFired', { remaining: 2 })).toBe('Tub de proa disparat! En queden 2.');
    setLocale('en');
    expect(t('hud.ctx.zoomLevel', { mag: 6 })).toBe('Zoom 6×');
  });

  it('leaves unknown placeholders visible instead of inventing text', () => {
    setLocale('en');
    expect(t('torpedo.count', { remaining: 1 })).toBe('Torpedoes · 1/{total}');
  });

  it('formats integers with the language grouping', () => {
    setLocale('es');
    expect(formatInteger(12500)).toBe('12.500');
    setLocale('en');
    expect(formatInteger(12500)).toBe('12,500');
  });

  it('shared formatters and station metadata follow the language', () => {
    setLocale('es');
    expect(formatDiveState('submerged', true)).toBe('Cota periscópica');
    expect(STATIONS.chart.label).toBe('Carta de navegación');
    expect(formatTorpedoDepthLimitMessage(25)).toContain('25 metros');
    setLocale('ca');
    expect(STATIONS.bridge.label).toBe('Pont');
  });
});

describe('stored preference', () => {
  it('defaults to Spanish when nothing valid is stored or storage is blocked', () => {
    expect(readStoredLocale(null)).toBe('es');
    expect(readStoredLocale(memoryStorage({ [LOCALE_STORAGE_KEY]: 'fr' }))).toBe('es');
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readStoredLocale(blocked)).toBe('es');
  });

  it('round-trips the chosen language', () => {
    const storage = memoryStorage();
    for (const locale of LOCALES) {
      storeLocale(storage, locale);
      expect(readStoredLocale(storage)).toBe<Locale>(locale);
    }
  });
});

describe('translated templates', () => {
  it.each([
    ['es', 'En pausa', 'Reanudar partida'],
    ['ca', 'En pausa', 'Reprèn la partida'],
    ['en', 'Paused', 'Resume game'],
  ] as const)('the pause menu is built in %s', (locale, title, resume) => {
    setLocale(locale);
    const menu = new PauseMenu(document.body, {
      scenarioTitle: 'x',
      onClose: () => {},
    });
    expect(menu.element.querySelector('#pause-title')?.textContent).toBe(title);
    expect(menu.element.querySelector('[data-pause-action="resume"]')?.textContent).toBe(resume);
    menu.dispose();
  });
});

describe('source guards', () => {
  it('every literal key used in code and templates exists in the catalog', () => {
    const known = new Set(Object.keys(CATALOGS.es));
    const missing: string[] = [];
    const patterns = [
      /\b(?:t|tr)\(\s*'(\w+\.[\w.]+)'/g,
      /data-i18n(?:-aria-label)?="(\w+\.[\w.]+)"/g,
    ];
    for (const [path, text] of sources()) {
      if (path.startsWith('src/i18n/')) continue;
      for (const pattern of patterns) {
        for (const [, key] of text.matchAll(pattern)) {
          if (!known.has(key!)) missing.push(`${path}: ${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  // New player-facing text must go through t(); dev-only panels stay in English.
  const DEV_ONLY =
    /(navalSandboxPanel|depthTestPanel|oceanTestPanel|destroyerSandboxPanel|encounterDebugPanel|navalAiDebugPanel|debugOverlay)\.ts$/;
  const HARD_CODED = [
    /\.textContent = ['`][A-Za-z]{3}/,
    /\.placeholder = ['`][A-Za-z]/,
    /\b(?:label|tip|ariaLabel): ['`][A-Za-z]{3}/,
    /setAttribute\('aria-(?:label|valuetext)', ['`][A-Za-z]/,
    /setTip\([^,]+, ['`][A-Za-z]/,
    /<(?:h[1-6]|p|dt|dd|label|button|span)\b[^>]*>[A-Za-z][a-z]+ [a-z]/,
  ];

  it('player-facing UI has no hard-coded text outside the catalogs', () => {
    const offenders: string[] = [];
    for (const [path, text] of sources()) {
      if (!/^src\/(ui|app)\//.test(path) || DEV_ONLY.test(path)) continue;
      text.split('\n').forEach((line, index) => {
        if (HARD_CODED.some((pattern) => pattern.test(line)))
          offenders.push(`${path}:${index + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
