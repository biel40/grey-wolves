# Naval artillery audio & visual overhaul

- What: Redesigned naval artillery audio and visuals around a shared per-class/caliber profile
  registry (`navalArtilleryProfiles.ts`) covering G-class 4.7″, Tribal-class twin 4.7″/4″ HA/LA
  and Type VIIC 8.8 cm guns without class duplication: 5-layer sample-driven spatial audio
  (`ArtilleryAudioController`: crack, mainBlast, lowEnd, mechanical, open-sea distantTail; zero
  synthesis, distance LPF, speed-of-sound delay, salvo compression, priority voice eviction and
  pause/resume continuity), crew-coherent listening across cameras (`listenerCoherence.ts` — Free
  Roam never alters crew immersion/distance), multi-layer organic muzzle flashes (80–150 ms,
  3-plane 4-variant plume, asymmetric core, blast collar, hot gas transition, sparks), world-space
  volumetric cordite smoke inheriting ship velocity with drag/wind drift and salvo throttling,
  pooled dynamic lighting (`maxSimultaneousLights = 6` fix + 2 prewarmed PointLights + ocean
  `uArtilleryFlash[2]`) and independent per-barrel 4-stage hydro-pneumatic recoil.
- Why: Owner request for realistic, authoritative WWII naval artillery audiovisuals across
  destroyer classes without sacrificing desktop/mobile performance or adding synthetic audio.
- Where: `src/core/navalArtilleryProfiles.ts`, `src/simulation/navalArtillery.ts`,
  `src/audio/artilleryAudioController.ts`, `src/audio/listenerCoherence.ts`, `gameAudio.ts`,
  `src/rendering/naval/artilleryFxConfig.ts`, `artilleryFx.ts`, `navalEffects.ts`, `ocean.ts`,
  `src/rendering/ships/destroyerShip.ts`, `fleetRenderer.ts`, `merchantShip.ts`,
  `shipInteriorView.ts`, `src/rendering/uboat/uboatMaterials.ts`, `gameRenderer.ts`,
  `src/app/gameSession.ts`, `tests/unit/navalArtilleryOverhaul.test.ts`, `navalAudio.test.ts`,
  `tests/integration/navalArtillery.test.ts`.
- Verified: `npm run check` and `npm run build` pass, including Sandbox (G-class + Tribal) and
  Happy Times integration coverage (day/night, surfaced/submerged, Free Roam, pause/resume).
  Still needs the owner:
  in-browser visual, 60 FPS and by-ear mix review.
- Recordings: 19 CC0 clips (505 KB) fill the 5 `sfx/artillery/` layers, attack-aligned and
  level-matched; origin and licence in [ASSETS](../ASSETS.md). A test requires every registered clip
  to exist on disk and be listed there.
