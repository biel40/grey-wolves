// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_KEY_BINDINGS } from '../../src/core/input/keyBindings.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { setLocale } from '../../src/i18n/index.ts';
import {
  DEFAULT_SUBMARINE_CONFIG as CONFIG,
  type SubmarineConfig,
} from '../../src/simulation/config.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { formatDepth, formatHeading, formatSpeed } from '../../src/ui/format.ts';
import {
  CompassInstrument,
  DEFAULT_DEPTH_GAUGE_ZONES,
  DEPTH_DEEP_MAX_M,
  DEPTH_PRECISION_MAX_M,
  DepthGaugeInstrument,
  DiveControlsBar,
  NeedleDamper,
  TelegraphInstrument,
  depthAngleForScaleDeg,
  depthOrderFromScaleAngle,
  resolveDivePresetState,
  rudderAngleToDialDeg,
  rudderDegFromDialAngle,
  speedKnotsFromAngle,
  speedometerAngleDeg,
} from '../../src/ui/instruments.ts';

function parseRotateDeg(transform: string): number {
  const match = /rotate\((-?\d+(?:\.\d+)?)deg\)/.exec(transform);
  return match ? Number(match[1]) : Number.NaN;
}

afterEach(() => {
  setLocale('en');
  document.body.innerHTML = '';
});

describe('NeedleDamper (critically-damped mechanical motion)', () => {
  it('converges monotonically without overshoot or elastic bounce', () => {
    const damper = new NeedleDamper(16, 0.02);
    expect(damper.step(0, 0)).toBe(0);
    let prev = 0;
    for (let i = 0; i < 60; i++) {
      const next = damper.step(90, 1 / 60);
      expect(next).toBeGreaterThanOrEqual(prev - 1e-9);
      expect(next).toBeLessThanOrEqual(90 + 1e-9);
      prev = next;
    }
    expect(prev).toBeCloseTo(90, 1);
  });

  it('handles 359° <-> 0° transitions along the shortest arc without full-circle jumps', () => {
    const damper = new NeedleDamper(18, 0.02);
    expect(damper.stepWrapped(355, 0)).toBe(355);
    const step1 = damper.stepWrapped(5, 1 / 60);
    // Moves clockwise past 360° toward 365°, never jumping backwards through 180°.
    expect(step1).toBeGreaterThan(355);
    expect(step1).toBeLessThanOrEqual(365);

    for (let i = 0; i < 60; i++) damper.stepWrapped(5, 1 / 60);
    expect(damper.value).toBeCloseTo(365, 1);

    // Now cross back counter-clockwise from 5° (365°) to 355° (355°)
    const stepBack = damper.stepWrapped(355, 1 / 60);
    expect(stepBack).toBeLessThan(365);
    expect(stepBack).toBeGreaterThanOrEqual(355);
  });
});

describe('TelegraphInstrument (MASCHINEN <-> FAHRTMESSER)', () => {
  it('signals discrete engine orders, reflects drive mode, and toggles cleanly to speedometer', () => {
    const controller = new AbortController();
    const onEngineOrder = vi.fn<(index: number) => void>();
    const onOrderSpeed = vi.fn<(speedMps: number) => void>();
    const gauge = new TelegraphInstrument(
      CONFIG,
      { onEngineOrder, onOrderSpeed },
      controller.signal,
    );
    document.body.append(gauge.element);

    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, CONFIG, []);
    sim.step(1 / 30, [{ type: 'setEngineOrder', order: 'aheadFull' }]);
    gauge.update(0, 145, sim.snapshot.submarine, formatSpeed, 0);

    // Active sector matches aheadFull (index 8), readout shows actual 0.0 kn & ORD 14.5 kn
    const active = gauge.element.querySelector('.sector.is-active') as SVGPathElement | null;
    expect(active?.dataset['index']).toBe('8');
    expect(gauge.element.querySelector('[data-hud="value"]')?.textContent).toBe('0.0 kn');
    expect(gauge.element.querySelector<HTMLElement>('[data-hud="order"]')?.hidden).toBe(false);

    // Clicking a sector emits the exact engine order
    const stopSector = gauge.element.querySelector<SVGPathElement>('.sector[data-index="4"]')!;
    stopSector.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onEngineOrder).toHaveBeenCalledWith(4);

    // Toggle to analog speedometer mode
    expect(gauge.mode).toBe('telegraph');
    gauge.element.querySelector<HTMLButtonElement>('[data-hud="mode-toggle"]')!.click();
    expect(gauge.mode).toBe('speedometer');
    expect(gauge.element.dataset['mode']).toBe('speedometer');

    // Speedometer scale maps knots accurately
    expect(speedometerAngleDeg(-4)).toBe(-135);
    expect(speedometerAngleDeg(20)).toBe(135);
    expect(speedKnotsFromAngle(speedometerAngleDeg(8), CONFIG, 'diesel')).toBe(8);
    expect(speedKnotsFromAngle(speedometerAngleDeg(16), CONFIG, 'electric')).toBeLessThanOrEqual(
      Math.floor(CONFIG.maxSpeedSubmergedMps / (1852 / 3600)),
    );

    controller.abort();
  });
});

