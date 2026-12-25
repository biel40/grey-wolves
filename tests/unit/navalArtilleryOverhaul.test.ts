// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest';
import assetsDoc from '../../docs/ASSETS.md?raw';
import { ArtilleryAudioController } from '../../src/audio/artilleryAudioController.ts';
import { resolveCrewCoherentListener } from '../../src/audio/listenerCoherence.ts';
import {
  ARTILLERY_AUDIO_BANKS,
  ARTILLERY_AUDIO_LAYER_IDS,
  ARTILLERY_CLASS_PROFILES,
  ARTILLERY_SYSTEM_LIMITS,
  artilleryAirAbsorptionHz,
  artilleryLayerDistanceMix,
  artilleryPropagationDelayS,
  computeArtilleryLodScale,
  computeArtilleryPerception,
  computeArtillerySalvoGain,
  pickNonRepeatingArtilleryVariant,
  resolveArtilleryClassProfile,
  resolveArtilleryRecoilM,
  type ArtilleryAudioBankConfig,
} from '../../src/core/navalArtilleryProfiles.ts';
import {
  muzzleCollarEnvelope,
  muzzleCoreEnvelope,
  muzzleLightEnvelope,
  muzzlePlumeEnvelope,
} from '../../src/rendering/naval/artilleryFxConfig.ts';

class FakeNode {
  readonly targets: unknown[] = [];
  connect = vi.fn<(target: unknown) => void>((target) => {
    this.targets.push(target);
  });
  disconnect = vi.fn<() => void>();
}

class FakeParam {
  value = 0;
  setValueAtTime = vi.fn<() => void>();
  setTargetAtTime = vi.fn<(value: number) => void>((value) => {
    this.value = value;
  });
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  readonly playbackRate = new FakeParam();
  readonly listeners = new EventTarget();
  start = vi.fn<(when?: number) => void>();
  stop = vi.fn<(when?: number) => void>();
  addEventListener(type: string, listener: () => void): void {
    this.listeners.addEventListener(type, listener);
  }
  removeEventListener(type: string, listener: () => void): void {
    this.listeners.removeEventListener(type, listener);
  }
}

class FakePanner extends FakeNode {
  panningModel = '';
  distanceModel = '';
  refDistance = 1;
  rolloffFactor = 1;
  maxDistance = 0;
  readonly positionX = new FakeParam();
  readonly positionY = new FakeParam();
  readonly positionZ = new FakeParam();
}

class FakeFilter extends FakeNode {
  type = '';
  readonly frequency = new FakeParam();
  readonly gain = new FakeParam();
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam();
}

class FakeCompressor extends FakeNode {
  readonly threshold = new FakeParam();
  readonly knee = new FakeParam();
  readonly ratio = new FakeParam();
  readonly attack = new FakeParam();
  readonly release = new FakeParam();
}

