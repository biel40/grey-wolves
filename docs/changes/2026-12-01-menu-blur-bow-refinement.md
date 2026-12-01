# Main-menu reveal blur fix and Type VIIC bow refinement

- What: Removed the soft dark smear that swept across the exterior reveal after the periscope
  shot; refined the shared Type VIIC (bow lines, stem, tower rake, anchor pocket) and its paint
  normals (no more diagonal hatching or frame corrugation), plus a damp waterline band.
- Why: Owner report of a moving blur after the cinematic and of a flat, wedge-like bow.
- Where: `src/ui/periscopeOptics.css`, `src/ui/mainMenu.ts`, `src/ui/titleScreen.css`,
  `src/rendering/uboat/typeVIIC.ts` (`rakeShift`, bow tables), `hullGeometry.ts` (stem
  closure), `towerGeometry.ts` (`TOWER_LEVELS`), `fittingsGeometry.ts` (`anchor`),
  `uboatTextures.ts`, `uboatMaterials.ts`; tests in `mainMenu.test.ts`, `uboatGeometry.test.ts`.
- Verified: targeted unit/integration suites, `npm run check`, `npm run build`; before/after
  screenshots in a hidden browser pane (frame rate not representative). LOD0 +108 triangles,
  draw calls unchanged. Owner to review the reveal at 60 FPS in a visible browser.
- Learned: the blur was CSS, not WebGL: the `expanding` iris scaled a `will-change: transform`
  aperture (260vmax box-shadow surround, layer beyond GPU texture limits) up to 3.8x, so the
  compositor magnified a low-resolution raster; the layer also stayed alive in the idle menu.
  The hull hatching came from value-noise top octaves (paint `fine` field and detail map)
  that survive anisotropic filtering at grazing angles.
- Follow-up (owner report, same day): the remaining "moving background" was the title film grain:
  a 128 px noise tile upscaled to 160 px (blurred blotches) jittering ±22 px about 7×/s
  (`title-grain-shift`). It is now static, native-size and pixelated (`.title-grain`).
