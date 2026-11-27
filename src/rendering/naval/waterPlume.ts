import { Effect } from '@babylonjs/core/Materials/effect';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
// Side effect: registers thin-instance support on Mesh (tree-shaken Babylon ships stubs).
// oxlint-disable-next-line import/no-unassigned-import
import '@babylonjs/core/Meshes/thinInstanceMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { LightingConfig } from '../lighting.ts';
import { NAVAL_FX_CONFIG } from './navalFxConfig.ts';

const SHADER = 'greyWolvesWaterPlume';
const RINGS = 30;
const SEGMENTS = 28;

const NOISE_GLSL = /* glsl */ `
float plumeHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float plumeNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(plumeHash(i), plumeHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(plumeHash(i + vec3(0.0, 1.0, 0.0)), plumeHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(plumeHash(i + vec3(0.0, 0.0, 1.0)), plumeHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(plumeHash(i + vec3(0.0, 1.0, 1.0)), plumeHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
`;

/**
 * Each ring of a unit lathe is thrown up ballistically: the top ring is fastest and flies
 * highest, the base drains first, the crown flares and the falling water widens into a
 * curtain. Per-instance data: plumeA = (age s, apex m, base radius m, seed),
 * plumeB = (shell 0 core / 1 mist, flash glow, lean x, lean z).
 */
