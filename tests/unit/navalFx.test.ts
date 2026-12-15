import { describe, expect, it } from 'vitest';
import {
  NAVAL_AUDIO,
  navalAbsorptionHz,
  navalArrivalDelayS,
  navalDistanceGain,
} from '../../src/audio/audioConfig.ts';
import {
  NAVAL_FX_CONFIG,
  NAVAL_FX_LAYERS,
  VISUAL_DESTRUCTION_TIERS,
  ballisticLandingS,
  createFoamPatchShape,
  explosionFoamAt,
  explosionPhaseWeights,
  flashEnvelope,
  navalLodScale,
  plumeFallS,
  resolveExplosionProfile,
  shockRingStrength,
  visualDestructionTierOf,
} from '../../src/rendering/naval/navalFxConfig.ts';
import {
  blastSmokeAtlas,
  bubbleAtlas,
  cloudAtlas,
  debrisAtlas,
  emberAtlas,
  flameAtlas,
  sprayAtlas,
} from '../../src/rendering/naval/navalTextures.ts';
import { getQualityProfile } from '../../src/rendering/quality.ts';

describe('naval VFX timeline', () => {
  it('scales particle budgets down with distance and quality, within bounds', () => {
    expect(navalLodScale(0)).toBe(1);
    expect(navalLodScale(NAVAL_FX_CONFIG.lodNearM)).toBe(1);
    expect(navalLodScale(NAVAL_FX_CONFIG.lodFarM * 5)).toBeCloseTo(NAVAL_FX_CONFIG.lodMinScale);
    let previous = 1;
    for (let d = 0; d <= 4000; d += 100) {
      const s = navalLodScale(d);
      expect(s).toBeLessThanOrEqual(previous);
      expect(s).toBeGreaterThanOrEqual(NAVAL_FX_CONFIG.lodMinScale);
      previous = s;
    }
    // Low quality hands detail over sooner and emits less.
    expect(navalLodScale(600, getQualityProfile('low').lodDistanceScale)).toBeLessThan(
      navalLodScale(600, getQualityProfile('high').lodDistanceScale),
    );
    expect(getQualityProfile('low').navalFxScale).toBeLessThan(
      getQualityProfile('high').navalFxScale,
    );
    // Optical magnification (e.g. 6x periscope) preserves angular detail at long range.
    expect(navalLodScale(1500, 1, NAVAL_FX_CONFIG, 6)).toBeGreaterThan(navalLodScale(1500, 1));
  });

  it('varies explosion layers by detonation depth, draught, cargo volatility and severity', () => {
    const high = resolveExplosionProfile({
      depthM: -2.0,
      draughtM: 6.5,
      scale: 1,
      severity: 1,
      oily: false,
    });
    const waterline = resolveExplosionProfile({
      depthM: 3.2,
      draughtM: 6.5,
      scale: 1,
      severity: 1,
      oily: false,
    });
    const underKeel = resolveExplosionProfile({
      depthM: 7.5,
      draughtM: 6.5,
      scale: 1,
      severity: 1,
      oily: false,
    });
    const oilySevere = resolveExplosionProfile({
      depthM: 3.2,
      draughtM: 6.5,
      scale: 1,
      severity: 1.5,
      oily: true,
    });
    const deep = resolveExplosionProfile({
      depthM: 25,
      draughtM: 6.5,
      scale: 1,
      severity: 1,
      oily: false,
      deep: true,
    });

    expect(high.aboveWaterline).toBe(true);
    expect(high.underwaterShockScale).toBe(0);
    expect(high.fireballScale).toBeGreaterThan(waterline.fireballScale);
    expect(high.fragmentScale).toBeGreaterThan(underKeel.fragmentScale);
    expect(underKeel.underKeel).toBe(true);
    expect(underKeel.plumeHeightScale).toBeGreaterThan(high.plumeHeightScale);
    expect(underKeel.underwaterShockScale).toBeGreaterThan(waterline.underwaterShockScale);
    expect(oilySevere.smokeScale).toBeGreaterThan(waterline.smokeScale);
    expect(oilySevere.fireballScale).toBeGreaterThan(waterline.fireballScale);
    expect(deep.bubbleScale).toBeGreaterThan(waterline.bubbleScale);
    expect(deep.plumeHeightScale).toBeLessThan(waterline.plumeHeightScale);
  });

  it('classifies vessels cleanly across the four visual destruction tiers', () => {
    expect(VISUAL_DESTRUCTION_TIERS).toEqual([
      'intact',
      'localized',
      'severe',
      'extensive',
      'catastrophic',
    ]);
    expect(visualDestructionTierOf({ damageState: 'intact', hullIntegrity: 1 })).toBe('intact');
    expect(
      visualDestructionTierOf({ damageState: 'damaged', hullIntegrity: 0.85, openBreaches: 1 }),
    ).toBe('localized');
    expect(
      visualDestructionTierOf({ damageState: 'damaged', hullIntegrity: 0.65, openBreaches: 2 }),
    ).toBe('severe');
    expect(visualDestructionTierOf({ damageState: 'heavilyDamaged', hullIntegrity: 0.35 })).toBe(
      'extensive',
    );
    expect(
      visualDestructionTierOf({
        damageState: 'heavilyDamaged',
        hullIntegrity: 0.3,
        brokenJoint: 2,
      }),
    ).toBe('catastrophic');
  });

  it('flashes briefly and decays without a hard cut', () => {
    expect(flashEnvelope(-0.1)).toBe(0);
    expect(flashEnvelope(0.03)).toBeGreaterThan(0.7);
    expect(flashEnvelope(0.3)).toBeLessThan(flashEnvelope(0.1));
    expect(flashEnvelope(NAVAL_FX_CONFIG.flashS * 3)).toBeLessThan(0.01);
    expect(flashEnvelope(NAVAL_FX_CONFIG.flashS * 3.1)).toBe(0);
  });

  it('lands thrown water back on the sea under gravity', () => {
    const g = 9.81;
    const t = ballisticLandingS(20, 2, g);
    expect(2 + 20 * t - 0.5 * g * t * t).toBeCloseTo(0, 6);
    expect(ballisticLandingS(0, 0, g)).toBe(0);
    expect(ballisticLandingS(-5, 0, g)).toBe(0);
    // A bigger blast throws water higher, so it takes longer to fall back.
    expect(plumeFallS(1.6)).toBeGreaterThan(plumeFallS(1));
  });

  it('spreads explosion foam, runs rings ahead of it and fades it out over time', () => {
    const shape = createFoamPatchShape();
    explosionFoamAt(0.2, 1, shape);
    const early = { ...shape };
    explosionFoamAt(4, 1, shape);
    expect(shape.radiusM).toBeGreaterThan(early.radiusM);
    expect(shape.ringM).toBeGreaterThan(early.ringM);
    expect(shape.rippleM).toBeGreaterThan(early.rippleM);
    expect(shape.intensity).toBeGreaterThan(0.5);
    explosionFoamAt(NAVAL_FX_CONFIG.foamLifeS * 0.8, 1, shape);
    expect(shape.intensity).toBeGreaterThan(0);
    expect(shape.intensity).toBeLessThan(0.15);
    expect(shape.rippleAmp).toBe(0);
    explosionFoamAt(NAVAL_FX_CONFIG.foamLifeS + 1, 1, shape);
    expect(shape.intensity).toBe(0);
    expect(shockRingStrength(0)).toBe(1);
    expect(shockRingStrength(NAVAL_FX_CONFIG.shockRingLifeS)).toBe(0);
    // Temporary ocean surface heave spikes early and settles smoothly back to 0.
    explosionFoamAt(0.18, 1, shape);
    const peakDisplace = shape.displaceM;
    expect(peakDisplace).toBeGreaterThan(1);
    explosionFoamAt(NAVAL_FX_CONFIG.rippleLifeS + 1, 1, shape);
    expect(shape.displaceM).toBe(0);
  });

  it('sequences five overlapping impact phases with water plume dominating before residual smoke', () => {
    expect(NAVAL_FX_LAYERS).toContain('plume');
    expect(NAVAL_FX_LAYERS).toContain('ocean');
    const p1 = explosionPhaseWeights(0.05, 1);
    const p2 = explosionPhaseWeights(0.45, 1);
    const p3 = explosionPhaseWeights(plumeFallS(1) * 0.72, 1);
    const p5 = explosionPhaseWeights(5.5, 1);
    // Phase 1: flash peaks immediately while residual smoke has not vented yet.
    expect(p1.flash).toBeGreaterThan(0.5);
    expect(p1.residualSmoke).toBe(0);
    // Phase 2: plume expansion surges upward as the initial flash fades.
    expect(p2.plumeRise).toBeGreaterThan(0.5);
    expect(p2.flash).toBeLessThan(p1.flash);
    // Phase 3: gravity collapse & falling curtains dominate once the column crests.
    expect(p3.plumeCollapse).toBeGreaterThan(0.5);
    expect(p3.surfaceTurbulence).toBeGreaterThan(0.3);
    // Phase 5: residual smoke persists after flash and plume rise have finished.
    expect(p5.residualSmoke).toBeGreaterThan(0.2);
    expect(p5.flash).toBe(0);
  });
});

