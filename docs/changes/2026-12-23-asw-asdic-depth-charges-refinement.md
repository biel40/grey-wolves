# ASW, ASDIC, underwater explosions, localized damage & stability overhaul

- What: Hardened non-omniscient ping-gated ASDIC detection, approach-aligned ASW search &
  damage-aware destroyer disengagement; upgraded Mk VII depth charges, volumetric underwater gas
  globes, asymmetric fragmenting water columns, localized dispersive ocean wave ripples, smooth
  steering/diving blast impulses, flooding stability loss, periscope fault lockout, submerged hull
  leak bubbles, interior ASDIC bulkhead resonance, electrical flicker CSS, crew ASDIC reports, and
  3-ring debug blast zones + `Sub Critical` sandbox trigger.
- Why: Full ASW/ASDIC/depth-charge overhaul across simulation, rendering, audio, UI, i18n and debug
  tools (Silent Hunter III/IV & UBOAT references).
- Where: `src/simulation/{navalAiConfig,navalContacts,navalDetection,vesselFsm,vesselAi,shipStructure,ships,depthCharges,diving,navigation,simulation,types}.ts`,
  `src/rendering/{oceanWaveGlsl,gameRenderer,underwaterAtmospherePass}.ts`,
  `src/rendering/naval/{navalFxConfig,waterPlume,depthChargeRenderer,impactEffects,navalEffects}.ts`,
  `src/rendering/uboat/submarineDamageFx.ts`, `src/rendering/ships/perceptionDebugViz.ts`,
  `src/audio/{asdicAudio,gameAudio}.ts`, `src/ui/{stations,reports,navalAiDebugPanel,naval.css}`,
  `src/app/gameSession.ts`, `src/i18n/locales/{es,en,ca}.ts`, `docs/{ASSETS,NAVAL_AI}.md`.
- Verified: `npm run check` and `npm run build` pass cleanly; live WebGL/audio feel and FPS budget
  on target mobile/desktop devices remain for owner manual check.
- Learned: Between discrete ASDIC pings (~3.2 s), weak passive acoustic cues must preserve active
  sonar track/datum inside `sonarLostGraceS` rather than clobbering `hasSubmergedTrack`.
