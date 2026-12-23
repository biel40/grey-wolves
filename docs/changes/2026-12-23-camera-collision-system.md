# Camera Collision System

- What: Added a centralized, allocation-free 3D camera collision system preventing external (`orbit`,
  `chase`) and `freeRoam` cameras from penetrating any vessel (Type VIIC, G-class destroyer,
  merchant/tanker/coaster, and future classes) above or below water, while preserving anchored
  station views (`bridge`, `periscope`, `deckGun`) and preparing `exterior` / `interior` collision
  domains with Type VIIC access-point hooks.
- Why: External and free cameras previously clipped through submarine and ship geometry during close
  zoom, orbiting, free exploration, and vessel motion/sinking.
- Where: `src/rendering/cameraCollision/` (`types.ts`, `targetTypes.ts`, `math.ts`, `solver.ts`,
  `vesselShapes.ts`, `vesselSync.ts`), `src/rendering/cameraRig.ts`, `src/rendering/freeRoamCamera.ts`,
  `src/rendering/gameRenderer.ts`, `src/rendering/ships/` (`merchantGeometry.ts`, `merchantShip.ts`,
  `destroyerShip.ts`, `fleetRenderer.ts`), dev-only `src/rendering/debug/cameraCollisionDebugViz.ts`
  (`?camdebug` / `?debug=camera`), `src/app/gameSession.ts`, `src/app/gameApp.ts`, `src/main.ts`,
  `src/ui/debugOverlay.ts`.
- Verified: Unit & integration tests (`tests/unit/cameraCollision.test.ts`,
  `tests/integration/cameraCollision.test.ts`), full `npm run check` and `npm run build` pass.
  Visual feel in a visible browser (`?camdebug` in sandbox & Happy Times) remains for owner review.
- Learned: `GameRenderer.render` now runs `fleet.update` and camera collision resolution before
  atmosphere/ocean updates and calls `scene.render(false)` so `ArcRotateCamera._checkInputs()` never
  overrides the collision-resolved pose on the same frame. Multi-tier stacked box depenetration
  uses a 6-ray vessel-aligned escape fallback to prevent ping-ponging inside ship holds.
