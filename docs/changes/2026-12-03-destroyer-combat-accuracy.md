# Destroyer combat accuracy, progressive acquisition & submarine combat damage

- What: Fixed enemy destroyer gunnery accuracy by replacing the biased 2D dispersion model with a
  dynamic accuracy solver, progressive target acquisition (`NONE` → `LOCKED`) with smoothed velocity
  lead, real 3D RK2 ballistic shells against the Type VIIC 3D hull/tower collider, persistent
  submarine combat damage (flooding, fire, smoke, system faults, hull scars), punchier naval impact
  FX/audio, and combat telemetry + 3D collider debug tools (`?aidebug` / `?combatdebug`).
- Why: Destroyers previously missed nearly all shots even against a surfaced stationary submarine
  at point-blank range due to an irreducible 28 m visual uncertainty annulus, zero velocity lead,
  and a 2D flat-footprint impact check; direct hits also lacked meaningful damage consequences.
- Where: `src/simulation/combatAccuracy.ts`, `src/simulation/submarineDamage.ts`,
  `src/simulation/navalArtillery.ts`, `src/simulation/artilleryProjectiles.ts`,
  `src/simulation/navalDetection.ts`, `src/simulation/config.ts`,
  `src/rendering/uboat/submarineDamageFx.ts`, `src/rendering/naval/artilleryFx.ts`,
  `src/rendering/ships/perceptionDebugViz.ts`, `src/audio/artilleryAudio.ts`,
  `src/ui/navalAiDebug.ts`, `src/ui/stationPanels.ts`, `src/i18n/locales/{es,en,ca}.ts`,
  `tests/unit/destroyerCombatAccuracy.test.ts`.
- Verified: `npm run typecheck`, `npm run lint` (0 errors), `npm run format:check`,
  `npx vitest run --reporter=agent --maxWorkers=8` (83 files, 712/712 passed), and
  `npm run build` (clean bundle + PWA precache). Left for manual browser check: visual feel of 3D
  ballistic tracers, varied water plumes, submarine fire/smoke/scar FX, camera shake, and
  `?aidebug` 3D collider wireframes at 60 FPS.
- Learned: `SubmarineDamageEffects` allocates its scar/particle pool lazily on the first recorded
  hit so undamaged sessions incur zero Babylon NullEngine/GPU overhead; running Vitest with 32
  default threads on Windows can trigger 5 s timeouts on heavy NullEngine integration tests due to
  worker startup contention (`--maxWorkers=8` runs faster and 100% green).
