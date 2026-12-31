import { NAVAL_FX_CONFIG } from './naval/navalFxConfig.ts';
import { OCEAN_GRID_OUTER_EXPONENT, OCEAN_WAVE_LOD } from './oceanGrid.ts';
import { WAVE_COUNT } from './waves.ts';

const glslFloat = (value: number): string => (Number.isInteger(value) ? `${value}.0` : `${value}`);
const LOD = OCEAN_WAVE_LOD;

// Hosts declare uTime, uFocusPos, uOceanGrid and the packed wave uniforms.
// uOceanGrid = (innerRadiusM, cellSizeM, linearOuterM, extraOuterM) from `computeOceanGridLayout`.
export const OCEAN_WAVE_GLSL = /* glsl */ `
struct OceanWaveSample {
  vec3 displacement;
  vec2 direction;
  float verticalSlope;
  float horizontalSlope;
};

float oceanGridSpacingAt(float offsetM) {
  const float p = ${glslFloat(OCEAN_GRID_OUTER_EXPONENT)};
  float c = offsetM - uOceanGrid.x;
  if (c <= 0.0) return uOceanGrid.y;
  float lin = uOceanGrid.z;
  float extra = max(uOceanGrid.w, 0.0001);
  float u = min(1.0, min(c / lin, pow(c / extra, 1.0 / p)));
  for (int i = 0; i < 3; i++) {
    float up = pow(u, p - 1.0);
    u = max(0.0, u - (lin * u + extra * up * u - c) / (lin + p * extra * up));
  }
  u = min(u, 1.0);
  return uOceanGrid.y * (1.0 + p * extra / lin * pow(u, p - 1.0));
}

// Mirrors oceanGridCellSizeM: conservative local grid spacing at an offset from the grid centre.
float oceanGridCellSize(vec2 offsetXZ) {
  float c = max(abs(offsetXZ.x), abs(offsetXZ.y));
  return oceanGridSpacingAt(c + oceanGridSpacingAt(c));
}

// Mirrors oceanGeometryWaveWeight: drop a wave before the grid aliases it.
float oceanGeometryWaveWeight(float wavelength, float cellSize) {
  return smoothstep(
    ${glslFloat(LOD.geometryMinSamples)}, ${glslFloat(LOD.geometryFullSamples)}, wavelength / cellSize
  );
}

OceanWaveSample sampleOceanWave(vec4 dirAmp, vec4 freq, vec2 restXZ, float cellSize) {
  if (freq.w <= 0.0 || dirAmp.z == 0.0) {
    return OceanWaveSample(vec3(0.0), vec2(0.0), 0.0, 0.0);
  }
  float amplitude = dirAmp.z * oceanGeometryWaveWeight(freq.w, cellSize);
  float horizontalAmplitude = dirAmp.w * amplitude;
  float phase = freq.x * dot(dirAmp.xy, restXZ) - freq.y * uTime + freq.z;
  float s = sin(phase);
  float c = cos(phase);
  vec2 horizontal = dirAmp.xy * horizontalAmplitude * c;
  return OceanWaveSample(
    vec3(horizontal.x, amplitude * s, horizontal.y), dirAmp.xy,
    freq.x * amplitude * c, freq.x * horizontalAmplitude * s
  );
}
`;

// Height slope of the waves the grid could not displace, shaded per pixel and faded by the
// pixel footprint so the far field converges instead of shimmering.
// `height` and `fullAmplitude` ignore the grid: whitecaps taken from the displaced waves alone
// would move with the camera.
export const OCEAN_RESIDUAL_WAVE_GLSL = /* glsl */ `
vec2 oceanResidualWaveSlope(
  vec2 restXZ, float cellSize, float footprint, out float height, out float fullAmplitude
) {
  vec2 slope = vec2(0.0);
  height = 0.0;
  fullAmplitude = 0.0;
  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    vec4 dirAmp = uWaveDirAmp[i];
    vec4 freq = uWaveFreq[i];
    if (freq.w <= 0.0) continue;
    fullAmplitude += abs(dirAmp.z);
    float pixelWeight = smoothstep(
      ${glslFloat(LOD.pixelMinSamples)}, ${glslFloat(LOD.pixelFullSamples)}, freq.w / footprint
    );
    if (pixelWeight <= 0.001) continue;
    float phase = freq.x * dot(dirAmp.xy, restXZ) - freq.y * uTime + freq.z;
    height += dirAmp.z * sin(phase) * pixelWeight;
    float w = (1.0 - oceanGeometryWaveWeight(freq.w, cellSize)) * pixelWeight;
    slope += dirAmp.xy * (freq.x * dirAmp.z * cos(phase) * w);
  }
  return slope;
}
`;

