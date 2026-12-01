# Deep seabed no longer shows as a black patch through the surface

- What: Seen from above water, the seabed in the refraction pass now fades into the pass's
  open-water clear colour as its water path grows, instead of into the depth-dependent in-scatter.
  A seabed too deep to see (deep preset, 200 m+) now disappears rather than drawing a dark patch
  outlined by the seabed chunk grid.
- Why: Owner report: "se ve algo negro en el agua" next to the boat in the orbit camera.
- Where: `underwaterRefractionBackgroundToRef` in `src/rendering/lighting.ts` (shared by the ocean
  refraction clear colour and the seabed uniform `uRefractionBackground`), `src/rendering/seabed.ts`.
- Verified: `npm run check` (475 tests) and `npm run build` passed; dev preview at orbit start and a
  steep downward orbit angle shows no patch and no console errors. Shallow seabed presets seen from
  above are left for owner review.
- Learned: hulls in the same pass (plugin path) still converge to the in-scatter colour; a hull that
  sinks deep under the camera could show the same darker silhouette.
