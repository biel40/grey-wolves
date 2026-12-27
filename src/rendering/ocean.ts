import { Constants } from '@babylonjs/core/Engines/constants';
import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector2, Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { underwaterRefractionBackgroundToRef, type LightingConfig } from './lighting.ts';
import { NAVAL_FX_CONFIG } from './naval/navalFxConfig.ts';
import {
  getOceanOpticalQualityFlags,
  resolveOceanOpticalConfig,
  type OceanOpticalConfig,
  type OceanOpticalOverrides,
} from './oceanOptics.ts';
import { OCEAN_OPTICS_GLSL, OCEAN_OPTICS_UNIFORM_NAMES } from './oceanOpticsGlsl.ts';
import {
  computeOceanGridLayout,
  oceanGridAxisOffsetM,
  OCEAN_WAVE_LOD,
  type OceanGridLayout,
} from './oceanGrid.ts';
import { OCEAN_BLAST_GLSL, OCEAN_RESIDUAL_WAVE_GLSL, OCEAN_WAVE_GLSL } from './oceanWaveGlsl.ts';
import { generateTileableHeightField, heightFieldToNormalMap } from './proceduralTextures.ts';
import type { QualityProfile } from './quality.ts';
import { OceanOpticsUniforms } from './underwaterOpticsPlugin.ts';
import {
  DEFAULT_WAVE_COMPONENTS,
  packWaveUniforms,
  WAVE_COUNT,
  type WaveComponent,
} from './waves.ts';

export interface OceanOptions {
  /** Edge length of the ocean mesh; atmospheric/underwater extinction hides its outer border. */
  readonly sizeM: number;
  /** Uniform high-detail half-extent around the focus before grid cells stretch toward the horizon. */
  readonly innerRadiusM: number;
  readonly textureSize: number;
  readonly seed: number;
  /** Fallback base surface opacity on `low` quality at steep downward viewing angles. */
  readonly baseAlpha: number;
}

export const DEFAULT_OCEAN_OPTIONS: OceanOptions = Object.freeze({
  sizeM: 9000,
  innerRadiusM: 120,
  textureSize: 256,
  seed: 1941,
  baseAlpha: 0.72,
});

const SHADER_NAME = 'greyWolvesOcean';
const NAVAL_PATCHES = NAVAL_FX_CONFIG.maxFoamPatches;
const NAVAL_FIRE_LIGHTS = NAVAL_FX_CONFIG.maxOceanFireLights;
const ARTILLERY_FLASH_LIGHTS = 2;

