# Merchant freighter visual overhaul and realistic structural breakup

- What: Fixed floating/misplaced meshes on `SS Northwood`, upgraded all merchant PBR textures and
  architectural details, replaced flat rectangular impact boxes with petaled 3D hull breaches +
  alpha-masked scorch halos, and added deterministic progressive structural breakup (hull splitting
  in two with exposed jagged fracture bulkheads, falling funnel and masts, snapping rigging,
  blasted/floating hatches and lifeboats, boiler steam eruptions and GPU thin-instanced 3D flotsam).
- Why: Owner review flagged floating parts in the sky/water, misplaced/crude geometry and textures,
  and requested realistic torpedo impact breaches and structural breakup during sinking.
- Where: `src/rendering/ships/merchantGeometry.ts`, `merchantTextures.ts`, `merchantShip.ts`,
  `shipDebris.ts`, `fleetRenderer.ts`, `src/rendering/naval/breakupController.ts`,
  `navalEffects.ts`; tests in `tests/unit/merchantGeometry.test.ts`, `breakupController.test.ts`,
  `tests/integration/navalEffects.test.ts`.
- Verified: `npm run typecheck`, `npm run lint` (0 errors), `npx prettier --check` on all touched
  files, `npm run test:full` (28 files / 255 tests passed), `npm run build` (clean production + PWA
  build), plus offline software 3D renders of intact, close-up and mid-breakup poses. Live 60 FPS
  browser visual inspection left for owner (Chrome remote debugging was not active).
- Learned: Mixing `MeshBuilder` instances (creating geometry on `superMesh` and calling
  `palette.place()` with its vertex index) silently displaced hundreds of prior palette vertices
  into mid-air; tight ship-space envelope bounds assertions in `merchantGeometry.test.ts` now guard
  against regressions.
