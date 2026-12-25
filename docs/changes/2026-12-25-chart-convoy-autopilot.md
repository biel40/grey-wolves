# Automatic convoy navigation from the nautical chart

- What: Added non-omniscient player convoy tracking (radio reports and visual bridge/periscope
  sightings with lost-contact dead reckoning and expanding uncertainty) and a chart-driven convoy
  autopilot with selectable contacts, WWII contextual menu (info, navigate, cancel), dashed
  intercept route, safe arrival standoff, crew notifications and discrete HUD indicator.
- Why: Provide accessible light-sim navigation assistance toward moving convoys across all missions
  and convoy scenarios without teleportation, omniscient leaks or manual-helm regressions.
- Where: `src/simulation/convoyContacts.ts`, `src/simulation/convoyAutopilot.ts`, `config.ts`,
  `types.ts`, `navigation.ts`, `simulation.ts`, `src/gameplay/missionRun.ts`,
  `src/app/gameSession.ts`, `src/ui/chartStation.ts`, `hud.ts`, `submarineStatusHud.ts`,
  `reports.ts`, `naval.css`, `src/i18n/locales/{es,en,ca}.ts`.
- Verified: `npm run check` and `npm run build` plus new unit and integration suites
  (`convoyContacts`, `convoyAutopilot`, `chartConvoyAutopilot`, `convoyAutopilotFlow`). Visual
  chart/HUD layout and touch ergonomics on a real mobile browser remain for owner review.