const VERTEX_SHADER = /* glsl */ `
precision highp float;

attribute vec3 position;

uniform mat4 world;
uniform mat4 viewProjection;
uniform float uTime;
uniform vec2 uFocusPos;
uniform float uDetailLevel;
uniform vec4 uWaveDirAmp[${WAVE_COUNT}];
uniform vec4 uWaveFreq[${WAVE_COUNT}];
// Shared naval disturbance patches: A=(x, z, radius, foam), B=(ringR, ringW, rippleR, rippleAmp),
// D=(displaceM, turbulence, seed, enabled).
uniform vec4 uNavalA[${NAVAL_PATCHES}];
uniform vec4 uNavalB[${NAVAL_PATCHES}];
uniform vec4 uNavalD[${NAVAL_PATCHES}];

uniform vec4 uOceanGrid;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;
varying vec2 vRestXZ;
varying float vCellSize;

${OCEAN_WAVE_GLSL}
${OCEAN_BLAST_GLSL}

void main(void) {
  vec4 wp = world * vec4(position, 1.0);

  // Local grid spacing from the continuous (unsnapped) focus: each wave keeps only the height
  // this spacing can sample, so re-centring the grid never makes the surface swim or alias.
  float cellSize = oceanGridCellSize(wp.xz - uFocusPos);
  vRestXZ = wp.xz;
  vCellSize = cellSize;

  vec3 displacement = vec3(0.0);
  float maxAmp = 0.0;

  // Gerstner tangent (Z) and binormal (X) accumulators for exact analytical normals.
  vec3 tangent = vec3(0.0, 0.0, 1.0);
  vec3 binormal = vec3(1.0, 0.0, 0.0);

  for (int i = 0; i < ${WAVE_COUNT}; i++) {
    OceanWaveSample wave = sampleOceanWave(
      uWaveDirAmp[i], uWaveFreq[i], wp.xz, cellSize
    );
    displacement += wave.displacement;
    maxAmp += wave.fadedAmplitude;

    vec2 dir = wave.direction;
    binormal.x -= dir.x * dir.x * wave.horizontalSlope;
    binormal.y += dir.x * wave.verticalSlope;
    binormal.z -= dir.x * dir.y * wave.horizontalSlope;

    tangent.x -= dir.x * dir.y * wave.horizontalSlope;
    tangent.y += dir.y * wave.verticalSlope;
    tangent.z -= dir.y * dir.y * wave.horizontalSlope;
  }

  OceanBlastSample blast = oceanBlastDisplacement(wp.xz);
  binormal.y += blast.slope.x;
  tangent.y += blast.slope.y;

  wp.xz += displacement.xz;
  wp.y = displacement.y + blast.height;
  vWorldPos = wp.xyz;

  // Left-handed Y-up cross(tangent, binormal) points upward (+Y).
  vNormal = normalize(cross(tangent, binormal));
  float normH = maxAmp > 0.001 ? (wp.y / maxAmp + 1.0) * 0.5 : 0.5;
  float slopeSteep = clamp(1.0 - vNormal.y, 0.0, 1.0);
  vCrest = clamp((normH - 0.55) / 0.45 + slopeSteep * 1.4 + blast.crest, 0.0, 1.0);

  gl_Position = viewProjection * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D uRippleNormal;
uniform sampler2D uRefractionTex;
uniform vec3 uCameraPos;
uniform float uTime;
uniform float uDetailLevel;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSeaDeep;
uniform vec3 uSeaShallow;
uniform vec3 uSeaSpecular;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyLowerBand;
uniform vec3 uSkyZenith;
uniform vec3 uFoamColor;
uniform float uBaseAlpha;
uniform float uUseRefraction;
uniform float uRefractionStrength;
uniform vec2 uViewportSize;
// Naval foam/ripple/displacement patches:
// A = (x, z, radius, foam), B = (ringR, ringW, rippleR, rippleAmp),
// C = (cosH, sinH, aspect, ringStrength), D = (displaceM, turbulence, seed, enabled).
uniform vec4 uNavalA[${NAVAL_PATCHES}];
uniform vec4 uNavalB[${NAVAL_PATCHES}];
uniform vec4 uNavalC[${NAVAL_PATCHES}];
uniform vec4 uNavalD[${NAVAL_PATCHES}];
// Explosion flash lighting the sea: (x, y, z, intensity).
uniform vec4 uNavalFlash;
uniform vec3 uFlashColor;
// Persistent burning ship fire reflection sources: (x, y, z, intensity).
uniform vec4 uNavalFire[${NAVAL_FIRE_LIGHTS}];
// Brief localized naval artillery muzzle-flash reflections: (x, y, z, intensity).
uniform vec4 uArtilleryFlash[${ARTILLERY_FLASH_LIGHTS}];
uniform float uFireReflectBoost;
uniform vec4 uOceanGrid;
uniform vec4 uWaveDirAmp[${WAVE_COUNT}];
uniform vec4 uWaveFreq[${WAVE_COUNT}];
// Vertical angle (rad) one screen pixel spans: footprint = distance * uPixelAngle.
uniform float uPixelAngle;

${OCEAN_OPTICS_GLSL}
${OCEAN_WAVE_GLSL}
${OCEAN_RESIDUAL_WAVE_GLSL}

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vCrest;
varying vec2 vRestXZ;
varying float vCellSize;

vec2 rot2(vec2 p, float ca, float sa) {
  return vec2(ca * p.x - sa * p.y, sa * p.x + ca * p.y);
}

vec3 sampleSkyDome(vec3 dir, vec3 L, float sunInt) {
  float dy = clamp(dir.y, 0.0, 1.0);
  vec3 sky = dy < 0.22
    ? mix(uSkyHorizon, uSkyLowerBand, dy / 0.22)
    : mix(uSkyLowerBand, uSkyZenith, smoothstep(0.22, 0.85, dy));
  #ifdef MOONLIGHT
    vec3 delta = normalize(dir) - L;
    float glow = 0.16 / (1.0 + 92.0 * dot(delta, delta));
    return sky + uSunColor * glow;
  #else
  float sunDot = max(dot(normalize(dir), L), 0.0);
  float halo = pow(sunDot, 16.0) * min(0.75, sunInt * 0.28);
  float disc = pow(sunDot, 180.0) * min(1.35, sunInt * 0.85);
  return clamp(sky + uSunColor * (halo + disc), 0.0, 1.5);
  #endif
}

void main(void) {
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.0001);
  vec3 L = normalize(-uSunDir);
  float sunInt = uOpticsParamsC.z;
  float turbidity = uOpticsParamsA.x;

  // Quality-scalable multi-scale normal+height layers faded by distance to prevent sparkle/tiling.
  float midFade = 1.0 - smoothstep(180.0, 1400.0, dist);
  float nearFade = (1.0 - smoothstep(45.0, 320.0, dist)) * smoothstep(0.15, 0.85, uDetailLevel + 0.25);

  vec2 uv1 = vWorldPos.xz / 37.0 + vec2(uTime * 0.009, uTime * 0.005);
  vec2 uv2 = rot2(vWorldPos.xz / 14.5, 0.788, 0.616) + vec2(-uTime * 0.014, uTime * 0.011);
  vec4 s1 = texture2D(uRippleNormal, uv1);
  vec4 s2 = texture2D(uRippleNormal, uv2);
  vec2 n1 = s1.xy * 2.0 - 1.0;
  vec2 n2 = s2.xy * 2.0 - 1.0;

  vec4 s3 = s2;
  vec4 s4 = s1;
  vec2 n3 = vec2(0.0);
  vec2 n4 = vec2(0.0);
  if (nearFade > 0.01) {
    vec2 uv3 = rot2(vWorldPos.xz / 5.8, -0.292, 0.956) + vec2(uTime * 0.021, -uTime * 0.016);
    vec2 uv4 = rot2(vWorldPos.xz / 2.3, -0.927, 0.375) + vec2(-uTime * 0.026, -uTime * 0.019);
    s3 = texture2D(uRippleNormal, uv3);
    s4 = texture2D(uRippleNormal, uv4);
    n3 = s3.xy * 2.0 - 1.0;
    n4 = s4.xy * 2.0 - 1.0;
  }

  // Waves the grid cannot displace here are shaded per pixel from the same world-anchored
  // spectrum; the pixel footprint (stretched at grazing angles) fades them before they alias.
  float footprint = dist * uPixelAngle * inversesqrt(max(abs(V.y), ${OCEAN_WAVE_LOD.minGrazingSin.toFixed(4)}));
  #ifdef ATLANTIC_NIGHT
    // At high free-camera elevations one pixel spans many metres along the view ray.
    footprint *= mix(1.0, inversesqrt(max(abs(V.y),0.02)),smoothstep(600.,2300.,dist));
  #endif
  vec2 residualSlope = oceanResidualWaveSlope(vRestXZ, vCellSize, footprint);
  vec3 N = normalize(vec3(vNormal.x - residualSlope.x, vNormal.y, vNormal.z - residualSlope.y));

  // Anti-tiling: a slow, rotated, non-harmonic macro mask trades weight between the two ripple
  // layers so their 37 m / 14.5 m periods never line up into a visible repeat.
  float macro = texture2D(uRippleNormal, rot2(vWorldPos.xz / 263.0, 0.454, 0.891)).a;
  float w1 = mix(0.13, 0.27, macro);
  float w2 = mix(0.21, 0.11, macro);
  vec2 rippleSlope = (n1 * w1 + n2 * w2) * midFade + (n3 * 0.12 + n4 * 0.08) * nearFade;
  N = normalize(vec3(N.x + rippleSlope.x, N.y, N.z + rippleSlope.y));

  // Explosion irregular foam, shockwave rings, concentric capillary ripples, and falling-water
  // turbulence drawn directly on the displaced sea surface.
  float navalFoam = 0.0;
  float navalTurb = 0.0;
  vec2 navalSlope = vec2(0.0);
  float warpNoise = (s1.a * 0.55 + s2.a * 0.45) - 0.5;
  for (int i = 0; i < ${NAVAL_PATCHES}; i++) {
    vec4 na = uNavalA[i];
    vec4 nb = uNavalB[i];
    vec4 nc = uNavalC[i];
    vec4 nd = uNavalD[i];
    if (nd.w < 0.5 || na.w + nb.w + nc.w + nd.y <= 0.001) continue;
    vec2 d = vWorldPos.xz - na.xy;
    vec2 lp = vec2(nc.x * d.x - nc.y * d.y, (nc.y * d.x + nc.x * d.y) / max(nc.z, 1.0));
    float r = length(lp);

    float ang = atan(lp.y, lp.x);
    float lobe = sin(ang * 3.0 + nd.z) * 0.12 + cos(ang * 5.0 - nd.z * 1.7) * 0.08;
    float rWarped = r * (1.0 + lobe + warpNoise * 0.34);

    float body = (1.0 - smoothstep(na.z * 0.22, na.z, rWarped)) * na.w;
    float ringDist = (rWarped - nb.x) / max(nb.y, 0.5);
    float ring = exp(-ringDist * ringDist) * nc.w;
    navalFoam = max(navalFoam, max(body, ring));

    float rr = r - nb.z;
    float env = exp(-rr * rr / 95.0) * nb.w;
    vec2 rDir = d / max(length(d), 0.5);
    navalSlope += rDir * (sin(rr * 1.35) * 0.3 + sin(rr * 2.7 - uTime * 2.0) * 0.1) * env;

    float turbZone = (1.0 - smoothstep(na.z * 0.15, na.z * 1.15, rWarped)) * nd.y;
    if (turbZone > 0.01) {
      navalTurb = max(navalTurb, turbZone);
      navalSlope += (n2 * 0.32 + n3 * 0.28) * turbZone;
    }
  }
  N = normalize(vec3(N.x + navalSlope.x, N.y, N.z + navalSlope.y));

  // Shared whitecap & naval foam masks.
  float foamHeight = s1.a * 0.42 + s2.a * 0.36 + s3.a * 0.22;
  float crestTrigger = smoothstep(0.38, 0.95, vCrest);
  float foamMask = smoothstep(0.52, 0.78, foamHeight * (0.42 + 0.76 * crestTrigger))
    * crestTrigger
    * midFade
    * 0.72;

  float lace = s1.a * 0.46 + s3.a * 0.32 + s4.a * 0.22;
  float coverage = clamp(navalFoam * 0.86 + navalTurb * 0.25, 0.0, 0.95);
  float navalMask = smoothstep(1.0 - coverage, 1.18 - coverage, lace + 0.09)
    * min(1.0, (navalFoam + navalTurb * 0.45) * 1.6);

  vec2 screenUV = gl_FragCoord.xy / max(uViewportSize, vec2(1.0));
  bool isUnderside = !gl_FrontFacing;

  if (isUnderside) {
    // =========================================================================
    // UNDERSIDE OF OCEAN SURFACE (LOOKING UP FROM UNDERWATER)
    // Snell's window refraction + Total Internal Reflection + Beer-Lambert path
    // =========================================================================
    vec3 Nu = -N;
    float NdotV = max(dot(Nu, V), 0.001);

    // Water -> air Snell's law: n = 1.333, critical angle ~48.6 deg (sin^2(theta_c) = 1 / 1.777).
    float sinWater2 = max(0.0, 1.0 - NdotV * NdotV);
    float sinAir2 = sinWater2 * 1.777;
    float snellEdge = 1.0 - smoothstep(0.76, 1.02, sinAir2);

    // Smooth water-to-air Fresnel inside Snell's window (0.02 at zenith -> 1.0 at critical angle).
    float cosAir = sqrt(max(0.0, 1.0 - min(sinAir2, 1.0)));
    float fresnelUnder = 0.02 + 0.98 * pow(1.0 - cosAir, 4.0);
    float snellTrans = clamp((1.0 - fresnelUnder) * snellEdge, 0.0, 0.96);

    // Refracted sky + solar glow visible through Snell's window.
    vec3 refrDir = normalize(vec3(-V.x * 1.333, max(0.08, cosAir), -V.z * 1.333) + N * 0.32);
    vec3 skyThru = sampleSkyDome(refrDir, L, sunInt);
    // Subtle wave-focused surface transmission glint near the solar refracted cone.
    float sunFocus = pow(max(dot(refrDir, L), 0.0), 22.0) * sunInt * 0.55;
    vec3 windowCol = skyThru * vec3(0.78, 0.94, 0.97) + uSunColor * vec3(0.82, 0.98, 1.0) * sunFocus;

    if (uUseRefraction > 0.5) {
      // Sample wave-distorted above-water scene (sky + ship superstructure piercing waves).
      vec2 refrOff = N.xz * (uRefractionStrength * 1.35) / (1.0 + dist * 0.012);
      vec2 rUV = clamp(screenUV + refrOff, vec2(0.002), vec2(0.998));
      vec3 refrScene = texture2D(uRefractionTex, rUV).rgb;
      windowCol = mix(windowCol, refrScene * vec3(0.82, 0.95, 0.98), 0.78);
    }

    // Outside Snell's window: Total Internal Reflection of the deep Atlantic water volume
    // with rippling wave-slope silver-blue contrast so overhead swell reads vividly.
    vec3 reflDown = reflect(-V, Nu);
    float camDepth = max(0.0, uOpticsSurfaceY.x - uCameraPos.y);
    vec3 tirVolume = opticsInScatterColor(camDepth + 14.0, reflDown);
    float rippleSheen = clamp(0.68 + 0.55 * (1.0 - N.y) + 0.32 * (n1.x + n2.y) * midFade, 0.4, 1.45);
    float tirCrestGlow = vCrest * 0.16 * exp(-camDepth / 35.0) * min(1.2, sunInt);
    vec3 tirCol = tirVolume * (1.28 * rippleSheen)
      + uSeaShallow * vec3(0.65, 0.92, 0.95) * (0.22 * rippleSheen + tirCrestGlow);

    vec3 surfaceCol = mix(tirCol, windowCol, snellTrans);

    // Aerated whitecaps and explosion churn read from beneath as soft bright-teal bubbly patches.
    float underFoam = clamp(foamMask * 0.45 + navalMask * 0.65, 0.0, 0.78);
    vec3 foamUnderCol = uFoamColor * vec3(0.55, 0.78, 0.82) * clamp(0.45 + 0.55 * sunInt, 0.25, 1.15);
    surfaceCol = mix(surfaceCol, foamUnderCol, underFoam);

    // Explosion flash glow transmitted softly through Snell's window from overhead detonations.
    if (uNavalFlash.w > 0.005) {
      vec3 toFlashU = uNavalFlash.xyz - vWorldPos;
      float flashAttenU = uNavalFlash.w / (1.0 + dot(toFlashU, toFlashU) / 2600.0);
      surfaceCol += uFlashColor * flashAttenU * (0.45 + 0.85 * snellTrans);
    }
    for (int i = 0; i < ${ARTILLERY_FLASH_LIGHTS}; i++) {
      vec4 afU = uArtilleryFlash[i];
      if (afU.w <= 0.005) continue;
      vec3 toAfU = afU.xyz - vWorldPos;
      float afAttenU = afU.w / (1.0 + dot(toAfU, toAfU) / 1450.0);
      surfaceCol += vec3(1.0, 0.78, 0.42) * afAttenU * (0.35 + 0.65 * snellTrans);
    }

    // Exact Beer-Lambert underwater transmittance + directional in-scattering converging to the
    // shared far-field water colour so the distant underside blends seamlessly into open water.
    vec3 transmittance = exp(-uOpticsExtinction * dist);
    float effDepth = camDepth * 0.58;
    vec3 scatter = opticsInScatterColor(effDepth, -V);
    vec3 color = opticsCompositeWater(surfaceCol, transmittance, scatter);

    // With refraction RTT active, Snell's window already composites above-water hulls cleanly.
    // On Low quality (no RTT), keep Snell's window semi-transparent so above-water hulls stay visible.
    float alpha = uUseRefraction > 0.5
      ? 1.0
      : mix(0.95, 0.44, snellTrans * (1.0 - underFoam));
    gl_FragColor = vec4(color, alpha);
    return;
  }

  // ===========================================================================
  // ABOVE-WATER OCEAN SURFACE (LOOKING FROM AIR)
  // Fresnel sky reflection + wave-distorted underwater refraction + North Atlantic body
  // ===========================================================================
  float NdotV = max(dot(N, V), 0.001);
  // Physical Schlick Fresnel for air-to-water (F0 = 0.02).
  float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);

  // Three-band sky reflection + atmospheric solar halo.
  vec3 R = reflect(-V, N);
  vec3 skyRefl = sampleSkyDome(vec3(R.x, max(0.0, R.y), R.z), L, sunInt);

  // North Atlantic water body colour with crest subsurface scattering and aerated churn.
  float NdotL = max(dot(N, L), 0.0);
  float sss = pow(max(dot(V, -L + N * 0.5), 0.0), 3.2) * vCrest * 0.42;
  float bodyMix = clamp(0.16 + vCrest * 0.48 + navalTurb * 0.42 + (1.0 - NdotV) * 0.10, 0.0, 1.0);
  vec3 body = mix(uSeaDeep, uSeaShallow, bodyMix);
  body += uSeaDeep * (0.32 * NdotL);
  body += uSeaShallow * uSunColor * (sss + navalTurb * 0.20);

  vec3 subSurface = body;
  if (uUseRefraction > 0.5) {
    // Distort underwater refraction buffer coherently with Gerstner + capillary wave slopes.
    float distScale = 1.0 / (1.0 + dist * 0.015);
    vec2 refrOff = N.xz * uRefractionStrength * distScale;
    vec2 refrUV = clamp(screenUV + refrOff, vec2(0.002), vec2(0.998));
    vec3 refracted = texture2D(uRefractionTex, refrUV).rgb;
    // Clarity into the water depends on viewing steepness and water turbidity (never glass!).
    float clarity = clamp((1.0 - fresnel) * (0.86 / max(0.55, turbidity)), 0.14, 0.88);
    subSurface = mix(body, refracted, clarity) + uSeaShallow * uSunColor * (sss * 0.65);
  }

  // Grazing angles reflect strongly; steep downward angles reveal refracted submerged hulls.
  float reflWeight = clamp(fresnel * 0.94 + 0.05, 0.05, 0.98);
  vec3 color = mix(subSurface, skyRefl, reflWeight);

  // Dual-lobe sun/moon specular glitter across micro-wavelets.
  vec3 H = normalize(L + V);
  float NdotH = max(dot(N, H), 0.0);
  float sunVis = smoothstep(0.0, 0.12, NdotL);
  float specBroad = pow(NdotH, 36.0) * 0.12;
  float specTight = pow(NdotH, 420.0) * 1.35;
  float specGlint = pow(NdotH, 1600.0) * 2.1;
  #ifdef ATLANTIC_NIGHT
    // Wave facets reflect a small, diffused lunar disk. Keep the sky visible between glints.
    color += uSeaSpecular * (0.32*specBroad + (0.29*specTight + 0.44*specGlint)*midFade)*sunVis;
    float alignment=max(0.0,dot(R,L));
    float silverPath=pow(alignment,175.0)*(0.14+0.58*pow(alignment,720.0));
    color += uSeaSpecular * silverPath * smoothstep(0.0,0.10,R.y);
    foamMask*=0.48+0.38*NdotL;
  #else
  color += uSeaSpecular * (specBroad + (specTight + specGlint) * midFade) * sunVis;
  #ifdef MOONLIGHT
    // At grazing angles a wavering trail of broken highlights follows the moon's azimuth.
    float lateral = dot(R.xz, vec2(L.z, -L.x));
    float trail = exp(-lateral * lateral * 480.0) * max(0.0, dot(R.xz, L.xz));
    float ripple = smoothstep(0.02, 0.18, R.y) * (1.0 - smoothstep(0.25, 0.85, R.y));
    color += uSeaSpecular * trail * (0.09 + 0.70 * ripple);
  #endif
  #endif

  // Organic lacy whitecaps on steep breaking crests.
  color = mix(color, uFoamColor, foamMask);

  // Aerated naval foam & turbulence from torpedo impacts / sinking hull boil.
  color = mix(color, uFoamColor * 0.96, navalMask * 0.92);

  // Intense white-gold -> orange explosion flash reflected across displaced wave facets.
  if (uNavalFlash.w > 0.004) {
    vec3 toFlash = uNavalFlash.xyz - vWorldPos;
    float flashDist2 = dot(toFlash, toFlash);
    vec3 Lf = toFlash * inversesqrt(max(flashDist2, 0.25));
    vec3 Hf = normalize(Lf + V);
    float specF = pow(max(dot(N, Hf), 0.0), 42.0) * 1.9 + pow(max(dot(N, Hf), 0.0), 6.0) * 0.42;
    float diffF = max(dot(N, Lf), 0.0) * 0.55 + 0.45;
    float falloffF = 1.0 / (1.0 + flashDist2 / 3600.0);
    vec3 flashTint = mix(uFlashColor, vec3(1.0, 0.90, 0.68), clamp(uNavalFlash.w * 0.55, 0.0, 0.7));
    color += flashTint * uNavalFlash.w * falloffF * (diffF * 1.45 + specF * (1.2 + 0.8 * fresnel));
  }

  // Brief localized naval artillery muzzle-flash reflections on water surrounding the firing ship.
  for (int i = 0; i < ${ARTILLERY_FLASH_LIGHTS}; i++) {
    vec4 af = uArtilleryFlash[i];
    if (af.w <= 0.004) continue;
    vec3 toAf = vec3(af.x, max(af.y, vWorldPos.y + 1.5), af.z) - vWorldPos;
    float afDist2 = dot(toAf, toAf);
    if (afDist2 > 28000.0) continue;
    vec3 Laf = toAf * inversesqrt(max(afDist2, 0.25));
    vec3 Haf = normalize(Laf + V);
    float specAf = pow(max(dot(N, Haf), 0.0), 48.0) * 2.1 + pow(max(dot(N, Haf), 0.0), 8.0) * 0.48;
    float diffAf = max(dot(N, Laf), 0.0) * 0.52 + 0.48;
    float falloffAf = 1.0 / (1.0 + afDist2 / 1350.0);
    vec3 afTint = mix(vec3(1.0, 0.56, 0.18), vec3(1.0, 0.90, 0.66), clamp(af.w * 0.65, 0.0, 0.85));
    color += afTint * af.w * uFireReflectBoost * falloffAf * (diffAf * 1.25 + specAf * (1.1 + 0.85 * fresnel));
  }

  // Flickering wave-normal-modulated fire reflections from burning hulls (dramatic at night/dusk).
  for (int i = 0; i < ${NAVAL_FIRE_LIGHTS}; i++) {
    vec4 nf = uNavalFire[i];
    if (nf.w <= 0.005) continue;
    vec3 toFire = vec3(nf.x, max(nf.y, vWorldPos.y + 1.8), nf.z) - vWorldPos;
    float d2 = dot(toFire, toFire);
    if (d2 > 220000.0) continue;
    vec3 Lfire = toFire * inversesqrt(max(d2, 0.5));
    vec3 Hfire = normalize(Lfire + V);
    float ndh = max(dot(N, Hfire), 0.0);
    // Broad warm glow on near waves + wavering broken glitter trail toward the viewer.
    float specTrail = pow(ndh, 34.0) * 1.65 + pow(ndh, 140.0) * 2.2 * midFade;
    float localGlow = (0.32 + 0.68 * max(dot(N, Lfire), 0.0)) / (1.0 + d2 / 1450.0);
    float trailFalloff = 1.0 / (1.0 + d2 / 24000.0);
    vec3 fireCol = mix(vec3(1.0, 0.34, 0.05), vec3(1.0, 0.72, 0.24), clamp(specTrail * 0.55, 0.0, 1.0));
    color += fireCol * nf.w * uFireReflectBoost * (localGlow * 0.85 + specTrail * trailFalloff * (0.45 + 0.95 * fresnel));
  }

  // Exact air atmospheric haze matching all above-water vessel materials.
  float airFogArg = dist * uOpticsParamsB.w;
  float airFogFactor = clamp(exp(-(airFogArg * airFogArg)), 0.0, 1.0);
  color = mix(uOpticsAirFogColor, color, airFogFactor);

  // Medium/High: opaque composite using live refraction RTT.
  // Low: physically tuned Fresnel opacity over Beer-Lambert-attenuated submerged hulls.
  float lowBase = clamp(uBaseAlpha + (turbidity - 1.0) * 0.14, 0.52, 0.88);
  float alpha = uUseRefraction > 0.5
    ? 1.0
    : mix(lowBase, 0.98, clamp(fresnel * 0.90 + foamMask + navalMask, 0.0, 1.0));
  gl_FragColor = vec4(color, alpha);
}
`;

