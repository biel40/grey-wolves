# Vertical torpedo water column, bigger fireball

- What: torpedo hits throw less water and keep it in a narrow, near-vertical column (thinner core,
  smaller base dome, fewer and almost upright jets, tighter falling curtain and mist); the breach
  fireball is denser, larger, lasts longer and the flash is brighter.
- Why: owner feedback — the water was excessively violent and wide; fire should read more.
- Where: `NAVAL_FX_CONFIG` (`plumeHeightM`, `plumeRadiusM`, `sprayCount`, `mistCount`, `fireCount`,
  `capacity.fire`, `flashIntensity`), `#pushPlume`, `#spawnSpray`, `#spawnMist`, `#spawnFire` in
  `navalEffects.ts`, core/curtain radius in the `waterPlume.ts` vertex shader.
- Verified: `unit/navalFx` + `integration/navalEffects` pass; `?navalfx` sandbox renders with no
  console errors. Look and balance left to the owner's eye.
