# Functional enemy naval artillery

- What: HMS Griffin's four QF 4.7-inch mounts now fight. A reusable, deterministic artillery
  component gives each mount availability states, training/elevation, staggered reloads, damage
  knock-out and simulated shells with flight time, bracketing dispersion and landing resolution
  (submarine, other hulls, sea). Surfaced hits remove hull integrity through the pressure model;
  a submerged boat is never hit. Guns fire only in a hostile engagement, on the ship's own visual
  estimate. Shields/barrels are separate trainable/recoiling parts with muzzle flash, smoke, shell
  streaks, water columns, casing-hit sparks, spatial audio and crew reports. No depth charges.
- Why: Owner request (first functional enemy naval artillery).
- Where: `src/simulation/navalArtillery.ts` (new), `config.ts` (`DEFAULT_NAVAL_ARTILLERY_CONFIG`),
  `vesselClasses.ts` (`ArtilleryLayout`), `simulation.ts`, `types.ts` (`artillery`, `shells`,
  `artilleryEvents`, `debugArtillery`), `pressure.ts` (`applyExternalHullDamage`, cause
  `gunfire`); `src/rendering/naval/artilleryFx.ts`/`artilleryFxConfig.ts` (new),
  `destroyerGeometry.ts` (`gunMounts`), `destroyerShip.ts`, `fleetRenderer.ts`,
  `gameRenderer.ts`; `src/audio/audioConfig.ts` (`GUNFIRE_AUDIO_LAYERS`), `gameAudio.ts`;
  `src/ui/reports.ts`, `encounterDebugPanel.ts`; es/en/ca strings.
- Verified: see the closing report of this change (`npm run check`, `npm run build`, new
  `tests/unit/navalArtillery.test.ts` and `tests/integration/navalArtillery.test.ts`). Visual,
  audio and balance review left to the owner in a visible browser.
- Learned: Babylon `rotation.x > 0` dips +Z, so barrel elevation is negated. Sounds reuse the
  recorded impact clips (no new asset); the FX ignore events present on their first frame so a
  rebuilt renderer never replays old shots.
