import type { LightingPreset } from '../core/visualSettings.ts';
import { WOLFPACK_AIR } from '../simulation/aviationConfig.ts';
import { t, type MessageKey } from '../i18n/index.ts';
import {
  HAPPY_TIMES_CONFIG,
  WOLFPACK_CONFIG,
  type NavalGroupConfig,
} from '../simulation/config.ts';
import { wolfpackBoats, wolfpackConvoy } from './wolfpack.ts';
import { spawnNavalGroup, type NavalGroupComposition } from '../simulation/navalGroups.ts';
import { createGClassDestroyer } from '../simulation/ships.ts';
import type { SubmarineState, Vec2 } from '../simulation/types.ts';
import { TRAINING_SCENARIO, type Scenario } from './trainingScenario.ts';

export interface MissionDefinition {
  readonly id: string;
  readonly title: MessageKey;
  readonly subtitle?: MessageKey;
  readonly conditions?: MessageKey;
  readonly startTimeS?: number;
  readonly environment?: 'atlanticNight';
  readonly fogDensityAir?: number;
  readonly groupConfig?: NavalGroupConfig;
  readonly perception?: Scenario['perception'];
  readonly briefing: MessageKey;
  readonly location: MessageKey;
  readonly difficulty: MessageKey;
  readonly date: string;
  readonly thumbnail: string;
  readonly durationMin: readonly [number, number];
  readonly initialSubmarine: SubmarineState;
  readonly convoy: NavalGroupComposition;
  readonly objectives:
    | {
        readonly merchantGrt: number;
        readonly withdrawWestM: number;
        readonly optionalGrt?: number;
      }
    | {
        readonly merchantCount: number;
        readonly exceedGrt: number;
        readonly exitRadiusM: number;
        readonly withdrawM: number;
        readonly clearTimeS: number;
      };
  readonly sightingRangeM: number;
  /** BdU radio reports of the convoy, repeated until it is sighted, rounded to `gridM`. */
  readonly contactReports: { readonly intervalS: number; readonly gridM: number };
  readonly lighting: readonly { readonly atS: number; readonly preset: LightingPreset }[];
  readonly reinforcements?: {
    readonly callAtS: number;
    readonly delayS: number;
    readonly patrols: readonly {
      readonly id: string;
      readonly name: string;
      readonly positionM: Vec2;
    }[];
    readonly patrolLengthM: number;
    readonly speedMps: number;
    readonly transitS: number;
    readonly searchS: number;
    readonly alertSpeedFactor: number;
  };
}

/** The sandbox boat (surfaced, full load) placed at a mission's start position and course. */
function startingBoat(start: {
  readonly positionM: Vec2;
  readonly headingDeg: number;
  readonly speedMps?: number;
}) {
  return Object.freeze({
    ...TRAINING_SCENARIO.initialSubmarine,
    positionM: Object.freeze({ ...start.positionM }),
    headingDeg: start.headingDeg,
    targetHeadingDeg: start.headingDeg,
    speedMps: start.speedMps ?? 0,
    targetSpeedMps: start.speedMps ?? 0,
  });
}

export const MISSIONS = [
  {
    id: 'happy-times',
    title: 'mission.happy.title',
    briefing: 'mission.happy.briefing',
    location: 'mission.happy.location',
    difficulty: 'mission.standard',
    date: '1941-03-16',
    thumbnail: 'assets/missions/rockall.svg',
    ...HAPPY_TIMES_CONFIG,
    initialSubmarine: startingBoat(HAPPY_TIMES_CONFIG.start),
  },
  {
    id: 'wolfpack',
    title: 'mission.wolfpack.title',
    subtitle: 'mission.wolfpack.subtitle',
    briefing: 'mission.wolfpack.briefing',
    location: 'mission.wolfpack.location',
    difficulty: 'mission.high',
    conditions: 'mission.wolfpack.conditions',
    thumbnail: 'assets/missions/wolfpack.svg',
    ...WOLFPACK_CONFIG,
    convoy: wolfpackConvoy(),
    initialSubmarine: startingBoat(WOLFPACK_CONFIG.start),
  },
] as const satisfies readonly MissionDefinition[];

export function createMissionScenario(mission: MissionDefinition): Scenario {
  const { ships, group } = spawnNavalGroup(mission.convoy, mission.groupConfig);
  const support = mission.reinforcements;
  const patrols =
    support?.patrols.map(({ id, name, positionM }) =>
      createGClassDestroyer({
        id,
        name,
        positionM,
        headingDeg: 0,
        speedMps: support.speedMps,
        waypoints: [{ ...positionM, z: positionM.z + support.patrolLengthM }, positionM].map(
          (p) => ({
            ...p,
            speedMps: support.speedMps,
          }),
        ),
        loopPatrol: true,
        initialAiState: 'PATROL',
        fsmOverrides: {
          alertSpeedFactor: support.alertSpeedFactor,
          alertTransitMaxS: support.transitS,
          searchDurationS: support.searchS,
        },
      }),
    ) ?? [];
  return {
    id: mission.id,
    ...(mission.id === 'wolfpack'
      ? {
          aviation: {
            ...WOLFPACK_AIR,
            year: Number(mission.date.slice(0, 4)),
            scoutDatum: mission.convoy.originM,
          },
          wolfpack: wolfpackBoats(mission.convoy, mission.initialSubmarine),
        }
      : {}),
    mission,
    get title() {
      return t(mission.title);
    },
    get summary() {
      return t(mission.briefing);
    },
    initialLighting: mission.lighting[0]!.preset,
    initialSubmarine: mission.initialSubmarine,
    initialShips: [...ships, ...patrols],
    initialGroups: [group],
    ...(mission.groupConfig ? { groupConfig: mission.groupConfig } : {}),
    perception: {
      enabled: true,
      difficulty: 'standard',
      ...mission.perception,
      ...(mission.fogDensityAir ? { fogDensityAir: mission.fogDensityAir } : {}),
    },
    encounters: support
      ? [
          {
            id: mission.id,
            trigger: { kind: 'shipFoundering', shipIds: ships.map((s) => s.id) },
            responderIds: patrols.map((s) => s.id),
            tuning: { responseDelayS: support.delayS },
          },
        ]
      : [],
  };
}
