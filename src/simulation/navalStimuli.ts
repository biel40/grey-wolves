import { NO_BOATS, type Boat } from './boats.ts';
import { clamp } from './math.ts';
import {
  DEFAULT_NAVAL_EXPLOSION_CONFIG,
  DEFAULT_NAVAL_SMOKE_CONFIG,
  type NavalExplosionStimulusConfig,
  type NavalSmokeConfig,
} from './navalAiConfig.ts';
import type { ArtilleryEvent } from './navalArtillery.ts';
import type { ImpactEvent, NavalShipState, SubmarineState, Vec2 } from './types.ts';

/**
 * Lightweight logical world stimuli for Naval AI perception (pure TypeScript).
 *
 * Completely decoupled from Babylon particle systems and graphics quality presets:
 * smoke plumes, explosions, gunfire flashes and damaged-vessel cues live as compact
 * simulation records derived directly from vessel physics, fire/damage states and
 * combat events. Perception behaves identically on `low`, `medium` and `high` graphics.
 */

export const SMOKE_SOURCE_KINDS = ['funnel', 'fire', 'damage', 'explosion'] as const;
export type SmokeSourceKind = (typeof SMOKE_SOURCE_KINDS)[number];

export interface NavalSmokeStimulus {
  readonly id: string;
  readonly sourceKind: SmokeSourceKind;
  /** Originating vessel id when tied to a hull (null for standalone/drifting explosion plumes). */
  readonly sourceEntityId: string | null;
  readonly positionM: Vec2;
  /** Logical plume footprint radius, m. */
  readonly radiusM: number;
  /** Effective vertical column height for horizon/LOS visibility, m. */
  readonly heightM: number;
  /** Normalized plume density / visual prominence in (0, 1]. */
  readonly intensity: number;
  readonly createdAtS: number;
  /** Finite expiry for transient plumes (e.g. post-explosion columns); null while source persists. */
  readonly expiresAtS: number | null;
}

export const EXPLOSION_STIMULUS_KINDS = [
  'torpedoImpact',
  'shellImpact',
  'gunfire',
  'depthCharge',
] as const;
export type ExplosionStimulusKind = (typeof EXPLOSION_STIMULUS_KINDS)[number];

export interface NavalExplosionStimulus {
  readonly id: string;
  readonly kind: ExplosionStimulusKind;
  /** Entity that fired or was struck (never leaked directly to enemy identification unless seen). */
  readonly sourceEntityId: string | null;
  readonly positionM: Vec2;
  /** Normalized flash/concussion prominence in (0, 1]. */
  readonly intensity: number;
  readonly visualRangeM: number;
  readonly acousticRangeM: number;
  readonly createdAtS: number;
  readonly expiresAtS: number;
}

export interface WorldStimuliState {
  readonly smokePlumes: readonly NavalSmokeStimulus[];
  readonly explosions: readonly NavalExplosionStimulus[];
  readonly lastImpactId: number;
  readonly lastArtilleryEventId: number;
  readonly lastDepthChargeEventId: number;
  readonly nextManualId: number;
}

export const EMPTY_WORLD_STIMULI: WorldStimuliState = Object.freeze({
  smokePlumes: Object.freeze([]),
  explosions: Object.freeze([]),
  lastImpactId: 0,
  lastArtilleryEventId: 0,
  lastDepthChargeEventId: 0,
  nextManualId: 1,
});

export interface DepthChargeStimulusEvent {
  readonly id: number;
  readonly kind: 'drop' | 'waterEntry' | 'detonation';
  readonly shipId: string;
  readonly positionM: Vec2;
  readonly depthM: number;
  readonly timeS: number;
}

export interface StepWorldStimuliInput {
  readonly current: WorldStimuliState;
  readonly ships: readonly NavalShipState[];
  readonly submarine: SubmarineState;
  readonly allies?: readonly Boat[];
  readonly impacts: readonly ImpactEvent[];
  readonly artilleryEvents: readonly ArtilleryEvent[];
  readonly depthChargeEvents?: readonly DepthChargeStimulusEvent[];
  readonly timeS: number;
  readonly dtS: number;
  readonly smokeConfig?: NavalSmokeConfig;
  readonly explosionConfig?: NavalExplosionStimulusConfig;
}

