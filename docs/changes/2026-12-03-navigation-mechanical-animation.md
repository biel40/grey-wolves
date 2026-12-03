# Navigation overhaul phase 2: mechanical animation

- What: screws turn from the simulated shaft rpm (not speed), so they spin up, coast down and
  reverse with the shafts; the spin sense now follows each blade's helix (it was backwards).
  A per-frame step cap and a local blur disc (off on low quality) stop strobing at high rpm.
  Rudders show the simulated rudder angle; bow and stern planes are now slewed actuators in the
  dive state (stern planes also damp pitch) and the renderer shows their actual angles.
- Why: owner's navigation overhaul brief, phase 2 of 6 (sections 8–9).
- Where: `src/rendering/uboat/propellerMotion.ts` (new), `uboat.ts`, `coordinates.ts`
  (`InterpolatedPose`: `shaftRpm`, `rudderAngleRad`, plane angles), `menuScene.ts`;
  `src/simulation/diving.ts` + `DiveConfig` plane slew settings; planes readout in
  `stationPanels.ts`.
- Verified: `npm run check` (67 files, 554 tests) and `npm run build` pass. New tests: spin
  sense against the built blade geometry, step cap at 30/60/120 FPS, blur ramp, plane slew and
  damping, rudder hull clearance across ±35°. One earlier full-suite run timed out three
  NullEngine integration tests under load; they pass alone and in the next two full runs.
- Learned: plane force still uses the planesman order (actual-angle coupling belongs to phase 3).
  Blades are skewed forward in the model; left as is. No windmilling of stopped screws. The menu
  cinematic derives rpm from steady-state speed. The browser pane gave no animation frames, so
  the look of the screws, blur and rudders needs the owner's check in a visible browser.
