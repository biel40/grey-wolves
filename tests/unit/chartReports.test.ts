// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { ContactReport } from '../../src/gameplay/missionRun.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { SimulationSnapshot } from '../../src/simulation/types.ts';
import { ChartStation, estimatedPosition, TrackRecorder } from '../../src/ui/chartStation.ts';
import { CommsLog } from '../../src/ui/commsLog.ts';
import { UiPreferenceStore } from '../../src/ui/uiPreferences.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { createAirspace, createFlight } from '../../src/simulation/aviation.ts';
import { PATROL_AIR } from '../../src/simulation/aviationConfig.ts';

const report: ContactReport = {
  name: 'HX 114',
  positionM: { x: 1500, z: -500 },
  courseDeg: 0,
  speedMps: 3.6,
  timeS: 0,
};

afterEach(() => {
  document.body.innerHTML = '';
});

function chart(reports: ContactReport[]) {
  const ac = new AbortController();
  const ctx = {
    config: DEFAULT_SUBMARINE_CONFIG,
    signal: ac.signal,
    trigger: () => {},
    log: new CommsLog(new UiPreferenceStore(null), ac.signal),
    scenarioTitle: '',
    scenarioSummary: '',
    initialBow: 0,
    initialStern: 0,
    controls: [],
    onClose: () => {},
  };
  const station = new ChartStation(ctx, new TrackRecorder(), () => {}, reports);
  document.body.append(station.element);
  const svg = station.element.querySelector<SVGSVGElement>('svg.chart-svg')!;
  const size = (w: number, h: number) => {
    Object.defineProperty(svg, 'clientWidth', { value: w, configurable: true });
    Object.defineProperty(svg, 'clientHeight', { value: h, configurable: true });
  };
  return { station, svg, size };
}

function snapshot(timeS: number, x: number, z: number): SimulationSnapshot {
  const s = new Simulation(TRAINING_SCENARIO.initialSubmarine).snapshot;
  return { ...s, timeS, submarine: { ...s.submarine, positionM: { x, z } } };
}

describe('chart contact reports', () => {
  it('only plots observed aircraft fixes and removes expired tracks', () => {
    const { station, svg, size } = chart([]);
    size(600, 400);
    const p = createFlight(1, 'hudson', { x: 0, z: 1000 }, 0, { x: 0, z: 0 });
    const aviation = { ...createAirspace(PATROL_AIR, 96), flights: [p] };
    station.update({ ...snapshot(1, 0, 0), aviation });
    expect(svg.querySelector('.air-contact')).toBeNull();
    station.update({
      ...snapshot(2, 0, 0),
      aviation: {
        ...aviation,
        contacts: [
          {
            id: 1,
            model: p.model,
            headingDeg: 30,
            positionM: { x: 200, z: 350 },
            errorM: 50,
            timeS: 2,
          },
        ],
      },
    });
    expect(svg.querySelector('.air-contact')?.textContent).toContain('Hudson');
    station.update({ ...snapshot(25, 0, 0), aviation });
    expect(svg.querySelector('.air-contact')).toBeNull();
  });
  it('dead-reckons a report along its course at its speed, never backwards', () => {
    expect(estimatedPosition(report, 1000)).toEqual({ x: 1500, z: 3100 });
    const east = estimatedPosition({ ...report, courseDeg: 90 }, 100);
    expect(east.x).toBeCloseTo(1860);
    expect(east.z).toBeCloseTo(-500);
    expect(estimatedPosition(report, -10)).toEqual(report.positionM);
  });

  it('pencils the fix and the estimate, and fits them only once the panel has its real size', () => {
    const { station, svg, size } = chart([report]);
    size(12, 8); // collapsed while the panel opens
    station.update(snapshot(600, -9000, 6000));
    expect(svg.querySelectorAll('.contact-report')).toHaveLength(1);
    expect(svg.querySelector('.contact-report text')?.textContent).toBe(
      'HX 114 · 000° · 7.0 kn · 00:00:00',
    );
    expect(svg.querySelector('.contact-estimate text')?.textContent).toMatch(
      /^Estimated position · 1\d\d°/,
    );
    expect(station.element.textContent).toContain('BdU radio reports');

    size(800, 600);
    station.update(snapshot(600, -9000, 6000));
    const boat = svg.querySelector('.own-boat')!.getAttribute('transform')!;
    const [bx, by] = boat.match(/-?[\d.]+/g)!.map(Number);
    const circle = svg.querySelector('.contact-estimate circle')!;
    const px = Math.hypot(
      Number(circle.getAttribute('cx')) - bx!,
      Number(circle.getAttribute('cy')) - by!,
    );
    expect(px).toBeCloseTo(0.36 * 600, 0);
  });
});
