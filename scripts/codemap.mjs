#!/usr/bin/env node
// Navigation map for agents (adapted from ZEROED). Writes CODEMAP.md (not versioned): docs index,
// source tree, each file's purpose, its exported symbols with line numbers and public methods,
// and the describe/it blocks of tests. Query it instead of reading it whole:
//   npm run codemap                         regenerate CODEMAP.md
//   npm run codemap -- --area src/ui        print only files under a path
//   npm run codemap -- --query helm         print paths and symbols containing a text
// Built with grep-style patterns: if something is not where it says, grep the code.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = 'CODEMAP.md';
const MAX_SYMBOLS = 40;
const MAX_METHODS = 30;
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'dev-dist', 'coverage', '.git', '.vite']);
const IGNORED_FILES = new Set([OUTPUT, 'package-lock.json']);
const SOURCE = /\.(?:[cm]?[jt]s)$/;

const EXPORT_PATTERNS = [
  /^export\s+(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type)\s+[A-Za-z_$]/,
  /^export\s+\{/,
  /^export\s+default\s+/,
];
const TOP_LEVEL_PATTERN = /^(?:async\s+)?(?:function\*?|class)\s+[A-Za-z_$]/;
const MEMBER_PATTERN =
  /^ {2}(?:(?:public|static|readonly|async|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*[(<]/;
const NOT_METHODS = new Set(['constructor', 'if', 'for', 'while', 'switch', 'return', 'catch']);

/** Git-tracked plus untracked non-ignored files when Git is available; a filtered walk otherwise. */
function listFiles() {
  if (existsSync(path.join(root, '.git'))) {
    const run = (cmd) => execSync(cmd, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
    return [
      ...new Set([...run('git ls-files'), ...run('git ls-files --others --exclude-standard')]),
    ];
  }
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) walk(rel);
      } else if (!entry.name.endsWith('.local.json')) {
        found.push(rel);
      }
    }
  };
  walk('');
  return found;
}

const files = listFiles()
  .filter((file) => !IGNORED_FILES.has(file))
  .toSorted();
const isSource = (file) => SOURCE.test(file) && !file.endsWith('.d.ts');
const isTest = (file) => file.startsWith('tests/') || /\.(test|spec)\.[cm]?[jt]s$/.test(file);
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);
const clean = (text) => text.replace(/`/g, "'").replace(/\s+/g, ' ').trim();
const humanize = (file) =>
  path
    .basename(file, path.extname(file))
    .replace(/[._-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();

function firstSentence(text) {
  const joined = clean(text);
  const stop = joined.search(/[.!?](\s|$)/);
  return clip(stop >= 0 ? joined.slice(0, stop + 1) : joined, 110);
}

/** First sentence of the comment block that ends right above line `index`, if any. */
function commentAbove(lines, index) {
  let end = index - 1;
  while (end >= 0 && /^\s*@/.test(lines[end])) end--;
  if (end < 0) return '';
  const text = [];
  if (/\*\/\s*$/.test(lines[end])) {
    for (let i = end; i >= 0; i--) {
      text.unshift(
        lines[i]
          .replace(/^\s*\/\*\*?\s?/, '')
          .replace(/\*\/\s*$/, '')
          .replace(/^\s*\*\s?/, ''),
      );
      if (/^\s*\/\*/.test(lines[i])) break;
    }
  } else {
    for (let i = end; i >= 0 && /^\s*\/\//.test(lines[i]); i--) {
      text.unshift(lines[i].replace(/^\s*\/\/\s?/, ''));
    }
  }
  return firstSentence(text.join(' '));
}

/** Leading comment block of the file, when it describes the file rather than a declaration. */
function fileHeader(lines) {
  let first = 0;
  while (first < lines.length && (lines[first].startsWith('#!') || !lines[first].trim())) first++;
  if (!/^\s*(\/\*|\/\/)/.test(lines[first] ?? '')) return '';
  let after = first;
  if (/^\s*\/\*/.test(lines[first])) {
    while (after < lines.length && !lines[after].includes('*/')) after++;
  } else {
    while (after + 1 < lines.length && /^\s*\/\//.test(lines[after + 1])) after++;
  }
  const next = lines[after + 1] ?? '';
  if (next.trim() && !/^\s*import/.test(next)) return '';
  return commentAbove(lines, after + 1);
}

function purpose(file, lines, declarations) {
  const stem = path.basename(file).split('.')[0].toLowerCase();
  const main = declarations.find((d) => d.name?.toLowerCase() === stem);
  const firstType = declarations.find((d) => /\b(class|function)\b/.test(d.signature));
  return (
    (main && commentAbove(lines, main.line - 1)) ||
    fileHeader(lines) ||
    (firstType && commentAbove(lines, firstType.line - 1)) ||
    (declarations[0] && commentAbove(lines, declarations[0].line - 1)) ||
    humanize(file)
  );
}

/** Public members of the class declared at `index`: two-space-indented methods and accessors. */
function classMethods(lines, index) {
  const names = [];
  for (let i = index + 1; i < lines.length && !lines[i].startsWith('}'); i++) {
    const match = lines[i].match(MEMBER_PATTERN);
    if (!match || /^\s+(private|protected|#)/.test(lines[i])) continue;
    if (!NOT_METHODS.has(match[1]) && !names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

function declarationsOf(lines, patterns) {
  const found = [];
  lines.forEach((line, index) => {
    if (!patterns.some((pattern) => pattern.test(line))) return;
    let signature = line.trim();
    if (/^export\s+\{/.test(signature) && !signature.includes('}')) {
      for (let j = index + 1; j < Math.min(lines.length, index + 8); j++) {
        signature += ` ${lines[j].trim()}`;
        if (lines[j].includes('}')) break;
      }
    }
    const name = signature.match(
      /(?:class|function\*?|const|let|interface|type)\s+([A-Za-z_$][\w$]*)/,
    )?.[1];
    const methods = /\bclass\s/.test(signature) ? classMethods(lines, index) : [];
    const short = clip(clean(signature.replace(/\s*[{=]\s*$/, '')), 90);
    found.push({ line: index + 1, name, methods, signature: short });
  });
  return found;
}

function testBlocks(lines) {
  const found = [];
  lines.forEach((line, index) => {
    const match = line.match(/^\s*(describe|it|test)(?:\.\w+)?\(\s*(['"`])(.+?)\2/);
    if (match) {
      const indent = match[1] === 'describe' ? '' : '  ';
      found.push({
        line: index + 1,
        signature: `${indent}${match[1]}: ${clip(clean(match[3]), 80)}`,
        methods: [],
      });
    }
  });
  return found;
}

