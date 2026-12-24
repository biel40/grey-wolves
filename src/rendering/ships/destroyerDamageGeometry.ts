import { clamp } from '../../simulation/math.ts';
import type { HullBreachSite } from '../../simulation/structuralDamage.ts';
import type { MeshData } from '../uboat/meshBuilder.ts';
import {
  DESTROYER_DIMENSIONS,
  DESTROYER_SECTION_PROFILE,
  type DestroyerLodData,
} from './destroyerGeometry.ts';
import {
  cutMeshOpening,
  mergeMeshData,
  type HullSectionProfile,
  type MeshOpening,
} from './hullFracture.ts';

const DAMAGE_GEOMETRY = Object.freeze({
  deckDamageThreshold: 0.52,
  criticalDamageThreshold: 0.85,
  torpedoOpeningM: [2.15, 5.0] as const,
  shellOpeningM: [0.32, 0.66] as const,
  deckOpeningM: [2.75, 4.9] as const,
  severeDamageScale: 1.32,
  severeSideOpeningRiseM: 1.1,
  foldedPlateDepthM: 1.5,
  fittingsBlastRadiusM: [4.2, 3.6, 6.8] as const,
  fittingsBuckleM: 0.85,
});

export type GeometryDamageSeverity = 1 | 2 | 3;

export function geometryDamageSeverity(
  visualDamage: number,
  breaches: number,
): GeometryDamageSeverity {
  if (breaches >= 2 && visualDamage >= DAMAGE_GEOMETRY.criticalDamageThreshold) return 3;
  return visualDamage >= DAMAGE_GEOMETRY.deckDamageThreshold ? 2 : 1;
}

export interface DestroyerGeometryDamage {
  readonly site: HullBreachSite;
  readonly severity: GeometryDamageSeverity;
}

/**
 * Produces a persistent visual variant of one LOD. Called at damage transitions only, from
 * the original model and the bounded damage sites in the simulation. The same geometry
 * can then be split at the failed joint without moving or replacing the existing wounds.
 */
export function damageDestroyerLod(
  intact: DestroyerLodData,
  damage: readonly DestroyerGeometryDamage[],
  sectionProfile: HullSectionProfile = DESTROYER_SECTION_PROFILE,
  halfLengthM: number = DESTROYER_DIMENSIONS.halfLengthM,
): DestroyerLodData {
  const torn: MeshData[] = [];
  const meshes = [];
  for (const mesh of intact.meshes) {
    let data: MeshData | null = mesh.data;
    for (const wound of damage) {
      if (!data) break;
      const { site, severity } = wound;
      const { localX, localY, localZ, kind } = site;
      const deck = sectionProfile.deckY(localZ);
      const keel = sectionProfile.keelY(localZ);
      if (mesh.material === 'hull' && (kind === 'torpedo' || localY <= deck)) {
        const underKeel = localY < keel && Math.abs(localX) < 1;
        const rise =
          kind === 'torpedo' && severity === 3 ? DAMAGE_GEOMETRY.severeSideOpeningRiseM : 0;
        const opening = openingFor(
          wound,
          underKeel ? 'y' : 'x',
          underKeel ? -1 : localX >= 0 ? 1 : -1,
          underKeel ? localX : clamp(localY + rise, keel + 0.65, deck - 0.5),
          kind === 'torpedo' ? DAMAGE_GEOMETRY.torpedoOpeningM : DAMAGE_GEOMETRY.shellOpeningM,
          halfLengthM,
        );
        const result = cutMeshOpening(data, opening);
        data = result.shell;
        if (result.torn) torn.push(result.torn);
      } else if (mesh.material === 'deck' && kind === 'torpedo') {
        // Torpedo blast tears & collapses the deck edge above the breach (smaller at severity 1).
        const width = sectionProfile.halfWidth(localZ, deck - 0.05);
        const deckScale = severity === 1 ? 0.68 : 1;
        const deckRadii: readonly [number, number] = [
          DAMAGE_GEOMETRY.deckOpeningM[0] * deckScale,
          DAMAGE_GEOMETRY.deckOpeningM[1] * deckScale,
        ];
        const opening = openingFor(
          wound,
          'y',
          1,
          clamp(localX * 0.62, -width * 0.56, width * 0.56),
          deckRadii,
          halfLengthM,
        );
        const result = cutMeshOpening(data, opening);
        data = result.shell;
        if (result.torn) torn.push(result.torn);
      } else if (mesh.material === 'superstructure' || mesh.material === 'palette') {
        data = damageFittings(data, wound, deck);
      }
    }
    if (data) meshes.push(data === mesh.data ? mesh : { material: mesh.material, data });
  }
  if (torn.length > 0) meshes.push({ material: 'damage' as const, data: mergeMeshData(torn) });
  const triangles = meshes.reduce((sum, mesh) => sum + mesh.data.indices.length / 3, 0);
  return { meshes, triangles };
}

