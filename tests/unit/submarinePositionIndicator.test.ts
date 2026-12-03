// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSubmarineScreenProjection,
  type SubmarineScreenProjection,
} from '../../src/core/submarineProjection.ts';
import {
  createSubmarineIndicatorLayout,
  DEFAULT_SUBMARINE_INDICATOR_CONFIG,
  isIndicatorCameraCompatible,
  SubmarineIndicatorController,
  type SubmarineIndicatorInput,
} from '../../src/ui/submarineIndicatorModel.ts';
import { SubmarinePositionIndicator } from '../../src/ui/submarinePositionIndicator.ts';
import {
  DEFAULT_UI_PREFERENCES,
  readUiPreferences,
  UI_STORAGE_KEY,
  UiPreferenceStore,
} from '../../src/ui/uiPreferences.ts';

function makeProjection(
  overrides: Partial<SubmarineScreenProjection> = {},
): SubmarineScreenProjection {
  return {
    ...createSubmarineScreenProjection(),
    valid: true,
    inFront: true,
    ndcX: 0,
    ndcY: 0,
    clipX: 0,
    clipY: 0,
    depthM: 40,
    ...overrides,
  };
}

function makeInput(overrides: Partial<SubmarineIndicatorInput> = {}): SubmarineIndicatorInput {
  return {
    enabled: true,
    compatibleCamera: true,
    projection: makeProjection(),
    viewportWidth: 1280,
    viewportHeight: 720,
    stripInsetPx: 120,
    frameDtS: 0.1,
    ...overrides,
  };
}

function stepFrames(
  controller: SubmarineIndicatorController,
  input: SubmarineIndicatorInput,
  count: number,
) {
  const out = createSubmarineIndicatorLayout();
  for (let i = 0; i < count; i++) controller.update(input, out);
  return out;
}