class FakeAudioContext {
  currentTime = 10;
  readonly destination = new FakeNode();
  readonly sources: FakeSource[] = [];
  readonly panners: FakePanner[] = [];
  readonly filters: FakeFilter[] = [];
  readonly gains: FakeGain[] = [];
  readonly compressors: FakeCompressor[] = [];
  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBiquadFilter(): FakeFilter {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createPanner(): FakePanner {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  createDynamicsCompressor(): FakeCompressor {
    const c = new FakeCompressor();
    this.compressors.push(c);
    return c;
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
}

describe('naval artillery configurable profiles & math', () => {
  it('resolves distinct configurable profiles for G-class, Tribal 4.7", Tribal 4" HA/LA and Type VIIC 8.8 cm', () => {
    const gClass = resolveArtilleryClassProfile('gClassDestroyer', 120);
    const tribal47 = resolveArtilleryClassProfile('tribalClassDestroyer', 120);
    const tribal40 = resolveArtilleryClassProfile('tribalClassDestroyer', 102);
    const uboat = resolveArtilleryClassProfile('uboatDeckGun', 88);

    expect(gClass.audioBank).toBe('destroyer-4.7in');
    expect(tribal47.audioBank).toBe('destroyer-tribal-4.7in');
    expect(tribal40.audioBank).toBe('destroyer-4in-hala');
    expect(uboat.audioBank).toBe('uboat-8.8cm');

    // Every flash duration stays inside the 80–150 ms realistic naval flash reference window.
    for (const p of [gClass, tribal47, tribal40, uboat]) {
      expect(p.flash.durationS).toBeGreaterThanOrEqual(0.08);
      expect(p.flash.durationS).toBeLessThanOrEqual(0.15);
      expect(p.light.intensityNight).toBeGreaterThan(p.light.intensityDay);
    }

    // Tribal 4.7" is heavier than Tribal 4" HA/LA and U-boat 8.8 cm.
    expect(tribal47.recoil.recoilM).toBeGreaterThan(tribal40.recoil.recoilM);
    expect(gClass.flash.lengthM).toBeGreaterThan(uboat.flash.lengthM);
  });

  it('evaluates the 4-stage hydro-pneumatic recoil curve (kick, hydraulic arrest, smooth run-out)', () => {
    const rec = ARTILLERY_CLASS_PROFILES.tribalClassDestroyer.recoil;
    expect(resolveArtilleryRecoilM(-0.1, rec)).toBe(0);
    expect(resolveArtilleryRecoilM(0, rec)).toBe(0);
    // Peak stroke right at end of rapid kick.
    expect(resolveArtilleryRecoilM(rec.recoilKickS, rec)).toBeCloseTo(rec.recoilM, 4);
    // Damping arrest holds close to peak before returning.
    const midDamp = resolveArtilleryRecoilM(rec.recoilKickS + rec.recoilDampS * 0.5, rec);
    expect(midDamp).toBeGreaterThan(rec.recoilM * 0.94);
    expect(midDamp).toBeLessThanOrEqual(rec.recoilM);
    // Progressive smooth return into battery.
    const midReturn = resolveArtilleryRecoilM(
      rec.recoilKickS + rec.recoilDampS + rec.recoilReturnS * 0.5,
      rec,
    );
    expect(midReturn).toBeGreaterThan(0);
    expect(midReturn).toBeLessThan(rec.recoilM * 0.55);
    // Completely settled after full cycle.
    expect(
      resolveArtilleryRecoilM(rec.recoilKickS + rec.recoilDampS + rec.recoilReturnS + 0.01, rec),
    ).toBe(0);
  });

  it('shapes flash core, plume, collar and light envelopes concisely within 80-150 ms', () => {
    const dur = 0.125;
    expect(muzzleCoreEnvelope(0, dur)).toBeCloseTo(1, 5);
    expect(muzzleCoreEnvelope(dur * 0.6, dur)).toBe(0);
    expect(muzzleCollarEnvelope(0, dur)).toBeCloseTo(1, 5);
    expect(muzzleCollarEnvelope(dur * 0.65, dur)).toBe(0);
    expect(muzzlePlumeEnvelope(dur * 0.15, dur)).toBeGreaterThan(0.7);
    expect(muzzlePlumeEnvelope(dur, dur)).toBe(0);
    expect(muzzleLightEnvelope(0, dur)).toBeCloseTo(1, 5);
    expect(muzzleLightEnvelope(dur * 1.25, dur)).toBe(0);
  });

  it('computes progressive air absorption, propagation delay, salvo headroom, non-repeating variants and LOD', () => {
    const atten = ARTILLERY_AUDIO_BANKS['destroyer-4.7in'].attenuation;
    expect(artilleryAirAbsorptionHz(1500, atten)).toBeLessThan(
      artilleryAirAbsorptionHz(200, atten),
    );
    expect(artilleryAirAbsorptionHz(20_000, atten)).toBe(atten.minCutoffHz);

    // Sound travels ~343 m/s in air (~1 s at 343 m) and faster underwater (~1480 m/s).
    expect(artilleryPropagationDelayS(343, 0, atten)).toBeCloseTo(1, 2);
    expect(artilleryPropagationDelayS(1480, 1, atten)).toBeCloseTo(1, 2);
    expect(artilleryPropagationDelayS(1000, 0, { ...atten, propagationDelayEnabled: false })).toBe(
      0,
    );

    // Salvo scaling monotonically attenuates concurrent shots to avoid clipping.
    expect(computeArtillerySalvoGain(4)).toBeLessThan(computeArtillerySalvoGain(0));
    expect(computeArtillerySalvoGain(7)).toBeLessThan(computeArtillerySalvoGain(3));

    // Non-repeating selector never repeats consecutive indices when count >= 2.
    for (let last = 0; last < 4; last++) {
      for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
        expect(pickNonRepeatingArtilleryVariant(4, last, r)).not.toBe(last);
      }
    }

    // Distant tail layer grows with range while mechanical layer fades out.
    const mech = ARTILLERY_AUDIO_BANKS['destroyer-4.7in'].layers.find(
      (l) => l.id === 'mechanical',
    )!;
    const tail = ARTILLERY_AUDIO_BANKS['destroyer-4.7in'].layers.find(
      (l) => l.id === 'distantTail',
    )!;
    expect(artilleryLayerDistanceMix(40, mech.distanceCurve)).toBeGreaterThan(
      artilleryLayerDistanceMix(350, mech.distanceCurve),
    );
    expect(artilleryLayerDistanceMix(1600, tail.distanceCurve)).toBeGreaterThan(
      artilleryLayerDistanceMix(150, tail.distanceCurve),
    );

    expect(computeArtilleryLodScale(1800, 1)).toBeLessThan(computeArtilleryLodScale(150, 1));
    expect(computeArtilleryLodScale(200, 0.4)).toBeLessThan(computeArtilleryLodScale(200, 1));
  });

  it('distinguishes surface, periscope, interior and submerged artillery perception with smooth transitions', () => {
    const surface = computeArtilleryPerception('aboveWater', false, 0);
    const periscopeAir = computeArtilleryPerception('interior', true, 0);
    const periscopeMid = computeArtilleryPerception('interior', true, 0.4);
    const submerged = computeArtilleryPerception('underwater', false, 1);
    const interiorSub = computeArtilleryPerception('interior', false, 1);

    expect(surface.regime).toBe('surface');
    expect(periscopeAir.regime).toBe('periscope');
    expect(submerged.regime).toBe('submerged');
    expect(interiorSub.regime).toBe('submerged');

    // Surface > Periscope (exposed) > Periscope (washing over) > Submerged cutoff.
    expect(surface.busCutoffHz).toBeGreaterThan(periscopeAir.busCutoffHz);
    expect(periscopeAir.busCutoffHz).toBeGreaterThan(periscopeMid.busCutoffHz);
    expect(periscopeMid.busCutoffHz).toBeGreaterThan(submerged.busCutoffHz);
    // Submerged emphasizes low-frequency pressure weight over highs.
    expect(submerged.underwaterLowShelfDb).toBeGreaterThan(surface.underwaterLowShelfDb);
  });
});

describe('artillery recordings', () => {
  const files = Object.keys(import.meta.glob('../../public/assets/audio/sfx/**/*.mp3')).map((p) =>
    p.replace('../../public/assets/audio/', ''),
  );
  const layers = Object.values(ARTILLERY_AUDIO_BANKS).flatMap((bank) => bank.layers);

  it('ships every registered clip and registers every shipped artillery clip', () => {
    const dedicated = new Set(layers.flatMap((l) => l.dedicatedVariants));
    for (const path of [...dedicated, ...layers.flatMap((l) => l.provisionalVariants)]) {
      expect(files).toContain(path);
    }
    expect([...dedicated].sort()).toEqual(
      files.filter((f) => f.startsWith('sfx/artillery/')).sort(),
    );
    for (const layer of layers) {
      expect(layer.dedicatedVariants.length).toBeGreaterThanOrEqual(3);
      for (const path of layer.dedicatedVariants) {
        expect(path.startsWith(layer.targetDirectory)).toBe(true);
      }
    }
  });

  it('records the origin of every artillery clip in the asset registry', () => {
    // Table cells name clips as `x-01`, `x-02` or as a range: `x-01` to `-04`.
    const listed = new Set<string>();
    for (const [, stem, from, to] of assetsDoc.matchAll(/`([a-z-]+)-(\d\d)`(?: to `-(\d\d)`)?/g)) {
      for (let n = Number(from); n <= Number(to ?? from); n++) listed.add(`${stem}-0${n}`);
    }
    for (const path of layers.flatMap((l) => l.dedicatedVariants)) {
      expect(listed).toContain(path.replace(/^.*\/|\.mp3$/g, ''));
    }
  });
});

describe('ArtilleryAudioController multi-layer spatial audio', () => {
  function registerAllProvisional(ctrl: ArtilleryAudioController): void {
    const seen = new Set<string>();
    for (const bank of Object.values(ARTILLERY_AUDIO_BANKS)) {
      for (const layer of bank.layers) {
        for (const p of layer.provisionalVariants) {
          if (seen.has(p)) continue;
          seen.add(p);
          ctrl.registerBuffer(p, { id: p } as unknown as AudioBuffer);
        }
      }
    }
  }

  it('combines all 5 layers at close range, applies propagation delay & distance LPF, and prefers dedicated recordings', () => {
    const ctx = new FakeAudioContext() as unknown as AudioContext;
    const raw = ctx as unknown as FakeAudioContext;
    const customBank: ArtilleryAudioBankConfig = {
      ...ARTILLERY_AUDIO_BANKS['destroyer-4.7in'],
      layers: ARTILLERY_AUDIO_BANKS['destroyer-4.7in'].layers.map((l) =>
        l.id === 'crack'
          ? { ...l, dedicatedVariants: ['sfx/artillery/crack/47in-crack-01.mp3'] }
          : l,
      ),
    };
    const ctrl = new ArtilleryAudioController({
      ...ARTILLERY_AUDIO_BANKS,
      'destroyer-4.7in': customBank,
    });
    registerAllProvisional(ctrl);
    const dedicatedBuf = { id: 'dedicated-crack' } as unknown as AudioBuffer;
    ctrl.registerBuffer('sfx/artillery/crack/47in-crack-01.mp3', dedicatedBuf);

    const voices = ctrl.playShot(
      ctx,
      raw.destination as unknown as AudioNode,
      171.5,
      6,
      0,
      { x: 0, y: 2, z: 0 },
      { shipClass: 'gClassDestroyer', caliberMm: 120 },
    );
    expect(voices).toBe(5);
    expect(raw.compressors.length).toBe(1);
    // Dedicated crack recording superseded provisional variants.
    expect(raw.sources[0]!.buffer).toBe(dedicatedBuf);
    // 171.5 m at 343 m/s -> ~0.5 s acoustic arrival delay.
    expect(raw.sources[0]!.start).toHaveBeenCalledWith(expect.closeTo(10.5, 1));

    const status = ctrl.getStatus('destroyer-4.7in');
    expect(status.map((s) => s.layer)).toEqual([...ARTILLERY_AUDIO_LAYER_IDS]);
    expect(status.find((s) => s.layer === 'crack')?.usingProvisional).toBe(false);
    expect(status.find((s) => s.layer === 'mainBlast')?.usingProvisional).toBe(true);

    ctrl.dispose();
    expect(ctrl.activeVoices).toBe(0);
    expect(ctrl.activeShots).toBe(0);
  });

  it('prioritizes closer destroyer shots when multi-destroyer salvos exceed voice budget and never clips', () => {
    const ctx = new FakeAudioContext() as unknown as AudioContext;
    const raw = ctx as unknown as FakeAudioContext;
    const ctrl = new ArtilleryAudioController();
    registerAllProvisional(ctrl);

    // Fill the concurrent shot budget with distant destroyers at 1400 m.
    for (let i = 0; i < ARTILLERY_SYSTEM_LIMITS.maxConcurrentShots + 2; i++) {
      ctrl.playShot(
        ctx,
        raw.destination as unknown as AudioNode,
        1400 + i * 25,
        6,
        i * 30,
        { x: 0, y: 2, z: 0 },
        { shipClass: 'tribalClassDestroyer', caliberMm: 120 },
      );
    }
    expect(ctrl.activeShots).toBeLessThanOrEqual(ARTILLERY_SYSTEM_LIMITS.maxConcurrentShots);
    expect(ctrl.activeVoices).toBeLessThanOrEqual(ARTILLERY_SYSTEM_LIMITS.maxTotalVoices);

    // A close destroyer firing at 160 m MUST win priority and evict a distant lower-priority shot.
    const sourcesBefore = raw.sources.length;
    const closeVoices = ctrl.playShot(
      ctx,
      raw.destination as unknown as AudioNode,
      160,
      6,
      0,
      { x: 0, y: 2, z: 0 },
      { shipClass: 'gClassDestroyer', caliberMm: 120 },
    );
    expect(closeVoices).toBe(5);
    expect(raw.sources.length).toBeGreaterThan(sourcesBefore);
    expect(ctrl.activeVoices).toBeLessThanOrEqual(ARTILLERY_SYSTEM_LIMITS.maxTotalVoices);

    // Deduplication prevents duplicate triggers from the exact same muzzle within dedupeWindowS.
    const dupVoices = ctrl.playShot(
      ctx,
      raw.destination as unknown as AudioNode,
      160.2,
      6,
      0.1,
      { x: 0, y: 2, z: 0 },
      { shipClass: 'gClassDestroyer', caliberMm: 120 },
    );
    expect(dupVoices).toBe(0);

    ctrl.stopAll();
    expect(ctrl.activeVoices).toBe(0);
    ctrl.dispose();
  });

  it('smoothly updates real-time underwater/surface filtering on the artillery sub-bus', () => {
    const ctx = new FakeAudioContext() as unknown as AudioContext;
    const raw = ctx as unknown as FakeAudioContext;
    const ctrl = new ArtilleryAudioController();
    ctrl.attach(ctx, raw.destination as unknown as AudioNode);

    const busLpf = raw.filters.find((f) => f.type === 'lowpass')!;
    const busShelf = raw.filters.find((f) => f.type === 'lowshelf')!;
    const surfaceCutoff = busLpf.frequency.value;

    ctrl.updatePerception('underwater', false, 1);
    expect(busLpf.frequency.setTargetAtTime).toHaveBeenCalled();
    expect(busLpf.frequency.value).toBeLessThan(surfaceCutoff * 0.1);
    expect(busShelf.gain.value).toBeGreaterThan(3);

    ctrl.updatePerception('interior', true, 0);
    expect(busLpf.frequency.value).toBeGreaterThan(2000);
    ctrl.dispose();
  });
});

describe('crew-coherent audio listener across camera modes', () => {
  const subSurfaced = {
    x: 10,
    z: 20,
    depthM: 4.74,
    headingDeg: 90,
    surfacedDraughtM: 4.74,
    immersion: 0,
  };
  const subSubmerged = {
    x: 10,
    z: 20,
    depthM: 42,
    headingDeg: 90,
    surfacedDraughtM: 4.74,
    immersion: 1,
  };

  it('Free Roam never arbitrarily alters crew immersion or anchors ears away from the submarine', () => {
    // Submerged boat, Free Roam camera flies high into the air 900 m away next to a destroyer.
    const freeAboveWhileSub = resolveCrewCoherentListener({
      station: 'external',
      isFreeRoam: true,
      cameraPose: { x: 910, y: 35, z: 20, forwardX: 0, forwardY: -0.2, forwardZ: 1 },
      cameraWaterBlend: 0,
      submarine: subSubmerged,
    });
    expect(freeAboveWhileSub.perspective).toBe('underwater');
    expect(freeAboveWhileSub.waterBlend).toBe(1);
    expect(freeAboveWhileSub.x).toBe(10);
    expect(freeAboveWhileSub.z).toBe(20);

    // Surfaced boat, Free Roam camera dives underwater to inspect the keel.
    const freeUnderWhileSurfaced = resolveCrewCoherentListener({
      station: 'external',
      isFreeRoam: true,
      cameraPose: { x: 10, y: -15, z: 45, forwardX: 1, forwardY: 0, forwardZ: 0 },
      cameraWaterBlend: 1,
      submarine: subSurfaced,
    });
    expect(freeUnderWhileSurfaced.perspective).toBe('aboveWater');
    expect(freeUnderWhileSurfaced.waterBlend).toBe(0);
    expect(freeUnderWhileSurfaced.x).toBe(10);
    expect(freeUnderWhileSurfaced.z).toBe(20);
  });

  it('preserves directional periscope awareness and interior hull depth coherence', () => {
    const scopeExposed = resolveCrewCoherentListener({
      station: 'periscope',
      isFreeRoam: false,
      cameraPose: { x: 10, y: 1.5, z: 20, forwardX: -1, forwardY: 0, forwardZ: 0 },
      cameraWaterBlend: 0,
      submarine: { ...subSurfaced, depthM: 12, immersion: 0.9 },
    });
    expect(scopeExposed.periscope).toBe(true);
    expect(scopeExposed.perspective).toBe('interior');
    expect(scopeExposed.waterBlend).toBe(0);
    expect(scopeExposed.forwardX).toBe(-1);

    const interiorDeep = resolveCrewCoherentListener({
      station: 'chart',
      isFreeRoam: false,
      cameraPose: { x: 0, y: 20, z: 0, forwardX: 0, forwardY: 0, forwardZ: 1 },
      cameraWaterBlend: 0,
      submarine: subSubmerged,
    });
    expect(interiorDeep.perspective).toBe('interior');
    expect(interiorDeep.periscope).toBe(false);
    expect(interiorDeep.waterBlend).toBe(1);
  });
});
