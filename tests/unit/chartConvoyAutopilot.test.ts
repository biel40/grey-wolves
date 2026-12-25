// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../../src/simulation/config.ts';
import { engageConvoyAutopilot } from '../../src/simulation/convoyAutopilot.ts';
import type { ConvoyContactRecord } from '../../src/simulation/convoyContacts.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import type { Command, SimulationSnapshot } from '../../src/simulation/types.ts';
import { ChartStation, formatNauticalMiles, TrackRecorder } from '../../src/ui/chartStation.ts';
import { CommsLog } from '../../src/ui/commsLog.ts';
import { UiPreferenceStore } from '../../src/ui/uiPreferences.ts';

afterEach(() => {
  document.body.innerHTML = '';
});

function createChart() {
  const ac = new AbortController();
  const issued: Command[] = [];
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
  const station = new ChartStation(ctx, new TrackRecorder(), (cmd) => issued.push(cmd));
  document.body.append(station.element);
  const svg = station.element.querySelector<SVGSVGElement>('svg.chart-svg')!;
  Object.defineProperty(svg, 'clientWidth', { value: 900, configurable: true });
  Object.defineProperty(svg, 'clientHeight', { value: 640, configurable: true });
  return { station, svg, issued, dispose: () => ac.abort() };
}

function makeSnapshot(
  contacts: readonly ConvoyContactRecord[],
  activeAutopilotContact?: ConvoyContactRecord,
): SimulationSnapshot {
  const base = new Simulation(TRAINING_SCENARIO.initialSubmarine).snapshot;
  const subPos = { x: 0, z: 0 };
  const auto = activeAutopilotContact
    ? engageConvoyAutopilot(
        activeAutopilotContact,
        subPos,
        6,
        120,
        DEFAULT_SUBMARINE_CONFIG.convoyAutopilot,
      )
    : base.submarine.convoyAutopilot;
  return {
    ...base,
    timeS: 120,
    convoyContacts: contacts,
    submarine: {
      ...base.submarine,
      positionM: subPos,
      speedMps: 6,
      ...(auto ? { convoyAutopilot: auto } : {}),
    },
  };
}

const visualConvoy: ConvoyContactRecord = {
  id: 'hx-14',
  name: 'HX 14',
  status: 'detected',
  source: 'visual',
  lastKnownPositionM: { x: 2400, z: 1200 },
  estimatedCourseDeg: 45,
  estimatedSpeedMps: 4.0,
  lastDetectedTimeS: 120,
  estimatedPositionM: { x: 2400, z: 1200 },
  uncertaintyRadiusM: 180,
  sightedVesselCount: 3,
  escortsSighted: true,
  nearestSightedShipDistanceM: 2200,
  intelVersion: 1,
};

const radioConvoy: ConvoyContactRecord = {
  id: 'hx-114',
  name: 'HX 114',
  status: 'radio',
  source: 'radio',
  lastKnownPositionM: { x: 3000, z: -1000 },
  estimatedCourseDeg: 0,
  estimatedSpeedMps: 3.6,
  lastDetectedTimeS: 0,
  estimatedPositionM: { x: 3000, z: -568 },
  uncertaintyRadiusM: 740,
  sightedVesselCount: null,
  escortsSighted: null,
  nearestSightedShipDistanceM: null,
  intelVersion: 1,
};

const lostConvoy: ConvoyContactRecord = {
  ...visualConvoy,
  id: 'sc-7',
  name: 'SC 7',
  status: 'lost',
  lastDetectedTimeS: 20,
  estimatedPositionM: { x: 2800, z: 1600 },
  uncertaintyRadiusM: 450,
  nearestSightedShipDistanceM: null,
};

