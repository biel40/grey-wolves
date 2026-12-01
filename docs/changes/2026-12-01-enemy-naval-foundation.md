# Enemy naval system foundation — Royal Navy G-class destroyer (Phase 1)

- What: Added a modular, data-driven enemy naval architecture (`vesselClasses`, `vesselAi`,
  `vesselNavigation`), the first hostile Royal Navy warship (G-class destroyer _HMS Griffin H31_
  with 3 LODs, Admiralty grey PBR textures, bow pennant, spinning bronze propellers, rudder,
  wave-conforming bow foam & stern wake, ocean buoyancy, turn heel, torpedo damage & sinking
  integration), polymorphic `NavalFleetRenderer` with snapshot interpolation and generation-based
  respawn disposal, and a dev-only sandbox (`?destroyer` / `?enemysandbox`) with live entity
  telemetry overlay and debug controls.
- Why: Establish an extensible foundation for future destroyers, corvettes and frigates without
  duplicating simulation, ocean, damage, sinking or camera systems.
- Where: `src/simulation/vesselClasses.ts`, `vesselAi.ts`, `vesselNavigation.ts`, `ships.ts`,
  `types.ts`, `config.ts`, `simulation.ts`; `src/rendering/wake.ts`,
  `src/rendering/ships/destroyerGeometry.ts`, `destroyerTextures.ts`, `destroyerShip.ts`,
  `fleetRenderer.ts`; `src/gameplay/destroyerSandboxScenario.ts`;
  `src/ui/destroyerSandboxPanel.ts`; `src/app/gameSession.ts`, `gameApp.ts`, `src/main.ts`.
- Verified: `npm run check` (typecheck, lint, format check, full Vitest suite including new
  `enemyNaval`, `destroyerGeometry`, and `destroyerLifecycle` tests) and `npm run build` pass.
  Visual proportions, wake look-and-feel and 60 FPS cost need the owner's browser review at
  `?destroyer`.
- Learned: `src/simulation/` architecture boundary tests require flat sibling imports (`./*.ts`)
  and AC-06 forbids `http://`/`https://` strings even in source comments.