export const OCEAN_WAVE_HEIGHT_GLSL = /* glsl */ `
vec3 oceanWaveDisplacement(vec2 restXZ) {
  float cellSize = oceanGridCellSize(restXZ - uFocusPos);
  vec3 displacement = vec3(0.0);
  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    OceanWaveSample wave = sampleOceanWave(uWaveDirAmp[i], uWaveFreq[i], restXZ, cellSize);
    displacement += wave.displacement;
  }
  return displacement;
}

// Solve restXZ + horizontal displacement(restXZ) = worldXZ before sampling Y.
vec2 oceanWaveRestPosition(vec2 worldXZ) {
  vec2 restXZ = worldXZ;
  for (int i = 0; i < 4; i++) {
    restXZ = worldXZ - oceanWaveDisplacement(restXZ).xz;
  }
  return restXZ;
}
`;

export const OCEAN_BLAST_GLSL = /* glsl */ `
struct OceanBlastSample {
  float height;
  vec2 slope;
  float crest;
};

OceanBlastSample oceanBlastDisplacement(vec2 restXZ) {
  OceanBlastSample blast = OceanBlastSample(0.0, vec2(0.0), 0.0);
  float dispScale = mix(0.45, 1.0, uDetailLevel);
  for (int i = 0; i < ${NAVAL_FX_CONFIG.maxFoamPatches}; i++) {
    vec4 nd = uNavalD[i];
    if (nd.x <= 0.005 || nd.w < 0.5) continue;
    vec4 na = uNavalA[i];
    vec4 nb = uNavalB[i];
    vec2 d = restXZ - na.xy;
    float r = length(d);
    if (r > nb.z + 45.0) continue;

    // Central dome/crater-rim heave beneath the erupting water column.
    float domeR = max(5.5, na.z * 0.34);
    float rn = r / domeR;
    float domeEnv = exp(-rn * rn);
    float domeH = nd.x * 0.55 * domeEnv * (1.0 - 0.55 * rn * rn) * dispScale;

    // Expanding circular dispersive wave train: primary blast swell crest + trailing secondary
    // concentric ripples strictly bounded inside a localized Gaussian envelope (never alters global ocean).
    float rr = r - nb.z;
    float ringSpread = 7.8 + nb.z * 0.15;
    float ringEnv = exp(-(rr * rr) / (ringSpread * ringSpread)) * nb.w;
    float kRing = 0.42;
    float primaryH = nd.x * 0.42 * ringEnv * cos(rr * kRing) * dispScale;

    // Secondary dispersive trailing ripple behind the main wavefront (shorter wavelength, gentler decay).
    float rr2 = r - max(2.0, nb.z * 0.72);
    float ringSpread2 = 6.2 + nb.z * 0.12;
    float ringEnv2 = exp(-(rr2 * rr2) / (ringSpread2 * ringSpread2)) * nb.w * 0.52;
    float kRing2 = 0.76;
    float trailH = nd.x * 0.24 * ringEnv2 * cos(rr2 * kRing2) * dispScale;

    float ringH = primaryH + trailH;
    blast.height += domeH + ringH;
    blast.crest = max(blast.crest, clamp((abs(domeH) + abs(ringH)) * 0.58, 0.0, 0.68));

    // Radial height derivative projected onto X and Z for smooth blast-wave lighting & Snell refraction.
    vec2 rDir = d / max(r, 0.25);
    float dDomeDr =
      -nd.x * 0.55 * domeEnv * (2.0 * rn / domeR) * (1.55 - 0.55 * rn * rn) * dispScale;
    float dRingDr1 = -nd.x * 0.42 * ringEnv * (
      kRing * sin(rr * kRing) + (2.0 * rr / (ringSpread * ringSpread)) * cos(rr * kRing)
    ) * dispScale;
    float dRingDr2 = -nd.x * 0.24 * ringEnv2 * (
      kRing2 * sin(rr2 * kRing2) + (2.0 * rr2 / (ringSpread2 * ringSpread2)) * cos(rr2 * kRing2)
    ) * dispScale;
    blast.slope += rDir * (dDomeDr + dRingDr1 + dRingDr2);
  }
  return blast;
}
`;