function renderFile(file) {
  const lines = readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
  const test = isTest(file);
  let symbols = test ? testBlocks(lines) : declarationsOf(lines, EXPORT_PATTERNS);
  let note = '';
  if (!test && symbols.length === 0) {
    symbols = declarationsOf(lines, [TOP_LEVEL_PATTERN]);
    note = ' (no exports)';
  }
  const shown = symbols.slice(0, MAX_SYMBOLS);
  const width = String(shown.at(-1)?.line ?? 0).length;
  const summary = test ? `${lines.length} lines` : purpose(file, lines, symbols);
  const out = [`### ${file}`, `_${summary}${note}_`];
  for (const symbol of shown) {
    out.push(`- L${String(symbol.line).padEnd(width)} \`${symbol.signature}\``);
    if (symbol.methods.length) {
      const extra = symbol.methods.length - MAX_METHODS;
      out.push(
        `  - methods: ${symbol.methods.slice(0, MAX_METHODS).join(', ')}${extra > 0 ? `, +${extra} more` : ''}`,
      );
    }
  }
  if (symbols.length > MAX_SYMBOLS)
    out.push(`- ... +${symbols.length - MAX_SYMBOLS} more (grep the file)`);
  return out.join('\n');
}

const isDir = (node) => Object.keys(node).length > 0;