let shaderRegistered = false;
function registerOceanShader(): void {
  if (shaderRegistered) return;
  Effect.ShadersStore[`${SHADER_NAME}VertexShader`] = VERTEX_SHADER;
  Effect.ShadersStore[`${SHADER_NAME}FragmentShader`] = FRAGMENT_SHADER;
  shaderRegistered = true;
}

/**
 * Fills `list` with what the refraction pass can show and returns the sky dome when it is part
 * of it (camera below the surface). Babylon neither culls a custom render list nor tolerates
 * `push` here: it hooks the array methods and would re-light every material in the scene each
 * frame, so entries are assigned by index.
 */
export function collectRefractionMeshes(
  scene: Scene,
  ocean: AbstractMesh,
  below: boolean,
  list: AbstractMesh[],
): AbstractMesh | null {
  const { meshes, frustumPlanes } = scene;
  let sky: AbstractMesh | null = null;
  let n = 0;
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (!m || m === ocean) continue;
    const name = m.name;
    if (name.endsWith('bowFoam') || name.endsWith('sternWake') || name === 'navalWaterPlumes') {
      continue;
    }
    if (name === 'skyDome') {
      if (below) {
        sky = m;
        list[n++] = m;
      }
      continue;
    }
    if (below && name.startsWith('seabedChunk_')) continue;
    if (!m.isEnabled() || !m.isVisible) continue;
    if (m.alwaysSelectAsActiveMesh || m.isInFrustum(frustumPlanes)) list[n++] = m;
  }
  list.length = n;
  return sky;
}