const VERTEX_SHADER = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec4 plumeA;
attribute vec4 plumeB;
#ifdef INSTANCES
attribute vec4 world0;
attribute vec4 world1;
attribute vec4 world2;
attribute vec4 world3;
#endif
uniform mat4 world;
uniform mat4 viewProjection;
uniform float uGravity;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightFrac;
varying float vAlpha;
varying float vLump;
varying vec4 vParams;
${NOISE_GLSL}
void main(void) {
#ifdef INSTANCES
  mat4 finalWorld = world * mat4(world0, world1, world2, world3);
#else
  mat4 finalWorld = world;
#endif
  float age = plumeA.x;
  float apex = max(plumeA.y, 1.0);
  float baseR = plumeA.z;
  float seed = plumeA.w;
  float shell = plumeB.x;
  float v = position.y;
  vec2 dir = position.xz;

  float g = uGravity;
  float v0 = sqrt(2.0 * g * apex);
  // Water leaves unevenly around the rim, so the crown is ragged rather than flat.
  float launch = 0.78 + 0.42 * plumeNoise(vec3(dir * 2.6 + seed * 1.7, seed, v * 3.0));
  float ringSpeed = v0 * (0.16 + 0.84 * pow(v, 0.7)) * (1.0 - shell * 0.12) * mix(1.0, launch, v);
  float t = max(age - v * 0.1, 0.0);
  float y = ringSpeed * t - 0.5 * g * t * t;
  float tPeak = ringSpeed / g;
  float falling = clamp((t - tPeak) / max(tPeak, 0.05), 0.0, 1.0);
  float landed = step(y, 0.0) * step(0.02, t);
  y = max(y, 0.0);

  float spread = min(age, 3.0);
  float crown = smoothstep(0.6, 1.0, v);
  float r = baseR * (0.62 + 0.38 * (1.0 - v)) * (1.0 + 0.22 * spread);
  r += crown * baseR * (0.25 + 0.45 * spread);
  r += falling * baseR * (0.4 + 0.9 * v);
  r *= 1.0 + shell * (0.3 + 0.35 * v);
  // Lumpy, cauliflower surface: the noise varies up the column as much as around it.
  float n1 = plumeNoise(vec3(dir * 2.2 + seed, v * 9.0 - age * 0.8 + seed));
  float n2 = plumeNoise(vec3(dir * 5.0 - seed, v * 22.0 + age * 0.6));
  r *= 0.7 + 0.45 * n1 + 0.22 * n2;
  y += (n1 - 0.5) * apex * 0.06 * v;
  vLump = n1 * 0.6 + n2 * 0.4;

  vec3 local = vec3(dir.x * r + plumeB.z * y, y - 0.8, dir.y * r + plumeB.w * y);
  vec4 wp = finalWorld * vec4(local, 1.0);
  vWorldPos = wp.xyz;
  vNormal = normalize(vec3(dir.x, 0.3 + falling * 0.5 - crown * 0.35, dir.y));
  vHeightFrac = y / apex;

  float life = tPeak * 2.0 + 1.5;
  float drain = clamp((age - life * 0.55) / (life * 0.6), 0.0, 1.0);
  float lip = 1.0 - smoothstep(0.8, 1.0, v);
  vAlpha = (1.0 - landed) * lip * (1.0 - falling * 0.45) * (1.0 - drain);
  vParams = vec4(age, seed, shell, plumeB.y);
  gl_Position = viewProjection * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform vec3 uWaterColor;
uniform vec3 uFlashColor;
uniform vec3 uFogColor;
uniform float uFogDensity;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vHeightFrac;
varying float vAlpha;
varying float vLump;
varying vec4 vParams;
${NOISE_GLSL}
void main(void) {
  if (vAlpha <= 0.002) discard;
  vec3 toCam = uCameraPos - vWorldPos;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 0.001);
  vec3 N = normalize(vNormal);
  float facing = abs(dot(N, V));
  // Grazing faces thin out so the column reads as a volume rather than a shell.
  float edge = smoothstep(0.02, 0.4, facing);

  float age = vParams.x;
  float n1 = plumeNoise(vWorldPos * 0.32 + vec3(vParams.y, -age * 0.45, 0.0));
  float n2 = plumeNoise(vWorldPos * 0.9 + vec3(0.0, -age * 0.9, vParams.y));
  float density = n1 * 0.6 + n2 * 0.4;
  // The dense mass holds together at first, then tears apart from the top and the edges.
  float erosion = clamp((age - 0.8) * 0.09 + vHeightFrac * 0.15 + vParams.z * 0.18, 0.0, 0.85);
  float breakup = smoothstep(erosion, erosion + 0.25, density);
  float shellAlpha = mix(1.0, 0.32, vParams.z);
  float alpha = min(1.0, vAlpha * edge * breakup * shellAlpha * 1.25);
  if (alpha <= 0.003) discard;

  vec3 L = normalize(-uSunDir);
  float wrap = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
  float back = pow(clamp(dot(-V, L), 0.0, 1.0), 5.0) * 0.4;
  vec3 col = uWaterColor * (uAmbient + uSunColor * (wrap * 0.8 + back));
  // Dense aerated base sits in its own shadow; tumbling water varies in brightness.
  col *= 0.72 + 0.28 * smoothstep(0.0, 0.45, vHeightFrac);
  // Cauliflower self-shadowing between the lumps.
  col *= 0.62 + 0.55 * density * (0.6 + 0.4 * vLump);
  // Hot gases light the base of the column during the flash.
  col += uFlashColor * vParams.w * (1.0 - smoothstep(0.0, 0.5, vHeightFrac));

  float fogArg = dist * uFogDensity;
  col = mix(uFogColor, col, clamp(exp(-(fogArg * fogArg)), 0.0, 1.0));
  gl_FragColor = vec4(col, alpha);
}
`;

function registerShader(): void {
  if (Effect.ShadersStore[`${SHADER}VertexShader`]) return;
  Effect.ShadersStore[`${SHADER}VertexShader`] = VERTEX_SHADER;
  Effect.ShadersStore[`${SHADER}FragmentShader`] = FRAGMENT_SHADER;
}

/**
 * Volumetric-looking water columns: one unit lathe mesh drawn with GPU thin instances
 * (one draw call for every active column, core + mist shell). Ballistic motion, crown flare,
 * curtain collapse and noise erosion all run in the vertex/fragment shaders, so the CPU
 * only writes a few floats per column each frame.
 */
export class WaterPlumes {
  readonly mesh: Mesh;
  readonly #material: ShaderMaterial;
  readonly #matrices: Float32Array;
  readonly #paramsA: Float32Array;
  readonly #paramsB: Float32Array;
  readonly #capacity: number;
  readonly #cameraPos = new Vector3();
  readonly #fogColor = new Color3();
  #count = 0;

  constructor(scene: Scene, capacity: number, lighting: LightingConfig) {
    registerShader();
    this.#capacity = capacity;
    const mesh = new Mesh('navalWaterPlumes', scene);
    buildLathe().applyToMesh(mesh, false);
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSyncBoundingInfo = true;
    mesh.renderingGroupId = 1;
    this.mesh = mesh;

    this.#matrices = new Float32Array(capacity * 16);
    this.#paramsA = new Float32Array(capacity * 4);
    this.#paramsB = new Float32Array(capacity * 4);
    mesh.thinInstanceSetBuffer('matrix', this.#matrices, 16, false);
    mesh.thinInstanceRegisterAttribute('plumeA', 4);
    mesh.thinInstanceRegisterAttribute('plumeB', 4);
    mesh.thinInstanceSetBuffer('plumeA', this.#paramsA, 4, false);
    mesh.thinInstanceSetBuffer('plumeB', this.#paramsB, 4, false);
    // One degenerate (all-zero, clipped) instance compiles the instanced program up front.
    mesh.thinInstanceCount = 1;

    const mat = new ShaderMaterial(
      'navalWaterPlumeMat',
      scene,
      { vertex: SHADER, fragment: SHADER },
      {
        attributes: ['position', 'plumeA', 'plumeB'],
        uniforms: [
          'world',
          'viewProjection',
          'uGravity',
          'uCameraPos',
          'uSunDir',
          'uSunColor',
          'uAmbient',
          'uWaterColor',
          'uFlashColor',
          'uFogColor',
          'uFogDensity',
        ],
        needAlphaBlending: true,
      },
    );
    mat.backFaceCulling = false;
    mat.disableDepthWrite = true;
    mat.setFloat('uGravity', 9.81 * NAVAL_FX_CONFIG.waterGravityScale);
    mat.setColor3('uFlashColor', new Color3(1.0, 0.55, 0.2));
    mesh.material = mat;
    this.#material = mat;
    this.applyLighting(lighting);
  }

  get count(): number {
    return this.#count;
  }

  applyLighting(lighting: LightingConfig): void {
    const mat = this.#material;
    mat.setVector3('uSunDir', lighting.sunDirection);
    mat.setColor3('uSunColor', lighting.sunColor.scale(Math.min(1.2, lighting.sunIntensity)));
    mat.setColor3(
      'uAmbient',
      lighting.skyLightColor.scale(lighting.skyLightIntensity * 0.55).add(lighting.ambientColor),
    );
    mat.setColor3('uWaterColor', lighting.foamColor.scale(0.92));
  }

  /** Starts a frame's instance list. */
  begin(): void {
    this.#count = 0;
  }

  /** Adds one column instance (allocation-free). Returns false once the pool is full. */
  push(
    x: number,
    y: number,
    z: number,
    ageS: number,
    apexM: number,
    radiusM: number,
    seed: number,
    shell: number,
    flash: number,
    leanX: number,
    leanZ: number,
  ): boolean {
    if (this.#count >= this.#capacity) return false;
    const i = this.#count++;
    const m = this.#matrices;
    const o = i * 16;
    m.fill(0, o, o + 16);
    m[o] = 1;
    m[o + 5] = 1;
    m[o + 10] = 1;
    m[o + 15] = 1;
    m[o + 12] = x;
    m[o + 13] = y;
    m[o + 14] = z;
    const a = i * 4;
    this.#paramsA[a] = ageS;
    this.#paramsA[a + 1] = apexM;
    this.#paramsA[a + 2] = radiusM;
    this.#paramsA[a + 3] = seed;
    this.#paramsB[a] = shell;
    this.#paramsB[a + 1] = flash;
    this.#paramsB[a + 2] = leanX;
    this.#paramsB[a + 3] = leanZ;
    return true;
  }

  /** Uploads this frame's instances and camera/fog state. */
  end(cameraPos: Vector3, fogColor: Color3, fogDensity: number): void {
    const mesh = this.mesh;
    // Never drop to zero instances: that would switch the material to its non-instanced
    // variant and recompile on the next explosion. Idle = one all-zero (clipped) matrix.
    if (this.#count === 0) this.#matrices.fill(0, 0, 16);
    mesh.thinInstanceCount = Math.max(1, this.#count);
    mesh.thinInstanceBufferUpdated('matrix');
    mesh.thinInstanceBufferUpdated('plumeA');
    mesh.thinInstanceBufferUpdated('plumeB');
    this.#cameraPos.copyFrom(cameraPos);
    this.#fogColor.copyFrom(fogColor);
    this.#material.setVector3('uCameraPos', this.#cameraPos);
    this.#material.setColor3('uFogColor', this.#fogColor);
    this.#material.setFloat('uFogDensity', fogDensity);
  }

  dispose(): void {
    this.#material.dispose();
    this.mesh.dispose();
  }
}

/** Unit lathe: rings at heights v in [0, 1] around the unit circle (x, z), uv = (angle, v). */
function buildLathe(): VertexData {
  const positions = new Float32Array(RINGS * (SEGMENTS + 1) * 3);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array((RINGS - 1) * SEGMENTS * 6);
  let p = 0;
  for (let r = 0; r < RINGS; r++) {
    const v = r / (RINGS - 1);
    for (let s = 0; s <= SEGMENTS; s++) {
      const a = (s / SEGMENTS) * Math.PI * 2;
      positions[p] = Math.cos(a);
      positions[p + 1] = v;
      positions[p + 2] = Math.sin(a);
      normals[p] = Math.cos(a);
      normals[p + 2] = Math.sin(a);
      p += 3;
    }
  }
  let k = 0;
  const row = SEGMENTS + 1;
  for (let r = 0; r < RINGS - 1; r++) {
    for (let s = 0; s < SEGMENTS; s++) {
      const a = r * row + s;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = d;
    }
  }
  const data = new VertexData();
  data.positions = positions;
  data.normals = normals;
  data.indices = indices;
  return data;
}
