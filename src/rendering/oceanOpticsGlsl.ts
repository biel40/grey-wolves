import { angularSpeed, DEFAULT_WAVE_COMPONENTS, waveNumber, type WaveComponent } from './waves.ts';

/**
 * Generates an analytical GLSL wave-height function from the exact shared wave spectrum so
 * waterline meniscus rendering, refraction clipping and per-fragment hull submersion always
 * stay synchronized with `sampleWaveHeight` and the displaced ocean mesh.
 */
export function buildWaveHeightGlsl(
  fnName: string,
  components: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
): string {
  const terms: string[] = [];
  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    if (!c || c.amplitudeM === 0) continue;
    const k = waveNumber(c.wavelengthM);
    const omega = angularSpeed(c.wavelengthM, c.speedScale);
    const amp = c.amplitudeM.toFixed(4);
    const kStr = k.toFixed(7);
    const dx = c.dirX.toFixed(5);
    const dz = c.dirZ.toFixed(5);
    const wStr = omega.toFixed(5);
    const phase = c.phaseRad.toFixed(4);
    terms.push(
      `  h += ${amp} * sin(${kStr} * (${dx} * xz.x + ${dz} * xz.y) - ${wStr} * t + ${phase});`,
    );
  }
  return `float ${fnName}(vec2 xz, float t) {\n  float h = 0.0;\n${terms.join('\n')}\n  return h;\n}`;
}

/**
 * Shared GLSL optical library used by:
 * - `UnderwaterOpticsPlugin` (all PBR & Standard ship, submarine, debris, torpedo & scorch materials)
 * - `SeabedRenderer` (custom ShaderMaterial)
 * - `Ocean` (surface & underside optical consistency)
 *
 * Guarantees identical Beer-Lambert spectral transmittance, directional North Atlantic
 * in-scattering, depth-dependent illumination, and shallow caustics across every object
 * and camera mode (orbit, chase, freeRoam, bridge, periscope) with zero duplication.
 */
export const OCEAN_OPTICS_UNIFORM_NAMES: readonly string[] = Object.freeze([
  'uOpticsCameraPos',
  'uOpticsSunDir',
  'uOpticsSunColor',
  'uOpticsExtinction',
  'uOpticsDepthExt',
  'uOpticsScatterShallow',
  'uOpticsScatterAbyss',
  'uOpticsAirFogColor',
  'uOpticsParamsA', // (turbidity, ambientDecayM, chromaticShiftM, surfaceTransmission)
  'uOpticsParamsB', // (minAmbientFloor, waterlineFeatherM, ambientIntensity, airFogDensity)
  'uOpticsParamsC', // (timeS, causticsIntensity, sunIntensity, waterClipMode)
  'uOpticsSurfaceY', // (camSurfaceY, approxWavePhase, waveAmpScale, focusWaveY)
  'uOpticsFarField', // colour of a bottomless water ray: what the pass shows where nothing is drawn
]);

/**
 * GLSL uniform declarations + pure optical functions.
 * Callers declare these once in fragment definitions and call the helpers directly.
 */
