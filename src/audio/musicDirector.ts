import type { DiveState, NavalShipState, SimulationSnapshot, Vec2 } from '../simulation/types.ts';
import type { VesselAiState } from '../simulation/vesselAi.ts';
import { getVesselClassConfig } from '../simulation/vesselClasses.ts';
import { MUSIC_DIRECTOR, MUSIC_MOODS, type MusicMood } from './audioConfig.ts';

type Stinger = keyof typeof MUSIC_DIRECTOR.holdS;
type Sustained = keyof typeof MUSIC_DIRECTOR.releaseS;

/** Highest first, as `MUSIC_MOODS` lists them: the first active mood wins, calm is the rest. */
const PRIORITY = (Object.keys(MUSIC_MOODS) as MusicMood[]).filter(
  (mood) => mood !== 'withdrawal' && mood !== 'submergedCalm' && mood !== 'surfaceCalm',
);

const SURFACE_PHASES: ReadonlySet<DiveState> = new Set(['surfaced', 'surfacing']);
const DEG = Math.PI / 180;
/** AI states in which a destroyer is fighting or still hunting the boat. */
const COMBAT_STATES: ReadonlySet<VesselAiState> = new Set([
  'ENGAGING',
  'REEVALUATING',
  'SEARCHING',
]);

function isLive(ship: NavalShipState): boolean {
  return ship.damageState === 'intact' || ship.damageState === 'damaged';
}

/**
 * Picks the patrol music mood from the simulation, with no audio or DOM. One-off events (a dive,
 * a contact, a kill) latch a stinger for a while; sustained situations (a destroyer fighting, a
 * torpedo running, open tube doors, a chase, an overstressed hull) keep their music until they have been over for a
 * release time, so the score does not flip-flop. Time is real (unpaused) seconds passed in by
 * the caller, not simulated time, so time compression does not rush the music.
 */
