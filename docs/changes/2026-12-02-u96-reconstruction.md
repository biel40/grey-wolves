# U 96 hull lines from the US Navy schematic, plain grey and sawfish emblem

- What: The Type VIIC hull is refitted to the public-domain US Navy schematic. This covers the
  plan breadths of the body, the high, gradually tapered saddle tanks, the aft keel rise and the
  stem profile. The deck gun moves to z 8.2 (about 3 m ahead of the bridge), the Wintergarten
  shifts forward and the stern gear moves about 1 m forward. The splinter camouflage is gone:
  the boat is plain Dunkelgrau 51 with the green laughing sawfish on both sides of the tower.
  Deck planks no longer show rectangular slots. A dev-only `?uboatstudio` page shows the model
  in fixed review views.
- Why: Owner brief for a high-fidelity U 96 (1941) reconstruction against a museum model and
  box art. Neither those references nor period photos show camouflage.
- Where: `typeVIIC.ts` (station tables, `SADDLE_WIDTH_TABLE`, `saddleBulgeAt`, `rakeShift`,
  stern gear, `DECK_GUN_Z`), `uboatTextures.ts` (`sawfishEmblem`, `buildWood`), `hullGeometry.ts`
  (`segmentBounds` seams), `fittingsGeometry.ts` (skeg, locker, bollards), `towerGeometry.ts`,
  `artilleryMount.ts` (gun mount position), `uboatStudio.ts`, `main.ts`,
  `tests/unit/uboatGeometry.test.ts` (schematic and emblem tests).
- Verified: `npm run check` (64 files, 520 tests passed); `npm run build` passes and the studio
  is not in `dist`. The 12 review captures were taken in the browser (studio: port, starboard,
  front, rear, top, bow 3/4, stern 3/4, tower; in game: surface run, submerged at 30 m, night,
  menu). The deck gun station and free camera work. At high quality on a desktop GPU: 60 FPS,
  16.7 ms frames, 193k vertices. The periscope view was not re-checked in the browser.
- Learned: Orthographic studio views must pass a fixed LOD probe to `Uboat.update`, or the
  camera distance selects a coarse LOD. Bow shutter tessellation depends on the `segmentBounds`
  seam heights where there is no saddle tank.
