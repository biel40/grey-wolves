# Naval UI/UX overhaul

- What: Silent Hunter–inspired command interface: bottom command strip with ten stations, functional
  telegraph/compass/depth gauge, status lamps, time compression (×1–×8), crew comms log, bridge and
  attack-periscope views (new station camera), chart, weapons, crew & damage, hydrophone shell,
  captain's log, help, night/emergency illumination, synthesized UI sounds, restyled menus.
- Why: owner request (complete naval UI/UX overhaul); previous HUD was a plain debug-like overlay.
- Where: `src/ui/{hud,instruments,components,stations,stationPanels,chartStation,commsLog,reports,uiPreferences}.ts`,
  `src/ui/naval.css`, `src/style.css`, `src/core/input/*`, `src/core/gameLoop.ts` (time scale),
  `src/rendering/{stationCamera,cameraRig,gameRenderer}.ts`, `src/app/{gameSession,gameApp,controls}.ts`,
  `src/audio/uiSounds.ts`; tests `unit/navalUi`, `integration/navalUi`.
- Verified: vitest 244/244 (excluding `breakupController`/`merchantGeometry`, which belong to a
  parallel in-progress change), `vite build` OK, `tsc` clean for this change; screenshots of command
  room, periscope, binoculars, chart, weapons, damage, log and help in the in-app pane (hidden, ~1 FPS).
- Left for the owner: real FPS in a visible browser, touch devices, the overall look at 60 FPS, the
  UI sound mix, whether to add a main/title menu (none existed, so none was invented).
- Learned: the in-app pane is hidden/throttled, so rAF-based measurements there are meaningless;
  Vite HMR reloads the page whenever another session edits files.
