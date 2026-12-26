# G and Tribal destroyer models

- **What** Rebuilt the [two silhouettes and finishes](../GAME_SYSTEMS.md#art-direction).
  The 1941 Cossack carries G03. Griffin, Greyhound and Garland share a paint atlas
  with H31, H05 and H37. See the [references](../DESTROYER_REFERENCE.md#historical-sources).
- **Why** Blocky bridges, stretched scuttles, reversed markings and uniform paint
  stood out beside the Type VIIC and freighter, particularly in free roam.
- **Where** `destroyerGeometry.ts` and `tribalGeometry.ts` define each arrangement.
  Their shared builders cover plating, deck equipment, houses, funnels and guns.
  `destroyerShip.ts` instances matching fittings while keeping damage per hull.
  Camera proxies follow the new bridge, funnels and gun positions.
- **Verified** Inspected both classes in free roam and through the periscope, a forced
  breakup in the sandbox and the four moving destroyers in Happy Times. Headless Brave,
  Radeon RX 9070 XT, 1450×810, DPR 1, high, same views before and after, without HUD.
  Whole-frame draw calls fell from 132 to 109 and 147 to 115 in the sandbox, and
  from 331 to 285 and 308 to 272 in the mission (Griffin then Cossack). The last 60
  frames averaged 58/54 → 59/60 FPS and 23/22 → 25/27 FPS respectively. Mission
  timings varied between runs. Check sustained pacing and mobile hardware separately.
