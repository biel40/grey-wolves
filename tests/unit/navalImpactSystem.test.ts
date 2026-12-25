// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest';
import { ImpactAudioController } from '../../src/audio/impactAudioController.ts';
import {
  IMPACT_AUDIO_CATEGORIES,
  IMPACT_AUDIO_REGISTRY,
  IMPACT_PERFORMANCE_CONFIG,
  IMPACT_PROFILE_IDS,
  IMPACT_PROFILES,
  IMPACT_TEXTURE_CATEGORIES,
  IMPACT_TEXTURE_REGISTRY,
  classifyShellImpact,
  isSupportedAudioAsset,
  isSupportedTextureAsset,
  pickNonRepeatingIndex,
} from '../../src/core/navalImpactRegistry.ts';
import {
  blastSmokeAtlas,
  hullScorchTexture,
  sparkTexture,
  underwaterGasAtlas,
} from '../../src/rendering/naval/navalTextures.ts';
import {
  DEFAULT_HULL_IMPACT_RESPONSE_CONFIG,
  HullImpactResponse,
  createHullImpactVisualOffset,
} from '../../src/rendering/uboat/hullImpactResponse.ts';
import { projectScarToUboatSurface } from '../../src/rendering/uboat/submarineDamageFx.ts';
import { hullHalfWidth, hullStation, TOWER } from '../../src/rendering/uboat/typeVIIC.ts';

class FakeNode {
  readonly targets: unknown[] = [];
  connect = vi.fn<(target: unknown) => void>((t) => {
    this.targets.push(t);
  });
  disconnect = vi.fn<() => void>();
}