/**
 * Displaced North Atlantic ocean driven by the exact shared wave spectrum in `waves.ts`,
 * centralized Beer-Lambert underwater optics (`OceanOpticsUniforms`), quality-tiered live
 * wave refraction RTT, physically based Fresnel reflection, and underwater Snell's window +
 * Total Internal Reflection.
 */
export class Ocean {
  mesh: Mesh;
  /** Shared GPU optical uniform state consumed by ships, submarine, seabed and torpedoes. */
  readonly optics: OceanOpticsUniforms;
  readonly #scene: Scene;
  readonly #options: OceanOptions;
  readonly #material: ShaderMaterial;
  readonly #ripples: RawTexture;
  readonly #cameraPos = new Vector3();
  readonly #focusPos = new Vector2();
  readonly #viewportSize = new Vector2(1280, 720);
  readonly #flash = new Vector4(0, 0, 0, 0);
  /** (innerRadiusM, cellSizeM, linearOuterM, extraOuterM) of the live grid, see `oceanGrid.ts`. */
  readonly #gridParams = new Vector4(0, 1, 1, 0);
  readonly #rttClearColor = new Color4(0.04, 0.09, 0.12, 1);
  readonly #refractionMeshes: AbstractMesh[] = [];
  readonly #waveDirAmp: number[];
  readonly #waveFreq: number[];
  readonly #maxWaveHeight: number;
  readonly #isHeadless: boolean;
  #navalA: number[];
  #navalB: number[];
  #navalD: number[];
  #profile: QualityProfile;
  #overrides: OceanOpticalOverrides | undefined;
  #detailLevel: number;
  #subdivisions: number;
  #snapStepM = 4;
  #lighting: LightingConfig;
  #underwater = false;
  #timeS = 0;
  #cameraDepthM = 0;
  #refractionRTT: RenderTargetTexture | null = null;
  #refractionW = 0;
  #refractionH = 0;
  #savedSkyEnabled = false;
  #skyMeshRef: AbstractMesh | null = null;
  #disposed = false;

