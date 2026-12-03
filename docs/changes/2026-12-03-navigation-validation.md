# Navigation overhaul phase 6: validation, profiling and debug panel

- What: the developer overlay (`or`?debug`) gains navigation readouts straight from the
simulated state (ordered/actual speed, shaft rpm per screw, thrust, drag, surge acceleration,
yaw rate, sway, rudder, planes, pitch/roll/yaw, sea motion, depth, vertical speed, buoyancy,
route, simulated time). ` now cycles off → readouts → readouts + 3D vectors (velocity, screw
  thrust, the wave sampling points the hull reads); `?debug=vectors` opens in that mode. Built
  only on first use; never in the player's interface. The engine-audio mix is now written into a
  reused object (it allocated every frame). The turning-circle parameters are documented as the
  circle from way alone; screw wash tightens the steady circle under power.
- Why: owner's navigation overhaul brief, phase 6 of 6 (validation, profiling, parameter review)
  and §19 (debug panel).
- Where: `src/ui/navigationDebug.ts` (new), `debugOverlay.ts` (`DebugMode`),
  `src/rendering/debug/navigationGizmos.ts` (new), `gameRenderer.ts` (`setNavigationVectors`),
  `src/app/gameSession.ts`, `gameApp.ts`, `main.ts` (`debugMode`); `src/simulation/waves.ts`
  (`hullStationCount`, `hullStationOffsetM`); `steering.ts` (doc); `src/audio/gameAudio.ts`
  (`createEngineMix`); [acceptance map](../milestones/navigation-overhaul.md).
- Verified: `npm run check` (72 files, 602 tests) and `npm run build` pass. New tests:
  the whole game session gives the same state at 30, 60 and 120 FPS and identical physics at low
  and high quality; readouts match the simulated values; overlay mode cycle; vectors built lazily
  with finite points on the boat; wave stations. Profiled in NullEngine: 0.34–0.43 ms per frame,
  24 µs per simulation tick ([performance](../PERFORMANCE.md)).
- Learned: the debug text stays English (developer tool, like the performance lines). Measured
  steady circles are ≈ 243 m surfaced and ≈ 248 m at 40 m against 320/360 m configured; left
  untuned pending the owner's feel check, as are all handling figures in the acceptance map. Real
  FPS on PC and phone still needs a visible browser.
