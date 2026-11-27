import { describe, expect, it, vi } from 'vitest';
import { GameLoop } from '../../src/core/gameLoop.ts';
import { TRAINING_SCENARIO } from '../../src/gameplay/trainingScenario.ts';
import { Simulation } from '../../src/simulation/simulation.ts';
import { FakeScheduler } from '../helpers/fakeScheduler.ts';

const DT = 1 / 30;
const DT_MS = 1000 / 30;

describe('GameLoop', () => {
  it('runs fixed ticks independent of the frame rate and reports interpolation alpha', () => {
    const scheduler = new FakeScheduler();
    const ticks: number[] = [];
    const alphas: number[] = [];
    const loop = new GameLoop(
      { tick: (dt) => ticks.push(dt), frame: (alpha) => alphas.push(alpha) },
      scheduler,
      { fixedDtS: DT },
    );
    loop.start();
    scheduler.frame(0); // first frame establishes the clock
    scheduler.frames(10, 1000 / 144); // ~69 ms at 144 Hz
    expect(ticks.length).toBe(2);
    expect(ticks.every((dt) => dt === DT)).toBe(true);
    for (const alpha of alphas) {
      expect(alpha).toBeGreaterThanOrEqual(0);
      expect(alpha).toBeLessThan(1);
    }
    loop.stop();
  });

  it('start() is idempotent: one pending frame at most (AC-05)', () => {
    const scheduler = new FakeScheduler();
    const loop = new GameLoop({ tick: () => {}, frame: () => {} }, scheduler);
    loop.start();
    loop.start();
    loop.start();
    expect(scheduler.pendingCount).toBe(1);
    scheduler.frames(5, 16);
    expect(scheduler.pendingCount).toBe(1);
    loop.stop();
    expect(scheduler.pendingCount).toBe(0);
    expect(loop.running).toBe(false);
    scheduler.frames(5, 16);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('clamps long stalls and limits catch-up steps (no spiral of death, no time jump)', () => {
    const scheduler = new FakeScheduler();
    const tick = vi.fn<(dtS: number) => void>();
    const loop = new GameLoop({ tick, frame: () => {} }, scheduler, {
      fixedDtS: DT,
      maxFrameDtS: 0.25,
      maxStepsPerFrame: 4,
    });
    loop.start();
    scheduler.frame(0);
    scheduler.frame(10_000); // 10 s stall, e.g. a debugger pause
    expect(tick).toHaveBeenCalledTimes(4);
    expect(loop.droppedSteps).toBeGreaterThan(0);
    loop.stop();
  });

  it('resetClock() prevents a time jump after the tab was hidden', () => {
    const scheduler = new FakeScheduler();
    const tick = vi.fn<(dtS: number) => void>();
    const loop = new GameLoop({ tick, frame: () => {} }, scheduler, { fixedDtS: DT });
    loop.start();
    scheduler.frame(0);
    loop.resetClock();
    scheduler.frame(5000);
    expect(tick).not.toHaveBeenCalled();
    loop.stop();
  });

  it('stops and reports when a callback throws', () => {
    const scheduler = new FakeScheduler();
    const error = vi.fn<(error: unknown) => void>();
    const loop = new GameLoop(
      {
        tick: () => {
          throw new Error('boom');
        },
        frame: () => {},
        error,
      },
      scheduler,
      { fixedDtS: DT },
    );
    loop.start();
    scheduler.frame(0);
    scheduler.frame(DT_MS * 2);
    expect(error).toHaveBeenCalledOnce();
    expect(loop.running).toBe(false);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('AC-04: different frame timings give the same state at the same tick count', () => {
    function simulate(frameMs: number[]): ReturnType<Simulation['step']> {
      const sim = new Simulation(TRAINING_SCENARIO.initialSubmarine);
      let snapshot = sim.snapshot;
      const scheduler = new FakeScheduler();
      const loop = new GameLoop(
        {
          tick: (dt) => {
            const commands =
              snapshot.tick === 0
                ? [
                    { type: 'setSpeed', speedMps: 7 } as const,
                    { type: 'setHeading', headingDeg: 300 } as const,
                  ]
                : snapshot.tick === 200
                  ? [{ type: 'setDepth', depthM: 25 } as const]
                  : [];
            snapshot = sim.step(dt, commands);
            if (snapshot.tick === 600) loop.stop();
          },
          frame: () => {},
        },
        scheduler,
        { fixedDtS: DT, maxStepsPerFrame: 1000, maxFrameDtS: 10 },
      );
      loop.start();
      scheduler.frame(0);
      let i = 0;
      while (loop.running) scheduler.frame(frameMs[i++ % frameMs.length] ?? 16);
      return snapshot;
    }
    const a = simulate([16.67]);
    const b = simulate([7, 33, 4, 50, 11]);
    expect(a.tick).toBe(600);
    expect(b.tick).toBe(600);
    expect(b.submarine.positionM.x).toBeCloseTo(a.submarine.positionM.x, 9);
    expect(b.submarine.positionM.z).toBeCloseTo(a.submarine.positionM.z, 9);
    expect(b.submarine.headingDeg).toBeCloseTo(a.submarine.headingDeg, 9);
    expect(b.submarine.depthM).toBeCloseTo(a.submarine.depthM, 9);
  });
});
