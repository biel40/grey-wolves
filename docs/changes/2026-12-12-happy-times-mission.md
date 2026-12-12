# Happy Times mission completed

- What: the Missions entry opens a playable single mission, Happy Times (Rockall, 1941): convoy
  HX 114 with escort, called-in patrols, 25,000 GRT quota, westward withdrawal, day→night light,
  debrief with retry, and best result per mission.
- Why: the owner asked to finish and review the mission Codex left without closing work.
- Where: `src/gameplay/missions.ts`, `missionRun.ts`, `src/ui/missionViews.ts`,
  `HAPPY_TIMES_CONFIG`; this pass added `tests/integration/happyTimesPlaythrough.test.ts`,
  [missions](../MISSIONS.md), the doc updates and Prettier fixes (`index.html`, an older note).
- Verified: the new playthrough uses the real simulation. Periscope-depth torpedoes sink a merchant,
  the quota is then completed through structural damage, and the boat withdraws west to
  `success`. A surfaced attacker draws the escort and is `lost`.
  Scripted runs also showed that 13 naive torpedoes reach ~24,000 GRT, so finishing takes aim or
  the deck gun. A boat that waits quietly outside the screen is not spotted. The
  browser checked the dossier, deploy and objective strip; the hidden pane ran at ~2 FPS, so
  the full visible play remains for the owner.
  Vitest now runs 8 workers with a 15 s timeout (`vite.config.ts`, see DECISIONS): the old 5 s
  default failed heavy NullEngine tests at random. `npm run check` (×3) and `npm run build` passed.
- Learned: `MissionRun` only reads snapshots; withdrawal counts from `min(0, x)` at quota time.