/** Spawns a standalone logical smoke column (used by scenarios, explosions or debug tools). */
export function addSmokeStimulus(
  current: WorldStimuliState,
  input: {
    readonly positionM: Vec2;
    readonly sourceKind?: SmokeSourceKind;
    readonly sourceEntityId?: string | null;
    readonly intensity?: number;
    readonly heightM?: number;
    readonly radiusM?: number;
    readonly durationS?: number;
  },
  timeS: number,
  smokeConfig: NavalSmokeConfig = DEFAULT_NAVAL_SMOKE_CONFIG,
): WorldStimuliState {
  const kind: SmokeSourceKind = input.sourceKind ?? 'explosion';
  const defaultHeight =
    kind === 'explosion'
      ? smokeConfig.explosionHeightM
      : kind === 'fire'
        ? smokeConfig.fireHeightM
        : kind === 'damage'
          ? smokeConfig.damageHeightM
          : smokeConfig.funnelHeightM;
  const durationS =
    input.durationS !== undefined && Number.isFinite(input.durationS) && input.durationS > 0
      ? input.durationS
      : smokeConfig.explosionSmokeDurationS;
  const plume: NavalSmokeStimulus = Object.freeze({
    id: `smoke:manual:${current.nextManualId}`,
    sourceKind: kind,
    sourceEntityId: input.sourceEntityId ?? null,
    positionM: Object.freeze({ x: input.positionM.x, z: input.positionM.z }),
    radiusM: Math.max(8, input.radiusM ?? 24),
    heightM: Math.max(6, input.heightM ?? defaultHeight),
    intensity: clamp(input.intensity ?? 0.9, 0.1, 1),
    createdAtS: timeS,
    expiresAtS: timeS + durationS,
  });
  const next = [...current.smokePlumes, plume];
  const capped =
    next.length > smokeConfig.maxActivePlumes
      ? next.slice(next.length - smokeConfig.maxActivePlumes)
      : next;
  return Object.freeze({
    ...current,
    smokePlumes: Object.freeze(capped),
    nextManualId: current.nextManualId + 1,
  });
}

/**
 * Updates logical smoke columns and explosion stimuli deterministically on the fixed
 * simulation tick. Rebuilds active hull-attached plumes (underway funnels, ship fires,
 * damaged ships) and advances drifting transient plumes/explosions from combat events.
 */