describe('SubmarineIndicatorController (pure visibility, hysteresis & projection)', () => {
  it('stays completely hidden at 0 m, 15 m and 30 m', () => {
    const ctrl = new SubmarineIndicatorController();
    for (const depthM of [0, 15, 29.5, 30]) {
      const out = stepFrames(ctrl, makeInput({ projection: makeProjection({ depthM }) }), 20);
      expect(out.visible).toBe(false);
      expect(out.opacity).toBe(0);
    }
  });

  it('fades in progressively below 30 m and remains active at 35 m, 100 m and 180 m', () => {
    const ctrl = new SubmarineIndicatorController();
    const out = createSubmarineIndicatorLayout();

    // First frame at 35 m begins fading in progressively (not snapping straight to 1).
    ctrl.update(makeInput({ projection: makeProjection({ depthM: 35 }), frameDtS: 0.05 }), out);
    expect(out.visible).toBe(true);
    expect(out.opacity).toBeGreaterThan(0);
    expect(out.opacity).toBeLessThan(1);

    // After ~0.6 s it settles at full opacity for 35 m, 100 m and 180 m.
    for (const depthM of [35, 100, 180]) {
      const settled = stepFrames(
        ctrl,
        makeInput({ projection: makeProjection({ depthM }), frameDtS: 0.05 }),
        20,
      );
      expect(settled.visible).toBe(true);
      expect(settled.opacity).toBeCloseTo(1, 3);
      expect(settled.depthM).toBe(depthM);
    }
  });

  it('fades out progressively and disappears when ascending to 30 m or less', () => {
    const ctrl = new SubmarineIndicatorController();
    const visibleOut = stepFrames(
      ctrl,
      makeInput({ projection: makeProjection({ depthM: 45 }), frameDtS: 0.05 }),
      20,
    );
    expect(visibleOut.opacity).toBeCloseTo(1, 3);

    const out = createSubmarineIndicatorLayout();
    ctrl.update(makeInput({ projection: makeProjection({ depthM: 30 }), frameDtS: 0.05 }), out);
    expect(out.opacity).toBeLessThan(1);
    expect(out.opacity).toBeGreaterThan(0);

    const hiddenOut = stepFrames(
      ctrl,
      makeInput({ projection: makeProjection({ depthM: 30 }), frameDtS: 0.05 }),
      20,
    );
    expect(hiddenOut.visible).toBe(false);
    expect(hiddenOut.opacity).toBe(0);
  });

  it('prevents flicker when depth oscillates around the 30 m activation threshold', () => {
    const ctrl = new SubmarineIndicatorController();
    const out = createSubmarineIndicatorLayout();

    // Starting hidden, oscillating around 30 m (29.7 m <-> 30.4 m) never activates.
    for (const depthM of [29.8, 30.2, 29.9, 30.4, 30.0, 30.3, 29.7]) {
      ctrl.update(makeInput({ projection: makeProjection({ depthM }), frameDtS: 0.1 }), out);
      expect(ctrl.depthActive).toBe(false);
      expect(out.visible).toBe(false);
    }

    // Crossing above activateDepthM latches active; small dips to 30.2 m do not flicker off.
    ctrl.update(makeInput({ projection: makeProjection({ depthM: 31.0 }), frameDtS: 0.1 }), out);
    expect(ctrl.depthActive).toBe(true);
    for (const depthM of [30.4, 30.2, 30.7, 30.1, 30.6]) {
      ctrl.update(makeInput({ projection: makeProjection({ depthM }), frameDtS: 0.1 }), out);
      expect(ctrl.depthActive).toBe(true);
      expect(out.visible).toBe(true);
    }

    // Ascending to <= 30.0 m deactivates; small bounce to 30.3 m stays deactivated.
    ctrl.update(makeInput({ projection: makeProjection({ depthM: 30.0 }), frameDtS: 0.1 }), out);
    expect(ctrl.depthActive).toBe(false);
    ctrl.update(makeInput({ projection: makeProjection({ depthM: 30.3 }), frameDtS: 0.1 }), out);
    expect(ctrl.depthActive).toBe(false);
  });

  it('places on-screen markers at exact projected viewport coordinates pointing downward', () => {
    const ctrl = new SubmarineIndicatorController();
    const out = stepFrames(
      ctrl,
      makeInput({
        projection: makeProjection({ ndcX: 0.5, ndcY: 0.25, depthM: 60 }),
        viewportWidth: 1000,
        viewportHeight: 800,
        stripInsetPx: 100,
      }),
      15,
    );
    expect(out.visible).toBe(true);
    expect(out.offscreen).toBe(false);
    expect(out.xPx).toBeCloseTo(750, 3);
    expect(out.yPx).toBeCloseTo(300, 3);
    expect(out.arrowAngleDeg).toBe(90);
    expect(out.tagOffsetXPx).toBe(0);
    expect(out.tagOffsetYPx).toBe(0);
  });

  it('clamps off-screen targets to the safe HUD edges and rotates the arrow toward them', () => {
    const ctrl = new SubmarineIndicatorController();
    const cfg = DEFAULT_SUBMARINE_INDICATOR_CONFIG;
    const width = 1280;
    const height = 720;
    const stripInsetPx = 120;
    const maxY = height - (stripInsetPx + cfg.marginBottomPx);

    // Off-screen to the right
    const right = stepFrames(
      ctrl,
      makeInput({
        projection: makeProjection({ inFront: true, ndcX: 2.2, ndcY: 0, depthM: 80 }),
        viewportWidth: width,
        viewportHeight: height,
        stripInsetPx,
      }),
      15,
    );
    expect(right.offscreen).toBe(true);
    expect(right.xPx).toBeCloseTo(width - cfg.marginHorizontalPx, 2);
    expect(Math.abs(right.arrowAngleDeg)).toBeLessThan(15);
    expect(right.tagOffsetXPx).toBeLessThan(0);

    // Off-screen to the left
    const left = stepFrames(
      ctrl,
      makeInput({
        projection: makeProjection({ inFront: true, ndcX: -2.2, ndcY: 0, depthM: 80 }),
        viewportWidth: width,
        viewportHeight: height,
        stripInsetPx,
      }),
      5,
    );
    expect(left.offscreen).toBe(true);
    expect(left.xPx).toBeCloseTo(cfg.marginHorizontalPx, 2);
    expect(Math.abs(Math.abs(left.arrowAngleDeg) - 180)).toBeLessThan(15);
    expect(left.tagOffsetXPx).toBeGreaterThan(0);

    // Behind bottom HUD command strip -> clamped safely above the strip
    const belowHud = stepFrames(
      ctrl,
      makeInput({
        projection: makeProjection({ inFront: true, ndcX: 0, ndcY: -0.95, depthM: 80 }),
        viewportWidth: width,
        viewportHeight: height,
        stripInsetPx,
      }),
      5,
    );
    expect(belowHud.offscreen).toBe(true);
    expect(belowHud.yPx).toBeCloseTo(maxY, 2);
    expect(belowHud.arrowAngleDeg).toBeCloseTo(90, 1);
    expect(belowHud.tagOffsetYPx).toBeLessThan(0);
  });

  it('points to the correct screen edge when the submarine is behind the camera', () => {
    const ctrl = new SubmarineIndicatorController();
    const cfg = DEFAULT_SUBMARINE_INDICATOR_CONFIG;

    // Behind and to the right (clipX > 0, clipY = 0, inFront = false)
    const behindRight = stepFrames(
      ctrl,
      makeInput({
        projection: makeProjection({ inFront: false, clipX: 40, clipY: 0, depthM: 90 }),
        viewportWidth: 1280,
        viewportHeight: 720,
        stripInsetPx: 0,
      }),
      15,
    );
    expect(behindRight.visible).toBe(true);
    expect(behindRight.offscreen).toBe(true);
    expect(behindRight.xPx).toBeCloseTo(1280 - cfg.marginHorizontalPx, 2);
    expect(behindRight.arrowAngleDeg).toBeCloseTo(0, 1);

    // Behind and to the left (clipX < 0, clipY = 0, inFront = false)
    const behindLeft = stepFrames(
      ctrl,
      makeInput({
        projection: makeProjection({ inFront: false, clipX: -40, clipY: 0, depthM: 90 }),
        viewportWidth: 1280,
        viewportHeight: 720,
        stripInsetPx: 0,
      }),
      5,
    );
    expect(behindLeft.offscreen).toBe(true);
    expect(behindLeft.xPx).toBeCloseTo(cfg.marginHorizontalPx, 2);
    expect(Math.abs(behindLeft.arrowAngleDeg)).toBeCloseTo(180, 1);

    // Dead astern (clipX = 0, clipY = 0, inFront = false): deterministic downward edge arrow
    const deadAstern = stepFrames(
      ctrl,
      makeInput({
        projection: makeProjection({ inFront: false, clipX: 0, clipY: 0, depthM: 90 }),
        viewportWidth: 1280,
        viewportHeight: 720,
        stripInsetPx: 0,
      }),
      5,
    );
    expect(deadAstern.offscreen).toBe(true);
    expect(deadAstern.arrowAngleDeg).toBeCloseTo(90, 1);
  });

  it('hides immediately when disabled or in incompatible cameras', () => {
    const ctrl = new SubmarineIndicatorController();
    const shown = stepFrames(ctrl, makeInput({ projection: makeProjection({ depthM: 60 }) }), 15);
    expect(shown.visible).toBe(true);

    const out = createSubmarineIndicatorLayout();
    ctrl.update(makeInput({ compatibleCamera: false }), out);
    expect(out.visible).toBe(false);
    expect(out.opacity).toBe(0);

    // Re-enabling compatible camera fades in cleanly from 0
    ctrl.update(makeInput({ compatibleCamera: true, frameDtS: 0.05 }), out);
    expect(out.visible).toBe(true);
    expect(out.opacity).toBeLessThan(0.5);

    // Disabling via interface setting hides immediately
    ctrl.update(makeInput({ enabled: false }), out);
    expect(out.visible).toBe(false);
    expect(out.opacity).toBe(0);
  });

  it('enforces camera, station, overlay and cinematic compatibility rules', () => {
    // Compatible external views
    expect(isIndicatorCameraCompatible('orbit', 'command', false, false, false)).toBe(true);
    expect(isIndicatorCameraCompatible('chase', 'command', false, false, false)).toBe(true);
    expect(isIndicatorCameraCompatible('freeRoam', 'external', false, false, false)).toBe(true);

    // Disabled views: periscope, bridge, deckGun, interior panels, help, hidden HUD, cinematics
    expect(isIndicatorCameraCompatible('periscope', 'periscope', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('bridge', 'bridge', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('deckGun', 'deckGun', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'chart', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'hydrophone', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'weapons', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'crew', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'log', false, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'command', false, true, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'command', true, false, false)).toBe(false);
    expect(isIndicatorCameraCompatible('orbit', 'command', false, false, true)).toBe(false);
  });
});

describe('SubmarinePositionIndicator DOM component & preference persistence', () => {
  let abort: AbortController | undefined;

  afterEach(() => {
    abort?.abort();
    abort = undefined;
    document.body.innerHTML = '';
  });

  it('renders U-BOAT label, real-time depth, and reuses DOM nodes without recreating them', () => {
    abort = new AbortController();
    const viewport = document.createElement('div');
    Object.defineProperty(viewport, 'clientWidth', { value: 1280, configurable: true });
    Object.defineProperty(viewport, 'clientHeight', { value: 720, configurable: true });
    document.body.append(viewport);

    const prefs = new UiPreferenceStore(null);
    const indicator = new SubmarinePositionIndicator({
      prefs,
      viewport,
      signal: abort.signal,
    });
    viewport.append(indicator.element);

    const labelEl = indicator.element.querySelector('[data-sub-indicator="label"]')!;
    const depthEl = indicator.element.querySelector('[data-sub-indicator="depth"]')!;
    const arrowEl = indicator.element.querySelector('.sub-pos-arrow')!;
    expect(labelEl.textContent).toBe('U-BOAT');
    expect(indicator.element.hidden).toBe(true);

    // Dive to 54.6 m -> visible, formatted as "55 m"
    const proj = makeProjection({ depthM: 54.6, ndcX: 0, ndcY: 0 });
    for (let i = 0; i < 15; i++) {
      indicator.update(proj, true, 100, 0.05);
    }
    expect(indicator.element.hidden).toBe(false);
    expect(depthEl.textContent).toBe('55 m');
    expect(indicator.element.dataset['offscreen']).toBe('false');

    // DOM nodes are preserved across updates (never recreated)
    expect(indicator.element.querySelector('[data-sub-indicator="label"]')).toBe(labelEl);
    expect(indicator.element.querySelector('[data-sub-indicator="depth"]')).toBe(depthEl);
    expect(indicator.element.querySelector('.sub-pos-arrow')).toBe(arrowEl);

    // Preference toggle disables immediately
    prefs.update({ submarinePositionIndicator: false }, { persist: false });
    indicator.update(proj, true, 100, 0.05);
    expect(indicator.element.hidden).toBe(true);
  });

  it('defaults submarinePositionIndicator to true and persists changes in storage', () => {
    expect(DEFAULT_UI_PREFERENCES.submarinePositionIndicator).toBe(true);
    const backing = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return backing.size;
      },
      clear: () => backing.clear(),
      getItem: (k) => backing.get(k) ?? null,
      key: (i) => [...backing.keys()][i] ?? null,
      removeItem: (k) => void backing.delete(k),
      setItem: (k, v) => void backing.set(k, v),
    };
    const store = new UiPreferenceStore(storage);
    expect(store.value.submarinePositionIndicator).toBe(true);

    store.update({ submarinePositionIndicator: false });
    expect(readUiPreferences(storage).submarinePositionIndicator).toBe(false);
    expect(JSON.parse(storage.getItem(UI_STORAGE_KEY)!).submarinePositionIndicator).toBe(false);
  });
});
