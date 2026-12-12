import { expect, it } from 'vitest';
import { moonPixels, MOON_SIZE } from '../../src/core/moon.ts';

it('keeps the same lunar face across scenes, with dark seas and a bright southern crater', () => {
  const pixels = moonPixels();
  expect(pixels).toHaveLength(MOON_SIZE ** 2 * 4);
  expect(moonPixels()).toBe(pixels);
  const channel = (x: number, y: number, c = 0) =>
    pixels[
      4 *
        (Math.floor(((1 + y) * MOON_SIZE) / 2) * MOON_SIZE +
          Math.floor(((1 + x) * MOON_SIZE) / 2)) +
        c
    ]!;
  expect(channel(0, 0, 3)).toBe(255);
  expect(channel(-0.9, -0.9, 3)).toBe(0);
  expect(channel(-0.3, -0.4)).toBeLessThan(channel(0, 0.35) - 20);
  expect(channel(-0.17, 0.69)).toBeGreaterThan(channel(0.55, 0.69));
  expect(channel(0, 0, 2)).toBeGreaterThan(channel(0, 0));
});
