import { describe, expect, it } from 'vitest';

// Agent-facing docs must stay navigable and cheap to read: every relative link and anchor resolves,
// every change note is indexed, and each file stays within a line budget.
const DOCS = import.meta.glob<string>(
  ['../../AGENTS.md', '../../README.md', '../../docs/**/*.md', '../../.claude/skills/*/SKILL.md'],
  { query: '?raw', import: 'default', eager: true },
);
// Keys only (lazy, never loaded): used to check that link targets exist.
const REPO_FILES = Object.keys(
  import.meta.glob([
    '../../*.{md,json,ts,html}',
    '../../{src,tests,docs,scripts,public}/**/*',
    '../../.claude/**/*',
  ]),
);

/** Line budgets that keep a single read cheap. Split a doc rather than raising these. */
const MAX_LINES_AGENTS = 100;
const MAX_LINES_DOC = 200;

const repoPath = (key: string): string => key.replace(/^\.\.\/\.\.\//, '');
const docs = (): Array<[string, string]> =>
  Object.entries(DOCS).map(([key, text]) => [repoPath(key), text]);
const files = new Set(REPO_FILES.map(repoPath));
const exists = (target: string): boolean =>
  files.has(target) || [...files].some((file) => file.startsWith(`${target.replace(/\/$/, '')}/`));

function resolve(from: string, target: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/') + (target.endsWith('/') ? '/' : '');
}

/** GitHub-style heading anchors. */
function anchors(markdown: string): Set<string> {
  const result = new Set<string>();
  for (const [, heading = ''] of markdown.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    result.add(
      heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-'),
    );
  }
  return result;
}

const withoutCode = (markdown: string): string => markdown.replace(/```[\s\S]*?```/g, '');

describe('agent docs', () => {
  it('finds the docs', () => {
    expect(docs().map(([path]) => path)).toContain('AGENTS.md');
  });

  it('resolves every relative link and anchor', () => {
    const texts = new Map(docs());
    const broken: string[] = [];
    for (const [path, text] of texts) {
      for (const [, raw = ''] of withoutCode(text).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:/i.test(raw)) continue;
        const [target = '', anchor] = raw.split('#');
        const file = target ? resolve(path, target) : path;
        if (!exists(file)) broken.push(`${path} -> ${raw}`);
        else if (anchor && file.endsWith('.md')) {
          const body = texts.get(file);
          if (body !== undefined && !anchors(body).has(anchor))
            broken.push(`${path} -> ${raw} (anchor)`);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it('indexes every change note', () => {
    const index = DOCS['../../docs/changes/README.md'] ?? '';
    const notes = docs()
      .map(([path]) => path)
      .filter((path) => /^docs\/changes\/(?!README).+\.md$/.test(path))
      .map((path) => path.replace('docs/changes/', ''));
    expect(notes.filter((note) => !index.includes(`(${note})`))).toEqual([]);
  });

  it('keeps each doc within its line budget', () => {
    const over = docs()
      .map(([path, text]) => [path, text.split('\n').length] as const)
      .filter(([path, lines]) => lines > (path === 'AGENTS.md' ? MAX_LINES_AGENTS : MAX_LINES_DOC))
      .map(([path, lines]) => `${path}: ${lines} lines`);
    expect(over).toEqual([]);
  });
});
