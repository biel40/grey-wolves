import { NAVAL_FX_CONFIG } from './naval/navalFxConfig.ts';
import { WAVE_COUNT } from './waves.ts';

// Both shaders supply the same focus, time and packed wave uniforms.
export const OCEAN_WAVE_GLSL = /* glsl */ `
struct OceanWaveSample {
  vec3 displacement;
  vec2 direction;
  float verticalSlope;
  float horizontalSlope;
  float fadedAmplitude;
};

float oceanWaveGlobalFade(float radialDistance) {
  return 1.0 - smoothstep(1400.0, 3800.0, radialDistance);
}

OceanWaveSample sampleOceanWave(
  vec4 dirAmp, vec4 freq, vec2 restXZ, float radialDistance, float globalFade
) {
  if (freq.w <= 0.0 || dirAmp.z == 0.0) {
    return OceanWaveSample(vec3(0.0), vec2(0.0), 0.0, 0.0, 0.0);
  }
  // Fade short waves before the ocean grid can no longer resolve them.
  float waveFade = 1.0 - smoothstep(freq.w * 10.0, freq.w * 26.0, radialDistance);
  float amplitude = dirAmp.z * (waveFade * globalFade);
  float horizontalAmplitude = dirAmp.w * amplitude;
  float phase = freq.x * dot(dirAmp.xy, restXZ) - freq.y * uTime + freq.z;
  float s = sin(phase);
  float c = cos(phase);
  vec2 horizontal = dirAmp.xy * horizontalAmplitude * c;
  return OceanWaveSample(
    vec3(horizontal.x, amplitude * s, horizontal.y), dirAmp.xy,
    freq.x * amplitude * c, freq.x * horizontalAmplitude * s, dirAmp.z * waveFade
  );
}
`;

export const OCEAN_WAVE_HEIGHT_GLSL = /* glsl */ `
vec3 oceanWaveDisplacement(vec2 restXZ) {
  float radialDistance = length(restXZ - uFocusPos);
  float globalFade = oceanWaveGlobalFade(radialDistance);
  vec3 displacement = vec3(0.0);
  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    OceanWaveSample wave = sampleOceanWave(
      uWaveDirAmp[i], uWaveFreq[i], restXZ, radialDistance, globalFade
    );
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

    // Expanding circular blast swell ring racing outward across the waves.
    float rr = r - nb.z;
    float ringSpread = 7.5 + nb.z * 0.14;
    float ringEnv = exp(-(rr * rr) / (ringSpread * ringSpread)) * nb.w;
    float kRing = 0.42;
    float ringH = nd.x * 0.42 * ringEnv * cos(rr * kRing) * dispScale;

    blast.height += domeH + ringH;
    blast.crest = max(blast.crest, clamp((abs(domeH) + abs(ringH)) * 0.55, 0.0, 0.65));

    // Radial height derivative projected onto X and Z for smooth blast-wave lighting.
    vec2 rDir = d / max(r, 0.25);
    float dDomeDr =
      -nd.x * 0.55 * domeEnv * (2.0 * rn / domeR) * (1.55 - 0.55 * rn * rn) * dispScale;
    float dRingDr = -nd.x * 0.42 * ringEnv * (
      kRing * sin(rr * kRing) + (2.0 * rr / (ringSpread * ringSpread)) * cos(rr * kRing)
    ) * dispScale;
    blast.slope += rDir * (dDomeDr + dRingDr);
  }
  return blast;
}
`;
