# Underwater explosions & submarine hydrodynamic blast response

- What: Redesigned underwater depth-charge explosions (pulsating 3-octave cauliflower gas-bubble
  domes with cyan-turquoise subsurface scatter & halo, `underwaterGasAtlas`, multi-size/rising
  bubble columns, dedicated suspended particulates, hull cavitation wash, and world-anchored
  screen refraction + localized temporary turbidity), added a pure-TS 5-stage submarine hydrodynamic
  blast model (`blastHydrodynamics.ts`: directional 3D displacement, underdamped roll/pitch/heave,
  yaw drift, soft salvo saturation, temporary autopilot suppression), differentiated External /
  Free Roam / Periscope / Interior camera & HUD reactions, added pending underwater audio slots
  (`underwater-bubble-collapse`, `interior-hull-reverb`) and expanded `?impacttest` / `?blasttest`.
- Why: Owner request to elevate underwater explosions and Type VII-C hydrodynamic, visual,
  camera and acoustic blast reactions in the spirit of Silent Hunter III/IV and UBOAT.
- Where: `src/simulation/blastHydrodynamics.ts`, `navalAiConfig.ts`, `navigation.ts`, `diving.ts`,
  `steering.ts`, `simulation.ts`, `submarineDamage.ts`, `src/rendering/naval/impactEffects.ts`,
  `navalTextures.ts`, `navalEffects.ts`, `underwaterAtmospherePass.ts`, `cameraRig.ts`,
  `periscopeOpticsPass.ts`, `gameRenderer.ts`, `src/core/navalImpactRegistry.ts`,
  `src/audio/impactAudioController.ts`, `gameAudio.ts`, `src/ui/impactTestPanel.ts`, `hud.ts`,
  `periscopeOptics.ts`, `navigationDebug.ts`, `navalAiDebug.ts`.
- Verified: `npm run check` (111 files, 906 tests) and `npm run build` pass. Real WebGL visual
  inspection & audio balance feel in a visible browser (`?blasttest&lighting=day&quality=high`)
  remain for owner review (Chrome remote debugging unavailable in this environment).
