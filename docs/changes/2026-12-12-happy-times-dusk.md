# Happy Times: far start and dusk

- What: the boat starts ~12 km from the convoy, out of sight, and closes on BdU radio contact
  reports (comms log + chart fix and dead-reckoned estimate). The mission runs from sunset into
  night: the sun sets along its bearing, twilight darkens, then moon and stars fade in.
- Why: the owner found the mission too much like daytime and the start too close to the convoy.
- Where: `HAPPY_TIMES_CONFIG`, `missionRun.ts` (reports), `chartStation.ts`, `missionViews.ts`,
  `lighting.ts` (`TWILIGHT`), `environment.ts` / `nightSky.ts` (sky blend), `gameRenderer.ts`.
  Patrol radio call moved to 2100 s so it does not fire during the approach.
- Verified: unit tests for reports, twilight blend and chart; playthrough approaches on the
  reports (~19 min) then wins, and a surfaced attacker is lost. Browser: chart shows the report,
  dusk at 9 min, moonlit night by 20 min, no console errors. Real-time play is for the owner.
