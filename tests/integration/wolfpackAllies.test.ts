import { describe, expect, it } from 'vitest';
import { fightPackBattle } from '../helpers/packBattle.ts';

describe('allied boats in the Wolfpack battle', () => {
  it('fight on their own while the player sits idle', { timeout: 180000 }, () => {
    const battle = fightPackBattle(2, 14);
    const { tally } = battle.last.wolfpack!;
    expect(battle.last.submarine.torpedoesRemaining).toBe(12);
    expect(tally.launched).toBeGreaterThan(0);
    expect(tally.launched).toBe(battle.shots.length);
    expect(tally.launched).toBeLessThanOrEqual(4 * 12);
    expect(battle.reloadedFromNothing.size).toBe(0);
    expect(battle.dead).toBe(0);
    expect(battle.friendly).toBe(0);
    expect(battle.targeted).toBeGreaterThan(0);
    expect(battle.jumps).toBe(0);
    expect(battle.collisions).toBeLessThanOrEqual(1);
    for (const mode of ['patrol', 'approach', 'attack', 'evade', 'regroup']) {
      expect(battle.modes).toContain(mode);
    }
    // Every kind of signal has its cause: no hit or sinking is announced without one.
    expect(battle.heard.has('hit') && tally.hits === 0).toBe(false);
    expect(battle.heard.has('sunk') && tally.sunk === 0).toBe(false);
    expect(battle.heard.has('lost') && tally.lost === 0).toBe(false);
    expect(battle.heard).toContain('contact');
  });
});