  constructor(
    scene: Scene,
    profile: QualityProfile,
    lighting: LightingConfig,
    options: OceanOptions = DEFAULT_OCEAN_OPTIONS,
    waves: readonly WaveComponent[] = DEFAULT_WAVE_COMPONENTS,
    optics?: OceanOpticsUniforms,
  ) {
    this.#scene = scene;
    this.#options = options;
    this.#profile = profile;
    this.#subdivisions = profile.oceanSubdivisions;
    this.#lighting = lighting;
    this.#isHeadless = !scene.getEngine().getRenderingCanvas();
    this.#detailLevel = getOceanOpticalQualityFlags(profile.id).waveDetailLevel;
    this.optics =
      optics ?? new OceanOpticsUniforms(lighting, resolveOceanOpticalConfig(profile.id));

    registerOceanShader();

    const rippleField = generateTileableHeightField(options.textureSize, options.seed, 5, 6);
    this.#ripples = RawTexture.CreateRGBATexture(
      heightFieldToNormalMap(rippleField, options.textureSize, 7, true),
      options.textureSize,
      options.textureSize,
      scene,
      true,
      false,
      Texture.TRILINEAR_SAMPLINGMODE,
    );
    this.#ripples.name = 'oceanRipples';
    this.#ripples.gammaSpace = false;
    this.#ripples.wrapU = Texture.WRAP_ADDRESSMODE;
    this.#ripples.wrapV = Texture.WRAP_ADDRESSMODE;
    this.#ripples.anisotropicFilteringLevel = profile.anisotropy;

