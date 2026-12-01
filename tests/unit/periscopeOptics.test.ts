// @vitest-environment happy-dom
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computePeriscopeAperture,
  DEFAULT_PERISCOPE_CONFIG,
  PeriscopeConfigStore,
  resolvePeriscopeOpticalQuality,
} from '../../src/core/periscopeConfig.ts';
import { PeriscopeOpticsPass } from '../../src/rendering/periscopeOpticsPass.ts';
import {
  formatBearingTapeLabel,
  formatMagnificationEtching,
  normalizeBearingDeg,
  PeriscopeOpticsView,
} from '../../src/ui/periscopeOptics.ts';

describe('shared periscope configuration and layout', () => {
  it('computes centered, aspect-safe circular aperture across desktop, ultrawide, portrait and command strip inset', () => {
    const desktop = computePeriscopeAperture(1920, 1080);
    const ultrawide = computePeriscopeAperture(2560, 1080);
    const portrait = computePeriscopeAperture(390, 844);
    const withStrip = computePeriscopeAperture(1280, 720, DEFAULT_PERISCOPE_CONFIG, 160);

    expect(desktop.centerX).toBe(960);
    expect(desktop.centerY).toBe(540);
    expect(desktop.radiusPx).toBeCloseTo(
      1080 * DEFAULT_PERISCOPE_CONFIG.aperture.diameterFraction * 0.5,
      2,
    );
    // Ultrawide has same height, so identical circular radius centered horizontally.
    expect(ultrawide.radiusPx).toBeCloseTo(desktop.radiusPx, 2);
    expect(ultrawide.centerX).toBe(1280);
    // Portrait limits radius by viewport width.
    expect(portrait.radiusPx * 2).toBeLessThan(390);
    // Bottom command strip inset centers the circle in the unobstructed upper region.
    expect(withStrip.centerY).toBe((720 - 160) * 0.5);
    expect(withStrip.centerNormYGl).toBeCloseTo(1 - withStrip.centerY / 720, 6);
    expect(withStrip.radiusPx * 2).toBeLessThan(720 - 160);
  });

  it('scales GPU post-process and CSS fallback cleanly across graphics quality levels', () => {
    const low = resolvePeriscopeOpticalQuality('low');
    const med = resolvePeriscopeOpticalQuality('medium');
    const high = resolvePeriscopeOpticalQuality('high');

    expect(low.usePostProcess).toBe(false);
    expect(low.barrelDistortion).toBe(0);
    expect(low.cssVignetteStrength).toBeCloseTo(
      DEFAULT_PERISCOPE_CONFIG.optics.vignetteStrength,
      6,
    );

    expect(med.usePostProcess).toBe(true);
    expect(med.barrelDistortion).toBeGreaterThan(0);
    expect(med.edgeSoftness).toBe(0);
    expect(med.chromaticFringe).toBe(0);
    expect(med.cssVignetteStrength).toBeLessThan(low.cssVignetteStrength);

    expect(high.usePostProcess).toBe(true);
    expect(high.edgeSoftness).toBeGreaterThan(0);
    expect(high.chromaticFringe).toBeGreaterThan(0);
    expect(high.chromaticFringe).toBeLessThan(0.003); // restrained, never gamer-RGB
  });

  it('propagates shared config updates reactively to both cinematic and gameplay views', () => {
    const store = new PeriscopeConfigStore();
    const cinematic = new PeriscopeOpticsView({ context: 'cinematic', configStore: store });
    const gameplay = new PeriscopeOpticsView({ context: 'gameplay', configStore: store });
    document.body.append(cinematic.element, gameplay.element);

    expect(cinematic.element.style.getPropertyValue('--po-reticle-opacity')).toBe(
      String(DEFAULT_PERISCOPE_CONFIG.reticle.opacity),
    );
    expect(gameplay.element.style.getPropertyValue('--po-reticle-opacity')).toBe(
      String(DEFAULT_PERISCOPE_CONFIG.reticle.opacity),
    );

    store.update({
      aperture: { diameterFraction: 0.82 },
      reticle: { opacity: 0.72, hairlineWidthPx: 1.1 },
    });

    expect(cinematic.element.style.getPropertyValue('--po-reticle-opacity')).toBe('0.72');
    expect(gameplay.element.style.getPropertyValue('--po-reticle-opacity')).toBe('0.72');
    expect(cinematic.element.style.getPropertyValue('--po-hairline-w')).toBe('1.1px');
    expect(gameplay.element.style.getPropertyValue('--po-hairline-w')).toBe('1.1px');
    expect(cinematic.layout.radiusPx).toBeCloseTo(gameplay.layout.radiusPx, 4);

    cinematic.dispose();
    gameplay.dispose();
  });
});