export const OCEAN_OPTICS_GLSL = /* glsl */ `
uniform vec3 uOpticsCameraPos;
uniform vec3 uOpticsSunDir;
uniform vec3 uOpticsSunColor;
uniform vec3 uOpticsExtinction;
uniform vec3 uOpticsDepthExt;
uniform vec3 uOpticsScatterShallow;
uniform vec3 uOpticsScatterAbyss;
uniform vec3 uOpticsAirFogColor;
uniform vec4 uOpticsParamsA; // (turbidity, ambientDecayM, chromaticShiftM, surfaceTransmission)
uniform vec4 uOpticsParamsB; // (minAmbientFloor, waterlineFeatherM, ambientIntensity, airFogDensity)
uniform vec4 uOpticsParamsC; // (timeS, causticsIntensity, sunIntensity, waterClipMode)
uniform vec4 uOpticsSurfaceY; // (camSurfaceY, timeS_unused, maxWaveHeight, unused)
uniform vec3 uOpticsFarField;

// Exact analytical ocean height derived from DEFAULT_WAVE_COMPONENTS.
// Keeps per-fragment waterline classification, refraction clipping and hull immersion coherent
// with the displaced ocean mesh.
${buildWaveHeightGlsl('opticsApproxWaveY')}

float opticsRefractedSunCos(float sunDirY) {
  float sunElev = clamp(-sunDirY, 0.0, 1.0);
  float sinAirSq = max(0.0, 1.0 - sunElev * sunElev);
  return sqrt(max(0.43, 1.0 - sinAirSq / 1.777));
}

// Decomposes ray from camera -> worldPos into (airPathM, underwaterPathM, camDepthM, objDepthM).
vec4 opticsPathDecomposition(vec3 camPos, vec3 worldPos, float surfaceY) {
  float dist = length(worldPos - camPos);
  float camDepth = surfaceY - camPos.y;
  float objDepth = surfaceY - worldPos.y;
  float airPath = 0.0;
  float waterPath = 0.0;
  if (camDepth <= 0.0 && objDepth <= 0.0) {
    airPath = dist;
  } else if (camDepth > 0.0 && objDepth > 0.0) {
    waterPath = dist;
  } else if (camDepth <= 0.0 && objDepth > 0.0) {
    float airFrac = -camDepth / max(0.0001, objDepth - camDepth);
    airPath = dist * airFrac;
    waterPath = dist * (1.0 - airFrac);
  } else {
    float waterFrac = camDepth / max(0.0001, camDepth - objDepth);
    waterPath = dist * waterFrac;
    airPath = dist * (1.0 - waterFrac);
  }
  return vec4(airPath, waterPath, camDepth, objDepth);
}

// Progressive depth-dependent light attenuation (RGB) for submerged surfaces.
// Independent of camera distance; smooth across the waterline feather band.
vec3 opticsDepthLightMultiplier(float objDepth, float sunFacing) {
  if (objDepth <= 0.0) return vec3(1.0);
  float turbidity = uOpticsParamsA.x;
  float ambientDecayM = uOpticsParamsA.y;
  float chromaticShiftM = uOpticsParamsA.z;
  float surfaceTrans = uOpticsParamsA.w;
  float minFloor = uOpticsParamsB.x;
  float featherM = uOpticsParamsB.y;
  float ambIntensity = uOpticsParamsB.z;

  float turbScale = 0.65 + 0.35 * turbidity;
  float cosSunW = opticsRefractedSunCos(uOpticsSunDir.y);
  float sunColM = (objDepth / cosSunW) * turbScale;

  float submerge = smoothstep(0.0, featherM, objDepth);
  vec3 directRGB = surfaceTrans * exp(-uOpticsDepthExt * sunColM);

  float ambDecay = exp(-(objDepth * turbScale) / max(8.0, ambientDecayM));
  float ambBase = (minFloor + (1.0 - minFloor) * ambDecay) * ambIntensity;
  float shift = clamp(objDepth / max(5.0, chromaticShiftM), 0.0, 1.0);
  vec3 ambRGB = ambBase * vec3(1.0 - shift * 0.62, 1.0 - shift * 0.10, 1.0 - shift * 0.04);

  // Blend direct solar spectral attenuation with diffuse downwelling fill based on surface orientation.
  vec3 target = mix(ambRGB, directRGB, clamp(sunFacing * 0.55 + 0.25, 0.0, 0.85));
  return mix(vec3(1.0), target, submerge);
}

// Non-repetitive dual-rotated interference caustics for shallow submerged surfaces (< 36 m).
vec3 opticsShallowCaustics(vec3 worldPos, vec3 worldNormal, float objDepth, float dist) {
  float intensity = uOpticsParamsC.y;
  float sunInt = uOpticsParamsC.z;
  if (intensity <= 0.001 || sunInt <= 0.05 || objDepth <= 0.05 || objDepth >= 38.0) {
    return vec3(0.0);
  }
  float distFade = 1.0 - smoothstep(32.0, 115.0, dist);
  if (distFade <= 0.001) return vec3(0.0);

  vec3 L = normalize(-uOpticsSunDir);
  float facing = clamp(dot(worldNormal, L), 0.0, 1.0);
  float upward = clamp(worldNormal.y * 0.65 + 0.35, 0.0, 1.0);
  float mask = facing * upward;
  if (mask <= 0.001) return vec3(0.0);

  // Project along refracted solar ray onto surface plane for realistic underwater drift.
  vec2 proj = worldPos.xz - (uOpticsSunDir.xz / max(0.35, -uOpticsSunDir.y)) * objDepth * 0.45;
  float t = uOpticsParamsC.x;

  // Three non-orthogonal wave directions with prime-ratio frequencies prevent tiling/grid artefacts.
  float p1 = dot(proj, vec2(0.41, 0.27)) + t * 0.95;
  float p2 = dot(proj, vec2(-0.33, 0.51)) - t * 0.78;
  float p3 = dot(proj, vec2(0.19, -0.63)) + t * 1.12;
  float q1 = dot(proj, vec2(0.73, -0.37)) - t * 1.35;
  float q2 = dot(proj, vec2(-0.57, -0.49)) + t * 1.08;

  float fieldA = abs(sin(p1) + sin(p2) + sin(p3) * 0.75);
  float fieldB = abs(sin(q1 + sin(p2) * 0.45) + sin(q2 + cos(p1) * 0.45));
  float ridgeA = pow(clamp(1.0 - fieldA * 0.42, 0.0, 1.0), 3.6);
  float ridgeB = pow(clamp(1.0 - fieldB * 0.56, 0.0, 1.0), 3.2);
  float pattern = clamp(ridgeA * 0.68 + ridgeB * 0.52, 0.0, 1.25);

  float turb = uOpticsParamsA.x;
  float depthFade = smoothstep(0.05, 0.85, objDepth)
    * exp(-(objDepth * (0.7 + 0.3 * turb)) / 10.5)
    * (1.0 - smoothstep(20.0, 36.0, objDepth));

  // Cool sunlit tint attenuated by shallow spectral absorption.
  vec3 tint = uOpticsSunColor * vec3(0.72, 0.96, 1.0) * min(1.3, sunInt);
  return tint * (pattern * depthFade * distFade * mask * intensity * 0.55);
}

// North Atlantic directional volume in-scattering colour for underwater optical paths.
vec3 opticsInScatterColor(float effDepth, vec3 rayDir) {
  float turbidity = uOpticsParamsA.x;
  float minFloor = uOpticsParamsB.x;
  float ambIntensity = uOpticsParamsB.z;
  float sunInt = uOpticsParamsC.z;

  float d = max(0.0, effDepth);
  float turbScale = 0.65 + 0.35 * turbidity;
  float cosSunW = opticsRefractedSunCos(uOpticsSunDir.y);

  float sunDrive = exp(-0.022 * (d / cosSunW) * turbScale);
  float ambDrive = minFloor + (1.0 - minFloor) * exp(-(d * turbScale) / 68.0);
  float lightDrive = clamp(0.35 * sunDrive + 0.65 * ambDrive, minFloor, 1.0);

  float upFrac = clamp(rayDir.y * 0.5 + 0.5, 0.0, 1.0);
  float verticalGrad = 0.48 + 0.84 * pow(upFrac, 1.35);

  // Subtle forward scattering lobe when looking toward the refracted solar direction.
  vec3 toSun = normalize(-uOpticsSunDir);
  float fwd = pow(max(dot(rayDir, toSun), 0.0), 4.0) * 0.28 * sunDrive * min(1.2, sunInt);

  float deepShift = clamp(d / 120.0, 0.0, 1.0);
  vec3 baseCol = mix(uOpticsScatterShallow, uOpticsScatterAbyss, deepShift * 0.68);
  float surfaceTint = exp(-d / 14.0) * 0.16;
  vec3 col = (baseCol + uOpticsSunColor * sunInt * vec3(0.025, 0.035, 0.03) * surfaceTint)
    * (lightDrive * verticalGrad * ambIntensity);
  col += uOpticsSunColor * vec3(0.18, 0.38, 0.42) * fwd * lightDrive;
  return clamp(col, 0.0, 1.0);
}

// Composites a surface seen through water. The in-scattered medium converges to the far-field
// colour as the path becomes opaque, so geometry too far or too deep to see dissolves into the
// background (scene clear colour / refraction clear colour) instead of drawing a dark silhouette.
vec3 opticsCompositeWater(vec3 colorRGB, vec3 transmittance, vec3 scatter) {
  vec3 medium = mix(uOpticsFarField, scatter, transmittance);
  return colorRGB * transmittance + medium * (1.0 - transmittance);
}

// Applies Beer-Lambert underwater transmittance + in-scattering + air haze to a shaded sRGB colour.
vec3 opticsApplyMedium(vec3 colorRGB, vec3 worldPos, float surfaceY) {
  vec3 toFrag = worldPos - uOpticsCameraPos;
  float dist = length(toFrag);
  vec3 rayDir = toFrag / max(dist, 0.0001);
  vec4 paths = opticsPathDecomposition(uOpticsCameraPos, worldPos, surfaceY);
  float airPath = paths.x;
  float waterPath = paths.y;
  float camDepth = paths.z;
  float objDepth = paths.w;

  vec3 col = colorRGB;
  if (waterPath > 0.001) {
    vec3 transmittance = exp(-uOpticsExtinction * waterPath);
    float effDepth = mix(max(0.0, camDepth), max(0.0, objDepth), 0.42);
    vec3 scatter = opticsInScatterColor(effDepth, rayDir);
    col = opticsCompositeWater(col, transmittance, scatter);
  }
  if (airPath > 0.001) {
    float fogArg = airPath * uOpticsParamsB.w;
    float airFactor = clamp(exp(-(fogArg * fogArg)), 0.0, 1.0);
    col = mix(uOpticsAirFogColor, col, airFactor);
  }
  return col;
}
`;
