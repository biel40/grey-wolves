# Type VIIC (U 96) integration, displaced ocean and lighting presets

- What: Replaced the primitive submarine placeholder with the procedural Type VIIC (U 96, 4th
  patrol) across 4 LODs, PBR materials, a Web Worker texture pipeline and animated fittings.
  Added a shared 5-wave ocean shader, boat buoyancy (heave/pitch/roll), bow foam, curved stern
  wake, clear-coat hull wetness, 4 lighting presets (`day`/`overcast`/`sunset`/`night`) with
  offline procedural IBL, and live `low`/`medium`/`high` graphics quality controls in the pause menu.
- Why: Finish the in-progress U-boat visual upgrade and deliver realistic North Atlantic water and
  lighting with zero external/CDN assets (AC-06).
- Where: `src/rendering/uboat/{uboat,uboatMaterials,uboatTextureWorker}.ts`,
  `src/rendering/{waves,lighting,quality,ocean,wake,environment,gameRenderer,engine,cameraRig}.ts`,
  `src/core/visualSettings.ts`, `src/ui/pauseMenu.ts`, `src/app/{gameSession,gameApp}.ts`,
  `src/main.ts`; removed dead `submarineProxy.ts` and `palette.ts`.
- Verified: `npm run check` (typecheck, oxlint, prettier, 109/109 tests across 13 files) and
  `npm run build` (including bundled module worker and PWA precache). Left for manual check:
  visual review/screenshot comparison and `?debug` FPS measurement in a visible browser (Chrome
  remote debugging was unavailable).
- Learned: `NullEngine.getRenderingCanvas()` returns `undefined` (not `null`) and cannot create a
  `RawCubeTexture` without a WebGL context; guard headless paths with `!engine.getRenderingCanvas()`.