describe('chart convoy selection, context menu and autopilot visualization', () => {
  it('selects a detected convoy via click or touch tap, opens contextual menu, and issues engage/cancel commands', () => {
    const { station, svg, issued, dispose } = createChart();
    station.update(makeSnapshot([visualConvoy]));

    const marker = svg.querySelector<SVGGElement>('.convoy-contact[data-contact-id="hx-14"]');
    expect(marker).not.toBeNull();
    expect(marker?.dataset['status']).toBe('detected');

    // Click/tap opens contextual menu with Contact Info and Navigate options (Cancel hidden when inactive).
    marker!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const menu = station.element.querySelector<HTMLElement>('.chart-contact-menu')!;
    expect(menu.hidden).toBe(false);
    expect(menu.textContent).toContain('HX 14');

    const infoBtn = menu.querySelector<HTMLButtonElement>('[data-action="info"]')!;
    const navBtn = menu.querySelector<HTMLButtonElement>('[data-action="navigate"]')!;
    const cancelBtn = menu.querySelector<HTMLButtonElement>('[data-action="cancel"]')!;
    expect(cancelBtn.hidden).toBe(true);

    // Expanding contact info displays discovered visual intelligence (vessel count, escorts, nm range).
    infoBtn.click();
    const infoBox = menu.querySelector<HTMLElement>('.chart-contact-info')!;
    expect(infoBox.hidden).toBe(false);
    expect(infoBox.textContent).toContain('3');
    expect(infoBox.textContent).toContain('Detected');
    expect(infoBox.textContent).toContain('nm');

    // Clicking Navigate issues engageConvoyAutopilot.
    navBtn.click();
    expect(issued).toContainEqual({ type: 'engageConvoyAutopilot', contactId: 'hx-14' });

    // Once autopilot is active, dashed route, destination reticle, autopilot bar and cancel option appear.
    station.update(makeSnapshot([visualConvoy], visualConvoy));
    expect(svg.querySelector('.convoy-route-line')).not.toBeNull();
    expect(svg.querySelector('.convoy-destination')).not.toBeNull();
    const apBar = station.element.querySelector<HTMLElement>('.chart-autopilot-bar')!;
    expect(apBar.hidden).toBe(false);
    expect(apBar.textContent).toContain('HX 14');
    expect(apBar.textContent).toContain('nm');
    expect(apBar.textContent).toContain('ETA');

    // Re-opening menu while autopilot is active reveals Cancel option.
    const markerAfter = svg.querySelector<SVGGElement>('.convoy-contact[data-contact-id="hx-14"]')!;
    markerAfter.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(cancelBtn.hidden).toBe(false);
    cancelBtn.click();
    expect(issued).toContainEqual({ type: 'cancelConvoyAutopilot' });
    dispose();
  });

  it('never leaks hidden ship count or escort details for radio-only contacts, and renders lost contact uncertainty', () => {
    const { station, svg, dispose } = createChart();
    station.update(makeSnapshot([radioConvoy, lostConvoy]));

    // Both radio and lost contacts draw uncertainty rings and differentiated status attributes.
    const rings = svg.querySelectorAll('.convoy-uncertainty');
    expect(rings).toHaveLength(2);
    const lostMarker = svg.querySelector<SVGGElement>('.convoy-contact[data-contact-id="sc-7"]')!;
    expect(lostMarker.dataset['status']).toBe('lost');
    expect(lostMarker.textContent).toContain('est.');

    // Selecting the radio-only contact must keep vessels & escorts rows hidden.
    const radioMarker = svg.querySelector<SVGGElement>(
      '.convoy-contact[data-contact-id="hx-114"]',
    )!;
    radioMarker.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const menu = station.element.querySelector<HTMLElement>('.chart-contact-menu')!;
    menu.querySelector<HTMLButtonElement>('[data-action="info"]')!.click();
    const visibleDts = [...menu.querySelectorAll<HTMLElement>('.chart-contact-info dt')].filter(
      (el) => !el.hidden,
    );
    const dtTexts = visibleDts.map((el) => el.textContent);
    expect(dtTexts).not.toContain('Vessels sighted');
    expect(dtTexts).not.toContain('Escorts');
    expect(dtTexts).toContain('Uncertainty');
    dispose();
  });

  it('supports touch tap and keyboard activation without triggering on pan drags', () => {
    const { station, svg, dispose } = createChart();
    station.update(makeSnapshot([visualConvoy]));
    const marker = svg.querySelector<SVGGElement>('.convoy-contact[data-contact-id="hx-14"]')!;
    const menu = station.element.querySelector<HTMLElement>('.chart-contact-menu')!;

    // Dragging > 10 px from a convoy pans instead of opening the menu.
    marker.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'touch',
        clientX: 100,
        clientY: 100,
      }),
    );
    svg.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'touch',
        clientX: 140,
        clientY: 100,
      }),
    );
    svg.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'touch',
        clientX: 140,
        clientY: 100,
      }),
    );
    expect(menu.hidden).toBe(true);

    // Quick touch tap (<= 10 px movement) opens the menu.
    const marker2 = svg.querySelector<SVGGElement>('.convoy-contact[data-contact-id="hx-14"]')!;
    marker2.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 2,
        pointerType: 'touch',
        clientX: 200,
        clientY: 200,
      }),
    );
    svg.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 2,
        pointerType: 'touch',
        clientX: 203,
        clientY: 202,
      }),
    );
    expect(menu.hidden).toBe(false);

    // Pressing Escape inside the menu closes it cleanly.
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.hidden).toBe(true);

    // Pressing Enter on the focused convoy marker opens the menu.
    const marker3 = svg.querySelector<SVGGElement>('.convoy-contact[data-contact-id="hx-14"]')!;
    marker3.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(menu.hidden).toBe(false);
    dispose();
  });

  it('formats autopilot distances consistently in nautical miles', () => {
    expect(formatNauticalMiles(1852)).toBe('1.00 nm');
    expect(formatNauticalMiles(926)).toBe('0.50 nm');
    expect(formatNauticalMiles(22224)).toBe('12.0 nm');
  });

  it('displays a discrete in-chart notice when autopilot arrives while viewing the chart', () => {
    vi.useFakeTimers();
    const { station, dispose } = createChart();
    station.update(makeSnapshot([visualConvoy], visualConvoy));
    const arrivedSnap = makeSnapshot([visualConvoy]);
    const arrivedSub = {
      ...arrivedSnap.submarine,
      convoyAutopilot: {
        ...engageConvoyAutopilot(
          visualConvoy,
          { x: 0, z: 0 },
          6,
          120,
          DEFAULT_SUBMARINE_CONFIG.convoyAutopilot,
        ),
        status: 'arrived' as const,
        orderedHeadingDeg: null,
        remainingDistanceM: 0,
        etaS: null,
      },
    };
    station.update({ ...arrivedSnap, submarine: arrivedSub });
    const notice = station.element.querySelector<HTMLElement>('.chart-notice')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain('HX 14');
    vi.advanceTimersByTime(6000);
    expect(notice.hidden).toBe(true);
    dispose();
    vi.useRealTimers();
  });
});
