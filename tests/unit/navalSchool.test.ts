// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { SchoolPanel } from '../../src/ui/schoolPanel.ts';
import { renderControlsGuide } from '../../src/ui/controlsGuide.ts';
import { touchButtons } from '../../src/ui/touchHelm.ts';
import { DEFAULT_KEY_BINDINGS, describeKeyCode } from '../../src/core/input/keyBindings.ts';
import { helpReference } from '../../src/app/controls.ts';
import { School, schoolScenario, lessons } from '../../src/gameplay/navalSchool.ts';
import { Simulation } from '../../src/simulation/simulation.ts';

it('keeps credit for completed orders across replay without crediting skipped watches', () => {
  localStorage.clear();
  const school = new School(localStorage);
  school.advance();
  school.advance(false);
  school.start(3);
  const saved = new School(localStorage);
  expect(saved.completedIn(0)).toBe(1);
  expect(saved.completedIn(2)).toBe(0);
  saved.start(0);
  saved.advance();
  expect(saved.completedIn(0)).toBe(1);
  saved.restart();
  expect(new School(localStorage).completedIn(0)).toBe(0);
  localStorage.clear();
});

it('searches controls across chapters and restores the selected page on clear', () => {
  const root = document.createElement('div');
  const controller = new AbortController();
  const close = vi.fn<() => void>();
  renderControlsGuide(
    root,
    [
      ['helm', 'W', 'Avante', 'keys'],
      ['camera', 'B', 'Prismáticos', 'keys'],
    ],
    controller.signal,
    close,
  );
  const input = root.querySelector('input')!;
  const search = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  search('prismaticos');
  expect(root.querySelector('.manual-page:not([hidden])')?.getAttribute('data-chapter')).toBe(
    'camera',
  );
  search('zzzz');
  expect(root.querySelector('.manual-empty')?.hasAttribute('hidden')).toBe(false);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(input.value).toBe('');
  expect(close).not.toHaveBeenCalled();
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  expect(close).toHaveBeenCalledOnce();
  expect(root.querySelector('.manual-page:not([hidden])')?.getAttribute('data-chapter')).toBe(
    'helm',
  );
  controller.abort();
});

it('returns to the first outstanding order after finishing a partial course', () => {
  localStorage.clear();
  const school = new School(localStorage);
  school.advance();
  school.advance(false);
  while (school.step) school.advance();
  expect(school.remaining).toBe(1);
  const resumed = new School(localStorage);
  resumed.resume();
  expect(resumed.step?.id).toBe('zoom');
  resumed.advance();
  expect(resumed.remaining).toBe(0);
  localStorage.clear();
});

it('displays the live door opening percentage and stops updating when folded', () => {
  const root = document.createElement('div');
  const school = new School(null);
  school.start(3);
  school.advance();
  school.advance();
  const sim = new Simulation(schoolScenario(3).initialSubmarine);
  const panel = new SchoolPanel(
    root,
    school,
    DEFAULT_KEY_BINDINGS,
    sim.snapshot,
    () => {},
    () => {},
  );
  sim.step(1 / 30, [{ type: 'toggleTorpedoDoor' }]);
  panel.update(sim.snapshot, 'weapons');
  expect(root.querySelector('.school-reading')?.textContent).toContain('%');
  root.querySelector<HTMLButtonElement>('[value="hints"]')!.click();
  panel.update(sim.snapshot, 'weapons');
  expect(root.querySelector('.school-reading')).toBeNull();
  panel.dispose();
});