export class MusicDirector {
  #clockS = 0;
  #phase: DiveState | null = null;
  #stinger: { mood: Stinger; untilS: number } | null = null;
  readonly #lastActiveS: Record<Sustained, number> = {
    hullDanger: -Infinity,
    destroyerCombat: -Infinity,
    attack: -Infinity,
    tension: -Infinity,
    chase: -Infinity,
  };
  readonly #mortal = new Set<string>();
  #lastContactS = -Infinity;
  #periscopeWasUp = false;

  /** Forgets everything and takes `snapshot` as the starting point (no cue for what it shows). */
  reset(snapshot: SimulationSnapshot): void {
    this.#clockS = 0;
    this.#phase = snapshot.diveState;
    this.#stinger = null;
    for (const key of Object.keys(this.#lastActiveS) as Sustained[]) {
      this.#lastActiveS[key] = -Infinity;
    }
    this.#mortal.clear();
    for (const ship of snapshot.ships) if (!isLive(ship)) this.#mortal.add(ship.id);
    this.#lastContactS = -Infinity;
    this.#periscopeWasUp = snapshot.submarine.periscopeRaised;
  }

  /** Advances by `dtS` real seconds and returns the mood that should be playing. */
  update(snapshot: SimulationSnapshot, dtS: number): MusicMood {
    this.#clockS += Math.min(MUSIC_DIRECTOR.maxStepS, Math.max(0, dtS));
    const now = this.#clockS;
    const sub = snapshot.submarine;
    const phase = snapshot.diveState;
    const previousPhase = this.#phase;
    this.#phase = phase;

    if (sub.pressure?.imploded) return 'lost';

    if (phase === 'crashDiving' && previousPhase !== 'crashDiving') this.#trigger('crashDive');
    else if (
      (phase === 'preparingDive' || phase === 'diving') &&
      previousPhase !== null &&
      SURFACE_PHASES.has(previousPhase)
    ) {
      this.#trigger('dive');
    }
    // In a pack battle the score follows this boat's own fight, not every distant one.
    const nearby = (at: Vec2): boolean =>
      !snapshot.wolfpack ||
      Math.hypot(at.x - sub.positionM.x, at.z - sub.positionM.z) <= MUSIC_DIRECTOR.packRangeM;
    for (const ship of snapshot.ships) {
      if (isLive(ship) || this.#mortal.has(ship.id)) continue;
      this.#mortal.add(ship.id);
      if (nearby(ship.positionM)) this.#trigger('victory');
    }

    // Nearest live ship: range, and how fast we close on it.
    let rangeM = Infinity;
    let closingMps = 0;
    const subVx = Math.sin(sub.headingDeg * DEG) * sub.speedMps;
    const subVz = Math.cos(sub.headingDeg * DEG) * sub.speedMps;
    for (const ship of snapshot.ships) {
      if (!isLive(ship)) continue;
      const role = ship.role ?? getVesselClassConfig(ship.shipClass).role;
      if (
        role !== 'merchant' &&
        ship.ai &&
        COMBAT_STATES.has(ship.ai.state) &&
        nearby(ship.positionM)
      ) {
        this.#lastActiveS.destroyerCombat = now;
      }
      const dx = ship.positionM.x - sub.positionM.x;
      const dz = ship.positionM.z - sub.positionM.z;
      const distance = Math.hypot(dx, dz);
      if (distance >= rangeM) continue;
      rangeM = distance;
      const relVx = subVx - Math.sin(ship.headingDeg * DEG) * ship.speedMps;
      const relVz = subVz - Math.cos(ship.headingDeg * DEG) * ship.speedMps;
      closingMps = distance > 0 ? (relVx * dx + relVz * dz) / distance : 0;
    }

    const submerged = !SURFACE_PHASES.has(phase);
    const periscopeUp = sub.periscopeRaised && submerged;
    if (
      periscopeUp &&
      !this.#periscopeWasUp &&
      rangeM <= MUSIC_DIRECTOR.contactRangeM &&
      now - this.#lastContactS >= MUSIC_DIRECTOR.contactCooldownS
    ) {
      this.#lastContactS = now;
      this.#trigger('contact');
    }
    this.#periscopeWasUp = periscopeUp;

    const stress = sub.pressure?.stressLevel ?? 'none';
    if (stress !== 'none') this.#lastActiveS.hullDanger = now;
    if (snapshot.torpedoes.some((torpedo) => nearby(torpedo.positionM)))
      this.#lastActiveS.attack = now;
    if (sub.torpedoDoorState !== 'CLOSED') this.#lastActiveS.tension = now;
    if (rangeM <= MUSIC_DIRECTOR.chaseRangeM && closingMps >= MUSIC_DIRECTOR.chaseMinClosingMps) {
      this.#lastActiveS.chase = now;
    }

    if (this.#stinger && now > this.#stinger.untilS) this.#stinger = null;
    for (const mood of PRIORITY) {
      if (!this.#isActive(mood, now)) continue;
      // A stronger mood took over: the outranked stinger is spent, not resumed later.
      if (this.#stinger && this.#stinger.mood !== mood) this.#stinger = null;
      return mood;
    }
    this.#stinger = null;
    return submerged ? 'submergedCalm' : 'surfaceCalm';
  }

  #isActive(mood: MusicMood, now: number): boolean {
    if (mood in MUSIC_DIRECTOR.releaseS) {
      const key = mood as Sustained;
      return now - this.#lastActiveS[key] <= MUSIC_DIRECTOR.releaseS[key];
    }
    return this.#stinger?.mood === mood;
  }

  #trigger(mood: Stinger): void {
    const current = this.#stinger;
    if (current && PRIORITY.indexOf(current.mood) < PRIORITY.indexOf(mood)) return;
    this.#stinger = { mood, untilS: this.#clockS + MUSIC_DIRECTOR.holdS[mood] };
  }
}
