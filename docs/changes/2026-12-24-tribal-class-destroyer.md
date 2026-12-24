# British Tribal-class destroyer (HMS Cossack F03, 1941)

- What: Added the 1941 Royal Navy Tribal-class fleet destroyer (`tribalClassDestroyer` /
  `tribal-class`, `HMS Cossack F03`, 114.9 m × 11.13 m × 3.96 m) alongside the existing G-class
  destroyer (`HMS Griffin H31`), with an original 3-LOD procedural model, 1941 Admiralty 507A/507C
  offline PBR textures, twin turrets (A/B/Y 4.7-in Mk XII, X 4-in Mk XVI HA/LA), differentiated
  funnels, 1941 radar/cut-down mainmast, pom-pom & ASW stern, archetype-driven rendering/colliders,
  and two-escort screening (`HMS Griffin` + `HMS Cossack`) in **Happy Times** with convoy screen
  retention and depth-charge anti-duplication.
- Why: Expand enemy warship variety with a visually unmistakable historical British destroyer class
  and extensible class-driven architecture without duplicating destroyer logic.
- Where: `src/simulation/vesselClasses.ts`, `types.ts`, `config.ts`, `ships.ts`,
  `navalDetection.ts`, `navalArtillery.ts`, `depthCharges.ts`, `navalGroups.ts`, `vesselAi.ts`,
  `src/rendering/ships/tribalGeometry.ts`, `tribalTextures.ts`, `destroyerArchetypes.ts`,
  `destroyerShip.ts`, `destroyerDamageGeometry.ts`, `fleetRenderer.ts`,
  `src/rendering/cameraCollision/vesselShapes.ts`, `vesselSync.ts`, `src/i18n/locales/*.ts`,
  `tests/unit/tribalDestroyer.test.ts`, `tests/integration/tribalDestroyer.test.ts`.
- Verified: `npm run check`, `npm run build` and browser visual check on `?destroyer&class=both`
  (owner manual check remains for full-speed periscope framing, real-device FPS and Happy Times
  live-play feel).
