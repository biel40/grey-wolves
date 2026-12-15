# Naval destruction & torpedo impact overhaul

- What: Overhauled torpedo explosions (exact collision origin, depth/ship/severity profiles, 3D
  crossed flash + sparks + steel shards + underwater Fresnel shock shell, surface shock-vapor
  skirt, crown curl-over & fragment normal relief, waterline/underwater plume attenuation), 3D
  hull breaches (inward rim buckling/charring, hanging strips, exposed interior ribs, recessed
  ember clusters replacing boxes), persistent fires/embers/convective smoke (progressive
  submersion quenching, prewarmed `shipFireLight`, flickering night/day ocean fire reflections
  `uNavalFire[4]`, optic-magnification LOD & off-frustum throttling), real simulation-driven
  two-body merchant catastrophic splits across 4 visual tiers, and layered licensed destruction
  audio (`impact-explosion.mp3`, `metal-plate-hit.mp3`, `hullBreak`).
- Why: Deliver Silent Hunter 5 / UBOAT / War Thunder Naval weight, scale and visual coherence
  from impact through persistent fires and catastrophic sinking without breaking performance or
  adding parallel systems.
- Where: `src/rendering/naval/{navalFxConfig,waterPlume,navalTextures,impactEffects,navalEffects,navalSandbox,breakupController}.ts`,
  `src/rendering/{ocean,gameRenderer}.ts`,
  `src/rendering/ships/{hullFracture,merchantGeometry,merchantShip,destroyerShip,fleetRenderer,shipInteriorView,shipDebris}.ts`,
  `src/audio/{audioConfig,gameAudio}.ts`, `src/ui/navalSandboxPanel.ts`, `src/app/gameSession.ts`,
  `tests/{unit/navalFx,unit/hullFracture,unit/navalAudio,integration/navalDestructionOverhaul}.test.ts`.
- Verified: `npm run check` (101 files, 836 tests passed, 0 failed/skipped; typecheck + lint +
  format clean) and `npm run build` (882 ms, 57 PWA entries). Multi-ship NullEngine benchmark
  (5 damaged ships + 3 simultaneous blasts, 240 frames): BEFORE `1.033 / 3.739 ms` → AFTER
  `0.973 / 3.174 ms`, `lights=2`, 0 resource leaks on dispose. Manual check still needed: live
  WebGL visual & FPS inspection across cameras/day/night (`?navalfx`, `?destroyer`, `?convoy`)
  and real audio listening (Chrome remote debugging was unavailable).
- Learned: `new Matrix()` in Babylon initializes to all zeros (not identity); `ShipEffectsEmitter`
  matrices must initialize with `Matrix.Identity()`. Keeping `NAVAL_EXTRA_AUDIO_CUES` and
  `NAVAL_IMPACT_AUDIO_CUES` contracts intact while adding `NAVAL_DESTRUCTION_AUDIO_CLIPS` preserves
  all audio invariants with zero runtime synthesis.
