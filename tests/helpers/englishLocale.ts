import { setLocale } from '../../src/i18n/index.ts';

// Vitest setup file. UI assertions across the suite are written against the English catalog;
// the default (Spanish) and Catalan are covered by tests/unit/i18n.test.ts.
setLocale('en');
