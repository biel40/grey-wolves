import type { SimulationSnapshot, TorpedoState } from '../../src/simulation/types.ts';
import { TYPE_VIIC } from '../../src/simulation/typeVIIC.ts';
import { packSimulation, STEP_S } from './packSimulation.ts';

/** One battle with the player's boat left alone where it starts. */
export function fightPackBattle(seed: number, minutes: number) {
  const { sim } = packSimulation(seed);
  const names = new Set(sim.snapshot.wolfpack!.boats.map((b) => b.id));
  const speedLimitM = (TYPE_VIIC.maxSpeedSurfacedKn / 1.94 + 4) * STEP_S;
  const seen = new Set<number>();
  const shots: { torpedo: TorpedoState; at: SimulationSnapshot }[] = [];
  const heard = new Set<string>();
  const modes = new Set<string>();
  const ordered = new Set<string>();
  let jumps = 0;
  let collisions = 0;
  let lastCollisionId = 0;
  let dead = 0;
  let friendly = 0;
  let targeted = 0;
  let previous = sim.snapshot;
  for (let i = 0; i < 30 * 60 * minutes; i++) {
    const s = sim.step(STEP_S, []);
    const { boats, received } = s.wolfpack!;
    for (const b of boats) {
      modes.add(b.mode);
      const before = previous.wolfpack!.boats.find((p) => p.id === b.id)!.submarine;
      const { x, z } = b.submarine.positionM;
      if (Math.hypot(x - before.positionM.x, z - before.positionM.z) > speedLimitM) jumps++;
      if (b.submarine.torpedoesRemaining > before.torpedoesRemaining) ordered.add(b.id);
    }
    for (const torpedo of s.torpedoes) {
      if (seen.has(torpedo.id)) continue;
      seen.add(torpedo.id);
      shots.push({ torpedo, at: previous });
      const boat = previous.wolfpack!.boats.find((b) => b.id === torpedo.ownerId);
      const target = previous.ships.find((v) => v.id === boat?.targetId);
      if (!target || target.damageState === 'sunk' || target.damageState === 'heavilyDamaged')
        dead++;
      if (target && target.role !== 'merchant') friendly++;
    }
    for (const m of received) heard.add(m.kind);
    for (const e of s.collisionEvents ?? []) {
      if (e.id <= lastCollisionId) continue;
      lastCollisionId = e.id;
      if (e.kind === 'impact' && names.has(e.a.id as never) !== names.has(e.b.id as never))
        collisions++;
    }
    for (const ship of s.ships) {
      const id = ship.targeting?.selectedTarget?.entityId;
      if (id && names.has(id as never)) targeted++;
    }
    previous = s;
  }
  return {
    last: previous,
    shots,
    heard,
    modes,
    jumps,
    collisions,
    dead,
    friendly,
    targeted,
    reloadedFromNothing: ordered,
  };
}
