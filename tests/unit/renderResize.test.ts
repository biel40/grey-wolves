// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { RenderEngine } from '../../src/rendering/engine.ts';
vi.mock('@babylonjs/core/Engines/engine', () => ({
  Engine: class {
    onBeginFrameObservable = {
      add: (fn: () => void) => {
        this.beginFrame = fn;
      },
    };
    beginFrame = () => {};
    resize = vi.fn<() => void>();
    scale = 1;
    getHardwareScalingLevel() {
      return this.scale;
    }
    setHardwareScalingLevel(level: number) {
      this.scale = level;
      this.resize();
    }
    dispose() {}
  },
}));
it('ignores transient viewports, applies a settled resize before drawing and scales once', () => {
  let notify = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        notify = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
  const now = vi.spyOn(performance, 'now').mockReturnValue(10);
  const canvas = document.createElement('canvas');
  let width = 725;
  Object.defineProperties(canvas, {
    clientWidth: { get: () => width },
    clientHeight: { value: 1004 },
  });
  const host = new RenderEngine(canvas);
  const engine = host.engine;
  try {
    vi.mocked(engine.resize).mockClear();
    width = 550;
    notify();
    engine.beginFrame();
    expect(engine.resize).not.toHaveBeenCalled();
    width = 725;
    notify();
    now.mockReturnValue(200);
    engine.beginFrame();
    expect(engine.resize).not.toHaveBeenCalled();
    width = 900;
    notify();
    now.mockReturnValue(400);
    expect(engine.resize).not.toHaveBeenCalled();
    engine.beginFrame();
    engine.beginFrame();
    expect(engine.resize).toHaveBeenCalledTimes(1);
    host.setRenderScale(0.75);
    expect(engine.resize).toHaveBeenCalledTimes(2);
  } finally {
    host.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
