/** Moon, drifting cloud banks and stars shared by the title and patrol. */
export const NIGHT_SKY = /* glsl */ `
uniform sampler2D uMoon;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise2d(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float turbulence(vec2 p) {
  float density = 0.0;
  float weight = 0.52;
  for (int i = 0; i < 6; i++) {
    density += weight * noise2d(p);
    p = mat2(1.63, 1.24, -1.24, 1.63) * p + 9.7;
    weight *= 0.49;
  }
  return density;
}

vec3 nightSky(vec3 d) {
  float height = max(0.0, d.y);
  float time = uSkyParams.w;
  vec3 right = normalize(vec3(uMoonDir.z, 0.0, -uMoonDir.x));
  vec2 sky = vec2(dot(d, right), height);
  #ifdef ATLANTIC_NIGHT
    const float radius=0.009;
    time *= 0.36;
  #else
    const float radius=0.021;
  #endif
  vec2 disc = vec2(sky.x, dot(d, cross(uMoonDir, right))) / radius;
  float r = length(d - uMoonDir) / radius;
  float halo = 1.0 / (1.0 + 0.14 * r * r);
  float glow = exp(-r * 0.16);
  vec3 silver = vec3(0.61, 0.80, 1.0);
  #ifdef ATLANTIC_NIGHT
    silver = vec3(0.72,0.81,0.88);
    glow = exp(-r*0.095);
  #endif
  vec3 col = mix(uSkyLowerBand, uSkyZenith, smoothstep(0.0, 0.32, height));
  col += silver * (0.32 * halo + 0.33 * glow);

  // Sparse pinpricks behind the cloud deck, fading into marine haze at the horizon.
  vec2 grid = sky * 102.0;
  #ifdef ATLANTIC_NIGHT
    // Stereographic projection avoids streaks and mirrored constellations overhead.
    grid=d.xz/(1.0+height)*128.0;
  #endif
  vec2 cell = floor(grid);
  vec2 star = fract(grid) - vec2(hash(cell + 51.0), hash(cell + 98.0));
  float light = smoothstep(0.89, 1.0, hash(cell));
  col += silver * light * exp(-dot(star, star) * 260.0) * smoothstep(0.04, 0.2, height) * 0.62;

  if (r < 2.5) {
    float edge = max(0.0, r - 1.0);
    col += silver * 0.18 * exp(-edge * 5.5);
    vec3 moon = texture2D(uMoon, 0.5 + disc * vec2(0.5, -0.5)).rgb;
    col = mix(moon, col, smoothstep(0.98, 1.02, r));
  }

  // Project wind-sheared banks onto the sky, with a clearing and silver lining near the moon.
  vec2 uv = vec2(sky.x * 6.5, log(height + 0.042) * 5.2);
  uv.x += time * 0.025;
  float bank = turbulence(uv + 0.6 * noise2d(uv * 1.7 + time * 0.014));
  float wisps = noise2d(uv * vec2(2.2, 5.8) - time * 0.022);
  float density = bank + 0.09 * wisps - 0.22 * halo - 0.06 * glow;
  #ifdef ATLANTIC_NIGHT
    density=bank+0.12*wisps-0.09*halo-0.025*glow;
  #endif
  float cover = smoothstep(0.38, 0.68, density);
  vec3 shadow = vec3(0.012, 0.031, 0.060) + silver * 0.07 * bank;
  vec3 lining = silver * (0.1 + 0.55 * glow) * (1.0 - cover);
  col = mix(col, shadow + lining, cover * 0.97);
  vec3 fog = uHorizonHaze + silver * 0.18 * exp(-length(d.xz - uMoonDir.xz) * 8.0);
  #ifdef ATLANTIC_NIGHT
    fog = uHorizonHaze + silver * 0.045 * exp(-length(d.xz - uMoonDir.xz) * 8.0);
  #endif
  col = mix(fog, col, smoothstep(0.0, 0.064, height));
  return col;
}
`;