describe('CompassInstrument (KURS <-> RUDER)', () => {
  it('wraps heading cleanly over 0°/360° and toggles to interactive rudder mode respecting limits', () => {
    const controller = new AbortController();
    const onOrderHeading = vi.fn<(headingDeg: number) => void>();
    const onOrderRudder = vi.fn<(rudderDeg: number) => void>();
    const gauge = new CompassInstrument(
      { onOrderHeading, onOrderRudder },
      controller.signal,
      CONFIG.steering.maxRudderDeg,
    );
    document.body.append(gauge.element);

    // Heading crossing 359° -> 2°
    gauge.update(358, 2, formatHeading, 358, 2, 0);
    const needle = gauge.element.querySelector<SVGGElement>('.face-primary .needle')!;
    expect(parseRotateDeg(needle.style.transform)).toBeCloseTo(358, 1);
    gauge.update(2, 2, formatHeading, 2, 2, 1 / 60);
    const afterStep = parseRotateDeg(needle.style.transform);
    expect(afterStep).toBeGreaterThan(358);
    expect(afterStep).toBeLessThanOrEqual(362);

    // Switch to rudder mode
    gauge.toggleMode();
    expect(gauge.mode).toBe('rudder');
    gauge.updateRudder(15, 20, CONFIG.steering.maxRudderDeg, 15, 20, 0);
    expect(gauge.element.querySelector('[data-hud="value"]')?.textContent).toBe('15° S');
    expect(gauge.element.querySelector<HTMLElement>('[data-hud="order"]')?.hidden).toBe(false);

    // Center amidships hit orders 0°
    gauge.element
      .querySelector<SVGGElement>('.rudder-center-hit')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onOrderRudder).toHaveBeenCalledWith(0);

    // Rudder angle helpers clamp strictly to maxRudderDeg
    expect(rudderAngleToDialDeg(35, 35)).toBe(105);
    expect(rudderAngleToDialDeg(-99, 35)).toBe(-105);
    expect(rudderDegFromDialAngle(0, 35)).toBe(0);
    expect(rudderDegFromDialAngle(120, 35)).toBe(35);
    expect(rudderDegFromDialAngle(240, 35)).toBe(-35);

    controller.abort();
  });
});

