/**
 * Documented nominal data of the Type VIIC U-boat (source: uboat.net, "Technical information
 * for type VIIC"). These are historical facts, never tuned for gameplay: gameplay parameters
 * derived from them live in `config.ts` (`PropulsionConfig`, `SteeringConfig`) and say so.
 * A future boat class adds its own record of this shape.
 */
export interface SubmarineClassData {
  readonly name: string;
  readonly lengthOverallM: number;
  readonly beamOverallM: number;
  readonly draughtM: number;
  readonly displacementSurfacedT: number;
  readonly displacementSubmergedT: number;
  /** Total installed power: diesels (surfaced) and electric motors (submerged), hp. */
  readonly powerSurfacedHp: number;
  readonly powerSubmergedHp: number;
  readonly maxSpeedSurfacedKn: number;
  readonly maxSpeedSubmergedKn: number;
  readonly shafts: number;
  readonly rudders: number;
}

export const TYPE_VIIC: SubmarineClassData = Object.freeze({
  name: 'Type VIIC',
  lengthOverallM: 67.1,
  beamOverallM: 6.2,
  draughtM: 4.74,
  displacementSurfacedT: 769,
  displacementSubmergedT: 871,
  powerSurfacedHp: 3200,
  powerSubmergedHp: 750,
  maxSpeedSurfacedKn: 17.7,
  maxSpeedSubmergedKn: 7.6,
  shafts: 2,
  rudders: 2,
});
