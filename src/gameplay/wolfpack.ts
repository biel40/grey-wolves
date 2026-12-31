import { WOLFPACK_CONFIG } from '../simulation/config.ts';
import {
  stationWorldPosition,
  type GroupMemberSpec,
  type NavalGroupComposition,
} from '../simulation/navalGroups.ts';
import type { SubmarineState } from '../simulation/types.ts';
import type { WolfpackSetup } from '../simulation/wolfpack.ts';

/** Convert a row-by-row manifest into fixed stations. Nothing is reindexed on a loss. */
export function wolfpackConvoy(): NavalGroupComposition {
  const { formation: f, groupConfig: g, start } = WOLFPACK_CONFIG;
  const { headingDeg, cruiseSpeedMps } = f;
  const originM = stationWorldPosition(start.positionM, headingDeg, {
    rightM: -f.playerSlot.rightM,
    forwardM: -f.playerSlot.forwardM,
  });
  const halfWidth = ((f.rows[0].length - 1) * g.columnSpacingM) / 2;
  const halfLength = ((f.rows.length - 1) * g.rowSpacingM) / 2;
  const members: GroupMemberSpec[] = [];
  for (const [row, ships] of f.rows.entries()) {
    for (const [column, convoyType] of ships.entries()) {
      const n = members.length;
      const variant =
        convoyType === 'small' || convoyType === 'rescue'
          ? 'coaster'
          : convoyType === 'tanker'
            ? 'tanker'
            : 'freighter';
      const prefix = convoyType === 'transport' ? 'HMT' : convoyType === 'tanker' ? 'MV' : 'SS';
      members.push({
        id: f.id + '-m' + (n + 1),
        name: prefix + ' ' + f.names[n],
        shipClass: 'merchantCargo',
        role: 'merchant',
        convoyType,
        variant,
        tonnageGrt: f.grt[convoyType],
        slot: {
          rightM: column * g.columnSpacingM - halfWidth + f.jitterM * Math.sin(13.71 * (n + 1)),
          forwardM: halfLength - row * g.rowSpacingM + f.jitterM * Math.cos(8.13 * (n + 1)),
        },
      });
    }
  }
  for (const [name, model, x, z] of f.escorts) {
    members.push({
      id: f.id + '-' + name.toLowerCase(),
      name: 'HMS ' + name,
      role: 'escort',
      shipClass: model === 'flower' ? 'gClassDestroyer' : model,
      convoyType: model === 'flower' ? 'flower' : 'destroyer',
      slot: {
        rightM: x * (halfWidth + g.screenDistanceM),
        forwardM: z * (halfLength + g.screenDistanceM),
      },
    });
  }
  return {
    id: f.id,
    name: f.name,
    originM,
    headingDeg,
    cruiseSpeedMps,
    loop: false,
    members,
    route: [stationWorldPosition(originM, headingDeg, { rightM: 0, forwardM: f.routeLengthM })],
  };
}

/** The other boats of the pack, on the surface and steering for the convoy's reported track. */
export function wolfpackBoats(convoy: NavalGroupComposition, boat: SubmarineState): WolfpackSetup {
  const { pack, contactReports, formation } = WOLFPACK_CONFIG;
  const { originM, headingDeg } = convoy;
  const grid = (v: number) => Math.round(v / contactReports.gridM) * contactReports.gridM;
  return {
    scatterM: pack.scatterM,
    briefing: {
      positionM: { x: grid(originM.x), z: grid(originM.z) },
      courseDeg: Math.round(headingDeg / 5) * 5,
      speedMps: formation.cruiseSpeedMps,
      timeS: 0,
    },
    boats: pack.stations.map(({ id, rightM, forwardM }) => {
      const positionM = stationWorldPosition(originM, headingDeg, { rightM, forwardM });
      const course = (Math.atan2(originM.x - positionM.x, originM.z - positionM.z) * 180) / Math.PI;
      return {
        id,
        submarine: {
          ...boat,
          positionM,
          headingDeg: course,
          targetHeadingDeg: course,
          speedMps: pack.speedMps,
          targetSpeedMps: pack.speedMps,
        },
      };
    }),
  };
}