    const mat = new ShaderMaterial(
      'oceanMaterial',
      scene,
      { vertex: SHADER_NAME, fragment: SHADER_NAME },
      {
        attributes: ['position'],
        uniforms: [
          'world',
          'viewProjection',
          'uTime',
          'uFocusPos',
          'uDetailLevel',
          'uWaveDirAmp',
          'uWaveFreq',
          'uCameraPos',
          'uSunDir',
          'uSunColor',
          'uSeaDeep',
          'uSeaShallow',
          'uSeaSpecular',
          'uSkyHorizon',
          'uSkyLowerBand',
          'uSkyZenith',
          'uFoamColor',
          'uBaseAlpha',
          'uUseRefraction',
          'uRefractionStrength',
          'uViewportSize',
          'uNavalA',
          'uNavalB',
          'uNavalC',
          'uNavalD',
          'uNavalFlash',
          'uFlashColor',
          'uNavalFire',
          'uArtilleryFlash',
          'uFireReflectBoost',
          'uOceanGrid',
          'uPixelAngle',
          ...OCEAN_OPTICS_UNIFORM_NAMES,
        ],
        samplers: ['uRippleNormal', 'uRefractionTex'],
        needAlphaBlending: true,
      },
    );
    mat.backFaceCulling = false;
    // Write depth after blending/refracting so Group-1 particles (smoke above, bubbles below)
    // respect the water boundary cleanly without bleeding across the surface.
    mat.forceDepthWrite = true;
    mat.setTexture('uRippleNormal', this.#ripples);
    mat.setTexture('uRefractionTex', this.#ripples);
    mat.setFloat('uBaseAlpha', options.baseAlpha);
    mat.setFloat('uDetailLevel', this.#detailLevel);
    mat.setFloat('uUseRefraction', 0);
    mat.setFloat('uRefractionStrength', this.optics.config.surfaceRefractionStrength);
    mat.setVector2('uViewportSize', this.#viewportSize);
    mat.onBindObservable.add(() => {
      const effect = mat.getEffect();
      if (effect) this.optics.bindToEffect(effect);
    });

    const packed = packWaveUniforms(waves);
    this.#waveDirAmp = Array.from(packed.dirAmp);
    this.#waveFreq = Array.from(packed.freqData);
    let maxWaveHeight = 0;
    for (let i = 2; i < this.#waveDirAmp.length; i += 4) {
      maxWaveHeight += Math.abs(this.#waveDirAmp[i] ?? 0);
    }
    this.#maxWaveHeight = maxWaveHeight;
    mat.setArray4('uWaveDirAmp', this.#waveDirAmp);
    mat.setArray4('uWaveFreq', this.#waveFreq);
    const noPatches = Array.from({ length: NAVAL_PATCHES * 4 }, () => 0);
    this.#navalA = noPatches;
    this.#navalB = noPatches;
    this.#navalD = noPatches;
    this.#material = mat;
    this.bindNavalPatches(noPatches, noPatches, noPatches, noPatches);
    mat.setVector4('uNavalFlash', this.#flash);
    mat.setColor3('uFlashColor', new Color3(1, 0.56, 0.24));
    mat.setArray4(
      'uNavalFire',
      Array.from({ length: NAVAL_FIRE_LIGHTS * 4 }, () => 0),
    );
    mat.setArray4(
      'uArtilleryFlash',
      Array.from({ length: ARTILLERY_FLASH_LIGHTS * 4 }, () => 0),
    );
    mat.setFloat('uFireReflectBoost', 1.0);
    mat.setVector4('uOceanGrid', this.#gridParams);
    mat.setFloat('uPixelAngle', 0.001);

    this.mesh = this.#buildGrid(this.#subdivisions);
    this.applyLighting(lighting);
    this.#syncRefractionTarget();
  }

  /** Active resolved optical configuration. */
  get opticalConfig(): OceanOpticalConfig {
    return this.optics.config;
  }

  /** Whether the live GPU refraction RenderTargetTexture is currently active. */
  get refractionActive(): boolean {
    return this.#refractionRTT !== null;
  }

  /** Conservative maximum wave crest elevation (m), shared with optics and waterline passes. */
  get maxWaveHeightM(): number {
    return this.#maxWaveHeight;
  }

  /** Applies runtime optical parameter overrides (used by dev validation & water-clarity presets). */
  setOpticalOverrides(overrides?: OceanOpticalOverrides): void {
    this.#overrides = overrides;
    const resolved = resolveOceanOpticalConfig(this.#profile.id, overrides);
    this.optics.setConfig(resolved);
    this.#material.setFloat('uRefractionStrength', resolved.surfaceRefractionStrength);
    this.#syncRefractionTarget();
  }

  setQuality(profile: QualityProfile): void {
    this.#profile = profile;
    this.#ripples.anisotropicFilteringLevel = profile.anisotropy;
    const resolved = resolveOceanOpticalConfig(profile.id, this.#overrides);
    this.optics.setConfig(resolved);
    this.#detailLevel = getOceanOpticalQualityFlags(profile.id).waveDetailLevel;
    this.#material.setFloat('uDetailLevel', this.#detailLevel);
    this.#material.setFloat('uRefractionStrength', resolved.surfaceRefractionStrength);
    if (profile.oceanSubdivisions !== this.#subdivisions) {
      const prevX = this.mesh.position.x;
      const prevZ = this.mesh.position.z;
      this.mesh.dispose();
      this.#subdivisions = profile.oceanSubdivisions;
      this.mesh = this.#buildGrid(this.#subdivisions);
      this.mesh.position.set(prevX, 0, prevZ);
    }
    this.#syncRefractionTarget();
  }

  setLightDirection(rays: Vector3): void {
    this.#material.setVector3('uSunDir', rays);
  }

  applyLighting(lighting: LightingConfig): void {
    this.#lighting = lighting;
    this.optics.setLighting(lighting);
    const mat = this.#material;
    mat.setDefine('MOONLIGHT', lighting.id === 'night');
    mat.setDefine('ATLANTIC_NIGHT', lighting.blackout === true);
    this.setLightDirection(lighting.sunDirection);
    mat.setColor3('uSunColor', lighting.sunColor);
    mat.setColor3('uSeaDeep', lighting.seaDeep);
    mat.setColor3('uSeaShallow', lighting.seaShallow);
    mat.setColor3('uSeaSpecular', lighting.seaSpecular);
    mat.setColor3('uSkyHorizon', lighting.horizonHaze);
    mat.setColor3('uSkyLowerBand', lighting.skyLowerBand);
    mat.setColor3('uSkyZenith', lighting.skyZenith);
    mat.setColor3('uFoamColor', lighting.foamColor);
    const fireBoost =
      lighting.id === 'night'
        ? 1.55
        : lighting.id === 'sunset'
          ? 1.15
          : lighting.id === 'overcast'
            ? 0.72
            : 0.48;
    mat.setFloat('uFireReflectBoost', fireBoost);
  }

  /**
   * Binds persistent burning-ship fire reflection sources (`NAVAL_FIRE_LIGHTS` vec4 each:
   * x, y, z, intensity). Mutated in place every frame by `NavalEffects` (allocation-free).
   */
  bindNavalFireLights(fires: number[]): void {
    this.#material.setArray4('uNavalFire', fires);
  }

  /**
   * Binds localized artillery muzzle-flash water reflection sources (`2` vec4 each:
   * x, y, z, intensity). Mutated in place every frame by `ArtilleryEffects` (allocation-free).
   */
  bindArtilleryFlashLights(flashes: number[]): void {
    this.#material.setArray4('uArtilleryFlash', flashes);
  }

  /**
   * Binds the naval foam/ripple/displacement patch tables (`NAVAL_PATCHES` vec4 each).
   * The arrays are read by reference every frame, so callers mutate them in place.
   */
  bindNavalPatches(a: number[], b: number[], c: number[], d?: number[]): void {
    this.#navalA = a;
    this.#navalB = b;
    this.#material.setArray4('uNavalA', a);
    this.#material.setArray4('uNavalB', b);
    this.#material.setArray4('uNavalC', c);
    if (d) {
      this.#navalD = d;
      this.#material.setArray4('uNavalD', d);
    }
  }

  /** Lights the sea around an explosion flash (intensity 0 = off). Allocation-free. */
  setNavalFlash(x: number, y: number, z: number, intensity: number): void {
    this.#flash.set(x, y, z, intensity);
  }

  /** Tracks underwater state for diagnostics/refraction pass direction (shader uses per-fragment `gl_FrontFacing`). */
  setUnderwater(underwater: boolean): void {
    this.#underwater = underwater;
  }

  get underwater(): boolean {
    return this.#underwater;
  }

  /** Re-centres the grid under the focus point and advances shader time. Allocation-free. */
  update(
    focusX: number,
    focusZ: number,
    timeS: number,
    cameraPos?: Vector3,
    cameraDepthM = 0,
    cameraSurfaceY = 0,
  ): void {
    if (this.#disposed) return;
    const snap = this.#snapStepM;
    this.mesh.position.x = Math.round(focusX / snap) * snap;
    this.mesh.position.z = Math.round(focusZ / snap) * snap;
    this.#focusPos.set(focusX, focusZ);
    this.#timeS = timeS;
    this.#cameraDepthM = cameraDepthM;
    this.#material.setVector2('uFocusPos', this.#focusPos);
    this.#material.setFloat('uTime', timeS);

    const engine = this.#scene.getEngine();
    const rw = Math.max(1, engine.getRenderWidth());
    const rh = Math.max(1, engine.getRenderHeight());
    this.#viewportSize.set(rw, rh);
    this.#material.setVector2('uViewportSize', this.#viewportSize);
    // Pixel footprint follows the live camera, so periscope zoom keeps detail it can resolve.
    const fov = this.#scene.activeCamera?.fov ?? 0.9;
    this.#material.setFloat('uPixelAngle', (2 * Math.tan(fov * 0.5)) / rh);

    if (cameraPos) {
      this.#cameraPos.copyFrom(cameraPos);
      this.#material.setVector3('uCameraPos', this.#cameraPos);
      this.optics.updateFrame(cameraPos, timeS, cameraSurfaceY, this.#maxWaveHeight);
    }

    // Keep refraction RTT proportioned if the viewport resized.
    if (this.#refractionRTT) {
      const scale = getOceanOpticalQualityFlags(this.#profile.id).refractionResolutionScale;
      const wantW = Math.max(128, Math.round(rw * scale));
      const wantH = Math.max(128, Math.round(rh * scale));
      if (Math.abs(wantW - this.#refractionW) > 16 || Math.abs(wantH - this.#refractionH) > 16) {
        this.#syncRefractionTarget();
      }
    }
  }

  /** Supplies the same frame, wave spectrum and disturbances used to draw the surface. */
  bindScorchWaterline(effect: Effect): void {
    effect.setFloat('uTime', this.#timeS);
    effect.setVector2('uFocusPos', this.#focusPos);
    effect.setVector4('uOceanGrid', this.#gridParams);
    effect.setArray4('uWaveDirAmp', this.#waveDirAmp);
    effect.setArray4('uWaveFreq', this.#waveFreq);

    let blastHeight = 0;
    for (let i = 0; i < this.#navalD.length; i += 4) {
      const displacement = this.#navalD[i] ?? 0;
      if (displacement > 0 && (this.#navalD[i + 3] ?? 0) >= 0.5) {
        blastHeight += displacement * (1 + Math.abs(this.#navalB[i + 3] ?? 0));
      }
    }
    effect.setFloat2('uScorchWaterline', this.#cameraDepthM, this.#maxWaveHeight + blastHeight);
    effect.setFloat('uMaxBlastDisplacement', blastHeight);
    if (blastHeight > 0) {
      effect.setFloat('uDetailLevel', this.#detailLevel);
      effect.setArray4('uNavalA', this.#navalA);
      effect.setArray4('uNavalB', this.#navalB);
      effect.setArray4('uNavalD', this.#navalD);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#disposeRefractionTarget();
    this.#ripples.dispose();
    this.#material.dispose(true, false);
    this.mesh.dispose();
  }

  #syncRefractionTarget(): void {
    const flags = getOceanOpticalQualityFlags(this.#profile.id);
    const shouldHaveRtt = !this.#isHeadless && flags.refractionTexture;
    if (!shouldHaveRtt) {
      this.#disposeRefractionTarget();
      this.#material.setTexture('uRefractionTex', this.#ripples);
      this.#material.setFloat('uUseRefraction', 0);
      return;
    }

    const engine = this.#scene.getEngine();
    const rw = Math.max(128, Math.round(engine.getRenderWidth() * flags.refractionResolutionScale));
    const rh = Math.max(
      128,
      Math.round(engine.getRenderHeight() * flags.refractionResolutionScale),
    );
    if (this.#refractionRTT && rw === this.#refractionW && rh === this.#refractionH) {
      this.#material.setTexture('uRefractionTex', this.#refractionRTT);
      this.#material.setFloat('uUseRefraction', 1);
      return;
    }

    this.#disposeRefractionTarget();
    const rtt = new RenderTargetTexture(
      'oceanRefractionRTT',
      { width: rw, height: rh },
      this.#scene,
      false,
      true,
      Constants.TEXTURETYPE_UNSIGNED_BYTE,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
      true,
      false,
    );
    rtt.renderParticles = false;
    rtt.ignoreCameraViewport = false;
    rtt.wrapU = Texture.CLAMP_ADDRESSMODE;
    rtt.wrapV = Texture.CLAMP_ADDRESSMODE;
    rtt.clearColor = this.#rttClearColor;
    rtt.renderList = this.#refractionMeshes;

    rtt.onBeforeRenderObservable.add(() => {
      const below = this.#cameraDepthM > 0;
      const sky = collectRefractionMeshes(this.#scene, this.mesh, below, this.#refractionMeshes);
      this.#skyMeshRef = sky;
      this.#savedSkyEnabled = sky?.isEnabled() ?? false;
      if (sky && !this.#savedSkyEnabled) sky.setEnabled(true);

      if (below) {
        const h = this.#lighting.horizonHaze;
        this.#rttClearColor.set(h.r, h.g, h.b, 1);
        this.optics.setWaterClipMode(-1);
      } else {
        underwaterRefractionBackgroundToRef(this.#lighting, this.#rttClearColor);
        this.#rttClearColor.a = 1;
        this.optics.setWaterClipMode(1);
      }
    });

    rtt.onAfterRenderObservable.add(() => {
      this.optics.setWaterClipMode(0);
      if (this.#skyMeshRef && !this.#savedSkyEnabled) {
        this.#skyMeshRef.setEnabled(false);
      }
      this.#skyMeshRef = null;
    });

    this.#scene.customRenderTargets.push(rtt);
    this.#refractionRTT = rtt;
    this.#refractionW = rw;
    this.#refractionH = rh;
    this.#material.setTexture('uRefractionTex', rtt);
    this.#material.setFloat('uUseRefraction', 1);
  }

  #disposeRefractionTarget(): void {
    const rtt = this.#refractionRTT;
    if (!rtt) return;
    const idx = this.#scene.customRenderTargets.indexOf(rtt);
    if (idx >= 0) this.#scene.customRenderTargets.splice(idx, 1);
    rtt.dispose();
    this.#refractionRTT = null;
    this.#refractionW = 0;
    this.#refractionH = 0;
  }

  #buildGrid(subdivisions: number): Mesh {
    const mesh = new Mesh('ocean', this.#scene);
    const n = subdivisions + 1;
    const positions = new Float32Array(n * n * 3);
    const indices = new Uint32Array(subdivisions * subdivisions * 6);

    const halfSubdivs = subdivisions / 2;
    const layout: OceanGridLayout = computeOceanGridLayout(
      this.#options.sizeM,
      this.#options.innerRadiusM,
      subdivisions,
    );
    // Snapping by the exact inner cell size guarantees zero vertex movement in the inner zone.
    this.#snapStepM = layout.cellSizeM;
    this.#gridParams.set(
      layout.innerRadiusM,
      layout.cellSizeM,
      layout.linearOuterM,
      layout.extraOuterM,
    );

    let p = 0;
    for (let j = 0; j < n; j++) {
      const z = oceanGridAxisOffsetM(layout, j - halfSubdivs);
      for (let i = 0; i < n; i++) {
        positions[p++] = oceanGridAxisOffsetM(layout, i - halfSubdivs);
        positions[p++] = 0;
        positions[p++] = z;
      }
    }

    let idx = 0;
    for (let j = 0; j < subdivisions; j++) {
      for (let i = 0; i < subdivisions; i++) {
        const a = j * n + i;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        // Front-facing upward (+Y) in Babylon's left-handed winding.
        indices[idx++] = a;
        indices[idx++] = b;
        indices[idx++] = d;
        indices[idx++] = a;
        indices[idx++] = d;
        indices[idx++] = c;
      }
    }

    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.applyToMesh(mesh, false);

    mesh.material = this.#material;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    // Draw after hull scorch decals (alphaIndex 1) and before surface wakes (alphaIndex 200).
    mesh.alphaIndex = 100;
    return mesh;
  }
}
