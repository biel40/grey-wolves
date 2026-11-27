#!/usr/bin/env node
// Test selection by impact (adapted from ZEROED, without Git: the folder is not a repository yet).
//   node scripts/test-impact.mjs affected   tests related to files changed since the last green run
//   node scripts/test-impact.mjs full       the whole suite
// Both use Vitest's compact `agent` reporter. A green run stores content hashes of every input in
// node_modules/.vite/grey-wolves-impact.json; a red run keeps the old checkpoint, so failing changes
// stay selected until they pass. Without a checkpoint, `affected` falls back to the full suite.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checkpointPath = path.join(root, 'node_modules', '.vite', 'grey-wolves-impact.json');
const CHECKPOINT_VERSION = 1;

/** Inputs whose change can alter a test result. Directories are walked recursively. */
const INPUT_DIRS = ['src', 'tests', 'docs', '.claude/skills'];
const INPUT_FILES = [
  'AGENTS.md',
  'README.md',
  'index.html',
  'package.json',
  'vite.config.ts',
  'tsconfig.json',
];
/** Changes here can affect any test (environment, config, dependencies): run everything. */
const FULL_TRIGGERS = /^(?:package\.json|vite\.config\.ts|tsconfig\.json)$/;
/** Tests that read files through raw globs, which Vitest's module graph cannot relate. */
const ARCHITECTURE_TEST = 'tests/unit/architecture.test.ts';
const DOCS_TEST = 'tests/unit/docs.test.ts';

function walk(dir, out) {
  const abs = path.join(root, dir);
  if (!existsSync(abs)) return;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) walk(rel, out);
    else out.push(rel);
  }
}

function fingerprints() {
  const paths = INPUT_FILES.filter((file) => existsSync(path.join(root, file)));
  for (const dir of INPUT_DIRS) walk(dir, paths);
  return Object.fromEntries(
    paths.map((file) => [
      file,
      createHash('sha256')
        .update(readFileSync(path.join(root, file)))
        .digest('hex'),
    ]),
  );
}

function readCheckpoint() {
  try {
    const data = JSON.parse(readFileSync(checkpointPath, 'utf8'));
    return data.version === CHECKPOINT_VERSION && data.files && typeof data.files === 'object'
      ? data.files
      : null;
  } catch {
    return null;
  }
}

/** Returns `{ full: reason }` or `{ files }` (possibly empty) for the related run. */
function select(previous, current) {
  if (!previous) return { full: 'no checkpoint from a previous green run' };
  const changed = Object.keys(current).filter((file) => previous[file] !== current[file]);
  const removed = Object.keys(previous).filter((file) => !(file in current));
  if (removed.length) return { full: `removed inputs (${removed.slice(0, 3).join(', ')})` };
  const trigger = changed.find((file) => FULL_TRIGGERS.test(file));
  if (trigger) return { full: `${trigger} changed` };

  const selected = new Set();
  for (const file of changed) {
    if (/\.(?:[cm]?[jt]s)$/.test(file) && (file.startsWith('src/') || file.startsWith('tests/'))) {
      selected.add(file);
    }
    if (file.startsWith('src/') || file === 'index.html') selected.add(ARCHITECTURE_TEST);
    if (file.endsWith('.md')) selected.add(DOCS_TEST);
  }
  if (changed.length) console.info(`Impact: ${changed.length} changed input(s).`);
  return { files: [...selected] };
}

function vitest(args) {
  const vitestDir = path.dirname(createRequire(import.meta.url).resolve('vitest/package.json'));
  const result = spawnSync(process.execPath, [path.join(vitestDir, 'vitest.mjs'), ...args], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) console.error(result.error);
  return result.status ?? 1;
}

const mode = process.argv[2];
if (!['affected', 'full'].includes(mode) || process.argv.length > 3) {
  console.error('Usage: node scripts/test-impact.mjs <affected|full>');
  process.exit(1);
}

const current = fingerprints();
const selection =
  mode === 'full' ? { full: 'full suite requested' } : select(readCheckpoint(), current);
const common = ['--run', '--reporter=agent'];
let status;
if (selection.full) {
  console.info(`Impact: ${selection.full}; running the full suite.`);
  status = vitest(['run', '--reporter=agent']);
} else if (selection.files.length === 0) {
  console.info('Impact: no relevant changes since the last green run; 0 tests executed.');
  status = 0;
} else {
  status = vitest(['related', ...selection.files, ...common]);
}

if (status === 0) {
  mkdirSync(path.dirname(checkpointPath), { recursive: true });
  writeFileSync(checkpointPath, JSON.stringify({ version: CHECKPOINT_VERSION, files: current }));
}
process.exit(status);