describe('naval particle textures', () => {
  it('are deterministic, square 2x2 atlases with soft, transparent borders', () => {
    for (const make of [
      cloudAtlas,
      blastSmokeAtlas,
      sprayAtlas,
      flameAtlas,
      emberAtlas,
      bubbleAtlas,
      debrisAtlas,
    ]) {
      const a = make();
      expect(a.width).toBe(a.height);
      expect(a.data.length).toBe(a.width * a.height * 4);
      expect(make().data).toEqual(a.data);
      const cell = a.width / 2;
      let opaque = 0;
      for (let i = 3; i < a.data.length; i += 4) if ((a.data[i] ?? 0) > 128) opaque++;
      expect(opaque).toBeGreaterThan(0);
      // Corner texels of every cell are clear, so atlas neighbours never bleed.
      for (const [cx, cy] of [
        [0, 0],
        [cell, 0],
        [0, cell],
        [cell, cell],
      ] as const) {
        expect(a.data[(cy * a.width + cx) * 4 + 3]).toBeLessThan(20);
      }
    }
  });
});

describe('naval spatial audio helpers', () => {
  it('attenuates with distance, loses highs and arrives at the speed of sound', () => {
    const ref = NAVAL_AUDIO.cues.explosion.refDistanceM;
    expect(navalDistanceGain(0, ref)).toBe(1);
    expect(navalDistanceGain(ref * 4, ref)).toBeCloseTo(0.25, 5);
    expect(navalAbsorptionHz(0)).toBe(NAVAL_AUDIO.maxCutoffHz);
    expect(navalAbsorptionHz(3000)).toBeLessThan(navalAbsorptionHz(300));
    expect(navalAbsorptionHz(1e6)).toBe(NAVAL_AUDIO.minCutoffHz);
    expect(navalArrivalDelayS(343, 0)).toBeCloseTo(1, 5);
    // Sound travels ~4x faster through sea water.
    expect(navalArrivalDelayS(1480, 1)).toBeCloseTo(1, 5);
    expect(navalArrivalDelayS(-10, 0)).toBe(0);
  });
});
