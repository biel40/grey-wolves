import { ca } from './locales/ca.ts';
import { en } from './locales/en.ts';
import { es, type Messages } from './locales/es.ts';

/**
 * Player-facing text. Every literal shown to the player lives in `locales/` and is read
 * through `t()`; Spanish is the default and the source catalog (its keys define the
 * contract, so a missing translation fails `npm run typecheck`). Pure TypeScript: the
 * caller decides where the preference is stored and when the DOM is refreshed.
 */
export const LOCALES = ['es', 'en', 'ca'] as const;
export type Locale = (typeof LOCALES)[number];
export type MessageKey = keyof Messages;
export type MessageParams = Readonly<Record<string, string | number>>;

export const DEFAULT_LOCALE: Locale = 'es';
export const LOCALE_STORAGE_KEY = 'grey-wolves.locale.v1';

/** Endonyms: each language is always shown in its own language. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = Object.freeze({
  es: 'Español',
  en: 'English',
  ca: 'Català',
});

/** BCP 47 tags for `lang` attributes and number formatting. */
const LOCALE_TAGS: Readonly<Record<Locale, string>> = Object.freeze({
  es: 'es-ES',
  en: 'en-GB',
  ca: 'ca-ES',
});

export const CATALOGS: Readonly<Record<Locale, Messages>> = Object.freeze({ es, en, ca });

let current: Locale = DEFAULT_LOCALE;

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  current = locale;
}

export function localeTag(locale: Locale = current): string {
  return LOCALE_TAGS[locale];
}

/** Translates `key`, replacing `{name}` placeholders with `params.name`. */
export function t(key: MessageKey, params?: MessageParams): string {
  const text = CATALOGS[current][key] ?? es[key] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

/** Integer with the locale's thousands separator (e.g. 5.000 / 5,000). */
export function formatInteger(value: number): string {
  return Math.round(value).toLocaleString(localeTag(), { useGrouping: true });
}

/** The player's stored choice, else the default (Spanish, whatever the browser language). */
export function readStoredLocale(storage: Pick<Storage, 'getItem'> | null): Locale {
  try {
    const stored = storage?.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // Blocked storage: use the default.
  }
  return DEFAULT_LOCALE;
}

export function storeLocale(storage: Pick<Storage, 'setItem'> | null, locale: Locale): void {
  try {
    storage?.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // The choice still applies for this session when storage is blocked.
  }
}
