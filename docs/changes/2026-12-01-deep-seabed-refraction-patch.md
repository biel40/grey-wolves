# Deep seabed no longer shows as a black patch, above or below the surface

- What: Anything seen through water (seabed, hulls, debris, torpedoes) now fades into the
  far-field water colour as its water path becomes opaque, instead of into the depth-dependent
  in-scatter. A seabed too deep to see (deep preset, 200 m+) disappears instead of drawing a dark
  patch through the surface, or a dark "mountain" silhouette when the camera is underwater.
- Why: Owner report: "se ve algo negro en el agua", first from the orbit camera, then from
  underwater.
- Where: `opticsCompositeWater` and the `uOpticsFarField` uniform in
  `src/rendering/oceanOpticsGlsl.ts`. `OceanOpticsUniforms.setFarField`, fed each frame by
  `GameRenderer`: the open-water refraction background (`underwaterRefractionBackgroundToRef` in
  `lighting.ts`, also the ocean's refraction clear colour) above the surface, `scene.clearColor`
  underwater. Used by `opticsApplyMedium`, the plugin refraction branches and `seabed.ts`.
- Verified: `npm run check` (476 tests) and `npm run build` passed. In the dev preview the seabed
  shows no patch at orbit start or at a steep downward angle. With the free camera at -11 m
  pitched down, 10 seabed chunks are in frame and hiding them changes no pixels beyond the
  frame-to-frame particle noise. No console errors. Shallow seabed presets are left for owner review.
- Learned: the far field must equal what the pass clears to. Underwater that is
  `Environment.setAtmosphere`'s horizontal in-scatter at camera depth, which is much lighter than
  the in-scatter a deep target's effective depth produces.
