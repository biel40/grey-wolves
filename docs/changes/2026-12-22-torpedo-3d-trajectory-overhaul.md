# Torpedo 3D launch, curved depth transition & underwater presentation

- What: Replaced linear torpedo depth clamping with a 3D pose-aligned tube launch, 5-state
  lifecycle FSM (`EJECTING`, `ADJUSTING_DEPTH`, `CRUISING`, `IMPACTED`, `EXPIRED`), critically
  damped pitch-guided curved depth transition with surface non-breach guard, 3D swept ship
  collisions, and synchronized 3D model pitch, localized rear turbulence and curved world-space
  bubble trails.
- Why: Deliver credible, immersive WWII light-sim torpedo launches and underwater trajectories
  where physics, 3D orientation, wakes and hull collisions form one coherent FPS-independent system.
- Where: `src/simulation/types.ts`, `src/simulation/config.ts` (`DEFAULT_TORPEDO_TRAJECTORY_CONFIG`),
  `src/simulation/torpedoes.ts` (`computeSubmarineTubeWorldPose`, `stepTorpedoes`),
  `src/simulation/ships.ts` (`testSegmentShipCollision`), `src/rendering/torpedoRenderer.ts`,
  `tests/unit/torpedoTrajectory.test.ts`.
- Verified: `npm run check` (typecheck, lint, format, 106 test files / 867 tests) and `npm run build`
  passing; visual feel in a live WebGL browser across surface/periscope/pitched launches awaits
  owner inspection.
- Learned: Tube clearance during `EJECTING` must integrate relative to the submarine's axial speed
  (`launchPlatformSpeedMps`) so full-speed bow launches clear the 7.16 m hull before pitching.