function openingFor(
  { site, severity }: DestroyerGeometryDamage,
  axis: 'x' | 'y',
  side: 1 | -1,
  transverseM: number,
  radii: readonly [number, number],
  halfLengthM: number,
): MeshOpening {
  const power = clamp(Math.sqrt(site.power), 0.55, 1.4);
  const extent = power * (severity === 3 ? DAMAGE_GEOMETRY.severeDamageScale : 1);
  // Keep breach longitudinal span strictly inside the hull ends (bow/stern transom).
  const maxLongitudinalM = Math.max(1.2, halfLengthM - 0.75 - Math.abs(site.localZ));
  return {
    axis,
    side,
    transverseM,
    zM: site.localZ,
    transverseRadiusM: radii[0] * extent,
    longitudinalRadiusM: Math.min(radii[1] * extent, maxLongitudinalM),
    depthM: DAMAGE_GEOMETRY.foldedPlateDepthM * extent * (site.kind === 'torpedo' ? 1 : 0.2),
    seed: Math.round(site.localZ * 9 + site.localY * 7 + site.localX * 5 + (axis === 'y' ? 43 : 0)),
  };
}

/** Warps torn fittings and scorches the attached steel. Small fittings within the blast are lost. */
function damageFittings(
  data: MeshData,
  { site, severity }: DestroyerGeometryDamage,
  deckY: number,
): MeshData {
  const torpedo = site.kind === 'torpedo';
  const [radiusX, radiusY, radiusZ] = DAMAGE_GEOMETRY.fittingsBlastRadiusM;
  const originX = torpedo ? site.localX * 0.48 : site.localX;
  const originY = torpedo ? deckY + 1.1 : site.localY;
  const scale = torpedo ? (severity === 3 ? 1.32 : severity === 2 ? 1.05 : 0.72) : 0.42;
  let positions: Float32Array | undefined;
  let colors: Float32Array | undefined;
  const distances = new Float32Array(data.positions.length / 3);
  for (let i = 0; i < distances.length; i++) {
    const o = 3 * i;
    const x = data.positions[o] ?? 0;
    const y = data.positions[o + 1] ?? 0;
    const z = data.positions[o + 2] ?? 0;
    const dx = (x - originX) / (radiusX * scale);
    const dy = (y - originY) / (radiusY * scale);
    const dz = (z - site.localZ) / (radiusZ * scale);
    const inside = clamp(1 - dx * dx - dy * dy - dz * dz, 0, 1);
    distances[i] = inside;
    if (inside <= 0) continue;
    positions ??= data.positions.slice();
    colors ??= data.colors.slice();
    const buckle = inside * DAMAGE_GEOMETRY.fittingsBuckleM * scale;
    positions[o] = x + buckle * Math.sign(dx);
    positions[o + 1] = y - buckle;
    positions[o + 2] = z + buckle * Math.sign(dz);
    const shade = 1 - inside * 0.76;
    for (let c = 0; c < 3; c++) colors[i * 4 + c] = (colors[i * 4 + c] ?? 1) * shade;
  }
  if (!positions || !colors) return data;
  const kept = [];
  const loss = torpedo && severity === 3 ? 0.56 : 0.83;
  for (let i = 0; i < data.indices.length; i += 3) {
    const a = data.indices[i] ?? 0;
    const b = data.indices[i + 1] ?? 0;
    const c = data.indices[i + 2] ?? 0;
    if (Math.min(distances[a] ?? 0, distances[b] ?? 0, distances[c] ?? 0) < loss) {
      kept.push(a, b, c);
    }
  }
  return { ...data, positions, colors, indices: Uint32Array.from(kept) };
}