export function stepWorldStimuli(input: StepWorldStimuliInput): WorldStimuliState {
  const smokeCfg = input.smokeConfig ?? DEFAULT_NAVAL_SMOKE_CONFIG;
  const expCfg = input.explosionConfig ?? DEFAULT_NAVAL_EXPLOSION_CONFIG;
  const { current, ships, submarine, impacts, artilleryEvents, timeS, dtS } = input;
  const dcEvents = input.depthChargeEvents ?? [];

  // 1. Keep and age transient (finite-expiry) smoke plumes with gentle wind drift.
  const transientPlumes: NavalSmokeStimulus[] = [];
  for (let i = 0; i < current.smokePlumes.length; i++) {
    const plume = current.smokePlumes[i];
    if (!plume || plume.expiresAtS === null) continue;
    if (timeS >= plume.expiresAtS) continue;
    const totalLife = Math.max(1, plume.expiresAtS - plume.createdAtS);
    const remainingFrac = clamp((plume.expiresAtS - timeS) / totalLife, 0, 1);
    const driftX = smokeCfg.windDriftX * dtS;
    const driftZ = smokeCfg.windDriftZ * dtS;
    transientPlumes.push(
      Object.freeze({
        ...plume,
        positionM: Object.freeze({
          x: plume.positionM.x + driftX,
          z: plume.positionM.z + driftZ,
        }),
        intensity: clamp(plume.intensity * (0.985 + 0.015 * remainingFrac), 0.08, 1),
      }),
    );
  }

  const activeExplosions: NavalExplosionStimulus[] = [];
  for (let i = 0; i < current.explosions.length; i++) {
    const exp = current.explosions[i];
    if (!exp || timeS >= exp.expiresAtS) continue;
    activeExplosions.push(exp);
  }

  // 3. Ingest new torpedo impacts -> explosion flash/sound + post-explosion smoke column.
  let lastImpactId = current.lastImpactId;
  for (let i = 0; i < impacts.length; i++) {
    const imp = impacts[i];
    if (!imp || imp.id <= lastImpactId) continue;
    lastImpactId = Math.max(lastImpactId, imp.id);
    const power = clamp(imp.powerFraction ?? 1, 0.3, 1.5);
    activeExplosions.push(
      Object.freeze({
        id: `exp:torp:${imp.id}`,
        kind: 'torpedoImpact',
        sourceEntityId: imp.targetId,
        positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
        intensity: clamp(0.85 * power, 0.4, 1),
        visualRangeM: expCfg.torpedoVisualRangeM,
        acousticRangeM: expCfg.torpedoAcousticRangeM,
        createdAtS: timeS,
        expiresAtS: timeS + expCfg.torpedoDurationS,
      }),
    );
    transientPlumes.push(
      Object.freeze({
        id: `smoke:exp:torp:${imp.id}`,
        sourceKind: 'explosion',
        sourceEntityId: imp.targetId,
        positionM: Object.freeze({ x: imp.positionM.x, z: imp.positionM.z }),
        radiusM: 28,
        heightM: smokeCfg.explosionHeightM,
        intensity: clamp(0.88 * power, 0.45, 1),
        createdAtS: timeS,
        expiresAtS: timeS + smokeCfg.explosionSmokeDurationS,
      }),
    );
  }

  // 4. Ingest new artillery events (muzzle flashes & shell hits -> explosion & smoke cues).
  let lastArtilleryEventId = current.lastArtilleryEventId;
  for (let i = 0; i < artilleryEvents.length; i++) {
    const ev = artilleryEvents[i];
    if (!ev || ev.id <= lastArtilleryEventId) continue;
    lastArtilleryEventId = Math.max(lastArtilleryEventId, ev.id);
    if (ev.kind === 'fire') {
      activeExplosions.push(
        Object.freeze({
          id: `exp:gun:${ev.id}`,
          kind: 'gunfire',
          sourceEntityId: ev.shipId,
          positionM: Object.freeze({ x: ev.positionM.x, z: ev.positionM.z }),
          intensity: 0.72,
          visualRangeM: expCfg.gunfireVisualRangeM,
          acousticRangeM: expCfg.gunfireAcousticRangeM,
          createdAtS: timeS,
          expiresAtS: timeS + expCfg.gunfireDurationS,
        }),
      );
    } else if (ev.kind === 'shipHit' || ev.kind === 'submarineHit') {
      activeExplosions.push(
        Object.freeze({
          id: `exp:shell:${ev.id}`,
          kind: 'shellImpact',
          sourceEntityId: ev.targetId ?? null,
          positionM: Object.freeze({ x: ev.positionM.x, z: ev.positionM.z }),
          intensity: ev.fireIgnited ? 0.82 : 0.62,
          visualRangeM: expCfg.shellVisualRangeM,
          acousticRangeM: expCfg.shellAcousticRangeM,
          createdAtS: timeS,
          expiresAtS: timeS + expCfg.shellDurationS,
        }),
      );
      if (ev.fireIgnited) {
        transientPlumes.push(
          Object.freeze({
            id: `smoke:exp:shell:${ev.id}`,
            sourceKind: 'explosion',
            sourceEntityId: ev.targetId ?? null,
            positionM: Object.freeze({ x: ev.positionM.x, z: ev.positionM.z }),
            radiusM: 18,
            heightM: smokeCfg.fireHeightM * 0.85,
            intensity: 0.72,
            createdAtS: timeS,
            expiresAtS: timeS + smokeCfg.explosionSmokeDurationS * 0.65,
          }),
        );
      }
    }
  }

  // 5. Ingest depth-charge detonations as underwater explosion stimuli.
  let lastDepthChargeEventId = current.lastDepthChargeEventId;
  for (let i = 0; i < dcEvents.length; i++) {
    const ev = dcEvents[i];
    if (!ev || ev.id <= lastDepthChargeEventId) continue;
    lastDepthChargeEventId = Math.max(lastDepthChargeEventId, ev.id);
    if (ev.kind === 'detonation') {
      activeExplosions.push(
        Object.freeze({
          id: `exp:dc:${ev.id}`,
          kind: 'depthCharge',
          sourceEntityId: ev.shipId,
          positionM: Object.freeze({ x: ev.positionM.x, z: ev.positionM.z }),
          intensity: 0.78,
          visualRangeM: expCfg.depthChargeVisualRangeM,
          acousticRangeM: expCfg.depthChargeAcousticRangeM,
          createdAtS: timeS,
          expiresAtS: timeS + expCfg.depthChargeDurationS,
        }),
      );
    }
  }

  // 6. Synthesize live persistent smoke plumes from active vessels (fires, damage, funnels).
  const livePlumes: NavalSmokeStimulus[] = [];
  for (let i = 0; i < ships.length; i++) {
    const ship = ships[i];
    if (!ship || ship.damageState === 'sunk') continue;

    const fireIntensity = ship.artilleryDamage?.fireIntensity ?? 0;
    if (fireIntensity > 0.05) {
      livePlumes.push(
        Object.freeze({
          id: `smoke:fire:${ship.id}`,
          sourceKind: 'fire',
          sourceEntityId: ship.id,
          positionM: ship.positionM,
          radiusM: 18 + fireIntensity * 14,
          heightM: smokeCfg.fireHeightM * (0.55 + 0.45 * fireIntensity),
          intensity: clamp(0.35 + fireIntensity * 0.65, 0.25, 1),
          createdAtS: timeS,
          expiresAtS: null,
        }),
      );
    }

    if (ship.damageState === 'damaged' || ship.damageState === 'heavilyDamaged') {
      const heavy = ship.damageState === 'heavilyDamaged';
      livePlumes.push(
        Object.freeze({
          id: `smoke:damage:${ship.id}`,
          sourceKind: 'damage',
          sourceEntityId: ship.id,
          positionM: ship.positionM,
          radiusM: heavy ? 26 : 18,
          heightM: heavy ? smokeCfg.damageHeightM : smokeCfg.damageHeightM * 0.72,
          intensity: heavy ? 0.86 : 0.56,
          createdAtS: timeS,
          expiresAtS: null,
        }),
      );
    } else if (ship.speedMps >= smokeCfg.funnelMinSpeedMps) {
      const speedNorm = clamp(ship.speedMps / 12, 0.2, 1);
      livePlumes.push(
        Object.freeze({
          id: `smoke:funnel:${ship.id}`,
          sourceKind: 'funnel',
          sourceEntityId: ship.id,
          positionM: ship.positionM,
          radiusM: 14,
          heightM: smokeCfg.funnelHeightM * (0.7 + 0.3 * speedNorm),
          intensity: clamp(0.24 + 0.36 * speedNorm, 0.2, 0.62),
          createdAtS: timeS,
          expiresAtS: null,
        }),
      );
    }
  }

  // Surfaced U-boat running hard on diesels or burning from shellfire emits logical smoke (never when submerged!).
  const allies = input.allies ?? NO_BOATS;
  for (let i = -1; i < allies.length; i++) {
    const boatId = allies[i]?.id ?? 'submarine';
    const boat = allies[i]?.submarine ?? submarine;
    if (boat.depthM <= 6.5 && !boat.pressure?.imploded) {
      const subFire = boat.damage?.fireIntensity ?? 0;
      const subSmoke = boat.damage?.smokeIntensity ?? 0;
      if (subFire > 0.08 || subSmoke > 0.15) {
        const intensity = clamp(Math.max(subFire, subSmoke * 0.85), 0.2, 0.95);
        livePlumes.push(
          Object.freeze({
            id: `smoke:damage:${boatId}`,
            sourceKind: subFire > 0.15 ? 'fire' : 'damage',
            sourceEntityId: boatId,
            positionM: boat.positionM,
            radiusM: 12 + intensity * 10,
            heightM:
              (subFire > 0.15 ? smokeCfg.fireHeightM : smokeCfg.damageHeightM) *
              (0.45 + 0.4 * intensity),
            intensity,
            createdAtS: timeS,
            expiresAtS: null,
          }),
        );
      } else if (
        boat.dive.phase === 'surfaced' &&
        Math.abs(boat.speedMps) >= smokeCfg.subDieselSmokeMinSpeedMps
      ) {
        const speedNorm = clamp(Math.abs(boat.speedMps) / 9.0, 0.3, 1);
        livePlumes.push(
          Object.freeze({
            id: `smoke:funnel:${boatId}`,
            sourceKind: 'funnel',
            sourceEntityId: boatId,
            positionM: boat.positionM,
            radiusM: 10,
            heightM: 10 + 5 * speedNorm,
            intensity: clamp(0.22 + 0.24 * speedNorm, 0.18, 0.48),
            createdAtS: timeS,
            expiresAtS: null,
          }),
        );
      }
    }
  }

  const combinedPlumes = [...livePlumes, ...transientPlumes];
  const cappedPlumes =
    combinedPlumes.length > smokeCfg.maxActivePlumes
      ? combinedPlumes.slice(combinedPlumes.length - smokeCfg.maxActivePlumes)
      : combinedPlumes;
  const cappedExplosions =
    activeExplosions.length > expCfg.maxActiveExplosions
      ? activeExplosions.slice(activeExplosions.length - expCfg.maxActiveExplosions)
      : activeExplosions;

  return Object.freeze({
    smokePlumes: Object.freeze(cappedPlumes),
    explosions: Object.freeze(cappedExplosions),
    lastImpactId,
    lastArtilleryEventId,
    lastDepthChargeEventId,
    nextManualId: current.nextManualId,
  });
}