describe('PeriscopeOpticsView SVG reticle and state transitions', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders UBOAT-inspired Zeiss Strichplatte markings without duplicate IDs or metallic bezel', () => {
    const a = new PeriscopeOpticsView({ context: 'cinematic' });
    const b = new PeriscopeOpticsView({ context: 'gameplay' });
    document.body.append(a.element, b.element);

    // Unique SVG clipPath / mask IDs so instances never collide.
    const clipA = a.reticleElement.querySelector('clipPath')?.id;
    const clipB = b.reticleElement.querySelector('clipPath')?.id;
    expect(clipA).toBeTruthy();
    expect(clipB).toBeTruthy();
    expect(clipA).not.toBe(clipB);

    // Core UBOAT-inspired optical elements: hairlines, heavy lower plumb stub, upper bearing tape,
    // left stadimeter labels (100, 50, 50), lower 5° angular scale, and right magnification legend.
    expect(b.reticleElement.querySelectorAll('.po-hair')).toHaveLength(2);
    expect(b.reticleElement.querySelectorAll('.po-stub')).toHaveLength(1);
    expect(b.reticleElement.querySelector('.po-bearing-tape')).not.toBeNull();

    const stadiaTexts = [...b.reticleElement.querySelectorAll('.po-stadia-label')].map(
      (el) => el.textContent,
    );
    expect(stadiaTexts).toEqual(['100', '50', '50']);

    const lowerTexts = [...b.reticleElement.querySelectorAll('.po-lower-label')].map(
      (el) => el.textContent,
    );
    expect(lowerTexts).toEqual(['5°', '5°']);

    const magTexts = [...b.reticleElement.querySelectorAll('.po-mag-step')].map(
      (el) => el.textContent,
    );
    expect(magTexts).toEqual(['×1.5', '×6']);

    // No decorative sniper-scope bezel or center dot.
    expect(b.element.querySelector('.title-reticle-bezel')).toBeNull();
    expect(b.element.querySelector('.title-reticle-bar')).toBeNull();

    a.dispose();
    b.dispose();
  });

  it('updates internal bearing tape, pitch angle, active magnification, iris and shutter cleanly', () => {
    const view = new PeriscopeOpticsView({ context: 'gameplay' });
    document.body.append(view.element);

    view.update({
      bearingDeg: 45,
      pitchDeg: -2.4,
      magnification: 6,
      iris: 'open',
      shutter: 'partial',
    });

    const tape = view.reticleElement.querySelector('.po-bearing-tape')!;
    const transform45 = tape.getAttribute('transform') ?? '';
    expect(transform45).toContain('translate(-');

    view.update({ bearingDeg: 180 });
    const transform180 = tape.getAttribute('transform') ?? '';
    expect(transform180).not.toBe(transform45);

    const elev = view.reticleElement.querySelector('.po-micro-label')!;
    expect(elev.textContent).toBe('/-2.4°');

    const activeMags = [...view.reticleElement.querySelectorAll('.po-mag-step.is-active')].map(
      (el) => el.textContent,
    );
    expect(activeMags).toEqual(['×6']);
    expect(view.element.dataset['shutter']).toBe('partial');

    view.update({ iris: 'closing', shutter: 'closed' });
    expect(view.irisState).toBe('closing');
    expect(view.shutterState).toBe('closed');
    expect(view.element.dataset['iris']).toBe('closing');
    expect(view.element.dataset['shutter']).toBe('closed');

    view.dispose();
    expect(document.body.contains(view.element)).toBe(false);
  });

  it('normalizes bearings and formats optical markings deterministically', () => {
    expect(normalizeBearingDeg(-10)).toBe(350);
    expect(normalizeBearingDeg(370)).toBe(10);
    expect(formatBearingTapeLabel(360)).toBe('0');
    expect(formatBearingTapeLabel(-20)).toBe('340');
    expect(formatMagnificationEtching(1.5)).toBe('×1.5');
    expect(formatMagnificationEtching(6)).toBe('×6');
  });
});

describe('PeriscopeOpticsPass lifecycle (NullEngine)', () => {
  let engine: NullEngine | null = null;

  afterEach(() => {
    engine?.dispose();
    engine = null;
  });

  it('toggles active state, tracks quality/config changes and disposes cleanly in headless mode', () => {
    engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera('testPeriscopeCam', Vector3.Zero(), scene);
    const store = new PeriscopeConfigStore();
    const pass = new PeriscopeOpticsPass(camera, { quality: 'high', configStore: store });

    expect(pass.active).toBe(false);
    expect(pass.attached).toBe(false);

    pass.setActive(true);
    expect(pass.active).toBe(true);
    // Headless NullEngine has no rendering canvas, so GPU PostProcess is skipped cleanly.
    expect(pass.attached).toBe(false);

    store.update({ optics: { barrelDistortion: 0.08 } });
    expect(pass.config.optics.barrelDistortion).toBe(0.08);

    pass.setQuality('low');
    expect(pass.quality).toBe('low');

    pass.setActive(false);
    expect(pass.active).toBe(false);

    pass.dispose();
    scene.dispose();
  });
});
