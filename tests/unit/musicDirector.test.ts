import { describe, expect, it } from 'vitest';
import { MUSIC_DIRECTOR, MUSIC_MOODS } from '../../src/audio/audioConfig.ts';
import { MusicDirector } from '../../src/audio/musicDirector.ts';
import type {
  DiveState,
  ShipClass,
  ShipDamageState,
  SimulationSnapshot,
  TorpedoDoorState,
} from '../../src/simulation/types.ts';
import type { VesselAiState } from '../../src/simulation/vesselAi.ts';

interface Scene {
  phase?: DiveState;
  speedMps?: number;
  headingDeg?: number;
  periscope?: boolean;
  doors?: TorpedoDoorState;
  torpedoes?: number;
  stress?: 'none' | 'warning' | 'dangerous' | 'critical';
  imploded?: boolean;
  ship?: {
    x: number;
    z: number;
    damage?: ShipDamageState;
    shipClass?: ShipClass;
    ai?: VesselAiState;
  } | null;
}

function snap(scene: Scene = {}): SimulationSnapshot {
  const ship = scene.ship === undefined ? { x: 0, z: 20_000 } : scene.ship;
  return {
    diveState: scene.phase ?? 'surfaced',
    paused: false,
    submarine: {
      positionM: { x: 0, z: 0 },
      headingDeg: scene.headingDeg ?? 0,
      speedMps: scene.speedMps ?? 0,
      periscopeRaised: scene.periscope ?? false,
      torpedoDoorState: scene.doors ?? 'CLOSED',
      pressure: { stressLevel: scene.stress ?? 'none', imploded: scene.imploded ?? false },
    },
    ships: ship
      ? [
          {
            id: 'target',
            positionM: { x: ship.x, z: ship.z },
            headingDeg: 0,
            speedMps: 0,
            damageState: ship.damage ?? 'intact',
            shipClass: ship.shipClass ?? 'merchantCargo',
            ai: { state: ship.ai ?? 'PATROL' },
          },
        ]
      : [],
    torpedoes: Array.from({ length: scene.torpedoes ?? 0 }, (_, id) => ({ id })),
  } as unknown as SimulationSnapshot;
}

function started(scene: Scene = {}): MusicDirector {
  const director = new MusicDirector();
  director.reset(snap(scene));
  return director;
}