it('lists every binding including aliases and respects replacement keys', () => {
  const labels = helpReference(DEFAULT_KEY_BINDINGS, false).flatMap((row) => row[1].split(' '));
  for (const code of Object.keys(DEFAULT_KEY_BINDINGS))
    expect(labels).toContain(describeKeyCode(code));
  const custom = helpReference({ KeyJ: 'stationChart' }, false).map((row) => row[1]);
  expect(custom).toContain('J');
  expect(custom).not.toContain('M');
  expect(helpReference(DEFAULT_KEY_BINDINGS, true).map((row) => row[1])).not.toContain('F1');
});
it('uses only touch instructions on coarse screens and aborts the delegated listeners', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const root = document.createElement('div');
  const school = new School(null);
  const sim = new Simulation(schoolScenario(0).initialSubmarine);
  const panel = new SchoolPanel(
    root,
    school,
    DEFAULT_KEY_BINDINGS,
    sim.snapshot,
    () => {},
    () => {},
  );
  try {
    const rows = helpReference(DEFAULT_KEY_BINDINGS);
    for (const [, glyph] of touchButtons())
      expect(rows.some((row) => row[1].split(' ').includes(glyph))).toBe(true);
    expect(new Set(rows.map((row) => row[0])).size).toBe(6);
    panel.view('orbit', 1, 1, 80, false, false);
    panel.view('orbit', 2, 1, 80, false, false);
    expect(school.step?.id).toBe('zoom');
    expect(root.querySelector('kbd')).toBeNull();
    panel.view('orbit', 2.1, 1, 75, false, false);
    expect(school.step?.id).toBe('chase');
    expect(root.querySelector('kbd')).toBeNull();
    const skip = root.querySelector<HTMLButtonElement>('[value="skip"]')!;
    panel.dispose();
    skip.click();
    expect(school.step?.id).toBe('chase');
    expect(root.childElementCount).toBe(0);
  } finally {
    panel.dispose();
    vi.unstubAllGlobals();
  }
});
it('saves the next exercise, rejects corrupt progress and can replay each phase', () => {
  localStorage.clear();
  const school = new School(localStorage);
  expect(school.step?.id).toBe('orbit');
  school.advance();
  school.toggleHints();
  const resumed = new School(localStorage);
  expect(resumed.step?.id).toBe('zoom');
  expect(resumed.hints).toBe(false);
  for (let phase = 0; phase < 5; phase++) {
    resumed.start(phase);
    expect(resumed.step?.phase).toBe(phase);
    while (resumed.step?.phase === phase) resumed.advance();
  }
  expect(resumed.step).toBeUndefined();
  expect(new Set(lessons.map((l) => l.id)).size).toBe(lessons.length);
  localStorage.setItem(localStorage.key(0)!, 'broken');
  expect(new School(localStorage).step?.id).toBe('orbit');
  localStorage.clear();
});
it('isolates live exercises and produces real sonar transmissions', () => {
  for (let phase = 0; phase < 5; phase++) {
    const range = schoolScenario(phase);
    expect(range.aviation).toBeUndefined();
    expect(range.initialShips.length).toBe(phase < 3 ? 0 : 1);
    expect(range.initialLighting).toBe('day');
  }
  const range = schoolScenario(4);
  expect(range.perception?.difficulty).toBe('forgiving');
  const sim = new Simulation(range.initialSubmarine, undefined, range.initialShips, {
    perception: range.perception!,
  });
  sim.step(1 / 30, [{ type: 'setDepth', depthM: 30 }]);
  for (let i = 0; i < 1800 && !sim.snapshot.asdicPings?.length; i++) sim.step(1 / 30);
  expect(sim.snapshot.asdicPings?.length).toBeGreaterThan(0);
});
it('requires a changed order and actual movement for seamanship', () => {
  const sim = new Simulation(schoolScenario(1).initialSubmarine);
  const before = sim.snapshot;
  const ahead = lessons.find((l) => l.id === 'ahead')!;
  expect(ahead.complete(before, before, 'command')).toBe(false);
  sim.step(1 / 30, [{ type: 'setSpeed', speedMps: 3 }]);
  for (let i = 0; i < 300; i++) sim.step(1 / 30);
  expect(ahead.complete(sim.snapshot, before, 'command')).toBe(true);
  expect(lessons.find((l) => l.id === 'slow')!.complete(sim.snapshot, before, 'command')).toBe(
    false,
  );
});
