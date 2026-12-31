import { expect, it } from 'vitest';
import { fightPackBattle } from '../helpers/packBattle.ts';

it('can miss and can lose boats in another run of the same battle', { timeout: 180000 }, () => {
  const battle = fightPackBattle(4, 21);
  const { tally, known } = battle.last.wolfpack!;
  expect(battle.jumps).toBe(0);
  expect(battle.dead + battle.friendly).toBe(0);
  expect(battle.collisions).toBeLessThanOrEqual(1);
  expect(tally.sunk).toBeGreaterThan(0);
  expect(tally.hits).toBeLessThan(tally.launched);
  expect(tally.lost).toBeGreaterThan(0);
  expect(known.some((boat) => boat.condition === 'lost')).toBe(true);
});