describe('MusicDirector', () => {
  it('keeps its priority list in step with the mood table', () => {
    // The config table is written in priority order; the two calm moods come last.
    expect(Object.keys(MUSIC_MOODS).slice(-2)).toEqual(['submergedCalm', 'surfaceCalm']);
  });

  it('plays calm music on the surface and underwater', () => {
    const director = started();
    expect(director.update(snap(), 0.1)).toBe('surfaceCalm');
    expect(director.update(snap({ phase: 'submerged' }), 0.1)).toBe('submergedCalm');
  });

  it('latches the dive stinger from the surface, then settles underwater', () => {
    const director = started();
    expect(director.update(snap({ phase: 'preparingDive' }), 0.1)).toBe('dive');
    expect(director.update(snap({ phase: 'submerged' }), 1)).toBe('dive');
    for (let t = 0; t < MUSIC_DIRECTOR.holdS.dive; t += 0.25) {
      director.update(snap({ phase: 'submerged' }), 0.25);
    }
    expect(director.update(snap({ phase: 'submerged' }), 0.25)).toBe('submergedCalm');
  });

  it('gives the crash dive its own alarm cue over a plain dive', () => {
    const director = started();
    expect(director.update(snap({ phase: 'preparingDive' }), 0.1)).toBe('dive');
    expect(director.update(snap({ phase: 'crashDiving' }), 0.1)).toBe('crashDive');
  });

  it('does not cue a dive for the state the session starts in', () => {
    const director = started({ phase: 'diving' });
    expect(director.update(snap({ phase: 'diving' }), 0.1)).toBe('submergedCalm');
  });

  it('cues a contact when the periscope goes up near a live ship, with a cooldown', () => {
    const near = { x: 0, z: 3000 };
    const director = started({ phase: 'submerged', ship: near });
    expect(director.update(snap({ phase: 'submerged', ship: near, periscope: true }), 0.1)).toBe(
      'contact',
    );
    director.update(snap({ phase: 'submerged', ship: near }), MUSIC_DIRECTOR.maxStepS);
    for (let t = 0; t < MUSIC_DIRECTOR.holdS.contact + 1; t += 0.25) {
      director.update(snap({ phase: 'submerged', ship: near }), 0.25);
    }
    // Raising again inside the cooldown stays calm.
    expect(director.update(snap({ phase: 'submerged', ship: near, periscope: true }), 0.1)).toBe(
      'submergedCalm',
    );
  });

  it('ignores the periscope with no live ship in range', () => {
    const director = started({ phase: 'submerged' });
    expect(director.update(snap({ phase: 'submerged', periscope: true }), 0.1)).toBe(
      'submergedCalm',
    );
  });

  it('chases only while closing on a ship fast enough', () => {
    const ship = { x: 0, z: 5000 };
    const director = started({ ship });
    expect(director.update(snap({ ship, speedMps: 1 }), 0.1)).toBe('surfaceCalm');
    expect(director.update(snap({ ship, speedMps: 6 }), 0.1)).toBe('chase');
    // Running away is not a chase; the music lets go after the release time.
    director.update(snap({ ship, speedMps: 6, headingDeg: 180 }), 0.1);
    for (let t = 0; t < MUSIC_DIRECTOR.releaseS.chase + 1; t += 0.25) {
      director.update(snap({ ship, speedMps: 6, headingDeg: 180 }), 0.25);
    }
    expect(director.update(snap({ ship, speedMps: 6, headingDeg: 180 }), 0.1)).toBe('surfaceCalm');
  });

  it('builds tension with open tube doors and attacks while a torpedo runs', () => {
    const director = started();
    expect(director.update(snap({ doors: 'OPENING' }), 0.1)).toBe('tension');
    expect(director.update(snap({ doors: 'OPEN', torpedoes: 1 }), 0.1)).toBe('attack');
    // Torpedo gone: the attack holds for its release time, then tension resumes.
    expect(director.update(snap({ doors: 'OPEN' }), 0.1)).toBe('attack');
    for (let t = 0; t < MUSIC_DIRECTOR.releaseS.attack + 1; t += 0.25) {
      director.update(snap({ doors: 'OPEN' }), 0.25);
    }
    expect(director.update(snap({ doors: 'OPEN' }), 0.1)).toBe('tension');
  });

  it('celebrates a mortal hit once, over the attack', () => {
    const ship = { x: 0, z: 2000 };
    const director = started({ ship });
    director.update(snap({ ship, torpedoes: 1 }), 0.1);
    const hit = { ...ship, damage: 'heavilyDamaged' as const };
    expect(director.update(snap({ ship: hit, torpedoes: 1 }), 0.1)).toBe('victory');
    // Sinking later is the same kill, not a second cue.
    for (let t = 0; t < MUSIC_DIRECTOR.holdS.victory + 1; t += 0.25) {
      director.update(snap({ ship: { ...ship, damage: 'sunk' } }), 0.25);
    }
    expect(director.update(snap({ ship: { ...ship, damage: 'sunk' } }), 0.1)).toBe('surfaceCalm');
  });

  it('does not celebrate ships already lost when the session starts', () => {
    const wreck = { x: 0, z: 2000, damage: 'sunk' as const };
    const director = started({ ship: wreck });
    expect(director.update(snap({ ship: wreck }), 0.1)).toBe('surfaceCalm');
  });

  it('puts hull danger above everything but the loss', () => {
    const director = started();
    expect(
      director.update(snap({ phase: 'submerged', stress: 'warning', torpedoes: 1 }), 0.1),
    ).toBe('hullDanger');
    expect(director.update(snap({ phase: 'submerged', imploded: true }), 0.1)).toBe('lost');
  });

  it('plays the destroyer theme while a destroyer fights or hunts the boat', () => {
    const escort = { x: 0, z: 2000, shipClass: 'gClassDestroyer' as const };
    const director = started({ ship: escort });
    expect(director.update(snap({ ship: escort }), 0.1)).toBe('surfaceCalm');
    for (const ai of ['ENGAGING', 'REEVALUATING', 'SEARCHING'] as const) {
      expect(director.update(snap({ ship: { ...escort, ai } }), 0.1)).toBe('destroyerCombat');
    }
    // A crash dive, open doors and a running torpedo do not cut the theme.
    const fight = { ship: { ...escort, ai: 'ENGAGING' as const }, torpedoes: 1 };
    expect(director.update(snap({ ...fight, phase: 'crashDiving', doors: 'OPEN' }), 0.1)).toBe(
      'destroyerCombat',
    );
    // It holds for the release time after the destroyer gives up.
    expect(director.update(snap({ ship: escort }), 0.1)).toBe('destroyerCombat');
    for (let t = 0; t < MUSIC_DIRECTOR.releaseS.destroyerCombat + 1; t += 0.25) {
      director.update(snap({ ship: escort }), 0.25);
    }
    expect(director.update(snap({ ship: escort }), 0.1)).toBe('surfaceCalm');
  });

  it('keeps the destroyer theme for live destroyers only (both G-class and Tribal-class)', () => {
    const merchant = { x: 0, z: 2000, ai: 'ENGAGING' as const };
    expect(started().update(snap({ ship: merchant }), 0.1)).toBe('surfaceCalm');
    const tribal = {
      x: 0,
      z: 2000,
      shipClass: 'tribalClassDestroyer' as const,
      ai: 'ENGAGING' as const,
    };
    expect(started({ ship: tribal }).update(snap({ ship: tribal }), 0.1)).toBe('destroyerCombat');
    const wreck = { ...merchant, shipClass: 'gClassDestroyer' as const, damage: 'sunk' as const };
    expect(started({ ship: wreck }).update(snap({ ship: wreck }), 0.1)).toBe('surfaceCalm');
  });

  it('counts at most a short step per frame so a hidden tab does not skip cues', () => {
    const director = started();
    director.update(snap({ phase: 'preparingDive' }), 0.1);
    expect(director.update(snap({ phase: 'submerged' }), 3600)).toBe('dive');
  });
});
