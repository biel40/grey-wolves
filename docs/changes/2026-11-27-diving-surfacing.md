# Physical diving and surfacing

- What: Depth is now keel depth and comes from a ballast/buoyancy/hydroplane model with a dive
  state machine (surfaced, preparingDive, diving, crashDiving, levelingOff, submerged, ascending,
  surfacing), simulated trim and heel, an alarm dive (`X` / touch `ALM`), and periscope depth as
  the first ordered stop. Rendering takes attitude from the simulation, fades wave motion and wake
  with depth, animates the planes from the planesman's order, adds pooled foam/bubble/vent-spray/
  runoff particles and blends the camera's air/underwater atmosphere smoothly.
- Why: Owner request for a heavy, physical dive with natural surfacing (replaces a constant-rate
  depth ramp and a render-side pitch guess).
- Where: `src/simulation/{diving,config,types,navigation,torpedoes}.ts`,
  `src/rendering/{diveVisuals,diveEffects,coordinates,environment,gameRenderer,quality}.ts`,
  `src/rendering/uboat/uboat.ts`, `src/ui/{helmController,hud,format,touchHelm}.ts`,
  `src/core/input/{actions,keyBindings}.ts`, `src/app/controls.ts`.
- Verified: full Vitest suite and `npm run build` passed; dive, alarm dive, surfacing and an
  underwater camera checked in the dev browser (particles live, emitters silent once settled).
  Measured at 6 kn: dive 13 m 48 s, alarm 13 m 26 s, 50 m 101 s, 100 m 167 s, surface from
  13 m 42 s, from 50 m 105 s. Feel and effect subtlety still need the owner's review.
- Learned: Babylon's NullEngine does not animate particles, so integration tests assert emission
  rates. Spawn functions run after lifetime creation, so they may shorten `particle.lifeTime`.