class FakeParam {
  value = 0;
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

class FakeFilter extends FakeNode {
  type = '';
  readonly frequency = new FakeParam();
  readonly gain = new FakeParam();
}

class FakeGain extends FakeNode {
  readonly gain = new FakeParam();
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

class FakeContext {
  currentTime = 10;
  readonly sources: FakeSource[] = [];
  readonly filters: FakeFilter[] = [];
  readonly gains: FakeGain[] = [];
  readonly panners: FakePanner[] = [];
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createBiquadFilter(): FakeFilter {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createPanner(): FakePanner {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
}

describe('centralized naval impact registry and classification', () => {
  it('defines all required audio and visual texture categories and reusable profiles', () => {
    expect(IMPACT_AUDIO_CATEGORIES).toEqual([
      'hull-impact',
      'metal-impact',
      'structural-resonance',
      'component-vibration',
      'metal-debris',
      'water-impact',
      'near-miss-blast',
      'underwater-explosion',
      'underwater-bubble-collapse',
      'interior-hull-reverb',
      'hull-creak',
      'water-ingress',
      'electrical-fault',
      'damage-alarm',
      'depth-charge-drop',
      'depth-charge-splash',
    ]);
    expect(IMPACT_TEXTURE_CATEGORIES).toEqual([
      'impact-flash',
      'explosion-smoke',
      'metal-sparks',
      'water-splash',
      'hull-damage',
    ]);
    for (const id of IMPACT_AUDIO_CATEGORIES) {
      const cfg = IMPACT_AUDIO_REGISTRY[id];
      expect(cfg.targetDirectory).toContain(id);
      expect(cfg.maxConcurrent).toBeGreaterThan(0);
      expect(cfg.pitchRange[0]).toBeLessThanOrEqual(cfg.pitchRange[1]);
      expect(cfg.volumeVariation[0]).toBeLessThanOrEqual(cfg.volumeVariation[1]);
    }
    for (const id of IMPACT_TEXTURE_CATEGORIES) {
      const cfg = IMPACT_TEXTURE_REGISTRY[id];
      expect(cfg.targetDirectory).toContain(id);
      expect(cfg.textures).toEqual([]);
    }
    expect(IMPACT_PROFILE_IDS.length).toBeGreaterThanOrEqual(7);
    expect(IMPACT_PROFILES['underwater-explosion'].environment).toBe('underwater');
    expect(IMPACT_PROFILES['underwater-explosion'].fireballCount).toBe(0);
    expect(IMPACT_PROFILES['underwater-explosion'].bubbleCount).toBeGreaterThan(100);
  });

  it('validates supported Phase 2 audio (WAV/OGG/MP3) and texture formats', () => {
    expect(isSupportedAudioAsset('sfx/impacts/hull-impact/hit-01.wav')).toBe(true);
    expect(isSupportedAudioAsset('sfx/impacts/hull-impact/hit-02.ogg')).toBe(true);
    expect(isSupportedAudioAsset('sfx/impacts/hull-impact/hit-03.mp3')).toBe(true);
    expect(isSupportedAudioAsset('sfx/impacts/hull-impact/readme.txt')).toBe(false);
    expect(isSupportedTextureAsset('textures/impacts/hull-damage/scorch.png')).toBe(true);
    expect(isSupportedTextureAsset('textures/impacts/water-splash/atlas.webp')).toBe(true);
    expect(isSupportedTextureAsset('textures/impacts/impact-flash/core.ktx2')).toBe(true);
    expect(isSupportedTextureAsset('textures/impacts/notes.md')).toBe(false);
  });

  it('selects non-repeating random variants when 2+ clips are available and handles empty categories safely', () => {
    expect(pickNonRepeatingIndex(0, -1, 0.5)).toBe(-1);
    expect(pickNonRepeatingIndex(1, 0, 0.5)).toBe(0);
    for (let last = 0; last < 3; last++) {
      for (const r of [0, 0.25, 0.5, 0.75, 0.99]) {
        const next = pickNonRepeatingIndex(3, last, r);
        expect(next).not.toBe(last);
        expect(next).toBeGreaterThanOrEqual(0);
        expect(next).toBeLessThan(3);
      }
    }
  });

  it('classifies shell hits by recorded damage severity, caliber and target zone', () => {
    const light = classifyShellImpact({ damage: 0.05, caliberMm: 88, zone: 'midships' });
    expect(light.profileId).toBe('shell-hull-light');

    const heavy = classifyShellImpact({
      damage: 0.16,
      caliberMm: 120,
      zone: 'midships',
      fireIgnited: true,
    });
    expect(heavy.profileId).toBe('shell-hull-heavy');
    expect(heavy.severity).toBeGreaterThan(light.severity);

    const deck = classifyShellImpact({ damage: 0.1, caliberMm: 120, zone: 'conningTower' });
    expect(deck.profileId).toBe('shell-deck');
  });
});

describe('ImpactAudioController multi-layer spatial audio', () => {
  it('stays silently error-free when optional categories have no registered variants or missing buffers', () => {
    const ctx = new FakeContext();
    const airBus = new FakeNode();
    const directBus = new FakeNode();
    const ctrl = new ImpactAudioController();

    // No buffers loaded yet -> zero sources scheduled, zero exceptions thrown.
    const playedEmpty = ctrl.playProfile(
      ctx as unknown as AudioContext,
      airBus as unknown as AudioNode,
      directBus as unknown as AudioNode,
      'shell-hull-heavy',
      10,
      1,
      0,
      1,
      'aboveWater',
      { x: 0, y: 2, z: 0 },
      0,
    );
    expect(playedEmpty).toBe(0);
    expect(ctx.sources).toHaveLength(0);

    // Phase 2 empty categories remain safely silent.
    const playedVib = ctrl.playCategory(
      ctx as unknown as AudioContext,
      airBus as unknown as AudioNode,
      directBus as unknown as AudioNode,
      'component-vibration',
      0,
      0,
      0,
      1,
      'interior',
      { x: 0, y: 0, z: 0 },
      0,
    );
    expect(playedVib).toBe(false);
    ctrl.dispose();
  });

  it('plays multi-layer profiles, avoids consecutive variant repeats, shapes underwater/interior and caps concurrency', () => {
    const ctx = new FakeContext();
    const airBus = new FakeNode();
    const directBus = new FakeNode();
    const ctrl = new ImpactAudioController();

    const bufA = { id: 'res-A' } as unknown as AudioBuffer;
    const bufB = { id: 'res-B' } as unknown as AudioBuffer;
    const bufImpact = { id: 'impact' } as unknown as AudioBuffer;
    const bufMetal = { id: 'metal' } as unknown as AudioBuffer;
    const bufUw = { id: 'uw-boom' } as unknown as AudioBuffer;

    ctrl.registerBuffer('sfx/impact/impact-transient.mp3', bufImpact);
    ctrl.registerBuffer('sfx/impact/impact-metal.mp3', bufMetal);
    ctrl.registerBuffer('sfx/torpedo/interior-resonance.mp3', bufA);
    ctrl.registerBuffer('sfx/submarine/hull-creak.mp3', bufB);
    ctrl.registerBuffer('sfx/impact/impact-rumble.mp3', bufUw);

    // Non-repeating selection on structural-resonance (2 registered variants).
    const picked: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      ctx.currentTime += 1;
      const ok = ctrl.playCategory(
        ctx as unknown as AudioContext,
        airBus as unknown as AudioNode,
        directBus as unknown as AudioNode,
        'structural-resonance',
        2 + i * 10,
        0,
        0,
        1,
        'interior',
        { x: 0, y: 0, z: 0 },
        0,
      );
      expect(ok).toBe(true);
      picked.push(ctx.sources.at(-1)!.buffer);
    }
    for (let i = 1; i < picked.length; i++) {
      expect(picked[i]).not.toBe(picked[i - 1]);
    }

    // Interior hull-conducted resonance starts immediately (zero speed-of-sound delay) and bypasses exterior air filter.
    expect(ctx.sources.at(-1)!.start).toHaveBeenCalledWith(ctx.currentTime);
    expect(ctx.panners.at(-1)!.targets).toContain(directBus);

    ctrl.stopAll();
    expect(ctrl.activeVoices).toBe(0);

    // Underwater explosion profile uses deep low-pass filter and low-shelf emphasis.
    ctx.currentTime += 1;
    const uwPlayed = ctrl.playProfile(
      ctx as unknown as AudioContext,
      airBus as unknown as AudioNode,
      directBus as unknown as AudioNode,
      'underwater-explosion',
      20,
      -14,
      0,
      1,
      'underwater',
      { x: 0, y: -8, z: 0 },
      1,
    );
    expect(uwPlayed).toBeGreaterThanOrEqual(2);
    const lowpassFilters = ctx.filters.filter((f) => f.type === 'lowpass');
    const shelfFilters = ctx.filters.filter((f) => f.type === 'lowshelf');
    expect(lowpassFilters.at(-1)!.frequency.value).toBeLessThanOrEqual(960);
    expect(shelfFilters.length).toBeGreaterThan(0);

    // Concurrency cap never exceeds global maxImpactAudioVoices.
    for (let i = 0; i < IMPACT_PERFORMANCE_CONFIG.maxImpactAudioVoices + 8; i++) {
      ctx.currentTime += 0.5;
      ctrl.playCategory(
        ctx as unknown as AudioContext,
        airBus as unknown as AudioNode,
        directBus as unknown as AudioNode,
        'hull-impact',
        10 + i * 12,
        1,
        0,
        1,
        'aboveWater',
        { x: 0, y: 2, z: 0 },
        0,
      );
    }
    expect(ctrl.activeVoices).toBeLessThanOrEqual(IMPACT_PERFORMANCE_CONFIG.maxImpactAudioVoices);
    expect(ctrl.getStatus().find((s) => s.id === 'hull-impact')?.loadedVariants).toBe(1);
    expect(ctrl.getStatus().find((s) => s.id === 'component-vibration')?.registeredVariants).toBe(
      0,
    );

    ctrl.dispose();
    expect(ctrl.activeVoices).toBe(0);
  });
});

describe('HullImpactResponse structural submarine vibration', () => {
  it('produces bounded heavy-mass shudder and settles smoothly back to rest without drift', () => {
    const cfg = DEFAULT_HULL_IMPACT_RESPONSE_CONFIG;
    const resp = new HullImpactResponse(cfg);
    const out = createHullImpactVisualOffset();

    expect(resp.active).toBe(false);
    resp.applyImpulse(1.1, 2.8, 0.6, 6.0, false);
    expect(resp.active).toBe(true);

    let maxShudderX = 0;
    let maxRoll = 0;
    let maxPitch = 0;
    let maxRattle = 0;
    for (let i = 0; i < 240; i++) {
      resp.update(1 / 60, out);
      maxShudderX = Math.max(maxShudderX, Math.abs(out.offsetX));
      maxRoll = Math.max(maxRoll, Math.abs(out.rollRad));
      maxPitch = Math.max(maxPitch, Math.abs(out.pitchRad));
      maxRattle = Math.max(maxRattle, Math.abs(out.componentRattle));
      expect(Math.abs(out.offsetX)).toBeLessThanOrEqual(cfg.maxShudderM + 1e-6);
      expect(Math.abs(out.rollRad)).toBeLessThanOrEqual(cfg.maxRollRad + 1e-6);
      expect(Math.abs(out.pitchRad)).toBeLessThanOrEqual(cfg.maxPitchRad + 1e-6);
    }
    expect(maxShudderX).toBeGreaterThan(0.005);
    expect(maxRoll).toBeGreaterThan(0.004);
    expect(maxPitch).toBeGreaterThan(0.001);
    expect(maxRattle).toBeGreaterThan(0.2);

    // After 4 seconds of damping, the heavy steel hull has settled back cleanly to zero.
    expect(resp.active).toBe(false);
    expect(out.offsetX).toBe(0);
    expect(out.rollRad).toBe(0);
    expect(out.componentRattle).toBe(0);
  });
});

describe('Submarine hull scar projection & procedural impact textures', () => {
  it('projects side hull, casing deck and conning tower hits onto the Type VIIC skin with unit normals', () => {
    const side = projectScarToUboatSurface(3.2, 0.5, 0, 'midships');
    const expectedSideX = hullHalfWidth(0, 0.5) + 0.035;
    expect(side.x).toBeCloseTo(expectedSideX, 3);
    expect(Math.hypot(side.nx, side.ny, side.nz)).toBeCloseTo(1, 4);
    expect(side.nx).toBeGreaterThan(0.6);

    const deck = projectScarToUboatSurface(0.2, 2.0, 8, 'midships');
    expect(deck.y).toBeCloseTo(hullStation(8).deckY + 0.035, 3);
    expect(deck.ny).toBe(1);

    const tower = projectScarToUboatSurface(-1.4, 2.9, 1.5, 'conningTower');
    expect(Math.abs(tower.x)).toBeGreaterThan(TOWER.baseHalfWidth * 0.8);
    expect(tower.nx).toBeLessThan(-0.8);
  });

  it('builds deterministic directional sparks, blast smoke, underwater gas and hull scorch textures', () => {
    const spark = sparkTexture(64);
    const smoke = blastSmokeAtlas(64);
    const uwGas = underwaterGasAtlas(64);
    const scorch = hullScorchTexture(128);
    expect(spark.data).toEqual(sparkTexture(64).data);
    expect(smoke.data).toEqual(blastSmokeAtlas(64).data);
    expect(uwGas.data).toEqual(underwaterGasAtlas(64).data);
    expect(scorch.data).toEqual(hullScorchTexture(128).data);
    expect(spark.data.length).toBe(64 * 64 * 4);
    expect(smoke.data.length).toBe(128 * 128 * 4);
    expect(uwGas.data.length).toBe(128 * 128 * 4);
    expect(scorch.data.length).toBe(128 * 128 * 4);
    // Underwater gas atlas keeps outer tile borders transparent (no atlas bleeding).
    expect(uwGas.data[3] ?? 255).toBeLessThan(5);
    // Scorch texture center has opaque breach core while outer corners stay transparent.
    const centerAlpha = scorch.data[(64 * 128 + 64) * 4 + 3] ?? 0;
    const cornerAlpha = scorch.data[3] ?? 255;
    expect(centerAlpha).toBeGreaterThan(200);
    expect(cornerAlpha).toBeLessThan(10);
  });
});