describe('DepthGaugeInstrument (Real German Tiefenmesser)', () => {
  it('supports 0–200 m deep and 0–25 m precision scales with real config pressure thresholds', () => {
    const controller = new AbortController();
    const customConfig: SubmarineConfig = {
      ...CONFIG,
      pressureHull: {
        ...CONFIG.pressureHull,
        warningDepthM: 140,
        dangerDepthM: 165,
        criticalDepthM: 180,
      },
    };
    const gauge = new DepthGaugeInstrument(
      customConfig,
      DEFAULT_DEPTH_GAUGE_ZONES,
      {
        onOrderDepth: vi.fn<(depthM: number) => void>(),
        onStep: vi.fn<(dir: 1 | -1) => void>(),
      },
      controller.signal,
    );
    document.body.append(gauge.element);

    // Deep face renders warning, danger and critical pressure arcs
    expect(gauge.scale).toBe('deep');
    expect(gauge.element.querySelector('.face-primary .zone-warn')).not.toBeNull();
    expect(gauge.element.querySelector('.face-primary .zone-danger')).not.toBeNull();
    expect(gauge.element.querySelector('.face-primary .zone-alert')).not.toBeNull();

    // Precision scale supports 1 m steps for periscope maneuvers
    expect(
      depthOrderFromScaleAngle(
        depthAngleForScaleDeg(14, DEPTH_PRECISION_MAX_M),
        'precision',
        CONFIG,
      ),
    ).toBe(14);
    expect(
      depthOrderFromScaleAngle(depthAngleForScaleDeg(53, DEPTH_DEEP_MAX_M), 'deep', CONFIG),
    ).toBe(55);

    // Out-of-range in precision mode pegs needle without altering real depth readout and offers quick-switch
    gauge.setScale('precision');
    gauge.update(42, 45, formatDepth, 42.3, 45, 0);
    expect(gauge.element.querySelector('[data-hud="value"]')?.textContent).toBe('42 m');
    const needle = gauge.element.querySelector<SVGGElement>('.depth-dynamic-layer .needle')!;
    expect(parseRotateDeg(needle.style.transform)).toBe(140);

    const oor = gauge.element.querySelector<HTMLButtonElement>('[data-hud="depth-oor"]')!;
    expect(oor.hidden).toBe(false);
    expect(oor.disabled).toBe(false);
    oor.click();
    expect(gauge.scale).toBe('deep');
    expect(oor.hidden).toBe(true);
    expect(parseRotateDeg(needle.style.transform)).toBeCloseTo(
      depthAngleForScaleDeg(42.3, DEPTH_DEEP_MAX_M),
      1,
    );

    // Exceeding 200 m on deep scale shows over-limit warning and preserves real depth text
    gauge.update(208, 210, formatDepth, 208.4, 210, 0);
    expect(gauge.element.querySelector('[data-hud="value"]')?.textContent).toBe('208 m');
    expect(parseRotateDeg(needle.style.transform)).toBe(140);
    expect(oor.hidden).toBe(false);
    expect(oor.disabled).toBe(true);

    controller.abort();
  });
});

describe('DiveControlsBar (physical naval console push-buttons)', () => {
  it('tracks active dive orders and disables controls when hull has imploded', () => {
    const controller = new AbortController();
    const onTrigger = vi.fn<(action: string) => void>();
    const bar = new DiveControlsBar({
      config: CONFIG,
      bindings: DEFAULT_KEY_BINDINGS,
      onTrigger,
      signal: controller.signal,
    });
    document.body.append(bar.element);

    const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine, CONFIG, []);
    bar.update(sim.snapshot);
    expect(
      bar.element.querySelector('[data-dive-order="surface"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Periscope depth order
    sim.step(1 / 30, [{ type: 'setDepth', depthM: 13 }]);
    bar.update(sim.snapshot);
    expect(
      bar.element.querySelector('[data-dive-order="periscope"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Emergency alarm dive
    sim.step(1 / 30, [{ type: 'setDepth', depthM: 30, emergency: true }]);
    bar.update(sim.snapshot);
    expect(
      bar.element.querySelector('[data-dive-order="crashDive"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Imploded state disables all dive push-buttons
    const implodedSnap = {
      ...sim.snapshot,
      submarine: {
        ...sim.snapshot.submarine,
        pressure: {
          ...sim.snapshot.submarine.pressure!,
          imploded: true,
        },
      },
    };
    expect(resolveDivePresetState(implodedSnap, CONFIG)).toEqual({ active: null, disabled: true });
    bar.update(implodedSnap);
    for (const btn of bar.element.querySelectorAll<HTMLButtonElement>('button')) {
      expect(btn.disabled).toBe(true);
    }

    controller.abort();
  });
});