function renderTree(paths) {
  const tree = {};
  for (const file of paths) {
    let node = tree;
    for (const part of file.split('/')) node = node[part] ??= {};
  }
  const lines = [`${path.basename(root)}/`];
  const walk = (node, prefix) => {
    const names = Object.keys(node).toSorted((a, b) =>
      isDir(node[a]) === isDir(node[b]) ? a.localeCompare(b) : isDir(node[a]) ? -1 : 1,
    );
    names.forEach((name, index) => {
      const last = index === names.length - 1;
      lines.push(`${prefix}${last ? '└── ' : '├── '}${name}${isDir(node[name]) ? '/' : ''}`);
      if (isDir(node[name])) walk(node[name], `${prefix}${last ? '    ' : '│   '}`);
    });
  };
  walk(tree, '');
  return lines.join('\n');
}

function renderDoc(file) {
  const text = readFileSync(path.join(root, file), 'utf8');
  const description = text.match(/^---[\s\S]*?\ndescription:\s*(.+)\n[\s\S]*?---/)?.[1];
  const body = text.replace(/^---[\s\S]*?---\s*/, '').split(/\r?\n/);
  const title = body.find((line) => /^#\s/.test(line))?.replace(/^#\s+/, '');
  const firstLine = body.find((line) => line.trim() && !/^(#|```|\||-{3,}|<|@)/.test(line.trim()));
  const summary =
    description ?? (firstLine ? firstSentence(firstLine.replace(/^[-*]\s+/, '')) : '');
  return `- \`${file}\`${title ? ` — **${clean(title)}**` : ''}${summary ? `: ${clip(clean(summary), 140)}` : ''}`;
}

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if (
      !['--area', '--query'].includes(flag) ||
      options[flag] ||
      !value ||
      value.startsWith('--')
    ) {
      throw new Error('Usage: npm run codemap -- [--area <path>] [--query <text>]');
    }
    options[flag] = value;
    i++;
  }
  if (options['--area']) {
    const relative = path.relative(root, path.resolve(root, options['--area']));
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('The area must be a relative path inside the repository.');
    }
    if (!existsSync(path.join(root, relative)))
      throw new Error(`The area does not exist: ${options['--area']}`);
    options.area = relative.split(path.sep).join('/');
    options.areaIsDir = statSync(path.join(root, relative)).isDirectory();
  }
  return options;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

if (options['--area'] || options['--query']) {
  const query = options['--query']?.toLowerCase();
  const inArea = (file) =>
    !options.area ||
    options.area === '' ||
    file === options.area ||
    file.startsWith(`${options.area}/`);
  const matches = files
    .filter(inArea)
    .map((file) => {
      const rendered = isSource(file) ? renderFile(file) : null;
      if (!query || file.toLowerCase().includes(query)) return rendered ?? `### ${file}`;
      if (!rendered) return null;
      const [heading, , ...rest] = rendered.split('\n');
      const hits = rest.filter((line) => line.toLowerCase().includes(query));
      return hits.length ? [heading, ...hits].join('\n') : null;
    })
    .filter(Boolean);
  if (!matches.length) {
    console.error('No results.');
    process.exit(1);
  }
  console.info(matches.join('\n\n'));
  process.exit(0);
}

const sources = files.filter(isSource);
const mainSources = sources.filter((file) => !isTest(file)).map(renderFile);
const testSources = sources.filter(isTest).map(renderFile);
const docs = files.filter((file) => file.endsWith('.md')).map(renderDoc);

const markdown = [
  '# CODEMAP',
  '',
  `_Generated ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')} by \`npm run codemap\`; not versioned._`,
  '',
  'Grep this file for a path (`### src/...`), a symbol or a method. Prefer',
  '`npm run codemap -- --query <text>` or `--area <path>` over reading it whole.',
  '',
  '## Docs',
  '',
  ...docs,
  '',
  '## Tree',
  '',
  '```',
  renderTree(files.filter((file) => !isTest(file))),
  '```',
  '',
  '## Files',
  '',
  mainSources.join('\n\n'),
  '',
  '## Tests',
  '',
  testSources.join('\n\n'),
  '',
].join('\n');

writeFileSync(path.join(root, OUTPUT), markdown);
console.info(
  `codemap: wrote ${OUTPUT} (${files.length} files, ${sources.length} sources mapped, ${docs.length} docs)`,
);
