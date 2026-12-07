# Closed Tube V housing and aged propeller bronze

- What: the stern Tube V fairing is now solid from outside, so the bore liner and the seated
  warhead no longer show through below the stern while the shutter is shut. The screws use a new
  aged-bronze swatch (tarnish, verdigris, salt specks, darker fouled roots) instead of the clean
  fittings bronze.
- Why: owner screenshot showed spotless propellers and the torpedo tube visible from below with the
  doors closed.
- Where: `sternTubeHousingAndSkeg` and `buildSternTorpedoDoor` loft winding in
  `src/rendering/uboat/fittingsGeometry.ts`; `propellerBronze` in `atlas.ts` and `buildPalette` in
  `uboatTextures.ts`; propeller UV/shade in the screw build; blur-disc colour in `uboat.ts`.
- Verified: `?uboatstudio` underside and aft close-ups, with `torpedoTubeLoaded_5` forced visible
  (hidden by the housing). Full suite 751/755: the 3 integration timeouts pass in isolation and the
  `docs` line budget (`GAME_SYSTEMS.md`, 210 lines) and `format:check` on
  `2026-12-05-owner-impact-alarm-audio.md` were already failing. `npm run build` OK. Look in the
  real game underwater lighting is left for the owner.
- Learned: `loft(..., { flip: true })` faces inward; the housing had been inside-out, so backface
  culling hid it from outside. Prefer `orientOutward` for closed sections.
