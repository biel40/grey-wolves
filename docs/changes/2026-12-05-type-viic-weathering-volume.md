# Type VIIC hull volume, patrol weathering and waterline wet film

- What: fuller hull sections (upper shoulders, saddle-tank bean) at unchanged historical
  dimensions; localized patrol weathering (slot-lip and seam rust, gravity streaks with meander and
  break-up, clustered irregular chips with primer rim, grime in recesses, micro-scratches, stronger
  plate tone steps) with a porous mask in the ORM alpha; per-fragment waterline wet film
  (`HullWetnessPlugin`) that follows the shader ocean; hull-wide clear coat only after a dive.
- Why: owner request for higher Type VII-C fidelity: the boat read narrow, light and plastic.
- Where: `typeVIIC.ts` (fullness tables), `uboatTextures.ts` (`HULL_WEAR`, `Canvas.weather`,
  `chipAt`, `streakWeight`, `scratchField`), `hullWetnessPlugin.ts`, `uboatMaterials.ts`
  (`updateSurface`), `uboat.ts` (sea height and splash band per frame).
- Verified: dimensions were already 1:1 (67.10 / 6.20 / 4.74 m, test). `npm run typecheck`, `lint`
  (no errors), `build` OK; `test:full` 724/727, the 3 failures are 5 s timeouts of
  `deckGun`, `gameSession` AC-03 and `torpedoDepthRestriction` that fail identically on clean
  `HEAD` and pass alone. Texture generation (worker) 1024 px 602 to 634 ms, 2048 px 1768 to
  2194 ms. Draw calls unchanged. GPU cost of the film (one extra wave-height evaluation per hull
  fragment) not measured. Owner to review the look in game at close range and at sea.
- Learned: Babylon regex injection (`!` keys) substitutes `$0`, not `$&`.
