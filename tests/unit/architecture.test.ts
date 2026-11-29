import { describe, expect, it } from 'vitest';
import indexHtml from '../../index.html?raw';

// Raw sources via Vite's import.meta.glob (no Node APIs needed in the browser-typed project).
const SOURCES = import.meta.glob<string>('../../src/**/*.{ts,css}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const importsOf = (source: string): string[] =>
  [...source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map(
    (m) => m[1] ?? '',
  );

const srcPath = (key: string): string => key.replace('../../src/', '');
const entries = (): Array<[string, string]> =>
  Object.entries(SOURCES).map(([key, source]) => [srcPath(key), source]);

describe('architecture boundaries', () => {
  it('finds the sources', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(20);
  });

  it('simulation is pure TypeScript: imports only other simulation modules, no DOM/audio', () => {
    const simulation = entries().filter(([path]) => path.startsWith('simulation/'));
    expect(simulation.length).toBeGreaterThan(0);
    const violations: string[] = [];
    for (const [path, source] of simulation) {
      for (const specifier of importsOf(source)) {
        if (!/^\.\/[\w.]+\.ts$/.test(specifier)) violations.push(`${path} imports ${specifier}`);
      }
      if (/\b(window|document|navigator|AudioContext)\b/.test(source)) {
        violations.push(`${path} references a browser global`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('only src/rendering and src/app touch Babylon.js', () => {
    const offenders = entries()
      .filter(([, source]) => importsOf(source).some((s) => s.startsWith('@babylonjs/')))
      .map(([path]) => path)
      .filter((path) => !/^(rendering|app)\//.test(path));
    expect(offenders).toEqual([]);
  });
});

describe('AC-06: no mandatory network or remote assets', () => {
  it('source, styles and HTML reference no remote URLs and make no fetches', () => {
    const files: Array<[string, string]> = [...entries(), ['index.html', indexHtml]];
    // The SVG XML namespace is an identifier required by createElementNS, never fetched.
    const withoutXmlNamespaces = (source: string): string =>
      source.replaceAll('http://www.w3.org/2000/svg', '');
    const offenders = files
      .map(([path, source]): [string, string] => [path, withoutXmlNamespaces(source)])
      .filter(([, source]) => /https?:\/\//.test(source) || /\bfetch\s*\(/.test(source))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
