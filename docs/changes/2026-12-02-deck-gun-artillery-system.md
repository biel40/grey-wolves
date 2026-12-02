# Type VIIC 8.8 cm SK C/35 Deck Gun & Reusable Naval Artillery System

- What: Implemented a decoupled, physically simulated naval artillery system and playable 8.8 cm SK
  C/35 deck gun station (`F10` / `U`) with articulated pedestal/carriage/cradle/sight/recoil 3D
  model, wave-coupled gunner & optical sight camera (1× / 2.5× / 5×), 9-state mount FSM, RK2
  ballistics with drag/wind and continuous swept collisions against dynamic waves and 3D ship
  volumes, 6-zone localized ship damage (waterline flooding, machinery speed loss, deck/super
  fires, progressive sinking), recoil/muzzle/splash VFX, spatial audio and Silent Hunter-style HUD
  in Spanish, English and Catalan.
- Why: Deliver an authentic, physically coherent light-sim deck gun experience reusable by enemy
  destroyers in future milestones.
- Where: `src/simulation/{waves,artilleryMount,artilleryProjectiles,artilleryImpacts,navalArtillery,simulation,navigation,ships,types,config}.ts`,
  `src/rendering/{deckGunCamera,cameraRig,gameRenderer,coordinates}.ts`,
  `src/rendering/uboat/{fittingsGeometry,uboat}.ts`,
  `src/rendering/naval/{artilleryFx,artilleryFxConfig,navalEffects}.ts`,
  `src/rendering/ships/{merchantShip,destroyerShip,fleetRenderer}.ts`,
  `src/audio/{artilleryAudio,audioConfig,gameAudio}.ts`,
  `src/ui/{deckGunHud,stations,stationNav,stationPanels,hud,reports,components,naval.css}`,
  `src/app/{gameSession,controls}.ts`, `src/i18n/locales/{es,en,ca}.ts`.
- Verified: `npm run check` (typecheck + DOM-less sim typecheck + oxlint + prettier + full Vitest
  suite including `artilleryMount`, `artilleryProjectiles`, `artilleryImpacts` and 12-scenario
  `integration/deckGun` tests) and `npm run build`. Visual look/feel at 60 FPS, mouse aiming feel,
  optical reticle aesthetics and audio mix still need the owner's manual review in a visible browser.
- Learned: Sharing the pure Gerstner wave spectrum and submarine buoyancy (`seaMotion`) in
  `src/simulation/waves.ts` keeps Babylon 3D muzzle coordinates, gunner optics and ballistic shell
  origins matched to sub-millimetre precision with zero double transforms.
